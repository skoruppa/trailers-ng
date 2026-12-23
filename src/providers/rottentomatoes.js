import { BROWSER_USER_AGENT, fetchText, httpsUrl, readPage, UNREAD } from '../http.js';
import { nominalHeight } from '../hls.js';

const KINDS = { TRAILER: 'trailer', TEASER: 'teaser' };
const MAX_VIDEOS = 6;
const LIST_START = 'id="videos"';
const NEXT_VIDEO = '},{"file":';

export function parseVideoList(html) {
  const match = html?.match(/<script\s+id="videos"[^>]*>/i);
  if (!match) return [];
  const start = match.index + match[0].length;
  const end = html.indexOf('</script>', start);
  const list = end === -1 ? `${html.slice(start, html.lastIndexOf(NEXT_VIDEO))}}]` : html.slice(start, end);
  if (!/"videoType"\s*:\s*"(?:TRAILER|TEASER)"/.test(list)) return [];
  try {
    const videos = JSON.parse(list);
    return Array.isArray(videos) ? videos : [];
  } catch {
    return [];
  }
}

function attributes(tag) {
  return Object.fromEntries(Array.from(tag.matchAll(/([\w-]+)="([^"]*)"/g), ([, name, value]) => [name, value]));
}

export function bestSmilVideo(smil) {
  const videos = Array.from(smil?.matchAll(/<video\b[^>]*>/gi) ?? [], ([tag]) => attributes(tag))
    .map(video => ({ url: httpsUrl(video.src), height: nominalHeight(video.width, video.height) ?? 0 }))
    .filter(video => video.url && new URL(video.url).hostname === 'video.fandango.com' && video.url.endsWith('.mp4'));
  videos.sort((a, b) => b.height - a.height);
  return videos[0] ?? null;
}

async function resolveFile(fetcher, file) {
  const url = httpsUrl(file);
  if (!url) return null;
  const host = new URL(url).hostname;
  if (host === 'link.theplatform.com') {
    return readPage(fetcher, `${url.split('?')[0]}?format=SMIL`, { headers: { Accept: 'application/smil+xml' } }, bestSmilVideo);
  }
  if (host === 'video.fandango.com' && url.split('?')[0].endsWith('.mp4')) return { url, height: null };
  return null;
}

function cleanTitle(title) {
  return typeof title === 'string' ? title.trim() : '';
}

export function rottenTomatoesFiles(fetcher, files) {
  return Promise.all(files.map(file => resolveFile(fetcher, file)));
}

export async function rottenTomatoesTrailers(
  fetcher,
  { rottenTomatoes },
  readFiles = files => rottenTomatoesFiles(fetcher, files)
) {
  if (!rottenTomatoes) return { trailers: [], complete: true };
  const html = await fetchText(fetcher, `https://www.rottentomatoes.com/${rottenTomatoes}/videos`, {
    headers: { 'User-Agent': BROWSER_USER_AGENT },
    strict: true,
    until: [
      [LIST_START, '</script>'],
      [LIST_START, ...Array(MAX_VIDEOS).fill('"videoType":"TRAILER"'), NEXT_VIDEO]
    ]
  });
  const videos = parseVideoList(html)
    .filter(video => KINDS[video?.videoType])
    .slice(0, MAX_VIDEOS);

  const files = await readFiles(videos.map(video => video.file));
  const trailers = videos.map((video, index) => {
    const file = files[index];
    if (!file?.url) return null;
    const duration = Number(video.durationInSeconds);
    const description = cleanTitle(video.description);
    return {
      source: 'rottentomatoes',
      url: file.url,
      title: cleanTitle(video.title) || 'Trailer',
      description: description || null,
      thumbnail: httpsUrl(video.image) ?? httpsUrl(video.thumbnail),
      durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
      height: file.height,
      lang: 'en',
      kind: KINDS[video.videoType]
    };
  });
  return { trailers: trailers.filter(Boolean), complete: !files.includes(UNREAD) };
}
