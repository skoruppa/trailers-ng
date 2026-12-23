import { storefrontFor } from './config.js';
import { baseLanguage } from './hls.js';
import { SourceUnavailableError } from './http.js';
import { mubiCountry } from './providers/mubi.js';
import { WEBEDIA_SITES } from './providers/webedia.js';
import { selectTrailers } from './select.js';

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
const RECENT_DAYS = 180;
const OLD_DAYS = 730;
const ENOUGH_DIRECT_TRAILERS = 2;
const MAX_YOUTUBE_TRAILERS = 4;

export function isRecent(released, now = Date.now()) {
  const time = released ? Date.parse(released) : NaN;
  if (!Number.isFinite(time)) return true;
  return now - time < RECENT_DAYS * DAY * 1000;
}

function daysSince(date, now) {
  const time = date ? Date.parse(date) : NaN;
  return Number.isFinite(time) ? (now - time) / (DAY * 1000) : null;
}

export function releaseStage({ type, released, tmdb }, now = Date.now()) {
  if (type === 'series') {
    if (!tmdb) return isRecent(released, now) ? 'new' : 'released';
    const age = daysSince(tmdb.lastAir ?? tmdb.released, now);
    if (tmdb.upcoming || age === null || age < RECENT_DAYS) return 'new';
    return tmdb.ended ? 'old' : 'released';
  }
  const age = daysSince(tmdb?.released ?? released, now);
  if (age === null || age < RECENT_DAYS) return 'new';
  return age < OLD_DAYS ? 'released' : 'old';
}

const STAGE_POLICIES = {
  new: { found: 2 * DAY, missing: 12 * HOUR, keep: 30 * DAY },
  released: { found: 14 * DAY, missing: 3 * DAY, keep: 60 * DAY },
  old: { found: 90 * DAY, missing: 30 * DAY, keep: 365 * DAY }
};

export function sourcePolicy(stage) {
  const { found, missing, keep } = STAGE_POLICIES[stage] ?? STAGE_POLICIES.new;
  return value => {
    const hasValue = Array.isArray(value) ? value.length > 0 : Boolean(value);
    return { fresh: hasValue ? found : missing, keep };
  };
}

export function tmdbReleasePolicy(release, now = Date.now()) {
  if (!release) return { fresh: 7 * DAY, keep: 30 * DAY };
  const settled = release.ended ?? daysSince(release.released, now) >= OLD_DAYS;
  return settled ? { fresh: 180 * DAY, keep: 365 * DAY } : { fresh: 7 * DAY, keep: 90 * DAY };
}

export function idsPolicy(ids) {
  if (!ids) return { fresh: DAY, keep: DAY };
  const complete = Boolean(ids.apple && ids.rottenTomatoes && ids.filmweb);
  return complete ? { fresh: 365 * DAY, keep: 730 * DAY } : { fresh: 30 * DAY, keep: 365 * DAY };
}

export function appleCacheKey(storefront, apple) {
  return `apple:v2:${storefront}:${apple.kind}:${apple.id}`;
}

export function appleTrailers(preview, languages, storefront, apple, origin) {
  if (!preview) return [];
  return languages
    .filter(language => preview.audio.includes(baseLanguage(language)))
    .map(language => ({
      source: 'apple',
      url: `${origin}/hls/${language}/${storefront}/${apple.kind}/${apple.id}.m3u8`,
      title: 'Trailer',
      thumbnail: preview.thumbnail,
      durationSec: null,
      height: preview.height,
      lang: language,
      kind: 'trailer'
    }));
}

function createDeadline(ms) {
  let timer;
  const reached = new Promise(resolve => {
    if (Number.isFinite(ms)) timer = setTimeout(resolve, ms);
  });
  return { reached, clear: () => clearTimeout(timer) };
}

const idsKey = (type, ref) => `ids:v5:${type}:${ref.key}`;
const releaseKey = (type, ref) => `tmdb-release:v1:${type}:${ref.key}`;
const titleKey = (type, key) => `title:v1:${type}:${key}`;

