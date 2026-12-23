import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCachedLookup, createMemoryStore, createRecordCache } from '../src/cache.js';
import { decodeConfig, encodeConfig } from '../src/config.js';
import { toTrailerStreams } from '../src/format.js';
import { describePlaylist, playlistForLanguage } from '../src/hls.js';
import { dedupe, selectTrailers } from '../src/select.js';
import { APPLE_PLAYLIST } from './helpers.js';

test('config uses a readable url segment', () => {
  assert.equal(encodeConfig({ lang: 'pl', english: true }), 'pl+en');
  assert.equal(encodeConfig({ lang: 'pl', english: false }), 'pl');
  assert.equal(encodeConfig({ lang: 'en', english: false }), 'en');
  assert.deepEqual(decodeConfig('pl+en'), { lang: 'pl', english: true, youtube: true, fusion: false });
  assert.deepEqual(decodeConfig('pl+en+noyt'), { lang: 'pl', english: true, youtube: false, fusion: false });
  assert.deepEqual(decodeConfig('en+noyt'), { lang: 'en', english: true, youtube: false, fusion: false });
  assert.equal(encodeConfig({ lang: 'pl', english: false, youtube: false, fusion: false }), 'pl+noyt');
  assert.deepEqual(decodeConfig('pl%2Ben'), { lang: 'pl', english: true, youtube: true, fusion: false });
  assert.deepEqual(decodeConfig('pl'), { lang: 'pl', english: false, youtube: true, fusion: false });
  assert.deepEqual(decodeConfig(null), { lang: 'en', english: true, youtube: true, fusion: false });
  assert.equal(encodeConfig({ lang: 'pl', english: true, fusion: true }), 'pl+en+fusion');
  assert.deepEqual(decodeConfig('pl+en+fusion'), { lang: 'pl', english: true, youtube: true, fusion: true });
  assert.equal(decodeConfig('xx'), null);
  assert.equal(decodeConfig('not a config!'), null);
});

test('config supports the two portuguese languages', () => {
  assert.equal(encodeConfig({ lang: 'pt-br', english: true }), 'pt-br+en');
  assert.equal(encodeConfig({ lang: 'pt-br', english: false }), 'pt-br');
  assert.equal(encodeConfig({ lang: 'pt', english: true }), 'pt+en');
  assert.deepEqual(decodeConfig('pt-br'), { lang: 'pt-br', english: false, youtube: true, fusion: false });
  assert.deepEqual(decodeConfig('pt-br+en'), { lang: 'pt-br', english: true, youtube: true, fusion: false });
  assert.deepEqual(decodeConfig('pt+en'), { lang: 'pt', english: true, youtube: true, fusion: false });
  assert.deepEqual(decodeConfig('pt'), { lang: 'pt', english: false, youtube: true, fusion: false });
  assert.equal(decodeConfig('pt-xx'), null);
});

test('old base64 config urls still work', () => {
  assert.deepEqual(decodeConfig('eyJsIjoicGwiLCJlIjoxfQ'), { lang: 'pl', english: true, youtube: true, fusion: false });
  assert.deepEqual(decodeConfig('eyJsIjoicGwiLCJlIjoxLCJvIjoxfQ'), { lang: 'pl', english: true, youtube: true, fusion: false });
});

test('playlist description lists audio languages and nominal height', () => {
  assert.deepEqual(describePlaylist(APPLE_PLAYLIST), { audio: ['en', 'pl'], height: 1080, protected: false });
});

test('playlist rewrite keeps only the chosen audio language', () => {
  const base = 'https://play-edge.itunes.apple.com/hls/master.m3u8';
  const playlist = playlistForLanguage(APPLE_PLAYLIST, base, 'pl');
  assert.match(playlist, /LANGUAGE="pl".*DEFAULT=YES/);
  assert.doesNotMatch(playlist, /LANGUAGE="en-US"/);
  assert.doesNotMatch(playlist, /describes-video/);
  assert.doesNotMatch(playlist, /SUBTITLES/);
  assert.match(playlist, /https:\/\/play-edge\.itunes\.apple\.com\/hls\/audio\/pl\.m3u8/);
  assert.match(playlist, /^https:\/\/play-edge\.itunes\.apple\.com\/hls\/video\/1080\.m3u8$/m);
  assert.equal(playlistForLanguage(APPLE_PLAYLIST, base, 'de'), null);
});

const trailer = overrides => ({
  source: 'plex',
  url: `https://example.test/${Math.random()}`,
  title: 'Trailer',
  durationSec: null,
  height: 1080,
  lang: 'en',
  kind: 'trailer',
  order: 0,
  ...overrides
});

test('dedupe merges the same trailer from different sources and keeps the better copy', () => {
  const plex = trailer({ source: 'plex', durationSec: 184, height: 1080, thumbnail: 'https://t/plex.jpg' });
  const rt = trailer({ source: 'rottentomatoes', durationSec: 183, height: 720, description: 'From RT' });
  const result = dedupe([rt, plex]);
  assert.equal(result.length, 1);
  assert.equal(result[0].url, plex.url);
  assert.equal(result[0].description, 'From RT');
});

test('dedupe keeps trailers in different languages apart', () => {
  const english = trailer({ durationSec: 120, lang: 'en' });
  const polish = trailer({ durationSec: 120, lang: 'pl', source: 'filmweb' });
  assert.equal(dedupe([english, polish]).length, 2);
});

