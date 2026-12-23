import { BROWSER_USER_AGENT, decodeHtml, fetchText, httpsUrl, readPage, UNREAD } from '../http.js';
import { createLimiter, limitFetcher } from '../limiter.js';

const MAX_VIDEOS = 6;
const HEADERS = { 'User-Agent': BROWSER_USER_AGENT };
const TRAILER_NAME = /bande-annonce|teaser|trailer|tr[aá]i?l?er|fragman/i;
const TEASER_NAME = /teaser/i;
const LINK_TEXT = /[^<>]*>([^<]*)</y;

export const WEBEDIA_SITES = {
  fr: {
    source: 'allocine',
    origin: 'https://www.allocine.fr',
    list: id => `/videos/fichefilm-${id}/toutes/`,
    link: id => new RegExp(`href=["'](/video/player_gen_cmedia=(\\d+)&(?:amp;)?cfilm=${id}\\.html)["']`, 'g'),
    local: /\b(VF|VOST|VOSTFR)\b/,
    original: /\bVO\b/,
    unmarked: 'original'
  },
  de: {
    source: 'filmstarts',
    origin: 'https://www.filmstarts.de',
    list: id => `/kritiken/${id}/trailers/`,
    link: id => new RegExp(`href=["'](/kritiken/${id}/trailer/(\\d+)\\.html)["']`, 'g'),
    local: /\b(DF|OmU|Deutsch)\b/,
    original: /\b(OV|OmeU)\b/,
    unmarked: 'original'
  },
  es: {
    source: 'sensacine',
    origin: 'https://www.sensacine.com',
    list: id => `/peliculas/pelicula-${id}/trailers/todas/`,
    link: id => new RegExp(`href=["'](/peliculas/pelicula-${id}/trailer-(\\d+)/)["']`, 'g'),
    local: /\b(VOSE|Subtitulado|Doblado|Español|Castellano)\b/i,
    original: /\bVO\b/,
    unmarked: 'local'
  },
  'pt-br': {
    source: 'adorocinema',
    origin: 'https://www.adorocinema.com',
    list: id => `/filmes/filme-${id}/trailers/`,
    link: id => new RegExp(`href=["'](/filmes/filme-${id}/trailer-(\\d+)/)["']`, 'g'),
    local: /\b(Dublado|Legendado)\b/i,
    original: /\bOriginal\b/i,
    unmarked: 'original'
  },
  tr: {
    source: 'beyazperde',
    origin: 'https://www.beyazperde.com',
    list: id => `/filmler/film-${id}/fragman/tum/`,
    link: id => new RegExp(`href=["'](/filmler/film-${id}/fragman-(\\d+)/)["']`, 'g'),
    local: /(Dublajlı|Altyazılı|Türkçe)/i,
    original: /\bOrijinal\b/i,
    unmarked: 'original'
  }
};

const schedule = createLimiter({ intervalMs: 200, maxWaitMs: 10000 });

export function versionLanguage(site, name, language, originalLanguage) {
  if (site.local.test(name)) return language;
  if (site.original.test(name)) return originalLanguage ?? null;
  return site.unmarked === 'local' ? language : (originalLanguage ?? null);
}

export function parseVideoLinks(html, site, id) {
  if (typeof html !== 'string') return [];
  const seen = new Set();
  const links = [];
  for (const match of html.matchAll(site.link(id))) {
    const [link, path, media] = match;
    if (seen.has(media)) continue;
    seen.add(media);
    LINK_TEXT.lastIndex = match.index + link.length;
    links.push({ path: decodeHtml(path), name: decodeHtml(LINK_TEXT.exec(html)?.[1] ?? '').trim() });
  }
  return links;
}

function isoSeconds(value) {
  const match = typeof value === 'string' ? /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value) : null;
  if (!match) return null;
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return seconds > 0 ? seconds : null;
}

export function parseVideoObject(html) {
  if (typeof html !== 'string') return null;
  for (const [, body] of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      continue;
    }
    for (const item of [data].flat().flatMap(node => node?.['@graph'] ?? node)) {
      if (item?.['@type'] !== 'VideoObject') continue;
      const url = httpsUrl(item.contentUrl);
      if (!url || !new URL(url).hostname.endsWith('.acsta.net') || !new URL(url).pathname.endsWith('.mp4')) return null;
      const thumbnail = Array.isArray(item.thumbnailUrl) ? item.thumbnailUrl[0] : item.thumbnailUrl;
      return {
        url,
        name: typeof item.name === 'string' ? decodeHtml(item.name).trim() : '',
        thumbnail: httpsUrl(thumbnail),
        durationSec: isoSeconds(item.duration)
      };
    }
  }
  return null;
}

export function webediaVideos(fetcher, urls) {
  fetcher = limitFetcher(fetcher, schedule);
  return Promise.all(urls.map(url => readPage(fetcher, url, { headers: HEADERS }, parseVideoObject)));
}

export async function webediaTrailers(
  fetcher,
  { allocine, originalLanguage },
  language,
  readVideos = urls => webediaVideos(fetcher, urls)
) {
  const site = WEBEDIA_SITES[language];
  if (!site || !allocine) return { trailers: [], complete: true };
  const listing = await fetchText(limitFetcher(fetcher, schedule), `${site.origin}${site.list(allocine)}`, {
    headers: HEADERS,
    strict: true
  });
  const languageOf = name => versionLanguage(site, name, language, originalLanguage);
  const preferredFirst = (a, b) => Number(languageOf(b.name) === language) - Number(languageOf(a.name) === language);
  const links = parseVideoLinks(listing, site, allocine)
    .filter(({ name }) => !name || (TRAILER_NAME.test(name) && languageOf(name)))
    .sort(preferredFirst)
    .slice(0, MAX_VIDEOS);

  const videos = await readVideos(links.map(({ path }) => `${site.origin}${path}`));
  const trailers = videos
    .filter(video => video?.name && TRAILER_NAME.test(video.name))
    .map(video => ({ ...video, lang: languageOf(video.name) }))
    .filter(video => video.lang)
    .sort(preferredFirst)
    .map(video => ({
      source: site.source,
      url: video.url,
      title: video.name,
      thumbnail: video.thumbnail,
      durationSec: video.durationSec,
      height: null,
      lang: video.lang,
      kind: TEASER_NAME.test(video.name) ? 'teaser' : 'trailer'
    }));
  return { trailers, complete: !videos.includes(UNREAD) };
}