export async function clearTitle(store, id, types) {
  const cleared = new Set([id]);
  const clearType = async type => {
    const read = async key => {
      const [record, separateIds] = await Promise.all([store.get(titleKey(type, key)), store.get(idsKey(type, { key }))]);
      return { key, record, ids: record?.[idsKey(type, { key })]?.v ?? separateIds?.v };
    };
    const asked = await read(id);
    const linked = [asked.ids?.imdbId, asked.ids?.tmdbId && `tmdb:${asked.ids.tmdbId}`].filter(key => key && key !== id);
    const titles = [asked, ...(await Promise.all(linked.map(read)))];
    const writes = titles.flatMap(({ key, record, ids }) => {
      cleared.add(key);
      if (!record && !ids) return [];
      const until = Date.now() + 365 * DAY * 1000;
      const previews = Object.keys(record ?? {}).filter(name => name.startsWith('apple:'));
      return [
        store.set(titleKey(type, key), { cleared: { v: null, r: until, e: until } }, 365 * DAY),
        ...previews.map(name => store.set(name, {}, 60))
      ];
    });
    await Promise.all(writes);
  };
  await Promise.all(types.map(clearType));
  return [...cleared];
}

export async function resolveTrailers({ openRecord, waitUntil, ref, type, deadlineMs, ...context }) {
  const deadline = createDeadline(deadlineMs ?? Infinity);
  try {
    const separateNames = [idsKey(type, ref), releaseKey(type, ref)];
    const opened = openRecord(titleKey(type, ref.key), { waitUntil, separateNames });
    const record = await Promise.race([opened, deadline.reached.then(() => null)]);
    if (!record) return { title: null, trailers: [], partial: true, stage: 'new' };
    const result = await resolveWithin(deadline.reached, record, { ...context, ref, type });
    const saved = record.save().catch(() => {});
    if (waitUntil) waitUntil(saved);
    else await saved;
    return result;
  } finally {
    deadline.clear();
  }
}