test('selection filters by language and orders by language, kind, source and position', () => {
  const result = selectTrailers(
    [
      trailer({ title: 'EN teaser', kind: 'teaser', order: 0 }),
      trailer({ title: 'EN trailer 2', order: 2, durationSec: 150 }),
      trailer({ title: 'EN trailer 1', order: 1, durationSec: 120 }),
      trailer({ title: 'PL', lang: 'pl', source: 'filmweb' }),
      trailer({ title: 'DE', lang: 'de', source: 'apple' })
    ],
    ['pl', 'en']
  );
  assert.deepEqual(
    result.map(item => item.title),
    ['PL', 'EN trailer 1', 'EN trailer 2', 'EN teaser']
  );
});

test('trailer streams carry title, language, source and thumbnail', () => {
  const [stream] = toTrailerStreams([
    trailer({ title: 'Trailer 2', url: 'https://cdn.test/a.mp4', thumbnail: 'https://cdn.test/a.jpg', description: 'Desc' })
  ]);
  assert.deepEqual(stream, {
    url: 'https://cdn.test/a.mp4',
    title: 'Trailer · EN',
    description: 'Trailer 2\nPlex\nDesc',
    thumbnail: 'https://cdn.test/a.jpg'
  });
  const [filmweb] = toTrailerStreams([trailer({ title: 'Zwiastun', lang: 'pl', source: 'filmweb', url: 'https://f/a.mp4' })]);
  assert.equal('name' in filmweb, false);
  assert.equal(filmweb.title, 'Zwiastun · PL');
  assert.equal(filmweb.description, 'Filmweb');
  assert.equal('thumbnail' in filmweb, false);
});

test('cached lookup serves stale values while refreshing in the background', async () => {
  let now = 0;
  let calls = 0;
  const cached = createCachedLookup(createMemoryStore(), { now: () => now });
  const policy = { fresh: 10, keep: 1000 };
  const load = async () => ++calls;
  assert.equal(await cached('k', policy, load), 1);
  assert.equal(await cached('k', policy, load), 1);

  now = 20_000;
  const background = [];
  assert.equal(await cached('k', policy, load, { waitUntil: promise => background.push(promise) }), 1);
  await Promise.all(background);
  assert.equal(await cached('k', policy, load), 2);
});

test('limiter spaces the starts of tasks and rejects the ones that would wait too long', async () => {
  const { createLimiter } = await import('../src/limiter.js');
  const schedule = createLimiter({ intervalMs: 20, maxWaitMs: 50 });
  const starts = [];
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => schedule(async () => starts.push(Date.now()))));
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'rejected']);
  assert.match(results[3].reason.message, /queue wait exceeded/);
  for (let index = 1; index < starts.length; index += 1) assert.ok(starts[index] - starts[index - 1] >= 15);
});

test('resolved ids are kept for a year when complete and refreshed monthly when partial', async () => {
  const { idsPolicy } = await import('../src/resolve.js');
  const DAY = 24 * 60 * 60;
  assert.deepEqual(idsPolicy(null), { fresh: DAY, keep: DAY });
  assert.equal(idsPolicy({ apple: {}, rottenTomatoes: 'm/x', filmweb: '1' }).fresh, 365 * DAY);
  assert.equal(idsPolicy({ apple: null, rottenTomatoes: 'm/x', filmweb: '1' }).fresh, 30 * DAY);
});

test('filmweb search accepts only a candidate with matching type, year and title', async () => {
  const { findFilmwebId } = await import('../src/providers/filmweb.js');
  const { fakeFetcher } = await import('./helpers.js');
  const fetcher = fakeFetcher([
    [
      /live\/search\?query=Bo%C5%BCe%20Cia%C5%82o/,
      {
        searchHits: [
          { id: 306715, type: 'film' },
          { id: 999, type: 'serial' },
          { id: 808863, type: 'film' }
        ]
      }
    ],
    [/film\/306715\/info/, { title: 'Boże Ciało', year: 2006, type: 'film' }],
    [/film\/808863\/info/, { title: 'Boże Ciało', originalTitle: 'Boże Ciało', year: 2019, type: 'film' }]
  ]);
  assert.equal(await findFilmwebId(fetcher, { titles: ['Boże Ciało', 'Corpus Christi'], year: 2019, type: 'movie' }), '808863');
  assert.equal(fetcher.calls.some(call => call.url.includes('/999/')), false);
  assert.equal(await findFilmwebId(fetcher, { titles: ['Boże Ciało'], year: 1990, type: 'movie' }), null);
});

test('wikidata failures are errors, not missing titles', async () => {
  const { lookupIds } = await import('../src/providers/wikidata.js');
  const { fakeFetcher } = await import('./helpers.js');
  const throttledSearch = fakeFetcher([
    [/hub\.toolforge\.org/, null],
    [/wikidata\.org\/w\/api\.php/, { error: { code: 'ratelimited' } }]
  ]);
  await assert.rejects(lookupIds(throttledSearch, 'tt0000001'), /Wikidata Hub failed/);

  const hubDown = fakeFetcher([
    [/wikidata\.org\/w\/api\.php/, { query: { search: [] } }]
  ]);
  const failingHub = async (url, options) => (String(url).includes('hub.toolforge.org') ? Promise.reject(new Error('down')) : hubDown(url, options));
  assert.equal(await lookupIds(failingHub, 'tt0000001'), null);

  const notFound = fakeFetcher([
    [/hub\.toolforge\.org/, { message: 'no id found' }],
    [/wikidata\.org\/w\/api\.php/, { error: { code: 'ratelimited' } }]
  ]);
  assert.equal(await lookupIds(notFound, 'tt0000001'), null);
});

