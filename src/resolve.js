import { storefrontFor } from './config.js';
import { baseLanguage } from './hls.js';
import { applePreview } from './providers/apple.js';
import { filmwebTrailers, findFilmwebId } from './providers/filmweb.js';
import { plexTrailers } from './providers/plex.js';
import { rottenTomatoesTrailers } from './providers/rottentomatoes.js';
import { lookupIds } from './providers/wikidata.js';
import { cinemetaTrailers, tmdbRelease, tmdbTrailers } from './providers/youtube.js';
import { WEBEDIA_SITES, webediaTrailers } from './providers/webedia.js';
import { mubiTrailer } from './providers/mubi.js';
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

export async function resolveTrailers({ fetcher, cached, waitUntil, ref, type, config, origin, tmdbApiKey, plexToken, deadlineMs }) {
  const deadline = createDeadline(deadlineMs ?? Infinity);
  try {
    return await resolveWithin(deadline.reached, { fetcher, cached, waitUntil, ref, type, config, origin, tmdbApiKey, plexToken });
  } finally {
    deadline.clear();
  }
}

async function resolveWithin(deadline, { fetcher, cached, waitUntil, ref, type, config, origin, tmdbApiKey, plexToken }) {
  const options = { waitUntil };
  let partial = false;
  const soft = fallback => () => {
    partial = true;
    return fallback;
  };
  const inTime = (task, fallback) => {
    waitUntil?.(task.catch(() => {}));
    return Promise.race([task, deadline.then(soft(fallback))]);
  };
  const release = (ref.imdbId || ref.tmdbId) && tmdbApiKey ? releaseInfo({ fetcher, cached, options, ref, type, tmdbApiKey }) : null;
  const ids = await inTime(
    cached(`ids:v5:${type}:${ref.key}`, idsPolicy, () => lookupIds(fetcher, ref, type), options).catch(soft(null)),
    null
  );
  const imdbId = ids?.imdbId ?? ref.imdbId ?? null;
  const tmdbId = ids?.tmdbId ?? ref.tmdbId ?? null;
  const preferred = config.lang;
  const useEnglish = preferred === 'en' || config.english;
  const languages = useEnglish && preferred !== 'en' ? [preferred, 'en'] : [preferred];
  const stage = releaseStage({ type, released: ids?.released, tmdb: await inTime(release ?? Promise.resolve(null), null) });
  const policy = sourcePolicy(stage);
  const tasks = [];

  if (useEnglish && imdbId) {
    tasks.push(cached(`plex:v1:${type}:${imdbId}`, policy, () => plexTrailers(fetcher, cached, { imdbId, type }, { plexToken }), options));
    if (ids?.rottenTomatoes) {
      tasks.push(cached(`rt:v1:${ids.rottenTomatoes}`, policy, () => rottenTomatoesTrailers(fetcher, ids), options));
    }
  }
  if (preferred === 'pl' && ids) {
    tasks.push(
      resolveFilmwebId({ fetcher, cached, options, ids, key: ref.key, type, soft }).then(filmweb =>
        filmweb
          ? cached(`filmweb:v4:${filmweb}`, policy, () => filmwebTrailers(fetcher, { filmweb, originalLanguage: ids.originalLanguage }), options)
          : []
      )
    );
  }
  if (WEBEDIA_SITES[preferred] && ids?.allocine) {
    tasks.push(
      cached(`webedia:v1:${preferred}:${ids.allocine}`, policy, () => webediaTrailers(fetcher, ids, preferred), options)
    );
  }
  if (ids?.mubi) {
    for (const language of languages) {
      tasks.push(cached(`mubi:v1:${language}:${ids.mubi}`, policy, () => mubiTrailer(fetcher, ids.mubi, language), options));
    }
  }
  if (ids?.apple) {
    for (const language of languages) {
      const storefront = storefrontFor(language);
      tasks.push(
        cached(appleCacheKey(storefront, ids.apple), policy, () => applePreview(fetcher, ids.apple, storefront), options).then(
          preview => appleTrailers(preview, [language], storefront, ids.apple, origin)
        )
      );
    }
  }

  const [results, youtube] = await Promise.all([
    Promise.all(tasks.map(task => inTime(task.catch(soft([])), []))),
    config.youtube
      ? inTime(youtubeTrailers({ fetcher, cached, options, policy, ref, imdbId, tmdbId, type, languages, tmdbApiKey, soft }), [])
      : []
  ]);
  const direct = withOrder(results);
  const title = ids?.title ?? null;

  const preferredDirect = selectTrailers(direct, [preferred]);
  const preferredYoutube =
    preferredDirect.length >= ENOUGH_DIRECT_TRAILERS
      ? []
      : youtube.filter(trailer => trailer.lang === preferred).slice(0, MAX_YOUTUBE_TRAILERS);
  const preferredList = selectTrailers([...direct, ...withOrder([preferredYoutube])], [preferred]);
  if (preferredList.length || !useEnglish) return { title, trailers: preferredList, partial, stage };

  const englishDirect = selectTrailers(direct, ['en']);
  if (englishDirect.length) return { title, trailers: englishDirect, partial, stage };
  const englishYoutube = youtube.filter(trailer => trailer.lang === 'en').slice(0, MAX_YOUTUBE_TRAILERS);
  return { title, trailers: selectTrailers(withOrder([englishYoutube]), ['en']), partial, stage };
}

function releaseInfo({ fetcher, cached, options, ref, type, tmdbApiKey }) {
  return cached(
    `tmdb-release:v1:${type}:${ref.key}`,
    tmdbReleasePolicy,
    () => tmdbRelease(fetcher, { imdbId: ref.imdbId, tmdbId: ref.tmdbId, type }, tmdbApiKey),
    options
  ).catch(() => null);
}

const filmwebIdPolicy = id => (id ? { fresh: 365 * DAY, keep: 730 * DAY } : { fresh: 30 * DAY, keep: 30 * DAY });

function resolveFilmwebId({ fetcher, cached, options, ids, key, type, soft }) {
  if (ids.filmweb) return Promise.resolve(ids.filmweb);
  const year = ids.released ? Number(ids.released.slice(0, 4)) : null;
  return cached(
    `filmweb-id:v1:${key}`,
    filmwebIdPolicy,
    () => findFilmwebId(fetcher, { titles: ids.titles, year, type }),
    options
  ).catch(soft(null));
}

function withOrder(lists) {
  return lists.flatMap(list => (Array.isArray(list) ? list.map((trailer, order) => ({ ...trailer, order })) : []));
}

async function youtubeTrailers({ fetcher, cached, options, policy, ref, imdbId, tmdbId, type, languages, tmdbApiKey, soft }) {
  if (tmdbApiKey && (imdbId || tmdbId)) {
    const sorted = [...languages].sort();
    const fromTmdb = await cached(
      `tmdb-videos:v1:${type}:${tmdbId ? `tmdb:${tmdbId}` : imdbId}:${sorted.join(',')}`,
      policy,
      () => tmdbTrailers(fetcher, { imdbId, tmdbId, type }, tmdbApiKey, sorted),
      options
    ).catch(soft([]));
    if (fromTmdb.some(trailer => languages.includes(trailer.lang)) || !languages.includes('en')) return fromTmdb;
  }
  if (!languages.includes('en') || !imdbId) return [];
  return cached(`cinemeta:v1:${type}:${imdbId}`, policy, () => cinemetaTrailers(fetcher, { imdbId, type }), options).catch(
    soft([])
  );
}
