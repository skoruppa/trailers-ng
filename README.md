# Trailers NG

A trailer provider addon for Stremio-compatible apps. It returns direct trailer video files (MP4, WebM and HLS) as Stream Objects in `meta.trailerStreams`, with a title, language, source and thumbnail for each trailer, best quality first. YouTube trailers are added only as a fallback.

It is meant to be used as a trailer source for a metadata addon such as AIOMetadata, which merges these trailers into its own metadata. The addon itself returns no other metadata.

## Features

- Several trailers per title from several sources, with real titles, descriptions and thumbnails.
- Deduplication: the same trailer found in more than one source is listed once, in the best available quality.
- Trailers in the preferred language: direct files first, then YouTube trailers in that language. English is an optional fallback for titles with no trailer in the preferred language.
- YouTube trailers (Stream Objects with `ytId`) come from TMDB in the preferred language when the instance has a TMDB API key, after the direct files. Without a key, Cinemeta provides English YouTube trailers when no direct English trailer exists.
- A configuration page that builds the manifest URL.
- Runs on Cloudflare Workers or self-hosted with Node.js or Docker.
- Persistent shared cache: results are cached per title and source, so every user benefits from lookups made by others. Stale entries are served right away and refreshed in the background. New titles are refreshed often, old movies and ended series rarely.
- On Cloudflare Workers, repeated requests are answered from the Cloudflare cache without running the Worker.

## Sources

| Source | Languages | Notes |
| --- | --- | --- |
| Plex (Internet Video Archive) | English | Several trailers per title, thumbnails, durations |
| Rotten Tomatoes (Fandango) | English | Titles, descriptions, thumbnails, durations |
| Apple TV | Depends on the title | Uses the storefront of the chosen language: Portuguese (Portugal) uses the PT store, Portuguese (Brazil) the BR one. Some trailers carry many dubbed audio tracks; the addon serves a playlist with only the chosen language. HDR10 and Dolby Vision variants are left out |
| Filmweb | Polish | Polish trailers |
| MUBI | Depends on the country | One trailer per country version, for example French or German; kept only when the file is in the requested language. Portuguese (Brazil) gets the Brazilian trailers. Not used for Polish, Czech, Hungarian and Portuguese (Portugal), where it has none |
| AlloCiné, Filmstarts, SensaCine, AdoroCinema, Beyazperde | French, German, Spanish, Brazilian Portuguese, Turkish | The Webedia sites share one id. Dubbed and subtitled versions count as the site's language, original versions as the film's original language. Movies only |

There are two Portuguese languages: `pt` is Portuguese (Portugal) and `pt-br` is Portuguese (Brazil). `pt-br` gets the AdoroCinema trailers, the Brazilian MUBI trailers and the Brazilian Apple TV store, while `pt` gets the Portuguese Apple TV store and the Portuguese (pt-PT) YouTube trailers from TMDB.

Titles are matched by IMDb id (`tt…`) or TMDB id (`tmdb:…`); TMDB ids are mapped through Wikidata. Note that AIOMetadata only asks trailer addons by IMDb id. YouTube trailers are added after the direct files, at most four per language. Plex is queried by IMDb id directly; the ids of the other services come from Wikidata (through the Wikidata API and `Special:EntityData`, with Wikidata Hub as a fallback). Wikidata requests go through a queue: at most 4 per second, and a request that waits longer than 4 seconds is dropped for that lookup.

Resolved ids are cached for a year when all of them were found. When some are missing they are refreshed monthly, since Wikidata entries can gain ids later.

Source results are refreshed based on how likely a title is to get new trailers. New titles (released in the last 180 days, or series that aired recently or have an upcoming episode) refresh every 2 days, or every 12 hours when nothing was found. Released titles refresh every 14 days (3 days when nothing was found). Old titles (movies older than 2 years and ended series) refresh every 90 days (30 days when nothing was found). With a TMDB API key the release date and series status come from TMDB, otherwise from Wikidata.

Known limits:

- Apple TV exposes a trailer on its public pages for movies and for Apple TV+ series only, so other series get no Apple TV trailer.
- A title without the matching id in Wikidata gets nothing from that source.

## Configuration

Open `/configure` on your instance, pick the options and copy the manifest URL.

- **Preferred language**: listed first.
- **Fall back to English**: when there is no trailer in the preferred language, English trailers are shown instead, so there is always a trailer. Without it, titles with no trailer in the preferred language get none. Not shown when English is the preferred language.
- **YouTube trailers** (on by default): YouTube trailers in the preferred language, added after the direct files when there are fewer than two of them. Turn it off to get direct files only.
- **Fusion links** (off by default): also returns the trailers in `meta.links` for Fusion. Leave it off for AIOMetadata, which reads both fields and would list every trailer twice.

The configuration is part of the URL, for example `/pl+en/manifest.json` (Polish with English fallback) or `/pl+noyt/manifest.json` (Polish, no YouTube), or `/en+fusion/manifest.json` (English, with Fusion links), or `/pt-br/manifest.json` (Portuguese from Brazil). Nothing is stored on the server.