test('plex token failures are remembered briefly and a configured token skips the anonymous one', async () => {
  const { plexTrailers } = await import('../src/providers/plex.js');
  const { fakeFetcher, PLEX_EXTRAS } = await import('./helpers.js');
  const cached = createCachedLookup(createMemoryStore());
  const failing = fakeFetcher([['https://plex.tv/api/v2/users/anonymous', null]]);
  await assert.rejects(plexTrailers(failing, cached, { imdbId: 'tt1', type: 'movie' }), /No Plex token/);
  await assert.rejects(plexTrailers(failing, cached, { imdbId: 'tt1', type: 'movie' }), /No Plex token/);
  assert.equal(failing.calls.length, 1);

  const withToken = fakeFetcher([
    [/matches/, { MediaContainer: { Metadata: [{ ratingKey: 'abc' }] } }],
    [/abc\/extras/, PLEX_EXTRAS]
  ]);
  const trailers = await plexTrailers(withToken, cached, { imdbId: 'tt1', type: 'movie' }, { plexToken: 'mine' });
  assert.equal(trailers.length, 3);
  assert.equal(withToken.calls.some(call => call.url.includes('users/anonymous')), false);
  assert.equal(withToken.calls[0].options.headers['X-Plex-Token'], 'mine');
});

test('trailers are numbered per language and kind in final order', async () => {
  const { numberTrailers } = await import('../src/format.js');
  const named = numberTrailers([
    trailer({ lang: 'pl', title: 'a' }),
    trailer({ lang: 'pl', title: 'b' }),
    trailer({ lang: 'pl', kind: 'teaser', title: 'c' }),
    trailer({ lang: 'en', title: 'd' }),
    trailer({ lang: 'fr', title: 'e' }),
    trailer({ lang: 'fr', title: 'f' })
  ]);
  assert.deepEqual(
    named.map(item => item.displayName),
    ['Zwiastun 1', 'Zwiastun 2', 'Teaser', 'Trailer', 'Bande-annonce 1', 'Bande-annonce 2']
  );
});

test('selection puts the highest quality first within a language', () => {
  const result = selectTrailers(
    [
      trailer({ title: '720', height: 720, source: 'apple' }),
      trailer({ title: 'youtube', height: null, source: 'youtube', ytId: 'aaaaaaaaaaa', url: undefined }),
      trailer({ title: '4k', height: 2160, source: 'rottentomatoes', durationSec: 90 }),
      trailer({ title: '1080 teaser', height: 1080, kind: 'teaser', durationSec: 30 }),
      trailer({ title: '1080', height: 1080, durationSec: 60 })
    ],
    ['en']
  );
  assert.deepEqual(result.map(item => item.title), ['4k', '1080', '1080 teaser', '720', 'youtube']);
});

test('filmweb video list keeps polish trailers and teasers from the film page', async () => {
  const { parseFilmwebVideoList } = await import('../src/providers/filmweb.js');
  const html = `
    <a href="/video/Hot+Shots/Nolan+lepszy-67754">x</a>
    <a href="/video/Teaser/Oppenheimer+Teaser+nr+1+francuski-62085">x</a>
    <a href="/video/Teaser/Oppenheimer+Teaser+nr+2%2C+polski-62090">x</a>
    <a href="/video/Zwiastun/Oppenheimer+Zwiastun+nr+1-63619">x</a>
    <a href="/video/Zwiastun/Oppenheimer+Zwiastun+nr+1-63619#komentarze">x</a>
    <a href="/video/Zwiastun/Oppenheimer+Zwiastun+nr+2-65242">x</a>`;
  assert.deepEqual(parseFilmwebVideoList(html), [
    { id: 62090, kind: 'teaser', name: 'Oppenheimer Teaser nr 2, polski' },
    { id: 63619, kind: 'trailer', name: 'Oppenheimer Zwiastun nr 1' },
    { id: 65242, kind: 'trailer', name: 'Oppenheimer Zwiastun nr 2' }
  ]);
});

test('filmweb video page accepts webm files', async () => {
  const { parseFilmwebVideoPage } = await import('../src/providers/filmweb.js');
  const page = parseFilmwebVideoPage(
    '<span itemprop="contentUrl" content="https://fwcdn.pl/video/trailer/Oppenheimer___Official_Trailer.vp9.1080p.webm"></span>' +
      '<span itemprop="thumbnailUrl" content="https://fwcdn.pl/webv/36/19/63619/63619.6.jpg"></span>'
  );
  assert.equal(page.url, 'https://fwcdn.pl/video/trailer/Oppenheimer___Official_Trailer.vp9.1080p.webm');
  assert.equal(page.height, 1080);
  assert.equal(page.thumbnail, 'https://fwcdn.pl/webv/36/19/63619/63619.4.jpg');
  assert.equal(parseFilmwebVideoPage('<span itemprop="contentUrl" content="https://fwcdn.pl/video/a.mov"></span>'), null);
});