async function resolveWithin(deadline, record, { sources, ref, type, config, origin, tmdb: hasTmdb }) {
  let partial = false;
  const soft = fallback => () => {
    partial = true;
    return fallback;
  };
  const inTime = (task, fallback) => Promise.race([record.track(task), deadline.then(soft(fallback))]);

  const preferred = config.lang;
  const useEnglish = preferred === 'en' || config.english;
  const languages = useEnglish && preferred !== 'en' ? [preferred, 'en'] : [preferred];
  let tmdbRequest;
  const tmdb = () => (tmdbRequest ??= sources.tmdb({ imdbId: ref.imdbId, tmdbId: ref.tmdbId, type }, languages));

  const release = hasTmdb
    ? record.cached(releaseKey(type, ref), tmdbReleasePolicy, async () => (await tmdb())?.release ?? null).catch(soft(null))
    : Promise.resolve(null);
  const ids = await inTime(
    record
      .cached(idsKey(type, ref), idsPolicy, async () => {
        const known = hasTmdb ? await tmdb().catch(() => null) : null;
        return sources.ids(ref, type, known?.wikidataId);
      })
      .catch(soft(null)),
    null
  );
  const imdbId = ids?.imdbId ?? ref.imdbId ?? null;
  const tmdbId = ids?.tmdbId ?? ref.tmdbId ?? null;
  const title = ids?.title ?? null;
  const stage = releaseStage({ type, released: ids?.released, tmdb: await inTime(release, null) });
  const policy = sourcePolicy(stage);
  const answer = trailers => ({ title, trailers, partial, stage, imdbId, tmdbId });

  const fromPages = (name, load) =>
    record
      .cached(name, policy, async () => {
        const { trailers, complete } = await load();
        if (complete) return trailers;
        throw Object.assign(new SourceUnavailableError(`${name}: some pages could not be read`), { trailers });
      })
      .catch(error => soft(error?.trailers ?? [])());

  const directTrailers = async language => {
    const tasks = [];
    if (language === 'en' && imdbId) {
      tasks.push(record.cached(`plex:v1:${type}:${imdbId}`, policy, () => sources.plex({ imdbId, type })));
      if (ids?.rottenTomatoes) {
        tasks.push(fromPages(`rt:v1:${ids.rottenTomatoes}`, () => sources.rottenTomatoes({ rottenTomatoes: ids.rottenTomatoes })));
      }
    }
    if (language === 'pl' && ids) {
      const fromFilmweb = filmweb =>
        fromPages(`filmweb:v4:${filmweb}`, () => sources.filmweb({ filmweb, originalLanguage: ids.originalLanguage }));
      tasks.push(
        ids.filmweb
          ? fromFilmweb(ids.filmweb)
          : searchFilmwebId({ sources, record, ids, key: ref.key, type, soft }).then(filmweb => (filmweb ? fromFilmweb(filmweb) : []))
      );
    }
    if (WEBEDIA_SITES[language] && ids?.allocine) {
      tasks.push(fromPages(`webedia:v2:${language}:${ids.allocine}`, () => sources.webedia({ allocine: ids.allocine, originalLanguage: ids.originalLanguage }, language)));
    }
    if (ids?.mubi && mubiCountry(language)) {
      tasks.push(record.cached(`mubi:v1:${language}:${ids.mubi}`, policy, () => sources.mubi(ids.mubi, language)));
    }
    if (ids?.apple) {
      const storefront = storefrontFor(language);
      tasks.push(
        record
          .cached(appleCacheKey(storefront, ids.apple), policy, () => sources.apple(ids.apple, storefront))
          .then(preview => appleTrailers(preview, [language], storefront, ids.apple, origin))
      );
    }
    return withOrder(await Promise.all(tasks.map(task => inTime(task.catch(soft([])), []))));
  };

  const tmdbVideos = () =>
    config.youtube && hasTmdb
      ? inTime(
          record
            .cached(
              `tmdb-videos:v1:${type}:${tmdbId ? `tmdb:${tmdbId}` : imdbId}:${[...languages].sort().join(',')}`,
              policy,
              async () => (await tmdb())?.trailers ?? []
            )
            .catch(soft([])),
          []
        )
      : [];
  const youtubeTrailers = async (language, videos) => {
    const found = videos.filter(trailer => trailer.lang === language);
    if (found.length || language !== 'en' || !config.youtube || !imdbId) return found.slice(0, MAX_YOUTUBE_TRAILERS);
    const fromCinemeta = record.cached(`cinemeta:v1:${type}:${imdbId}`, policy, () => sources.cinemeta({ imdbId, type }));
    return (await inTime(fromCinemeta.catch(soft([])), [])).slice(0, MAX_YOUTUBE_TRAILERS);
  };

  const [direct, videos] = await Promise.all([directTrailers(preferred), tmdbVideos()]);
  const enoughDirect = selectTrailers(direct, [preferred]).length >= ENOUGH_DIRECT_TRAILERS;
  const preferredYoutube = enoughDirect ? [] : await youtubeTrailers(preferred, videos);
  const preferredList = selectTrailers([...direct, ...withOrder([preferredYoutube])], [preferred]);
  if (preferredList.length || languages.length === 1) return answer(preferredList);

  const englishDirect = selectTrailers([...direct, ...(await directTrailers('en'))], ['en']);
  if (englishDirect.length) return answer(englishDirect);
  const englishYoutube = await youtubeTrailers('en', videos);
  return answer(selectTrailers(withOrder([englishYoutube]), ['en']));
}

const filmwebIdPolicy = id => (id ? { fresh: 365 * DAY, keep: 730 * DAY } : { fresh: 30 * DAY, keep: 30 * DAY });

function searchFilmwebId({ sources, record, ids, key, type, soft }) {
  const year = ids.released ? Number(ids.released.slice(0, 4)) : null;
  return record
    .cached(`filmweb-id:v1:${key}`, filmwebIdPolicy, () => sources.filmwebId({ titles: ids.titles, year, type }))
    .catch(soft(null));
}

function withOrder(lists) {
  return lists.flatMap(list => (Array.isArray(list) ? list.map((trailer, order) => ({ ...trailer, order })) : []));
}