## Response formats

Every response carries `meta.trailerStreams`. With the Fusion links option, responses also get `meta.links` in the Fusion trailer format (`trailers`, `provider`). The response depends only on the URL, never on the client, so it can be cached by URL.

## Using it with AIOMetadata

In AIOMetadata, set the trailer provider to a trailer addon and paste the manifest URL of this addon. AIOMetadata forwards `trailerStreams` to the apps that use it.

The manifest marks the addon with `behaviorHints.trailerProvider: true`, so apps can recognise it as a trailer provider rather than a metadata source.

## Optional keys

Both keys are optional and are set per instance, never per user.

| Key | What it enables | How to get it |
| --- | --- | --- |
| `TMDB_API_KEY` | YouTube trailers in the preferred language, and release dates and series status, so old titles are refreshed less often and series with a new season more often | Create a free account on [themoviedb.org](https://www.themoviedb.org/), then in Settings, API request an API key. Either the v3 API key or the v4 read access token works |
| `PLEX_TOKEN` | Plex trailers on hosts where Plex rate limits anonymous tokens, such as Cloudflare Workers | A free Plex account is enough. Sign in on [app.plex.tv](https://app.plex.tv/), open any movie, choose Get Info, then View XML, and copy the value of `X-Plex-Token` from the address of the page that opens |

A Plex token gives access to your Plex account, so keep it secret: set it only as a Worker secret or an environment variable, never in a file you commit.

## Deploy on Cloudflare Workers

The free Workers plan is enough. You need a Cloudflare account and Node.js 22.13 or newer.

1. Get the code and install Wrangler:

   ```sh
   git clone https://github.com/skoruppa/trailers-ng.git
   cd trailers-ng
   npm install
   ```

2. Sign in to Cloudflare:

   ```sh
   npx wrangler login
   ```

3. Set up the persistent cache. `wrangler.toml` in this repository points to the author's D1 database, which your account cannot use, so either create your own:

   ```sh
   npx wrangler d1 create trailers-ng-cache
   ```

   and replace `database_id` in `wrangler.toml` with the id it prints, or delete the whole `[[d1_databases]]` block to run with the per data center Cache API only. D1 is free within the usual limits and makes cached results shared by all data centers and persistent; the table is created on first use.

4. Optionally add the keys as secrets (see [Optional keys](#optional-keys)):

   ```sh
   npx wrangler secret put TMDB_API_KEY
   npx wrangler secret put PLEX_TOKEN
   ```

5. Deploy:

   ```sh
   npx wrangler deploy
   ```

   Wrangler prints the address, for example `https://trailers-ng.<your-subdomain>.workers.dev`.

6. Check it: `https://<your address>/health` should return `"status":"ok"`, and `https://<your address>/configure` builds the manifest URL to paste into AIOMetadata.

To use your own domain, add it in the Cloudflare dashboard under Workers, trailers-ng, Settings, Domains and Routes.

Workers Cache is enabled in `wrangler.toml`, so Cloudflare answers repeated requests from its cache without running the Worker. How long a meta response stays fresh depends on the title: 6 hours for new titles, a week for released ones and two weeks for old movies and ended series, and it is served stale for a while longer (a day, two weeks and a month) while it refreshes. A response is ready within 5.5 seconds, below the 6 second timeout AIOMetadata uses for trailer addons; sources that take longer finish in the background and are stored for the next request, and such a response, or one that missed a source because of an error, is cached for 5 minutes only. Results of a source are stored only when all of its pages could be read. AIOMetadata also caches trailer addon results for a day per title.

The Worker is built to fit the Workers Free plan, which allows 10 ms of CPU time per invocation and 100,000 D1 row writes per day. Every source runs in its own invocation of the Worker, sources that read many pages are split further, everything known about a title is kept in one D1 row, a daily cron trigger removes expired rows, English sources are asked only when the preferred language has no trailer, and a request refreshes at most one outdated source in the background.

### Update the Worker

Run this in the `trailers-ng` folder:

```sh
git pull --autostash
npm update
npx wrangler deploy
```

`--autostash` keeps your own `database_id` in `wrangler.toml`, and `npm update` brings Wrangler up to date, since an old one may not know the settings used there. If git reports a conflict in `wrangler.toml`, keep your `database_id` and take the rest from the new version.

Secrets, the D1 data and the manifest URL stay the same, so nothing has to be changed in AIOMetadata. `https://<your address>/health` shows the version that is running. The Cloudflare cache is kept too, so a change in the responses can take a while to show up everywhere; to see it at once, [clear the cache](#clear-the-cache).

### Clear the cache

You can clear a single title, for example when a new trailer came out or a wrong one is shown, or everything, for example after an update that changes the responses.

1. Create a random token and store it as a secret. Keep a copy, because Cloudflare does not show secrets again:

   ```sh
   openssl rand -hex 32
   npx wrangler secret put PURGE_TOKEN
   ```

2. Clear one title by its IMDb or TMDB id:

   ```sh
   curl -X POST -H "Authorization: Bearer <your token>" "https://<your address>/purge?id=tt0468569"
   curl -X POST -H "Authorization: Bearer <your token>" "https://<your address>/purge?id=tmdb:155"
   ```

   This removes the responses for that title in every configuration, together with its stored source results, so the next request asks all sources again. The IMDb and TMDB ids of the same title are cleared together when both are known; `cleared` in the answer lists them.

3. Or clear the responses of one preferred language, for example after an update that changes a source of that language:

   ```sh
   curl -X POST -H "Authorization: Bearer <your token>" "https://<your address>/purge?lang=es"
   ```

4. Or clear everything:

   ```sh
   curl -X POST -H "Authorization: Bearer <your token>" "https://<your address>/purge"
   ```

   This removes all responses from the Cloudflare cache. The stored source results stay in D1, so the responses are rebuilt quickly.

Without the `PURGE_TOKEN` secret the address answers `403` to everyone. AIOMetadata keeps its own copy for a day, so a change can show up there later. Without D1, source results are stored per data center and clearing a title removes them only in the one that handles your request.

## Self-host

The addon has no runtime dependencies. Results are cached in a SQLite file, so keep it on persistent storage. The addon must be reachable over HTTPS for AIOMetadata and the players, usually behind a reverse proxy; set `PUBLIC_URL` to that public address, because it is used to build the Apple TV playlist links.

### Node.js

Requires Node.js 22.13 or newer.

```sh
git clone https://github.com/skoruppa/trailers-ng.git
cd trailers-ng
PUBLIC_URL=https://trailers.example.com TMDB_API_KEY=... npm start
```

The server listens on `127.0.0.1:7000` and keeps its cache in `data/cache.sqlite`.

### Docker

```sh
git clone https://github.com/skoruppa/trailers-ng.git
cd trailers-ng
docker build -t trailers-ng .
docker run -d --name trailers-ng --restart unless-stopped \
  -p 127.0.0.1:7000:7000 -v trailers-ng-data:/data \
  -e PUBLIC_URL=https://trailers.example.com \
  -e TMDB_API_KEY=... \
  trailers-ng
```

### Docker Compose

```yaml
services:
  trailers-ng:
    build: .
    restart: unless-stopped
    ports:
      - "127.0.0.1:7000:7000"
    volumes:
      - trailers-ng-data:/data
    environment:
      PUBLIC_URL: https://trailers.example.com
      TMDB_API_KEY: ${TMDB_API_KEY:-}
      PLEX_TOKEN: ${PLEX_TOKEN:-}

volumes:
  trailers-ng-data:
```

### Reverse proxy

Point your domain at the server and proxy HTTPS to port 7000. With Caddy:

```caddyfile
trailers.example.com {
  reverse_proxy 127.0.0.1:7000
}
```

Then open `https://trailers.example.com/configure` to build the manifest URL.

### Update a self-hosted instance

Run `git pull` in the `trailers-ng` folder, then, depending on how you run it:

- Node.js: restart the server.
- Docker: rebuild the image and replace the container:

  ```sh
  docker build -t trailers-ng .
  docker rm -f trailers-ng
  ```

  then start it with the same `docker run` command as before.
- Docker Compose: `docker compose up -d --build`

The cache file or volume and the manifest URL stay the same. `https://trailers.example.com/health` shows the version that is running.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PUBLIC_URL` | taken from the request | Public address of the addon, used for Apple TV playlist links. Set it when running behind a reverse proxy |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Listen address |
| `PORT` | `7000` | Listen port |
| `CACHE_PATH` | `data/cache.sqlite` (`/data/cache.sqlite` in Docker) | SQLite cache file |
| `TMDB_API_KEY` | none | Optional, see [Optional keys](#optional-keys) |
| `PLEX_TOKEN` | none | Optional, see [Optional keys](#optional-keys). Without it the addon requests an anonymous Plex token, which works from most home and VPS addresses |

## Response

```json
{
  "meta": {
    "id": "tt15398776",
    "type": "movie",
    "name": "Oppenheimer",
    "trailerStreams": [
      {
        "url": "https://video.internetvideoarchive.net/video.mp4?...",
        "title": "Trailer 2 · EN",
        "description": "Oppenheimer (Trailer 2)\nPlex",
        "thumbnail": "https://metadata-static.plex.tv/extras/iva/..."
      }
    ]
  }
}
```

## Development

```sh
npm test            # unit tests, no network
npm run check:live  # checks 40 popular titles against the real sources
```

`npm run check:live -- en` runs the live check with English as the preferred language.

## Attribution

YouTube fallback trailers in the preferred language come from [TMDB](https://www.themoviedb.org/) when the instance has a TMDB API key. This product uses the TMDB API but is not endorsed or certified by TMDB.

## Disclaimer

None of the sources offer an official public API for trailer files. This addon reads publicly available pages and endpoints, which may be against the terms of service of those sites, and any of them can change or block access at any time. The addon does not host or proxy video files; players load them directly from the original CDNs. You are responsible for how you run and use your instance.

## License

[MIT](LICENSE)