test('filmweb trailers are polish only when marked, otherwise in the original language', async () => {
  const { filmwebTrailers, isPolishVersion } = await import('../src/providers/filmweb.js');
  const { fakeFetcher } = await import('./helpers.js');
  assert.equal(isPolishVersion('Zwiastun nr 3 (polski dubbing)'), true);
  assert.equal(isPolishVersion('Zwiastun nr 2 (polskie napisy)'), true);
  assert.equal(isPolishVersion('Zwiastun nr 9 (sezon 5, polski)'), true);
  assert.equal(isPolishVersion('Zwiastun nr 1'), false);

  const page = name => `<div data-video-name="${name}"></div><span itemprop="contentUrl" content="https://fwcdn.pl/video/trailer/${encodeURIComponent(name)}.vp9.1080p.webm"></span>`;
  const routes = [
    [
      'https://www.filmweb.pl/film/x-0-1/video',
      '<a href="/video/Zwiastun/X+Zwiastun+nr+1-11">a</a><a href="/video/Zwiastun/X+Zwiastun+nr+2+polski-12">b</a>'
    ],
    ['https://www.filmweb.pl/video/trailer/x-11', page('Zwiastun nr 1')],
    ['https://www.filmweb.pl/video/trailer/x-12', page('Zwiastun nr 2 (polski)')]
  ];
  const { trailers: english } = await filmwebTrailers(fakeFetcher(routes), { filmweb: '1', originalLanguage: 'en' });
  assert.deepEqual(english.map(t => [t.title, t.lang]), [['Zwiastun nr 2 (polski)', 'pl'], ['Zwiastun nr 1', 'en']]);
  const { trailers: polishFilm } = await filmwebTrailers(fakeFetcher(routes), { filmweb: '1', originalLanguage: 'pl' });
  assert.deepEqual(polishFilm.map(t => t.lang), ['pl', 'pl']);
  const { trailers: unknown } = await filmwebTrailers(fakeFetcher(routes), { filmweb: '1', originalLanguage: null });
  assert.deepEqual(unknown.map(t => t.lang), ['pl']);
});

test('media ids are parsed with their wikidata property', async () => {
  const { parseMediaId } = await import('../src/ids.js');
  assert.deepEqual(parseMediaId('tt0133093:1:2', 'series'), { key: 'tt0133093', property: 'P345', value: 'tt0133093', imdbId: 'tt0133093' });
  assert.deepEqual(parseMediaId('tmdb:603', 'movie'), { key: 'tmdb:603', property: 'P4947', value: '603', tmdbId: '603' });
  assert.deepEqual(parseMediaId('tmdb%3A1396', 'series'), { key: 'tmdb:1396', property: 'P4983', value: '1396', tmdbId: '1396' });
  assert.equal(parseMediaId('kitsu:1', 'series'), null);
  assert.equal(parseMediaId('mal:5114', 'series'), null);
  assert.equal(parseMediaId('%E0%A4%A', 'movie'), null);
});

test('webedia versions are classified per site', async () => {
  const { WEBEDIA_SITES, versionLanguage } = await import('../src/providers/webedia.js');
  const cases = [
    ['fr', 'Oppenheimer Bande-annonce VF', 'fr'],
    ['fr', 'Oppenheimer Bande-annonce VOST', 'fr'],
    ['fr', 'Oppenheimer Bande-annonce (2) VO', 'en'],
    ['de', 'Oppenheimer Trailer (2) DF', 'de'],
    ['de', 'Oppenheimer Trailer (3) OV', 'en'],
    ['es', 'Oppenheimer Tráiler (2)', 'es'],
    ['es', 'Oppenheimer Teaser VO', 'en'],
    ['pt-br', 'Oppenheimer Trailer Legendado', 'pt-br'],
    ['pt-br', 'Divertida Mente 2 Teaser Trailer Dublado', 'pt-br'],
    ['pt-br', 'Oppenheimer Teaser Original', 'en'],
    ['pt-br', 'Duna: Parte 2 Trailer Oficial', 'en'],
    ['tr', 'Ters Yüz 2 Dublajlı Fragman', 'tr'],
    ['tr', 'Oppenheimer Altyazılı Fragman', 'tr'],
    ['tr', 'Oppenheimer Fragman', 'en']
  ];
  for (const [language, name, expected] of cases) {
    assert.equal(versionLanguage(WEBEDIA_SITES[language], name, language, 'en'), expected, `${language}: ${name}`);
  }
  assert.equal(versionLanguage(WEBEDIA_SITES.fr, 'Bande-annonce VO', 'fr', null), null);
  assert.ok(WEBEDIA_SITES['pt-br']);
  assert.equal(WEBEDIA_SITES.pt, undefined);
});

test('webedia has no site for portuguese from portugal', async () => {
  const { webediaTrailers } = await import('../src/providers/webedia.js');
  const { fakeFetcher } = await import('./helpers.js');
  const fetcher = fakeFetcher([]);
  assert.deepEqual((await webediaTrailers(fetcher, { allocine: '296168', originalLanguage: 'en' }, 'pt')).trailers, []);
  assert.equal(fetcher.calls.length, 0);
});

