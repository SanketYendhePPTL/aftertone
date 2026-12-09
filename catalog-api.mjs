import {
  artistAudius, audiusArtistTrackLimit, audiusDiscoveryGenres, audiusTrendingLimit,
  discoverAudius, fetchCatalogJson, lookupAudius, searchAudius,
} from './audius-api.mjs';

const combinedMarkets = ['in', 'us'];
const upstreamTimeout = 6500;
const metadataTTL = 10 * 60 * 1000;
const staleMetadataTTL = 60 * 60 * 1000;
const metadataCacheBytes = 8 * 1024 * 1024;
const lookupLimit = 100;
const validMarket = value => typeof value === 'string' && /^[a-z]{2}$/.test(value);
const appleId = value => /^\d{1,20}$/.test(String(value ?? ''));
const cleanQuery = value => value && value.length <= 512 ? value.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
const unavailableError = () => new Error('Catalog provider temporarily unavailable');

function retryDelay(header, now) {
  if (header && /^\d+$/.test(header)) {
    const milliseconds = Number(header) * 1000;
    if (Number.isSafeInteger(now + milliseconds)) return milliseconds;
  } else if (header) {
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  return 5000;
}

function upstreamLane({ startsPerWindow, windowMs, cacheMetadata = false }) {
  const active = new Map();
  const cache = new Map();
  const starts = [];
  let coolingDownUntil = 0;
  let cachedBytes = 0;

  function evict(key) {
    const item = cache.get(key);
    if (item && cache.delete(key)) cachedBytes -= item.bytes;
  }

  return async function read(request, deadline, key) {
    const now = Date.now();
    const saved = cache.get(key);
    if (saved) {
      if (saved.staleUntil <= now) evict(key);
      else {
        cache.delete(key);
        cache.set(key, saved);
      }
      if (saved.freshUntil > now) return saved.value;
    }
    const staleOrUnavailable = () => {
      if (saved?.staleUntil > Date.now()) return saved.value;
      throw unavailableError();
    };

    for (const [id, job] of active) if (job.until <= now) active.delete(id);
    const pending = cacheMetadata && active.get(key);
    if (pending) {
      if (pending.waiters >= 8) return staleOrUnavailable();
      pending.waiters++;
      try {
        // Wait in this request's own I/O context. Share only parsed data, never a fetch promise or stream.
        const until = Math.min(pending.until, deadline);
        while (!pending.done && Date.now() < until) {
          await new Promise(resolve => setTimeout(resolve, Math.min(75, Math.max(1, until - Date.now()))));
        }
        if (pending.done) {
          if (pending.value !== undefined) return pending.value;
          throw unavailableError();
        }
        return staleOrUnavailable();
      } finally {
        pending.waiters--;
      }
    }

    while (starts.length && starts[0] <= now - windowMs) starts.shift();
    if (deadline <= now || coolingDownUntil > now || active.size >= 4 || starts.length >= startsPerWindow) {
      return staleOrUnavailable();
    }
    const job = { until: Math.min(deadline, now + upstreamTimeout), waiters: 0, done: false };
    const token = cacheMetadata ? key : Symbol();
    active.set(token, job);
    starts.push(now);
    try {
      const value = await request(AbortSignal.timeout(job.until - now));
      if (cacheMetadata) {
        const fetchedAt = Date.now();
        const bytes = 2 * (key.length + JSON.stringify(value).length);
        evict(key);
        cache.set(key, { value, bytes, freshUntil: fetchedAt + metadataTTL, staleUntil: fetchedAt + staleMetadataTTL });
        cachedBytes += bytes;
        while (cache.size > 160 || cachedBytes > metadataCacheBytes) evict(cache.keys().next().value);
        job.value = value;
      }
      return value;
    } catch (error) {
      const status = error?.status;
      if (status === 429 || (status === 503 && error.retryAfter)) {
        const failedAt = Date.now();
        coolingDownUntil = Math.max(coolingDownUntil, failedAt + retryDelay(error.retryAfter, failedAt));
      }
      // An explicit rejection or removal is authoritative. Only transient failures may reuse Apple metadata.
      if (status >= 400 && status < 500 && status !== 429 && status !== 408) {
        evict(key);
        throw error;
      }
      job.value = staleOrUnavailable();
      return job.value;
    } finally {
      job.done = true;
      if (active.get(token) === job) active.delete(token);
    }
  };
}

const readApple = upstreamLane({ startsPerWindow: 18, windowMs: 60_000, cacheMetadata: true });
const readAudius = upstreamLane({ startsPerWindow: 4, windowMs: 1000 });

function appleTrack(item, market) {
  if (item?.kind !== 'song' || !appleId(item.trackId) || !appleId(item.collectionId)) return null;
  if (!item.trackName || !item.artistName || !item.collectionName || !item.trackViewUrl) return null;
  let page;
  let artwork = '';
  try {
    page = new URL(item.trackViewUrl);
    if (!['music.apple.com', 'itunes.apple.com'].includes(page.hostname)) return null;
    if (!new RegExp(`^/${market}/album/[^/]+/${item.collectionId}$`).test(page.pathname)) return null;
    page.protocol = 'https:';
    page.hostname = 'music.apple.com';
    page.search = new URLSearchParams({ i: String(item.trackId) });
    page.hash = '';
    if (item.artworkUrl100) {
      const image = new URL(item.artworkUrl100);
      if (image.protocol === 'https:' && image.hostname.endsWith('.mzstatic.com')) {
        artwork = image.href.replace(/100x100(?:bb)?(?=\.[a-z]+(?:\?|$))/i, '320x320bb');
      }
    }
  } catch {
    return null;
  }
  const store = new URL(page);
  store.hostname = 'itunes.apple.com';
  store.searchParams.set('app', 'itunes');
  return {
    id: `apple-${market}-${item.trackId}`,
    title: item.trackName,
    artist: item.artistName,
    album: item.collectionName,
    art: artwork,
    language: '',
    duration: Math.max(0, Math.round((item.trackTimeMillis || 0) / 1000)),
    genre: item.primaryGenreName || '',
    market,
    collectionId: String(item.collectionId),
    artistId: appleId(item.artistId) ? String(item.artistId) : '',
    appleTrackId: String(item.trackId),
    provider: 'apple',
    url: page.href,
    storeUrl: store.href,
    lyrics: [],
  };
}

function appleMetadata(endpoint, market, args, deadline) {
  const url = new URL(`https://itunes.apple.com/${endpoint}`);
  url.search = new URLSearchParams({ country: market.toUpperCase(), ...args });
  return readApple(async signal => {
    const data = await fetchCatalogJson(url, signal);
    if (!Array.isArray(data?.results)) throw new Error('Invalid Apple catalog response');
    return data.results.slice(0, 200).map(item => appleTrack(item, market)).filter(Boolean);
  }, deadline, url.href);
}

function catalogResponse(data, status = 200) {
  return Response.json(data, { status, headers: { 'cache-control': 'private, no-store' } });
}

function combineTracks(outcomes, distinctBy) {
  const failures = outcomes.filter(outcome => outcome.status === 'rejected').length;
  const unique = new Map();
  for (const outcome of outcomes) {
    if (outcome.status !== 'fulfilled') continue;
    for (const track of outcome.value) {
      const key = distinctBy(track);
      if (!unique.has(key)) unique.set(key, track);
    }
  }
  return { tracks: [...unique.values()], incomplete: failures > 0, unavailable: failures > 0 && failures === outcomes.length };
}

async function collectTracks(requests, distinctBy) {
  return combineTracks(await Promise.allSettled(requests), distinctBy);
}

async function lookupAppleMarkets(byMarket, deadline) {
  const groups = [...byMarket];
  const outcomes = [];
  for (let i = 0; i < groups.length; i += 2) {
    if (Date.now() >= deadline) {
      outcomes.push({ status: 'rejected' });
      break;
    }
    const jobs = groups.slice(i, i + 2).map(([market, ids]) => appleMetadata('lookup', market, {
      id: ids.sort().join(','), entity: 'song',
    }, deadline));
    outcomes.push(...await Promise.allSettled(jobs));
  }
  return outcomes;
}

export async function catalogApi(request) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } });
  const { pathname, searchParams } = new URL(request.url);
  const market = (searchParams.get('market') ?? 'all').toLowerCase();
  const deadline = Date.now() + upstreamTimeout;
  if (pathname === '/api/catalog') {
    const query = cleanQuery(searchParams.get('q'));
    if (query.length < 2 || query.length > 120 || (market !== 'all' && !validMarket(market))) {
      return catalogResponse({ error: 'Enter a search of 2 to 120 characters and select a music market.' }, 400);
    }
    const markets = market === 'all' ? combinedMarkets : [market];
    const term = query.toLowerCase();
    const searchMarket = country => appleMetadata('search', country, {
      term, media: 'music', entity: 'song', limit: '35',
    }, deadline);
    const [{ tracks, incomplete, unavailable }, audius] = await Promise.all([
      collectTracks(markets.map(searchMarket), track => track.appleTrackId),
      collectTracks([readAudius(signal => searchAudius(query, signal), deadline)], track => track.id),
    ]);
    return catalogResponse({ tracks: [...audius.tracks, ...tracks].slice(0, 55), market, incomplete: incomplete || audius.incomplete }, unavailable && audius.unavailable ? 503 : 200);
  }
  if (pathname === '/api/catalog/discover') {
    const genre = searchParams.get('genre');
    const offsetParam = searchParams.get('offset') ?? '0';
    const offset = Number(offsetParam);
    if (!/^(?:0|[1-9]\d*)$/.test(offsetParam) || offset >= audiusTrendingLimit
      || (genre !== null && !audiusDiscoveryGenres.includes(genre))) {
      return catalogResponse({ error: 'Choose a supported Audius genre and an offset from 0 through 99.' }, 400);
    }
    try {
      const page = await readAudius(signal => discoverAudius({ genre, offset }, signal), deadline);
      return catalogResponse({ ...page, incomplete: false });
    } catch {
      return catalogResponse({ tracks: [], incomplete: true, nextOffset: null }, 503);
    }
  }
  if (pathname === '/api/catalog/tracks') {
    const byMarket = new Map();
    const idsParam = searchParams.get('ids') ?? '';
    if (idsParam.length > lookupLimit * 40) return catalogResponse({ error: 'Choose up to 100 track IDs.' }, 400);
    const keys = [...new Set(idsParam.split(','))].slice(0, lookupLimit);
    const audiusIds = keys.flatMap(id => /^audius-([A-Za-z0-9]{1,32})$/.exec(id)?.[1] || []);
    for (const key of keys) {
      const match = /^apple-([a-z]{2})-(\d{1,20})$/.exec(key);
      if (!match) continue;
      const [, region, track] = match;
      byMarket.set(region, [...(byMarket.get(region) ?? []), track]);
    }
    const audiusLookup = audiusIds.length ? [readAudius(signal => lookupAudius(audiusIds, signal), deadline)] : [];
    const [apple, audius] = await Promise.all([lookupAppleMarkets(byMarket, deadline), Promise.allSettled(audiusLookup)]);
    const { tracks, incomplete, unavailable } = combineTracks([...apple, ...audius], track => track.id);
    const requested = new Set(keys);
    return catalogResponse({ tracks: tracks.filter(track => requested.has(track.id)), incomplete }, unavailable ? 503 : 200);
  }
  if (pathname === '/api/catalog/collection') {
    const id = searchParams.get('id');
    const type = searchParams.get('type');
    const offsetParam = searchParams.get('offset') ?? '0';
    const offset = Number(offsetParam);
    if (!/^(?:0|[1-9]\d*)$/.test(offsetParam) || !Number.isSafeInteger(offset)) {
      return catalogResponse({ error: 'Choose a nonnegative collection offset.' }, 400);
    }
    if (searchParams.get('provider') === 'audius') {
      if (type !== 'artist' || !/^[A-Za-z0-9]{1,32}$/.test(id ?? '')) {
        return catalogResponse({ error: 'An Audius artist is required.' }, 400);
      }
      if (offset >= audiusArtistTrackLimit) {
        return catalogResponse({ error: `Choose an artist offset below ${audiusArtistTrackLimit}.` }, 400);
      }
      try {
        const page = await readAudius(signal => artistAudius(id, offset, signal), deadline);
        return catalogResponse({ ...page, incomplete: false });
      } catch {
        return catalogResponse({ tracks: [], incomplete: true, nextOffset: null }, 503);
      }
    }
    if (!appleId(id) || !validMarket(market) || !['album', 'artist'].includes(type)) {
      return catalogResponse({ error: 'An Apple Music collection and market are required.' }, 400);
    }
    if (offset !== 0) return catalogResponse({ tracks: [], market, incomplete: false, nextOffset: null });
    const key = type === 'album' ? 'collectionId' : 'artistId';
    const distinctBy = track => track.id;
    const lookup = appleMetadata('lookup', market, { id, entity: 'song', limit: '100' }, deadline);
    let result = await collectTracks([lookup], distinctBy);
    let tracks = result.tracks.filter(track => track[key] === id);
    const name = cleanQuery(searchParams.get('name'));
    if (type === 'artist' && tracks.length < 2 && name.length >= 2 && name.length <= 120) {
      const search = appleMetadata('search', market, {
        term: name.toLowerCase(), media: 'music', entity: 'song', attribute: 'artistTerm', limit: '100',
      }, deadline);
      result = await collectTracks([lookup, search], distinctBy);
      tracks = result.tracks.filter(track => track.artistId === id);
    }
    return catalogResponse({ tracks, market, incomplete: result.incomplete, nextOffset: null }, result.unavailable ? 503 : 200);
  }
  return catalogResponse({ error: 'Catalog endpoint not found.' }, 404);
}
