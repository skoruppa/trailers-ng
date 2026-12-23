import { applePreview } from './providers/apple.js';
import { filmwebTrailers, findFilmwebId } from './providers/filmweb.js';
import { mubiTrailer } from './providers/mubi.js';
import { plexTrailers } from './providers/plex.js';
import { rottenTomatoesTrailers } from './providers/rottentomatoes.js';
import { webediaTrailers } from './providers/webedia.js';
import { lookupIds } from './providers/wikidata.js';
import { cinemetaTrailers, tmdbTitle } from './providers/youtube.js';

export function createSources({ fetcher, cached, tmdbApiKey, plexToken }) {
  return {
    apple: (apple, storefront) => applePreview(fetcher, apple, storefront),
    cinemeta: title => cinemetaTrailers(fetcher, title),
    filmweb: film => filmwebTrailers(fetcher, film),
    filmwebId: film => findFilmwebId(fetcher, film),
    ids: (ref, type, wikidataId) => lookupIds(fetcher, ref, type, wikidataId),
    mubi: (id, language) => mubiTrailer(fetcher, id, language),
    plex: title => plexTrailers(fetcher, cached, title, { plexToken }),
    rottenTomatoes: ids => rottenTomatoesTrailers(fetcher, ids),
    tmdb: (title, languages) => tmdbTitle(fetcher, title, tmdbApiKey, languages),
    webedia: (ids, language) => webediaTrailers(fetcher, ids, language)
  };
}
