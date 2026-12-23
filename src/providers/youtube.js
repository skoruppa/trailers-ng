import { LANGUAGES } from '../config.js';
import { fetchJson } from '../http.js';

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const TMDB = 'https://api.themoviedb.org/3';
const CINEMETA = 'https://v3-cinemeta.strem.io';
const TMDB_TIMEOUT_MS = 3000;
const KINDS = { Trailer: 'trailer', Teaser: 'teaser' };

function languageKeys() {
  return Object.keys(LANGUAGES);
}

function videoLanguage(video) {
  const iso = video?.iso_639_1;
  const region = video?.iso_3166_1;
  if (typeof iso === 'string' && typeof region === 'string') {
    const regional = `${iso}-${region.toLowerCase()}`;
    if (Object.hasOwn(LANGUAGES, regional)) return regional;
  }
  return iso;
}

export function videoLanguages(language) {
  const entry = LANGUAGES[language];
  if (!entry) return [language];
  const [base, region] = language.split('-');
  const regionCode = (region ?? entry.storefront).toUpperCase();
  if (region) return [base, `${base}-${regionCode}`];
  const variants = languageKeys().filter(key => key.split('-')[0] === base);
  if (variants.length > 1) return [language, `${language}-${regionCode}`];
  return [language];
}

function thumbnail(ytId) {
  return `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`;
}

function youtubeTrailer({ ytId, title, lang, kind }) {
  return { source: 'youtube', ytId, title: title || 'Trailer', thumbnail: thumbnail(ytId), durationSec: null, height: null, lang, kind };
}

function tmdbRequest(path, apiKey, params = {}) {
  const url = new URL(`${TMDB}/${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  if (apiKey.length > 40) return { url: url.href, headers: { Authorization: `Bearer ${apiKey}` } };
  url.searchParams.set('api_key', apiKey);
  return { url: url.href, headers: {} };
}

export function tmdbVideosToTrailers(videos) {
  if (!Array.isArray(videos)) return [];
  return videos
    .filter(video => video?.site === 'YouTube' && YOUTUBE_ID.test(video.key ?? '') && KINDS[video.type])
    .filter(video => typeof video.iso_639_1 === 'string' && /^[a-z]{2}$/.test(video.iso_639_1))
    .sort(
      (a, b) =>
        Number(b.type === 'Trailer') - Number(a.type === 'Trailer') ||
        Number(b.official === true) - Number(a.official === true) ||
        String(b.published_at ?? '').localeCompare(String(a.published_at ?? ''))
    )
    .map(video => youtubeTrailer({ ytId: video.key, title: video.name?.trim(), lang: videoLanguage(video), kind: KINDS[video.type] }));
}

async function seriesIdFor(fetcher, imdbId, apiKey) {
  const find = tmdbRequest(`find/${imdbId}`, apiKey, { external_source: 'imdb_id' });
  const found = await fetchJson(fetcher, find.url, { headers: find.headers, strict: true, timeout: TMDB_TIMEOUT_MS });
  const id = found?.tv_results?.[0]?.id;
  return Number.isSafeInteger(id) ? id : null;
}

const ENDED_STATUSES = new Set(['Ended', 'Canceled']);

export function tmdbDetailsToRelease(details, type) {
  if (!details) return null;
  const date = value => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
  if (type !== 'series') return { released: date(details.release_date) };
  return {
    released: date(details.first_air_date),
    lastAir: date(details.last_air_date),
    upcoming: Boolean(details.next_episode_to_air),
    ended: ENDED_STATUSES.has(details.status)
  };
}

export async function tmdbTitle(fetcher, { imdbId, tmdbId, type }, apiKey, languages) {
  const series = type === 'series';
  const id = tmdbId ?? (series ? await seriesIdFor(fetcher, imdbId, apiKey) : imdbId);
  if (!id) return null;
  const request = tmdbRequest(`${series ? 'tv' : 'movie'}/${id}`, apiKey, {
    append_to_response: 'videos,external_ids',
    include_video_language: [...new Set(languages.flatMap(language => videoLanguages(language)))].join(',')
  });
  const details = await fetchJson(fetcher, request.url, { headers: request.headers, strict: true, timeout: TMDB_TIMEOUT_MS });
  if (!details) return null;
  return {
    release: tmdbDetailsToRelease(details, type),
    trailers: tmdbVideosToTrailers(details.videos?.results),
    wikidataId: details.external_ids?.wikidata_id ?? null
  };
}

export function cinemetaToTrailers(meta) {
  const name = typeof meta?.name === 'string' ? meta.name.trim() : '';
  const fromStreams = (Array.isArray(meta?.trailerStreams) ? meta.trailerStreams : [])
    .filter(stream => YOUTUBE_ID.test(stream?.ytId ?? ''))
    .map(stream => ({ ytId: stream.ytId, title: stream.title?.trim() || name }));
  const fromLegacy = (Array.isArray(meta?.trailers) ? meta.trailers : [])
    .filter(trailer => YOUTUBE_ID.test(trailer?.source ?? '') && trailer.type !== 'Clip')
    .map(trailer => ({ ytId: trailer.source, title: name }));
  const seen = new Set();
  return [...fromStreams, ...fromLegacy]
    .filter(item => !seen.has(item.ytId) && seen.add(item.ytId))
    .map(item => youtubeTrailer({ ...item, lang: 'en', kind: 'trailer' }));
}

export async function cinemetaTrailers(fetcher, { imdbId, type }) {
  const data = await fetchJson(fetcher, `${CINEMETA}/meta/${type}/${imdbId}.json`, { strict: true });
  return cinemetaToTrailers(data?.meta);
}
