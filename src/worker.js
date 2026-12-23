import { WorkerEntrypoint } from 'cloudflare:workers';
import { createAddon, TYPES } from './addon.js';
import { createCacheApiStore, createCachedLookup, createD1Store } from './cache.js';
import { LANGUAGES } from './config.js';
import { parseMediaId } from './ids.js';
import { clearTitle } from './resolve.js';
import { createSources } from './sources.js';

const ROWS_CHECKED_DAILY = 20000;

let store;
let cached;
let handle;

function settings(env) {
  store ??= env.CACHE_DB ? createD1Store(env.CACHE_DB) : createCacheApiStore(caches.default);
  return { store, tmdbApiKey: env.TMDB_API_KEY || undefined, plexToken: env.PLEX_TOKEN || undefined };
}

export class Sources extends WorkerEntrypoint {
  load(name, args) {
    const { store, ...keys } = settings(this.env);
    cached ??= createCachedLookup(store);
    const sources = createSources({
      fetcher: (...request) => fetch(...request),
      cached,
      runPart: (part, items) => this.ctx.exports.Sources.load(part, [items]),
      ...keys
    });
    return sources[name](...args);
  }
}

function separateSources(entrypoint) {
  return new Proxy({}, { get: (_, name) => async (...args) => entrypoint.load(name, args) });
}

function mayPurge(request, token) {
  const encode = value => new TextEncoder().encode(value);
  const given = encode(request.headers.get('Authorization') ?? '');
  const expected = encode(`Bearer ${token}`);
  return Boolean(token) && given.length === expected.length && crypto.subtle.timingSafeEqual(given, expected);
}

async function purge(url, env, ctx) {
  const id = url.searchParams.get('id');
  const language = url.searchParams.get('lang');
  if (id === null && language !== null) {
    if (!Object.hasOwn(LANGUAGES, language)) return Response.json({ success: false, errors: [{ message: 'Invalid lang' }] }, { status: 400 });
    return Response.json(await ctx.cache.purge({ pathPrefixes: ['/', '+', '%2B'].map(end => `/${language}${end}`) }));
  }
  if (id === null) return Response.json(await ctx.cache.purge({ purgeEverything: true }));
  const ref = parseMediaId(id);
  if (!ref) return Response.json({ success: false, errors: [{ message: 'Invalid id' }] }, { status: 400 });
  const cleared = await clearTitle(settings(env).store, ref.key, TYPES);
  return Response.json({ ...(await ctx.cache.purge({ tags: cleared })), cleared });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/purge') {
      if (!mayPurge(request, env.PURGE_TOKEN)) return new Response('Forbidden', { status: 403 });
      return purge(url, env, ctx);
    }
    handle ??= createAddon(settings(env));
    return handle(request, { waitUntil: promise => ctx.waitUntil(promise), sources: separateSources(ctx.exports.Sources) });
  },

  async scheduled(event, env) {
    await settings(env).store.removeExpired?.(ROWS_CHECKED_DAILY);
  }
};
