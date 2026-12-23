import { applePreview } from './providers/apple.js';
import { filmwebTrailers, filmwebVideos, findFilmwebId } from './providers/filmweb.js';
import { mubiTrailer } from './providers/mubi.js';
import { plexTrailers } from './providers/plex.js';
import { rottenTomatoesFiles, rottenTomatoesTrailers } from './providers/rottentomatoes.js';
import { webediaTrailers, webediaVideos } from './providers/webedia.js';
import { lookupIds } from './providers/wikidata.js';
import { cinemetaTrailers, tmdbTitle } from './providers/youtube.js';

const PART_SIZE = 3;

export function createSources({ fetcher, cached, tmdbApiKey, plexToken, runPart }) {
  const inParts = name => async items => {
    if (!runPart || items.length < 2) return sources[name](items);
    const parts = [];
    for (let start = 0; start < items.length; start += PART_SIZE) parts.push(runPart(name, items.slice(start, start + PART_SIZE)));
    return (await Promise.all(parts)).flat();
  };
  const sources = {
    apple: (apple, storefront) => applePreview(fetcher, apple, storefront),
    cinemeta: title => cinemetaTrailers(fetcher, title),
    filmweb: film => filmwebTrailers(fetcher, film, inParts('filmwebVideos')),
    filmwebId: film => findFilmwebId(fetcher, film),
    filmwebVideos: ids => filmwebVideos(fetcher, ids),
    ids: (ref, type, wikidataId) => lookupIds(fetcher, ref, type, wikidataId),
    mubi: (id, language) => mubiTrailer(fetcher, id, language),
    plex: title => plexTrailers(fetcher, cached, title, { plexToken }),
    rottenTomatoes: ids => rottenTomatoesTrailers(fetcher, ids, inParts('rottenTomatoesFiles')),
    rottenTomatoesFiles: files => rottenTomatoesFiles(fetcher, files),
    tmdb: (title, languages) => tmdbTitle(fetcher, title, tmdbApiKey, languages),
    webedia: (ids, language) => webediaTrailers(fetcher, ids, language, inParts('webediaVideos')),
    webediaVideos: urls => webediaVideos(fetcher, urls)
  };
  return sources;
}
