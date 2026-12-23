import { SourceUnavailableError } from './http.js';

export function createLimiter({ intervalMs = 250, maxWaitMs = 4000, now = () => Date.now() } = {}) {
  let nextStart = 0;

  return async function schedule(task) {
    const start = Math.max(now(), nextStart);
    const delay = start - now();
    if (delay > maxWaitMs) throw new SourceUnavailableError('Rate limit queue wait exceeded');
    nextStart = start + intervalMs;
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    return task();
  };
}

export function limitFetcher(fetcher, schedule) {
  return (url, options) => schedule(() => fetcher(url, options));
}
