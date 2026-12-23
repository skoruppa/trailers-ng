import { WorkerEntrypoint } from 'cloudflare:workers';
import { createAddon } from './addon.js';
import { createCacheApiStore, createCachedLookup, createD1Store } from './cache.js';
import { createSources } from './sources.js';

let store;
let handle;
let sources;

function settings(env) {
  store ??= env.CACHE_DB ? createD1Store(env.CACHE_DB) : createCacheApiStore(caches.default);
  return { store, tmdbApiKey: env.TMDB_API_KEY || undefined, plexToken: env.PLEX_TOKEN || undefined };
}

export class Sources extends WorkerEntrypoint {
  load(name, args) {
    if (!sources) {
      const { store, ...keys } = settings(this.env);
      sources = createSources({ fetcher: (...request) => fetch(...request), cached: createCachedLookup(store), ...keys });
    }
    return sources[name](...args);
  }
}

function separateSources(entrypoint) {
  return new Proxy({}, { get: (_, name) => async (...args) => entrypoint.load(name, args) });
}

export default {
  fetch(request, env, ctx) {
    handle ??= createAddon(settings(env));
    return handle(request, { waitUntil: promise => ctx.waitUntil(promise), sources: separateSources(ctx.exports.Sources) });
  }
};
