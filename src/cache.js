export function createMemoryStore(limit = 5000) {
  const entries = new Map();
  return {
    async get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= Date.now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    async set(key, value, ttlSeconds) {
      entries.delete(key);
      entries.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
      if (entries.size > limit) entries.delete(entries.keys().next().value);
    }
  };
}

export function createCacheApiStore(cache, origin = 'https://trailers-ng.cache') {
  const request = key => new Request(`${origin}/${encodeURIComponent(key)}`);
  return {
    async get(key) {
      const response = await cache.match(request(key));
      return response ? response.json() : undefined;
    },
    async set(key, value, ttlSeconds) {
      const response = new Response(JSON.stringify(value), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${ttlSeconds}` }
      });
      await cache.put(request(key), response);
    }
  };
}

function batchReads(load) {
  let batch = null;
  return async key => {
    if (!batch) {
      const keys = new Set();
      const entries = Promise.resolve().then(() => {
        batch = null;
        return load([...keys]);
      });
      batch = { keys, entries };
    }
    const { keys, entries } = batch;
    keys.add(key);
    return (await entries).get(key);
  };
}

const CREATE_TABLE =
  'CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID';

const SWEEP_KEY = 'sweep:v1';
const SWEEP_KEEP_SECONDS = 365 * 24 * 60 * 60;

export function createD1Store(db) {
  async function withTable(query) {
    try {
      return await query();
    } catch (error) {
      if (!/no such table/i.test(error?.message ?? '')) throw error;
      await db.prepare(CREATE_TABLE).run();
      return query();
    }
  }
  const read = batchReads(async keys => {
    const { results } = await withTable(() =>
      db
        .prepare(`SELECT key, value FROM entries WHERE key IN (${keys.map(() => '?').join(', ')}) AND expires_at > ?`)
        .bind(...keys, Date.now())
        .all()
    );
    return new Map(results.map(row => [row.key, row.value]));
  });
  async function get(key) {
    const value = await read(key);
    return value === undefined ? undefined : JSON.parse(value);
  }
  async function set(key, value, ttlSeconds) {
    const text = JSON.stringify(value);
    await withTable(() =>
      db
        .prepare('INSERT OR REPLACE INTO entries (key, value, expires_at) VALUES (?, ?, ?)')
        .bind(key, text, Date.now() + ttlSeconds * 1000)
        .run()
    );
  }
  async function removeExpired(limit) {
    const from = (await get(SWEEP_KEY)) ?? '';
    const { last } = await db
      .prepare('SELECT MAX(key) AS last FROM (SELECT key FROM entries WHERE key > ? ORDER BY key LIMIT ?)')
      .bind(from, limit)
      .first();
    if (last) {
      await db.prepare('DELETE FROM entries WHERE key > ? AND key <= ? AND expires_at <= ?').bind(from, last, Date.now()).run();
    }
    await set(SWEEP_KEY, last ?? '', SWEEP_KEEP_SECONDS);
  }
  return { get, set, removeExpired };
}

export function createLayeredStore(stores) {
  return {
    async get(key) {
      for (const store of stores) {
        try {
          const value = await store.get(key);
          if (value !== undefined) return value;
        } catch {
          continue;
        }
      }
      return undefined;
    },
    async set(key, value, ttlSeconds) {
      await Promise.all(
        stores.map(store => Promise.resolve().then(() => store.set(key, value, ttlSeconds)).catch(() => {}))
      );
    }
  };
}

function lifetime(policy, value) {
  const resolved = typeof policy === 'function' ? policy(value) : policy;
  if (typeof resolved === 'number') return { fresh: resolved, keep: resolved };
  const fresh = Math.max(0, resolved?.fresh ?? 0);
  return { fresh, keep: Math.max(fresh, resolved?.keep ?? fresh) };
}

export function createCachedLookup(store, { now = () => Date.now() } = {}) {
  const pending = new Map();

  function refresh(key, policy, load) {
    if (pending.has(key)) return pending.get(key);
    const work = (async () => {
      const value = await load();
      const { fresh, keep } = lifetime(policy, value);
      if (keep > 0) {
        try {
          await store.set(key, { v: value, r: now() + fresh * 1000 }, keep);
        } catch {
          return value;
        }
      }
      return value;
    })();
    pending.set(key, work);
    work.finally(() => pending.delete(key)).catch(() => {});
    return work;
  }

  return async function cached(key, policy, load, { waitUntil } = {}) {
    let entry;
    try {
      entry = await store.get(key);
    } catch {
      entry = undefined;
    }
    if (entry && typeof entry === 'object' && 'v' in entry) {
      if (entry.r > now()) return entry.v;
      const background = refresh(key, policy, load).catch(() => entry.v);
      if (waitUntil) {
        waitUntil(background);
        return entry.v;
      }
      return background;
    }
    return refresh(key, policy, load);
  };
}

const MAX_REFRESHES_PER_REQUEST = 1;
const MIGRATED_SHARE = 0.2;
const ADOPTED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export function createRecordCache(store, { now = () => Date.now(), random = Math.random } = {}) {
  const pending = new Map();

  return async function openRecord(key, { waitUntil, separateNames = [] } = {}) {
    const running = new Set();
    const separateRows = new Map(separateNames.map(name => [name, store.get(name).catch(() => undefined)]));
    let entries = {};
    let readable = true;
    try {
      entries = (await store.get(key)) ?? {};
    } catch {
      readable = false;
    }
    let separate = readable && !Object.keys(entries).length;
    let adopted = false;
    let changed = false;
    let refreshes = MAX_REFRESHES_PER_REQUEST;
    const migrate = !separate || random() < MIGRATED_SHARE;

    function track(task) {
      running.add(task);
      task.catch(() => {}).finally(() => running.delete(task));
      return task;
    }

    async function adopt(name) {
      const entry = await (separateRows.get(name) ?? store.get(name).catch(() => undefined));
      if (entry && typeof entry === 'object' && 'v' in entry) {
        adopted = true;
        if (migrate) changed = true;
        else refreshes = 0;
        entries[name] ??= { v: entry.v, r: entry.r, e: Math.max(entry.r, now()) + ADOPTED_KEEP_MS };
      }
      separate = adopted;
      return entries[name];
    }

    async function load(name, policy, loader) {
      const id = `${key} ${name}`;
      const joined = pending.get(id);
      const work = joined ?? Promise.resolve().then(loader);
      if (!joined) {
        pending.set(id, work);
        work.finally(() => pending.delete(id)).catch(() => {});
      }
      const value = await work;
      const { fresh, keep } = lifetime(policy, value);
      if (keep > 0) {
        entries[name] = { v: value, r: now() + fresh * 1000, e: now() + keep * 1000 };
        if (!joined) changed = true;
      }
      return value;
    }

    async function cached(name, policy, loader) {
      const entry = entries[name] ?? (separate ? await adopt(name) : undefined);
      if (!entry || entry.e <= now()) return track(load(name, policy, loader));
      if (entry.r > now()) return entry.v;
      if (!waitUntil) return track(load(name, policy, loader)).catch(() => entry.v);
      if (refreshes > 0) {
        refreshes -= 1;
        track(load(name, policy, loader)).catch(() => {});
      }
      return entry.v;
    }

    async function save() {
      while (running.size) await Promise.allSettled(running);
      if (!changed || !readable) return;
      const kept = Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.e > now()));
      const expires = Math.max(...Object.values(kept).map(entry => entry.e));
      if (Number.isFinite(expires)) await store.set(key, kept, Math.ceil((expires - now()) / 1000));
    }

    return { cached, track, save };
  };
}