test('webedia trailers are read from the listing and video pages', async () => {
  const { webediaTrailers } = await import('../src/providers/webedia.js');
  const { fakeFetcher } = await import('./helpers.js');
  const page = (name, file, duration = 'PT00H02M03S') =>
    `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'Movie', name: 'Oppenheimer' },
        {
          '@type': 'VideoObject',
          name,
          contentUrl: file ? `https://fr.vid.web.acsta.net/nmedia/${file}.mp4?source=www` : '',
          thumbnailUrl: 'https://fr.web.img6.acsta.net/thumb.jpg',
          duration
        }
      ]
    })}</script>`;
  const fetcher = fakeFetcher([
    [
      'https://www.allocine.fr/videos/fichefilm-296168/toutes/',
      [['1', 'Bande-annonce VO'], ['2', 'Bande-annonce VF'], ['3', 'Teaser VF'], ['4', 'Interview'], ['1', 'Bande-annonce VO']]
        .map(([id, name]) => `<a class="meta-title-link" href="/video/player_gen_cmedia=${id}&amp;cfilm=296168.html" >Oppenheimer ${name}</a>`)
        .join('')
    ],
    ['https://www.allocine.fr/video/player_gen_cmedia=1&cfilm=296168.html', page('Oppenheimer Bande-annonce VO', 'a')],
    ['https://www.allocine.fr/video/player_gen_cmedia=2&cfilm=296168.html', page('Oppenheimer Bande-annonce VF', 'b')],
    ['https://www.allocine.fr/video/player_gen_cmedia=3&cfilm=296168.html', page('Oppenheimer Teaser VF', '')],
    ['https://www.allocine.fr/video/player_gen_cmedia=4&cfilm=296168.html', page('Oppenheimer Interview', 'd')]
  ]);
  const { trailers, complete } = await webediaTrailers(fetcher, { allocine: '296168', originalLanguage: 'en' }, 'fr');
  assert.equal(complete, true);
  assert.ok(!fetcher.calls.some(({ url }) => url.includes('cmedia=4')));
  assert.deepEqual(
    trailers.map(t => [t.source, t.title, t.lang, t.kind, t.durationSec]),
    [
      ['allocine', 'Oppenheimer Bande-annonce VF', 'fr', 'trailer', 123],
      ['allocine', 'Oppenheimer Bande-annonce VO', 'en', 'trailer', 123]
    ]
  );
  assert.equal(trailers[0].thumbnail, 'https://fr.web.img6.acsta.net/thumb.jpg');
  assert.deepEqual((await webediaTrailers(fetcher, { allocine: '296168', originalLanguage: 'en' }, 'pl')).trailers, []);
});

test('direct trailers always come before youtube ones in the same language', () => {
  const result = selectTrailers(
    [
      trailer({ title: 'youtube trailer', source: 'youtube', height: null, ytId: 'aaaaaaaaaaa', url: undefined }),
      trailer({ title: 'direct teaser', source: 'sensacine', height: null, kind: 'teaser', durationSec: 40 })
    ],
    ['en']
  );
  assert.deepEqual(result.map(item => item.title), ['direct teaser', 'youtube trailer']);
});

test('mubi trailers are kept only in the requested language', async () => {
  const { mubiFilmToTrailer, trailerLanguage } = await import('../src/providers/mubi.js');
  const film = lang => ({
    trailer_url: `https://trailers.mubicdn.net/317388/optimised/720p-t-oppenheimer-2022_${lang}_1507.238_1280_720_1671412979.mp4`,
    optimised_trailers: [
      { profile: '240p', url: `https://trailers.mubicdn.net/317388/optimised/240p-t-oppenheimer-2022_${lang}_1507.238_1280_720_1671412979.mp4` },
      { profile: '720p', url: `https://trailers.mubicdn.net/317388/optimised/720p-t-oppenheimer-2022_${lang}_1507.238_1280_720_1671412979.mp4` }
    ],
    stills: { retina: 'https://assets.mubicdn.net/images/film/317388/image-w1280.jpg' }
  });
  assert.equal(trailerLanguage(film('fr_fr').trailer_url), 'fr');
  const french = mubiFilmToTrailer(film('fr_fr'), 'fr');
  assert.equal(french.height, 720);
  assert.match(french.url, /720p-.*_fr_fr_/);
  assert.equal(french.thumbnail, 'https://assets.mubicdn.net/images/film/317388/image-w1280.jpg');
  assert.equal(mubiFilmToTrailer(film('en_us'), 'pl'), null);
  assert.equal(mubiFilmToTrailer({}, 'fr'), null);
});

test('mubi knows the brazilian country only for portuguese from brazil', async () => {
  const { mubiCountry, mubiFilmToTrailer } = await import('../src/providers/mubi.js');
  assert.equal(mubiCountry('pt-br'), 'BR');
  assert.equal(mubiCountry('pt'), null);
  const brazilian = mubiFilmToTrailer(
    {
      trailer_url: 'https://trailers.mubicdn.net/317388/optimised/720p-t-oppenheimer-2022_pt_br_1507.238_1280_720_1671412979.mp4',
      optimised_trailers: []
    },
    'pt-br'
  );
  assert.equal(brazilian?.lang, 'pt-br');
});

test('a refresh that returns the same value is stored as fresh again', async () => {
  let now = 0;
  let loads = 0;
  const cached = createCachedLookup(createMemoryStore(), { now: () => now });
  const policy = { fresh: 10, keep: 1000 };
  const load = async () => {
    loads += 1;
    return 'a';
  };
  await cached('k', policy, load);
  now = 20_000;
  await cached('k', policy, load);
  await cached('k', policy, load);
  assert.equal(loads, 2);
});

