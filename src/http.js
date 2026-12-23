export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const DEFAULT_TIMEOUT_MS = 6000;

export class SourceUnavailableError extends Error {}

export const UNREAD = 'unread';

const MAX_RETRY_WAIT_MS = 3000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function retryDelay(response) {
  const seconds = Number(response.headers.get('Retry-After'));
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : MAX_RETRY_WAIT_MS;
}

function followMarkers(markers) {
  let found = 0;
  let unread = '';
  return part => {
    unread += part;
    for (let index; found < markers.length && (index = unread.indexOf(markers[found])) !== -1; found += 1) {
      unread = unread.slice(index + markers[found].length);
    }
    if (found === markers.length) return true;
    unread = unread.slice(-markers[found].length);
    return false;
  };
}

async function readUntil(body, sequences) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const endings = sequences.map(followMarkers);
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts.join('') + decoder.decode();
    const part = decoder.decode(value, { stream: true });
    parts.push(part);
    if (endings.some(reached => reached(part))) {
      await reader.cancel().catch(() => {});
      return parts.join('');
    }
  }
}

export async function fetchText(
  fetcher,
  url,
  { timeout = DEFAULT_TIMEOUT_MS, strict = false, bodyStatuses = [], until, ...options } = {}
) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response;
    try {
      response = await fetcher(url, {
        ...options,
        get signal() {
          return AbortSignal.timeout(timeout);
        }
      });
    } catch (error) {
      if (strict) throw new SourceUnavailableError(`${url}: ${error?.message ?? error}`);
      return null;
    }
    if (response.ok || bodyStatuses.includes(response.status)) {
      try {
        return until && response.body ? await readUntil(response.body, until) : await response.text();
      } catch (error) {
        if (strict) throw new SourceUnavailableError(`${url}: ${error?.message ?? error}`);
        return null;
      }
    }
    await response.body?.cancel().catch(() => {});
    if (response.status === 429 && attempt === 0 && retryDelay(response) <= MAX_RETRY_WAIT_MS) {
      await wait(retryDelay(response));
      continue;
    }
    if (!strict || response.status === 404 || response.status === 410) return null;
    throw new SourceUnavailableError(`${url}: HTTP ${response.status}`);
  }
  if (strict) throw new SourceUnavailableError(`${url}: HTTP 429`);
  return null;
}

export async function readPage(fetcher, url, options, parse) {
  try {
    return parse(await fetchText(fetcher, url, { ...options, strict: true }));
  } catch (error) {
    if (error instanceof SourceUnavailableError) return UNREAD;
    throw error;
  }
}

export async function fetchJson(fetcher, url, { headers, parse = JSON.parse, ...options } = {}) {
  const text = await fetchText(fetcher, url, { ...options, headers: { Accept: 'application/json', ...headers } });
  if (text === null) return null;
  try {
    return parse(text);
  } catch {
    if (options.strict) throw new SourceUnavailableError(`${url}: invalid JSON`);
    return null;
  }
}

export function decodeHtml(value) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', '#39': "'", '#38': '&' };
  return value.replace(/&(amp|quot|apos|lt|gt|nbsp|#39|#38);/g, (_, entity) => entities[entity]);
}

export function httpsUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
