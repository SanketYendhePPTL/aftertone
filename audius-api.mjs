const api = 'https://discoveryprovider.audius.co/v1';
const audiusId = /^[A-Za-z0-9]{1,32}$/;
export const audiusDiscoveryGenres = Object.freeze(['Pop', 'Hip-Hop/Rap', 'Electronic', 'R&B/Soul', 'Alternative', 'World']);
export const audiusTrendingLimit = 100;
export const audiusArtistTrackLimit = 3500;
const discoveryPageSize = 20;
const artistPageSize = 35;
const metadataByteLimit = 2 * 1024 * 1024;
const artworkHost = /(^|\.)(audius\.co|audiusindex\.org|open-audio-validator\.com|monophonic\.digital|figment\.io|altego\.net|theblueprint\.xyz|staked\.cloud|rickyrombo\.com)$/;
const releasePath = /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.~-]+\/?$/;
// College Music identifies this exact release of Blue Gypsy Dream as instrumental.
const confirmedInstrumentals = new Set(['WYPJB']);
const moodGroups = {
  Tender: ['Romantic', 'Tender', 'Sensual'],
  Reflective: ['Peaceful', 'Chill', 'Easygoing', 'Sentimental', 'Melancholy', 'Introspective'],
  Cinematic: ['Epic', 'Dark', 'Atmospheric'],
  Upbeat: ['Energetic', 'Excited', 'Upbeat', 'Happy', 'Fiery', 'Empowering'],
};

function artwork(track) {
  for (const size of ['480x480', '1000x1000', '150x150']) {
    const value = track.artwork?.[size];
    if (typeof value !== 'string') continue;
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port && artworkHost.test(url.hostname)) return url.href;
    } catch { /* Try another offered cover size. */ }
  }
  return '';
}

function trackRecord(track) {
  if (!track?.is_available || track.is_delete || track.is_unlisted || track.is_scheduled_release
    || !track.is_streamable || track.is_stream_gated || track.access?.stream !== true
    || track.stream_conditions || track.allowed_api_keys?.length || track.cover_original_song_title
    || track.cover_original_artist || track.remix_of?.tracks?.length || track.ai_attribution_user_id) return null;
  const { id, title, user, permalink } = track;
  if (typeof id !== 'string' || !audiusId.test(id) || !user?.is_verified
    || typeof title !== 'string' || !title.trim() || typeof user.name !== 'string' || !user.name.trim()
    || typeof permalink !== 'string' || !releasePath.test(permalink)) return null;
  const stream = new URL(`${api}/tracks/${id}/stream`);
  stream.searchParams.set('app_name', 'Aftertone');
  return {
    id: `audius-${id}`,
    title,
    artist: user.name,
    artistId: typeof user.id === 'string' && audiusId.test(user.id) ? user.id : '',
    album: typeof track.album_backlink?.title === 'string' ? track.album_backlink.title : `${title} - Single`,
    art: artwork(track),
    duration: Number.isFinite(track.duration) ? Math.max(0, track.duration) : 0,
    genre: typeof track.genre === 'string' ? track.genre : '',
    mood: Object.keys(moodGroups).find(group => moodGroups[group].includes(track.mood)) || '',
    provider: 'audius',
    streamUrl: stream.href,
    url: `https://audius.co${permalink}`,
    ...(confirmedInstrumentals.has(id) ? { instrumental: true } : {}),
    lyrics: [],
  };
}

export async function fetchCatalogJson(url, signal) {
  const response = await fetch(url, { signal, headers: { accept: 'application/json' } });
  if (!response.ok) {
    const error = new Error('Catalog provider request failed');
    error.status = response.status;
    error.retryAfter = response.headers.get('retry-after');
    await response.body?.cancel().catch(() => {});
    throw error;
  }
  if (Number(response.headers.get('content-length')) > metadataByteLimit) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Catalog metadata exceeds its size limit');
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Catalog metadata is missing');
  const decoder = new TextDecoder();
  const parts = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > metadataByteLimit) {
        await reader.cancel().catch(() => {});
        throw new Error('Catalog metadata exceeds its size limit');
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }
  parts.push(decoder.decode());
  return JSON.parse(parts.join(''));
}

async function fetchAudius(path, args, signal = AbortSignal.timeout(6500)) {
  const url = new URL(`${api}/${path}`);
  url.search = new URLSearchParams(args);
  url.searchParams.set('app_name', 'Aftertone');
  const { data } = await fetchCatalogJson(url, signal);
  if (!data || (typeof data !== 'object')) throw new Error('Invalid Audius catalog response');
  return data;
}

async function fetchTrackRecords(path, args, limit, signal) {
  const data = await fetchAudius(path, args, signal);
  return (Array.isArray(data) ? data.slice(0, limit) : [data]).map(trackRecord).filter(Boolean);
}

export async function discoverAudius({ offset = 0, genre } = {}, signal) {
  const limit = Math.min(discoveryPageSize, audiusTrendingLimit - offset);
  const data = await fetchAudius(genre ? 'tracks/search' : 'tracks/trending', {
    offset, limit, ...(genre ? { genre, sort_method: 'popular' } : {}),
  }, signal);
  if (!Array.isArray(data)) throw new Error('Invalid Audius discovery page');
  const rawPage = data.slice(0, limit);
  const seen = new Set();
  const tracks = rawPage.map(trackRecord).filter(track => {
    if (!track || (genre && track.genre !== genre) || seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
  // The provider offset counts all chart entries, including ones we cannot play.
  const next = offset + rawPage.length;
  const nextOffset = rawPage.length === limit && next < audiusTrendingLimit ? next : null;
  return { tracks, nextOffset };
}

export const searchAudius = (query, signal) => fetchTrackRecords('tracks/search', { query, limit: '35' }, 35, signal);
export const lookupAudius = (ids, signal) => fetchTrackRecords('tracks', ids.map(id => ['id', id]), ids.length, signal);

export async function artistAudius(id, offset, signal) {
  const limit = Math.min(artistPageSize, audiusArtistTrackLimit - offset);
  const data = await fetchAudius(`users/${id}/tracks`, { limit, offset }, signal);
  if (!Array.isArray(data)) throw new Error('Invalid Audius artist page');
  const page = data.slice(0, limit);
  const tracks = new Map();
  for (const item of page) {
    if (item?.user?.id !== id) continue;
    const track = trackRecord(item);
    if (track && !tracks.has(track.id)) tracks.set(track.id, track);
  }
  // The provider counts all returned tracks, including releases unavailable here.
  const next = offset + page.length;
  const nextOffset = page.length === limit && next < audiusArtistTrackLimit ? next : null;
  return { tracks: [...tracks.values()], nextOffset };
}