test('a request refreshes one stale source of a title and saves the title once', async () => {
  let now = 0;
  const loaded = [];
  const writes = [];
  const inner = createMemoryStore();
  const store = { get: key => inner.get(key), set: (key, ...rest) => (writes.push(key), inner.set(key, ...rest)) };
  const open = createRecordCache(store, { now: () => now });
  const request = async () => {
    const background = [];
    const record = await open('title', { waitUntil: promise => background.push(promise) });
    const values = ['a', 'b'].map(name => record.cached(name, { fresh: 10, keep: 1000 }, async () => loaded.push(name) && name));
    assert.deepEqual(await Promise.all(values), ['a', 'b']);
    await record.save();
  };
  await request();
  assert.deepEqual([loaded.splice(0), writes.splice(0)], [['a', 'b'], ['title']]);
  now = 20_000;
  await request();
  await request();
  await request();
  assert.deepEqual([loaded, writes], [['a', 'b'], ['title', 'title']]);
});

test('entries stored per source are used and moved to the title gradually', async () => {
  const store = createMemoryStore();
  await store.set('a', { v: 'old', r: Date.now() + 60_000 }, 60);
  const load = async () => assert.fail('must not be loaded');
  for (const [random, moved] of [[0.9, false], [0.1, true]]) {
    const record = await createRecordCache(store, { random: () => random })('title');
    assert.equal(await record.cached('a', 60, load), 'old');
    await record.save();
    assert.equal(Boolean(await store.get('title')), moved);
  }
});

test('the d1 store reads simultaneous keys in one query and creates the table when it is missing', async () => {
  const { createD1Store } = await import('../src/cache.js');
  let table = false;
  const statements = [];
  const run = async (sql, args) => {
    statements.push(sql);
    if (sql.startsWith('CREATE')) table = true;
    else if (!table) throw new Error('D1_ERROR: no such table: entries: SQLITE_ERROR');
    return { results: args?.includes('a') ? [{ key: 'a', value: '{"v":1}' }] : [] };
  };
  const db = { prepare: sql => ({ run: () => run(sql), bind: (...args) => ({ run: () => run(sql, args), all: () => run(sql, args) }) }) };
  const store = createD1Store(db);
  assert.deepEqual(await Promise.all([store.get('a'), store.get('b')]), [{ v: 1 }, undefined]);
  assert.equal(await store.get('c'), undefined);
  await store.set('a', { v: 1 }, 60);
  assert.deepEqual(statements.map(sql => sql.split(' ')[0]), ['SELECT', 'CREATE', 'SELECT', 'SELECT', 'INSERT']);
  assert.match(statements[1], /WITHOUT ROWID/);
});

test('only the needed labels and claims are read from a wikidata entity', async () => {
  const { pickEntity } = await import('../src/providers/wikidata.js');
  const snak = value => ({ snaktype: 'value', datavalue: { value } });
  const claim = (value, extra) => [{ mainsnak: snak(value), type: 'statement', ...extra, rank: 'normal' }];
  const entity = {
    labels: { en: { language: 'en', value: 'A "quoted" },"descriptions": title' } },
    descriptions: {},
    aliases: {},
    claims: {
      P31: claim('film', { qualifiers: { P345: [snak('tt9999999')], P5032: [snak('1')] } }),
      P345: claim('tt0000001', { references: [{ snaks: { P345: [snak('tt8888888')] } }] }),
      P5032: claim('77')
    },
    sitelinks: {}
  };
  const { P345, P5032 } = entity.claims;
  assert.deepEqual(pickEntity(JSON.stringify({ entities: { Q1: entity } })), { labels: entity.labels, claims: { P345, P5032 } });
  assert.equal(pickEntity('{"entities":{}}'), null);
});

test('a title known by its TMDB id is found by the TMDB id claim of its wikidata entity', async () => {
  const { lookupIds } = await import('../src/providers/wikidata.js');
  const claim = value => [{ mainsnak: { snaktype: 'value', datavalue: { value } }, type: 'statement', rank: 'normal' }];
  for (const [type, property] of [['movie', 'P4947'], ['series', 'P4983']]) {
    const entity = { labels: {}, descriptions: {}, aliases: {}, claims: { P345: claim('tt0000001'), [property]: claim('155') }, sitelinks: {} };
    const fetcher = async () => Response.json({ entities: { Q1: entity } });
    const byTmdb = await lookupIds(fetcher, { key: 'tmdb:155', property, value: '155', tmdbId: '155' }, type, 'Q1');
    assert.equal(byTmdb?.imdbId, 'tt0000001');
    assert.equal((await lookupIds(fetcher, 'tt0000001', type, 'Q1')).tmdbId, '155');
  }
});

test('long lists of pages are read in parts of three in the original order', async () => {
  const { createSources } = await import('../src/sources.js');
  const parts = [];
  const page = index => `<a href="/video/Zwiastun/nr+${index}+polski-${index}"></a>`;
  const fetcher = async url =>
    new Response(
      /\/video\/trailer\/x-/.test(url)
        ? `<i itemprop="contentUrl" content="https://fwcdn.pl/${url.split('-').pop()}.mp4"></i><i data-video-name="polski"></i>`
        : [1, 2, 3, 4, 5].map(page).join('')
    );
  const whole = createSources({ fetcher });
  const split = createSources({ fetcher, runPart: (name, items) => (parts.push(items), whole[name](items)) });
  const film = { filmweb: '1', originalLanguage: 'en' };
  assert.deepEqual(await split.filmweb(film), await whole.filmweb(film));
  assert.deepEqual(parts.map(items => items.length), [3, 2]);

  const broken = createSources({
    fetcher,
    runPart: async (name, items) => {
      if (items.includes(1)) throw new Error('Worker exceeded CPU time limit.');
      return whole[name](items);
    }
  });
  const { trailers, complete } = await broken.filmweb(film);
  assert.equal(trailers.length, 2);
  assert.equal(complete, false);
});

test('pages that could not be read are told apart from pages without a trailer', async () => {
  const { createSources } = await import('../src/sources.js');
  const filmwebPage = '<i itemprop="contentUrl" content="https://fwcdn.pl/a.mp4"></i><i data-video-name="polski"></i>';
  const webediaPage = `<script type="application/ld+json">${JSON.stringify({ '@type': 'VideoObject', name: 'Trailer VF', contentUrl: 'https://fr.vid.web.acsta.net/a.mp4' })}</script>`;
  const smil = '<video src="https://video.fandango.com/a.mp4" width="1920" height="1080"/>';
  const rtVideos = [1, 2].map(index => ({ videoType: 'TRAILER', title: `T${index}`, file: `https://link.theplatform.com/s/${index}` }));
  const cases = [
    ['filmweb', [{ filmweb: '1', originalLanguage: 'en' }], [1, 2].map(id => `<a href="/video/Zwiastun/nr+${id}+polski-${id}"></a>`).join(''), /trailer\/x-(\d)/, filmwebPage],
    ['webedia', [{ allocine: '9', originalLanguage: 'en' }, 'fr'], [1, 2].map(id => `<a href="/video/player_gen_cmedia=${id}&amp;cfilm=9.html">Trailer VF</a>`).join(''), /cmedia=(\d)/, webediaPage],
    ['rottenTomatoes', [{ rottenTomatoes: 'm/x' }], `<script id="videos" type="application/json">${JSON.stringify(rtVideos)}</script>`, /\/s\/(\d)/, smil]
  ];
  for (const [source, args, list, pageUrl, page] of cases) {
    const read = second => {
      const fetcher = async url => {
        const id = pageUrl.exec(url)?.[1];
        if (!id) return new Response(list);
        return id === '1' ? new Response(page) : second();
      };
      return createSources({ fetcher })[source](...args);
    };
    const shape = ({ trailers, complete }) => [trailers.length, complete];
    assert.deepEqual(shape(await read(() => new Response(page))), [2, true], source);
    assert.deepEqual(shape(await read(() => new Response('', { status: 404 }))), [1, true], source);
    assert.deepEqual(shape(await read(() => new Response('', { status: 503 }))), [1, false], source);
    assert.deepEqual(shape(await read(() => Promise.reject(new Error('timed out')))), [1, false], source);
  }
});

test('rotten tomatoes trailers are the same from a list that was not read to the end', async () => {
  const { rottenTomatoesTrailers } = await import('../src/providers/rottentomatoes.js');
  const videos = Array.from({ length: 40 }, (_, index) => ({
    file: `https://video.fandango.com/${index}.mp4`,
    title: `Video ${index}`,
    videoType: ['CLIP', 'TEASER', 'TRAILER'][index % 3],
    thumbnail: `https://images.test/${index}.jpg`
  }));
  const chunks = `<script id="videos" type="application/json">${JSON.stringify(videos)}</script>`.match(/[^]{1,200}/g);
  const total = chunks.length;
  const body = new ReadableStream(
    { pull: stream => (chunks.length ? stream.enqueue(new TextEncoder().encode(chunks.shift())) : stream.close()) },
    { highWaterMark: 0 }
  );
  const { trailers } = await rottenTomatoesTrailers(async () => new Response(body), { rottenTomatoes: 'tv/long' });
  assert.deepEqual(trailers.map(trailer => trailer.title), [1, 2, 4, 5, 7, 8].map(index => `Video ${index}`));
  assert.ok(chunks.length > total / 3);
});

test('a page is read only up to the last marker, or whole when a marker is missing', async () => {
  const { fetchText } = await import('../src/http.js');
  const parts = ['<head>zażółć</he', 'ad><script>', 'x</script>', 'rest', 'end'];
  const page = () => {
    const chunks = parts.map(part => new TextEncoder().encode(part));
    return new Response(
      new ReadableStream({ pull: stream => (chunks.length ? stream.enqueue(chunks.shift()) : stream.close()) }, { highWaterMark: 0 })
    );
  };
  assert.equal(await fetchText(async () => page(), 'https://a.test', { until: [['</head>', '</script>']] }), parts.slice(0, 3).join(''));
  assert.equal(await fetchText(async () => page(), 'https://a.test', { until: [['</head>', 'none'], ['</head>']] }), parts.slice(0, 2).join(''));
  assert.equal(await fetchText(async () => page(), 'https://a.test', { until: [['</script>', '</head>']] }), parts.join(''));
});

test('release stage uses tmdb series status and movie age', async () => {
  const { releaseStage, sourcePolicy, tmdbReleasePolicy } = await import('../src/resolve.js');
  const now = Date.parse('2026-12-14');
  const DAY = 24 * 60 * 60;
  assert.equal(releaseStage({ type: 'movie', released: '2026-10-01' }, now), 'new');
  assert.equal(releaseStage({ type: 'movie', released: '2025-06-01' }, now), 'released');
  assert.equal(releaseStage({ type: 'movie', released: '1999-03-31' }, now), 'old');
  assert.equal(releaseStage({ type: 'movie', released: null }, now), 'new');
  assert.equal(releaseStage({ type: 'movie', released: null, tmdb: { released: '2001-01-01' } }, now), 'old');
  assert.equal(releaseStage({ type: 'series', released: '2016-07-15' }, now), 'released');
  const series = { released: '2016-07-15', lastAir: '2022-07-01', upcoming: false, ended: false };
  assert.equal(releaseStage({ type: 'series', released: '2016-07-15', tmdb: series }, now), 'released');
  assert.equal(releaseStage({ type: 'series', tmdb: { ...series, upcoming: true } }, now), 'new');
  assert.equal(releaseStage({ type: 'series', tmdb: { ...series, lastAir: '2026-11-01' } }, now), 'new');
  assert.equal(releaseStage({ type: 'series', tmdb: { ...series, ended: true } }, now), 'old');
  assert.deepEqual(sourcePolicy('old')(['x']), { fresh: 90 * DAY, keep: 365 * DAY });
  assert.deepEqual(sourcePolicy('old')([]), { fresh: 30 * DAY, keep: 365 * DAY });
  assert.deepEqual(sourcePolicy('new')([]), { fresh: 12 * 60 * 60, keep: 30 * DAY });
  assert.equal(tmdbReleasePolicy({ released: '1999-03-31' }, now).fresh, 180 * DAY);
  assert.equal(tmdbReleasePolicy({ ...series, ended: true }, now).fresh, 180 * DAY);
  assert.equal(tmdbReleasePolicy(series, now).fresh, 7 * DAY);
});

test('tmdb videos map to the regional language when it is known', async () => {
  const { tmdbVideosToTrailers, videoLanguages } = await import('../src/providers/youtube.js');
  const trailers = tmdbVideosToTrailers([
    { site: 'YouTube', key: 'aaaaaaaaaaa', type: 'Trailer', iso_639_1: 'pt', iso_3166_1: 'BR', name: 'Português BR' },
    { site: 'YouTube', key: 'bbbbbbbbbbb', type: 'Trailer', iso_639_1: 'pt', iso_3166_1: 'PT', name: 'Português PT' },
    { site: 'YouTube', key: 'ccccccccccc', type: 'Trailer', iso_639_1: 'en', iso_3166_1: 'US', name: 'English' }
  ]);
  assert.deepEqual(trailers.map(trailer => trailer.lang), ['pt-br', 'pt', 'en']);
  assert.deepEqual(videoLanguages('pt-br'), ['pt', 'pt-BR']);
  assert.deepEqual(videoLanguages('pt'), ['pt', 'pt-PT']);
  assert.deepEqual(videoLanguages('pl'), ['pl']);
  assert.deepEqual(videoLanguages('en'), ['en']);
});

test('tmdb details map to release info', async () => {
  const { tmdbDetailsToRelease } = await import('../src/providers/youtube.js');
  assert.deepEqual(tmdbDetailsToRelease({ release_date: '1999-03-31' }, 'movie'), { released: '1999-03-31' });
  assert.deepEqual(tmdbDetailsToRelease({ release_date: '' }, 'movie'), { released: null });
  assert.deepEqual(
    tmdbDetailsToRelease(
      { first_air_date: '2016-07-15', last_air_date: '2025-12-31', next_episode_to_air: null, status: 'Ended' },
      'series'
    ),
    { released: '2016-07-15', lastAir: '2025-12-31', upcoming: false, ended: true }
  );
});

test('playlist rewrite keeps only sdr variants', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en-US",NAME="English",URI="audio/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=9000000,VIDEO-RANGE=PQ,CODECS="dvh1.05.06,mp4a.40.2",AUDIO="a",RESOLUTION=3840x2160',
    'video/dv.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=8000000,VIDEO-RANGE=PQ,CODECS="hvc1.2.20000000.H150.B0,mp4a.40.2",AUDIO="a",RESOLUTION=3840x2160',
    'video/hdr10.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,VIDEO-RANGE=SDR,CODECS="avc1.640028,mp4a.40.2",AUDIO="a",RESOLUTION=1920x1080',
    'video/sdr.m3u8'
  ].join('\n');
  const rewritten = playlistForLanguage(playlist, 'https://example.com/master.m3u8', 'en');
  assert.doesNotMatch(rewritten, /dvh1|dv\.m3u8|hdr10\.m3u8/);
  assert.match(rewritten, /sdr\.m3u8/);
});

test('expired rows are removed from d1 part by part, starting over at the end', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createD1Store } = await import('../src/cache.js');
  const sqlite = new DatabaseSync(':memory:');
  const prepare = (sql, params = []) => ({
    bind: (...values) => prepare(sql, values),
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => sqlite.prepare(sql).run(...params)
  });
  const store = createD1Store({ prepare });
  for (const [key, ttl] of [['a', -1], ['b', 60], ['c', -1], ['d', -1], ['t', 60], ['z', -1]]) await store.set(key, key, ttl);
  const keys = () => sqlite.prepare("SELECT key FROM entries WHERE key <> 'sweep:v1' ORDER BY key").all().map(row => row.key).join('');
  await store.removeExpired(3);
  assert.equal(keys(), 'bdtz');
  await store.removeExpired(2);
  assert.equal(keys(), 'btz');
  await store.removeExpired(3);
  assert.equal(keys(), 'bt');
  await store.set('a', 'a', -1);
  await store.removeExpired(3);
  await store.removeExpired(3);
  assert.equal(keys(), 'bt');
});
