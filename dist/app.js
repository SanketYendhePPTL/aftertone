import { moods, tracks } from './catalog.js';
import { canPlayTrack, createPlayer } from './player.js';
import { createTaste } from './taste.js';

const content = document.querySelector('#page-content');
const scroll = document.querySelector('#main-scroll') || document.documentElement;
const searchInput = document.querySelector('#search-input');
const toastElement = document.querySelector('#toast');
const accountButton = document.querySelector('#account-button');
const accountPopover = document.querySelector('#account-popover');
const sidebarPlaylists = document.querySelector('#sidebar-playlists');

const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const key = value => String(value ?? '').toLocaleLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const unique = values => [...new Set(values.filter(Boolean))];
const byText = (a, b) => a.localeCompare(b);
const uid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const urlFor = (type, value) => `#${type}/${encodeURIComponent(value)}`;
const emptyStore = () => ({ liked: [], playlists: [] });
const archiveId = 'auld-lang-syne-1910';
const discoverGenres = [
  ['', 'All genres'], ['Pop', 'Pop'], ['Hip-Hop/Rap', 'Hip-hop'], ['Electronic', 'Electronic'],
  ['R&B/Soul', 'R&B and soul'], ['Alternative', 'Alternative'], ['World', 'World'],
];
const markets = [
  ['all', 'India + United States'], ['in', 'India'], ['us', 'United States'], ['gb', 'United Kingdom'],
  ['jp', 'Japan'], ['kr', 'South Korea'], ['fr', 'France'], ['de', 'Germany'], ['br', 'Brazil'],
  ['mx', 'Mexico'], ['ng', 'Nigeria'], ['tr', 'Türkiye'], ['es', 'Spain'], ['ae', 'United Arab Emirates'],
];
const remoteTrackId = /^(?:apple-[a-z]{2}-\d{1,20}|audius-[A-Za-z0-9]{1,32})$/;
const remoteTracks = new Map();
const searchCache = new Map();
const collectionCache = new Map();
const trackLookups = new Set();
const coverLookups = new Map();
const bundledTracks = new Map(tracks.map(track => [track.id, track]));
const bundledAppleRecordings = new Map(tracks.filter(canPlayTrack).flatMap(track => {
  const id = appleRecordingId(track);
  return id ? [[id, track]] : [];
}));
const emptyCollection = { signature: '', status: 'idle', items: [], incomplete: false, nextOffset: 0 };

const icons = {
  play: '<path d="M8 5l13 7-13 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M9 5v14m6-14v14" stroke-width="3"/>',
  heart: '<path d="M20.8 8.6c0-2.1-1.7-3.8-3.8-3.8-2 0-3.6 1.3-5 3-1.4-1.7-3-3-5-3a3.8 3.8 0 00-3.8 3.8c0 4.6 8.8 10.3 8.8 10.3s8.8-5.7 8.8-10.3z"/>',
  lyric: '<path d="M5 5h14M5 10h10M5 15h14M5 20h7"/>',
  shuffle: '<path d="M3 6h2c5 0 5 12 10 12h5m-4-4 4 4-4 4M3 18h2c1.6 0 2.8-1.3 3.8-3m3-6c1-1.7 2-3 3.2-3h5m-4-4 4 4-4 4"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5v5l3 1.8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  music: '<path d="M9 18V5l11-2v13M9 18c0 1.1-1.3 2-3 2s-3-.9-3-2 1.3-2 3-2 3 .9 3 2zm11-2c0 1.1-1.3 2-3 2s-3-.9-3-2 1.3-2 3-2 3 .9 3 2z"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>',
};

function icon(name) {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

function safeLink(value, fallback = '') {
  try {
    const url = new URL(value, location.href);
    return /^(https?:|blob:)$/.test(url.protocol) && value ? url.href : fallback;
  } catch {
    return fallback;
  }
}

function storageKey() {
  return `aftertone-library:${session.user?.id || 'guest'}`;
}

function normalizeStore(saved) {
  return {
    liked: Array.isArray(saved?.liked) ? unique(saved.liked.filter(id => typeof id === 'string')) : [],
    playlists: Array.isArray(saved?.playlists) ? saved.playlists
      .filter(playlist => typeof playlist?.id === 'string' && typeof playlist.name === 'string')
      .map(({ id, name, trackIds }) => ({ id, name, trackIds: Array.isArray(trackIds)
        ? unique(trackIds.filter(trackId => typeof trackId === 'string')) : [] })) : [],
  };
}

let session = { user: null, signInUrl: '', signOutUrl: '' };
let taste = createTaste();
let library = readLibrary();
let writeChain = Promise.resolve();
let storeVersion = 0;
let imported = [];
let toastTimer;
let searchText = searchInput?.value || '';
let searchType = 'All';
let moodFilter = '';
let musicMarket = 'all';
let liveSearch = { signature: '', status: 'idle', items: [], incomplete: false };
let searchRequest;
let searchTimer;
let collectionRequest;
let liveCollection = emptyCollection;
let discovery = { genre: '', items: [], nextOffset: 0, status: 'idle' };
let discoverRequest;
let mixCatalogRequested = false;
let listeningRefresh;
let previousRoute = '#discover';
let isLyrics = false;
let playerReady = false;
let player;
let pageElement;
let renderedRoute;
let highlightedTrack;

try {
  const savedMarket = localStorage.getItem('aftertone-market');
  if (markets.some(([code]) => code === savedMarket)) musicMarket = savedMarket;
} catch { /* Default to the featured markets. */ }

function readLibrary() {
  try { return normalizeStore(JSON.parse(localStorage.getItem(storageKey()))); }
  catch { return emptyStore(); }
}

function persist() {
  storeVersion++;
  const body = JSON.stringify(library);
  try { localStorage.setItem(storageKey(), body); } catch { /* Browsing still works in memory. */ }
  if (!session.user) return;
  const identity = session.user.id;
  writeChain = writeChain.catch(() => {}).then(async () => {
    if (session.user?.id !== identity) return;
    const response = await fetch('/api/library', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body,
    });
    if (!response.ok) throw new Error('Library sync failed');
  }).catch(() => toast('Saved on this device. Library sync is unavailable.'));
}

function toast(message) {
  if (!toastElement) return;
  clearTimeout(toastTimer);
  toastElement.textContent = message;
  toastElement.hidden = false;
  toastElement.dataset.visible = 'true';
  toastTimer = setTimeout(() => {
    toastElement.hidden = true;
    toastElement.dataset.visible = 'false';
  }, 3400);
}

const allTracks = () => [...tracks, ...imported, ...remoteTracks.values()];
const findTrack = id => bundledTracks.get(id) || remoteTracks.get(id) || imported.find(track => track.id === id);
const playablePool = () => dedupeTracks([...discovery.items, ...allTracks()].filter(canPlayTrack));
const syncedTracks = () => dedupeTracks(allTracks().filter(track => canPlayTrack(track) && track.lyrics?.length));
const recentTracks = (limit) => taste.recents(limit).map(({ id }) => findTrack(id)).filter(canPlayTrack);
const isLiked = track => library.liked.includes(typeof track === 'string' ? track : track?.id);

function personalized(items, options) {
  return taste.rank(items, { ...options, likedTracks: library.liked.map(findTrack).filter(Boolean) });
}

function toggleLike(value) {
  const track = typeof value === 'string' ? findTrack(value) : value;
  if (!track) return false;
  const wasLiked = isLiked(track);
  library.liked = wasLiked ? library.liked.filter(id => id !== track.id) : [...library.liked, track.id];
  persist();
  if (route()[0] === 'library') render();
  player?.refresh?.();
  refreshPlaying(true);
  toast(wasLiked ? 'Removed from liked songs' : 'Added to liked songs');
  return !wasLiked;
}

function route(hash = location.hash || '#discover') {
  if (hash === '#page-content') hash = previousRoute;
  const [page, ...parts] = hash.slice(1).split('/');
  try { return [page || 'discover', decodeURIComponent(parts.join('/'))]; }
  catch { return [page || 'discover', '']; }
}

function navigate(target) {
  const hash = target === 'back' ? previousRoute : target.startsWith('#') ? target : `#${target}`;
  if ((location.hash || '#discover') === hash) applyRoute();
  else location.hash = hash;
}

function art(track, extra = '', eager = false) {
  const src = safeLink(track?.art);
  return `<span class="at-art ${extra}">${icon('music')}${src
    ? `<img src="${esc(src)}" alt="" decoding="async" loading="${eager ? 'eager' : 'lazy'}"${track.provider === 'audius' ? ` data-art-track="${esc(track.id)}"` : ''}>` : ''}</span>`;
}

function linkFor(type, value) {
  const label = typeof value === 'string' ? value : value[type];
  const path = typeof value === 'string' ? urlFor(type, value) : groupPath(type, value);
  return `<a href="${esc(path)}">${esc(label)}</a>`;
}

function appleRelease(track) {
  try {
    const url = new URL(track.url);
    const match = /^\/([a-z]{2})\/album\/[^/]+\/(\d{1,20})\/?$/.exec(url.pathname);
    if (url.origin !== 'https://music.apple.com' || url.username || url.password || !match) return null;
    const trackId = url.searchParams.get('i');
    return { market: match[1], collectionId: match[2], trackId: /^\d{1,20}$/.test(trackId) ? trackId : '' };
  } catch {
    return null;
  }
}

function appleRecordingId(track) {
  const id = track.appleTrackId ?? appleRelease(track)?.trackId;
  return /^\d{1,20}$/.test(id ?? '') ? String(id) : '';
}

function collectionReference(type, track) {
  if (type === 'artist' && track.provider === 'audius' && /^[A-Za-z0-9]{1,32}$/.test(track.artistId ?? '')) {
    return { provider: 'audius', id: track.artistId };
  }
  const release = appleRelease(track);
  if (!release) return {};
  const { market, collectionId, trackId } = release;
  if (type === 'album') return { provider: 'apple', market, id: collectionId };
  const match = remoteTracks.get(`apple-${market}-${trackId}`);
  const artistId = track.artistId || (match?.artist === track.artist ? match.artistId : '');
  return /^\d{1,20}$/.test(artistId ?? '')
    ? { provider: 'apple', market, id: artistId }
    : { provider: 'apple', market, trackId };
}

function groupPath(type, track) {
  const { provider, market, id, trackId } = collectionReference(type, track);
  const label = encodeURIComponent(track[type]);
  if (provider === 'audius') return `#artist/audius/${id}/${label}`;
  if (id) return `#${type}/apple/${market}/${id}/${label}`;
  if (trackId) return `#artist/apple-recording/${market}/${trackId}/${label}`;
  return urlFor(type, track[type]);
}

function collectionMetadata(value) {
  const audius = /^audius\/([A-Za-z0-9]{1,32})\/(.*)$/.exec(value);
  if (audius) return { provider: 'audius', id: audius[1], name: audius[2] };
  const recording = /^apple-recording\/([a-z]{2})\/(\d{1,20})\/(.*)$/.exec(value);
  if (recording) return { provider: 'apple', market: recording[1], trackId: recording[2], name: recording[3] };
  const remote = /^apple\/([a-z]{2})\/(\d{1,20})\/(.*)$/.exec(value);
  return remote ? { provider: 'apple', market: remote[1], id: remote[2], name: remote[3] } : { name: value };
}

function appleLink(track, long = false) {
  const href = safeLink(track?.url);
  if (!href || new URL(href).hostname !== 'music.apple.com') return '';
  return `<a class="${long ? 'at-action at-secondary' : 'at-provider-link'}" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="View ${esc(track.title)} on Apple Music">${long ? 'View release on Apple Music' : 'Apple Music'}</a>`;
}

function appleStoreBadge(track) {
  const href = safeLink(track?.storeUrl);
  if (!href || !['itunes.apple.com', 'music.apple.com'].includes(new URL(href).hostname)) return '';
  return `<a class="at-store-badge" href="${esc(href)}" target="_blank" rel="noopener noreferrer">
    <img src="https://marketing.services.apple/api/storage/images/64e3dec96f60d30007261c5f/en-us-large%401x.png" width="95" height="28" alt="Get it on the iTunes Store" loading="lazy"></a>`;
}

function audiusLink(track) {
  const href = safeLink(track?.url);
  if (track?.provider !== 'audius' || !href || new URL(href).origin !== 'https://audius.co') return '';
  return `<a class="at-provider-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="Original release of ${esc(track.title)} on Audius">Audius</a>`;
}

function duration(value) {
  if (typeof value === 'string' && /^\d+:\d\d$/.test(value)) return value;
  const seconds = Math.floor(Number(value));
  return seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '—';
}

function action(name, label, glyph, options = {}) {
  const { track, kind = '', text = '', pressed, extra = '' } = options;
  return `<button type="button" class="at-action ${kind}" data-catalog-action="${name}"${track
    ? ` data-track="${esc(track.id)}"` : ''} aria-label="${esc(label)}"${pressed === undefined
    ? '' : ` aria-pressed="${pressed}"`} ${extra}>${glyph ? icon(glyph) : ''}${text ? `<span>${esc(text)}</span>` : ''}</button>`;
}

function trackCard(track, lyrics = false) {
  const playable = canPlayTrack(track);
  return `<article class="at-card">
    <div class="at-card-art">${art(track)}${playable ? action(lyrics ? 'live-lyrics' : 'play', lyrics ? `Play ${track.title} with lyrics` : `Play ${track.title}`, lyrics ? 'lyric' : 'play', { track, kind: 'at-play' }) : ''}</div>
    ${lyrics ? `<button type="button" class="at-card-title at-lyric-title" data-catalog-action="live-lyrics" data-track="${esc(track.id)}">${esc(track.title)}</button>` : `<a class="at-card-title" href="${esc(groupPath('album', track))}">${esc(track.title)}</a>`}
    <div class="at-card-meta">${linkFor('artist', track)} ${audiusLink(track) || (!playable ? appleLink(track) : '')}</div>
  </article>`;
}

function songRow(track, index, playlist) {
  const label = esc(track.title);
  const playable = canPlayTrack(track);
  const remove = playlist ? `<button type="button" data-catalog-action="remove" data-track="${esc(track.id)}" data-playlist="${esc(playlist.id)}">Remove from playlist</button>` : '';
  return `<li class="at-track" data-track-row="${esc(track.id)}">
    <span class="at-track-number">${String(index + 1).padStart(2, '0')}</span>
    ${playable ? `<button type="button" class="at-track-cover" data-catalog-action="play" data-track="${esc(track.id)}" aria-label="Play ${label}">${art(track)}<span>${icon('play')}</span></button>` : `<div class="at-track-cover">${art(track)}</div>`}
    <div class="at-track-title">${playable ? `<button type="button" data-catalog-action="play" data-track="${esc(track.id)}">${label}</button>` : `<a href="${esc(groupPath('album', track))}">${label}</a>`}<div class="at-track-byline">${linkFor('artist', track)}${audiusLink(track) || appleStoreBadge(track) || appleLink(track)}</div></div>
    <div class="at-track-album">${linkFor('album', track)}</div>
    ${action('like', isLiked(track) ? 'Remove from liked songs' : 'Add to liked songs', 'heart', { track, pressed: isLiked(track), kind: 'at-icon at-like' })}
    <span class="at-track-duration">${duration(track.duration)}</span>
    <details class="at-track-menu">
      <summary aria-label="More for ${label}" title="More options">${icon('more')}</summary>
      <div class="at-track-menu-items">
        ${playable ? `<button type="button" data-catalog-action="queue" data-track="${esc(track.id)}">Add to queue</button>` : ''}
        <button type="button" data-catalog-action="playlist-choice" data-track="${esc(track.id)}">Add to playlist</button>
        ${track.lyrics?.length ? `<button type="button" data-catalog-action="lyrics" data-track="${esc(track.id)}">View lyrics</button>` : ''}
        ${remove}
      </div>
    </details>
  </li>`;
}

const songList = (items, playlist) => `<ol class="at-song-list">${items.map((track, i) => songRow(track, i, playlist)).join('')}</ol>`;
const trackGrid = items => `<div class="at-track-grid">${items.map(track => trackCard(track)).join('')}</div>`;
const state = (title, copy, cta = '') => `<div class="at-empty">${icon('music')}<h2>${esc(title)}</h2><p>${esc(copy)}</p>${cta}</div>`;
const header = (label, title, copy = '') => `<header class="at-page-heading">${label ? `<p class="at-kicker">${esc(label)}</p>` : ''}<h1>${esc(title)}</h1>${copy ? `<p>${esc(copy)}</p>` : ''}</header>`;
const section = (heading, body, aside = '') => `<section class="at-section"><div class="at-section-head"><h2>${esc(heading)}</h2>${aside}</div>${body}</section>`;
const searchLink = '<a class="at-text-link" href="#search">Explore all</a>';

function moodTiles() {
  return `<div class="at-mood-grid">${moods.map((mood, index) => {
    const name = typeof mood === 'string' ? mood : mood.name || mood.label || mood.id;
    return `<button type="button" class="at-mood at-mood-${index % 4}" data-catalog-action="mood" data-mood="${esc(name)}">${esc(name)}</button>`;
  }).join('')}</div>`;
}

function trackShelf(label, items, lyrics = false) {
  return `<div class="at-track-shelf" tabindex="0" role="region" aria-label="${esc(label)}">${items.map(track => trackCard(track, lyrics)).join('')}</div>`;
}

function mixes(pool, picks) {
  const hindi = pool.filter(track => /^(hindi|urdu)$/i.test(track.language));
  const rotation = discovery.items.length > 1 ? discovery.items : pool;
  return [
    { id: 'personal', title: 'Your mix', description: 'Learns from your listening', cover: picks.find(track => track.art) ?? picks[0], items: pool },
    { id: 'hindi', title: 'Hindi indie', description: 'Independent releases', cover: hindi[0], items: hindi },
    { id: 'rotation', title: 'Fresh rotation', description: 'Trending on Audius', cover: rotation.find(track => track.art && track.id !== picks[0]?.id) ?? rotation[0], items: rotation },
  ].filter(mix => mix.cover && mix.items.length > 1 && (mix.id !== 'rotation' || discovery.items.length > 1));
}

function discover() {
  const pool = playablePool();
  const picks = personalized(pool);
  const recent = recentTracks(10);
  const timed = syncedTracks();
  const quickPicks = dedupeTracks([...recent, ...picks]).slice(0, 8);
  const recommendations = picks.filter(track => track.art).slice(0, 10);
  const mixCards = mixes(pool, picks);
  const inRotation = discovery.items;
  const options = discoverGenres.map(([value, label]) => `<option value="${esc(value)}"${value === discovery.genre ? ' selected' : ''}>${esc(label)}</option>`).join('');
  const genrePicker = `<label class="at-market" for="at-discover-genre">Genre <select id="at-discover-genre">${options}</select></label>`;
  const loading = discovery.status === 'loading';
  const failed = discovery.status === 'error';
  const next = discovery.nextOffset;
  const status = failed ? catalogStatus('Couldn’t load tracks. Try again.')
    : loading ? catalogStatus('Loading playable tracks…', true)
      : !inRotation.length && discovery.status === 'ready' ? catalogStatus('No playable tracks found on this page.') : '';
  const more = next !== null && (next > 0 || failed)
    ? `<div class="at-discover-more">${action('discover-more', failed ? 'Retry loading tracks' : 'Load more tracks', '', { kind: 'at-secondary', text: failed ? 'Try again' : 'Load more', extra: `id="at-discover-more"${loading ? ' aria-disabled="true"' : ''}` })}</div>`
    : '';
  const quick = quickPicks.map(track => `<button type="button" class="at-quick-track" data-catalog-action="play" data-track="${esc(track.id)}" aria-label="Play ${esc(track.title)}" title="${esc(track.title)} · ${esc(track.artist)}">${art(track, '', true)}<span class="at-quick-meta"><strong>${esc(track.title)}</strong><small>${esc(track.artist)}</small></span>${icon('play')}</button>`).join('');
  const cards = mixCards.map(mix => `<button type="button" class="at-mix-card" data-catalog-action="play-mix" data-mix="${mix.id}" aria-label="Play ${mix.title}">${art(mix.cover)}<span class="at-mix-meta"><strong>${mix.title}</strong><small>${mix.description}</small></span>${icon('shuffle')}</button>`).join('');
  return `<div class="at-discover">
    <header class="at-discover-heading"><h1>Discover</h1>${pool.length > 1 ? action('play-mix', 'Play Smart Shuffle', 'shuffle', { kind: 'at-primary', text: 'Smart Shuffle', extra: 'data-mix="personal"' }) : ''}</header>
    ${quick ? `<div class="at-quick-grid" aria-label="Quick play">${quick}</div>` : ''}
    <div class="at-discover-shelves">
      ${cards ? section('Mixes', `<div class="at-mix-grid">${cards}</div>`) : ''}
      ${recent.length ? section('Recently played', trackShelf('Recently played', recent), '<a class="at-text-link" href="#recent">See all</a>') : ''}
      ${section('In rotation', `${inRotation.length ? trackShelf('In rotation', inRotation) : ''}${status}${more}`, genrePicker)}
      ${timed.length ? section('With synced lyrics', trackShelf('With synced lyrics', timed, true), '<a class="at-text-link" href="#synced">See all</a>') : ''}
      ${recommendations.length > 2 ? section('Picked for you', trackShelf('Picked for you', recommendations)) : ''}
      ${section('Browse by mood', moodTiles())}
      ${section('Explore more releases', trackShelf('Explore more releases', tracks.filter(item => item.provider === 'apple' && !canPlayTrack(item)).slice(0, 10)), searchLink)}
    </div>
    <p class="at-search-status">Audius streaming <a class="at-provider-link" href="https://audius.co/legal/api-terms" target="_blank" rel="noopener noreferrer">API terms</a> · <a class="at-provider-link" href="https://audius.co/legal/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy policy</a> · <a class="at-provider-link" href="https://openaudiofoundation.org/open-music-license.pdf" target="_blank" rel="noopener noreferrer">Open Music License</a></p>
  </div>`;
}

function recentView() {
  const items = recentTracks(40);
  return `${header('', 'Recently played')}${items.length ? songList(items) : state('No recent tracks yet', 'Play a few songs to start your listening history.', '<a href="#discover" class="at-text-link">Discover music</a>')}`;
}

function syncedView() {
  return `<div class="at-discover">${header('', 'With synced lyrics')}${trackShelf('With synced lyrics', syncedTracks(), true)}</div>`;
}

function matchesSearch(track) {
  const fields = [track.title, track.artist, track.album, track.language, track.mood].map(key).join(' ');
  const terms = key(searchText.trim()).split(/\s+/).filter(Boolean);
  const fitsMood = !moodFilter || key(track.mood) === key(moodFilter);
  return fitsMood && terms.every(term => fields.includes(term));
}

function cacheTracks(items) {
  const accepted = Array.isArray(items) ? items.filter(track =>
    remoteTrackId.test(track?.id) && typeof track.title === 'string' && typeof track.artist === 'string') : [];
  return accepted.map(track => {
    const bundled = bundledTracks.get(track.id) || bundledAppleRecordings.get(appleRecordingId(track));
    const entry = bundled ? { ...track, ...bundled, artist: track.artist, market: track.market, artistId: track.artistId || bundled.artistId,
      collectionId: track.collectionId || bundled.collectionId, url: track.url, storeUrl: track.storeUrl } : track;
    remoteTracks.set(track.id, entry);
    return entry;
  });
}

function remember(cache, signature, result) {
  if (cache.size >= 18) cache.delete(cache.keys().next().value);
  cache.set(signature, result);
}

async function getCatalog(suffix, params, signal) {
  const response = await fetch(`/api/catalog${suffix}?${new URLSearchParams(params)}`, { signal });
  if (!response.ok) throw new Error(`Catalog response ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload.tracks)) throw new Error('Catalog response did not include tracks');
  return { items: cacheTracks(payload.tracks), incomplete: Boolean(payload.incomplete), nextOffset: payload.nextOffset };
}

async function loadDiscover() {
  if (discoverRequest || discovery.nextOffset === null) return;
  const { genre, nextOffset: offset } = discovery;
  const controller = new AbortController();
  discoverRequest = controller;
  discovery.status = 'loading';
  if (route()[0] === 'discover') render();
  try {
    const { items, nextOffset } = await getCatalog('/discover', { offset, ...(genre ? { genre } : {}) }, controller.signal);
    if (controller.signal.aborted) return;
    const found = items.filter(canPlayTrack);
    const seen = new Set(discovery.items.map(track => track.id));
    discovery.items = [...discovery.items, ...found.filter(track => !seen.has(track.id))];
    discovery.nextOffset = Number.isInteger(nextOffset) && nextOffset > offset ? nextOffset : null;
    discovery.status = 'ready';
  } catch {
    if (!controller.signal.aborted) discovery.status = 'error';
  } finally {
    if (discoverRequest === controller) {
      discoverRequest = undefined;
      if (route()[0] === 'discover') render();
    }
  }
}

async function loadMixCatalog() {
  if (mixCatalogRequested) return;
  mixCatalogRequested = true;
  const results = await Promise.allSettled(['Pop', 'Electronic', 'R&B/Soul', 'Hip-Hop/Rap'].map(genre =>
    getCatalog('/discover', { genre, offset: 0 })
  ));
  if (results.some(result => result.status === 'fulfilled') && route()[0] === 'discover') render();
}

function stopSearch() {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  searchRequest = undefined;
  if (['queued', 'loading'].includes(liveSearch.status)) {
    liveSearch = { signature: '', status: 'idle', items: [], incomplete: false };
  }
}

function queueSearch() {
  const query = searchText.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, 120);
  const signature = `${musicMarket}\n${query}`;
  if (!query || query.length < 2) {
    stopSearch();
    liveSearch = { signature: '', status: 'idle', items: [], incomplete: false };
    return;
  }
  if (liveSearch.signature === signature && liveSearch.status !== 'error') return;
  stopSearch();
  const cached = searchCache.get(signature);
  if (cached) {
    liveSearch = cached;
    return;
  }
  const market = musicMarket;
  const controller = new AbortController();
  searchRequest = controller;
  liveSearch = { signature, status: 'queued', items: [], incomplete: false };
  searchTimer = setTimeout(async () => {
    liveSearch = { ...liveSearch, status: 'loading' };
    if (route()[0] === 'search') render();
    try {
      const data = await getCatalog('', { q: query, market }, controller.signal);
      if (controller.signal.aborted) return;
      liveSearch = { ...data, signature, status: 'ready' };
      remember(searchCache, signature, liveSearch);
    } catch {
      if (controller.signal.aborted) return;
      liveSearch = { signature, status: 'error', items: [], incomplete: false };
    }
    if (route()[0] === 'search') render();
  }, 450);
}

function dedupeTracks(items) {
  const ids = new Set();
  const seen = new Set();
  return items.filter(track => {
    const signature = [track.title, track.artist, track.album].map(key).join('\n');
    if (ids.has(track.id) || seen.has(signature)) return false;
    ids.add(track.id);
    seen.add(signature);
    return true;
  });
}

function groupCards(type, items) {
  const groups = new Map();
  for (const track of items) {
    const label = track[type];
    if (!label) continue;
    const { provider, market, id } = collectionReference(type, track);
    const signature = id ? `${provider}/${id}` : `${provider ?? 'local'}/${market ?? ''}/${key(label)}`;
    const existing = groups.get(signature);
    if (!existing || (!existing.art && track.art)) groups.set(signature, track);
  }
  const cards = [...groups.values()].sort((a, b) => byText(a[type], b[type]));
  return `<div class="at-track-grid">${cards.map(track =>
    `<article class="at-group"><a class="at-group-card" href="${esc(groupPath(type, track))}">${art(track, type === 'artist' ? 'at-portrait' : '')}<strong>${esc(track[type])}</strong></a>${appleStoreBadge(track)}</article>`
  ).join('')}</div>`;
}

function catalogStatus(message, loading) {
  return message ? `<p class="at-search-status" role="status">${loading ? '<span class="at-request-spinner" aria-hidden="true"></span>' : ''}${esc(message)}</p>` : '';
}

function search(activatedFilter) {
  const hasQuery = searchText.normalize('NFKC').trim().length >= 2;
  const local = tracks.filter(track => track.provider !== 'apple' || !hasQuery || ['all', 'in'].includes(musicMarket));
  const starter = [...local, ...imported, ...discovery.items].filter(matchesSearch);
  const online = liveSearch.items.filter(track => !moodFilter || key(track.mood) === key(moodFilter));
  const results = dedupeTracks([...online, ...starter]);
  const filters = ['All', 'Songs', 'Albums', 'Artists'];
  const searchLabel = searchText.trim() ? `Results for “${searchText.trim()}”` : moodFilter || 'All tracks';
  const badges = filters.map(name => `<button type="button" class="at-filter${activatedFilter === name ? ' at-filter-activated' : ''}" aria-pressed="${searchType === name}" data-catalog-action="filter" data-filter="${name}">${name}</button>`).join('');
  const options = markets.map(([code, label]) => `<option value="${code}"${code === musicMarket ? ' selected' : ''}>${esc(label)}</option>`).join('');
  const releaseMarket = markets.find(([code]) => code === musicMarket)?.[1];
  const status = liveSearch.status === 'loading' ? 'Searching the catalog…'
    : liveSearch.status === 'error' ? 'Online search is unavailable. Showing tracks already loaded.'
      : liveSearch.incomplete ? 'Some sources could not be reached.' : '';
  const playable = results.filter(canPlayTrack);
  const releases = results.filter(track => !canPlayTrack(track));
  return `${header('', 'Search', 'Find a song, artist, or album.')}
    <div class="at-search-controls"><div class="at-filters">${badges}${moodFilter ? action('clear-mood', `Remove ${moodFilter} filter`, 'close', { kind: 'at-filter at-mood-filter', text: moodFilter }) : ''}</div>
    ${hasQuery ? `<label class="at-market" for="at-catalog-market">Release market <select id="at-catalog-market">${options}</select></label>` : ''}</div>
    ${catalogStatus(status, liveSearch.status === 'loading')}
    ${!searchText.trim() && !moodFilter && searchType === 'All' ? section('Browse by mood', moodTiles()) : ''}
    ${!results.length ? ['queued', 'loading'].includes(liveSearch.status) ? '' : state('No matches found', 'Try a different title, artist, album, or mood.') : [
      ['All', 'Songs'].includes(searchType) && playable.length ? section(searchText.trim() ? 'Play in Aftertone' : searchLabel, songList(playable)) : '',
      ['All', 'Songs'].includes(searchType) && releases.length ? section(hasQuery ? `Release listings · ${releaseMarket}` : 'Release listings', songList(releases)) : '',
      ['All', 'Albums'].includes(searchType) && (searchText.trim() || searchType === 'Albums') ? section('Albums', groupCards('album', results)) : '',
      ['All', 'Artists'].includes(searchType) && (searchText.trim() || searchType === 'Artists') ? section('Artists', groupCards('artist', results)) : '',
    ].join('')}`;
}

function uploadButton() {
  return action('upload', 'Import audio files', 'upload', { kind: 'at-secondary', text: 'Import audio' });
}

function libraryView() {
  const liked = library.liked.map(findTrack).filter(Boolean);
  const create = action('playlist-new', 'New playlist', 'plus', { kind: 'at-secondary', text: 'New playlist' });
  const playlists = library.playlists.map(playlist => {
    const first = playlist.trackIds.map(findTrack).find(Boolean);
    const count = playlist.trackIds.length;
    return `<a class="at-group-card" href="${esc(urlFor('playlist', playlist.id))}">${art(first)}<strong>${esc(playlist.name)}</strong><span>${count} ${count === 1 ? 'track' : 'tracks'}</span></a>`;
  }).join('');
  return `${header('', 'Your library')}
    ${section('Playlists', playlists ? `<div class="at-track-grid">${playlists}</div>` : state('Make a playlist', 'Give the songs you come back to a place of their own.'), create)}
    ${section('Liked songs', liked.length ? songList(liked) : state('Nothing liked yet', 'Tap a heart next to a track to save it here.'))}
    ${section('Local audio', imported.length ? songList(imported) : state('Listen to your own files', 'Import music from this device. Include a matching .lrc file for synced lyrics.'), uploadButton())}`;
}

function collectionSignature(type, value) {
  const { provider, market, id, trackId } = collectionMetadata(value);
  if (type === 'artist' && trackId) return `${type}/apple-recording/${market}/${trackId}`;
  return id && (type === 'artist' || (type === 'album' && provider === 'apple')) ? `${type}/${provider}/${market ?? ''}/${id}` : '';
}

function queueCollection(type, value) {
  const signature = collectionSignature(type, value);
  if (signature === liveCollection.signature) return;
  collectionRequest?.abort();
  collectionRequest = undefined;
  liveCollection = collectionCache.get(signature) || { ...emptyCollection, signature };
  if (signature && liveCollection.status === 'idle') loadCollection(type, value);
}

async function loadCollection(type, value) {
  const signature = collectionSignature(type, value);
  const previous = liveCollection;
  const { provider, market, id, trackId, name } = collectionMetadata(value);
  const offset = previous.nextOffset;
  if (collectionRequest || !signature || signature !== previous.signature || offset === null) return;
  const controller = new AbortController();
  collectionRequest = controller;
  liveCollection = { ...previous, status: 'loading' };
  if (previous.status !== 'idle') render();
  try {
    let collectionId = id || previous.resolvedId;
    if (!collectionId) {
      const lookupId = `apple-${market}-${trackId}`;
      let recording = remoteTracks.get(lookupId);
      if (!recording) {
        await getCatalog('/tracks', { ids: lookupId }, controller.signal);
        recording = remoteTracks.get(lookupId);
      }
      if (controller.signal.aborted) return;
      if (recording?.artist === name && /^\d{1,20}$/.test(recording.artistId ?? '')) collectionId = recording.artistId;
      if (!collectionId) {
        // Some older release URLs no longer resolve in this storefront. Only
        // expand a search match when one exact artist identity is available.
        const search = await getCatalog('', { q: name, market }, controller.signal);
        const exactIds = new Set(search.items.filter(track => track.provider === 'apple'
          && track.market === market && key(track.artist) === key(name) && /^\d{1,20}$/.test(track.artistId ?? ''))
          .map(track => track.artistId));
        if (exactIds.size === 1) collectionId = [...exactIds][0];
      }
    }
    const data = collectionId
      ? await getCatalog('/collection', { type, provider, id: collectionId, offset,
        ...(market ? { market } : {}), ...(type === 'artist' && name ? { name } : {}) }, controller.signal)
      : { items: [], incomplete: true, nextOffset: null };
    if (controller.signal.aborted) return;
    const nextOffset = Number.isInteger(data.nextOffset) && data.nextOffset > offset ? data.nextOffset : null;
    liveCollection = { signature, status: 'ready', resolvedId: collectionId, nextOffset,
      items: dedupeTracks([...previous.items, ...data.items]), incomplete: previous.incomplete || data.incomplete };
    remember(collectionCache, signature, liveCollection);
  } catch {
    if (!controller.signal.aborted) liveCollection = { ...previous, status: 'error' };
  } finally {
    if (collectionRequest === controller) {
      collectionRequest = undefined;
      if (collectionSignature(...route(isLyrics ? previousRoute : undefined)) === signature) render();
    }
  }
}

function tracksForCollection(type, value) {
  if (type === 'playlist') {
    return (library.playlists.find(item => item.id === value)?.trackIds || []).map(findTrack).filter(Boolean);
  }
  const metadata = collectionMetadata(value);
  const signature = collectionSignature(type, value);
  if (!signature) return dedupeTracks(allTracks().filter(track => track[type] === metadata.name));
  const current = liveCollection.signature === signature ? liveCollection : collectionCache.get(signature);
  const expectedId = metadata.id || current?.resolvedId;
  const matching = allTracks().filter(track => {
    const ref = collectionReference(type, track);
    if (ref.provider !== metadata.provider || ref.market !== metadata.market) return false;
    if (expectedId) return ref.id === expectedId;
    return ref.trackId === metadata.trackId && track.artist === metadata.name;
  });
  return dedupeTracks([...(current?.items || []), ...matching]);
}

async function hydrateSavedTracks() {
  const [page, value] = route(isLyrics ? previousRoute : undefined);
  const candidates = page === 'library' ? [...library.liked, ...library.playlists.map(playlist => playlist.trackIds[0])]
    : page === 'playlist' ? library.playlists.find(playlist => playlist.id === value)?.trackIds || []
      : ['discover', 'recent'].includes(page) ? [...taste.recents(40).map(({ id }) => id), ...library.liked] : [];
  const remoteIds = unique(candidates).filter(id => remoteTrackId.test(id) && !findTrack(id) && !trackLookups.has(id));
  if (!remoteIds.length) return;
  const requests = [];
  for (let offset = 0; offset < remoteIds.length; offset += 20) {
    const batch = remoteIds.slice(offset, offset + 20);
    batch.forEach(id => trackLookups.add(id));
    requests.push(getCatalog('/tracks', { ids: batch.join(',') }).finally(() => {
      batch.forEach(id => trackLookups.delete(id));
    }));
  }
  await Promise.allSettled(requests);
  if (['library', 'playlist', 'discover', 'recent'].includes(route()[0])) render();
}

function collection(type, name) {
  const playlist = type === 'playlist' ? library.playlists.find(item => item.id === name) : null;
  if (type === 'playlist' && !playlist) return state('Playlist unavailable', 'This playlist could not be found.', '<a class="at-text-link" href="#library">Back to your library</a>');
  const items = tracksForCollection(type, name);
  const signature = !playlist && collectionSignature(type, name);
  const current = signature && liveCollection.signature === signature ? liveCollection : emptyCollection;
  const online = Boolean(signature);
  if (!playlist && !online && !items.length) return state(`${type === 'album' ? 'Album' : 'Artist'} unavailable`, 'Explore the catalog to find more music.', searchLink);
  const title = playlist?.name || collectionMetadata(name).name;
  const first = items[0];
  const loading = current.status === 'loading';
  const failed = current.status === 'error';
  const status = loading ? 'Loading tracks…' : failed ? 'Couldn’t load tracks. Try again.'
    : current.incomplete ? 'Some tracks couldn’t be loaded from the catalog.' : '';
  const playable = items.filter(canPlayTrack);
  const listings = items.filter(track => !canPlayTrack(track));
  const play = playable.length ? action('collection-play', `Play available tracks from ${title}`, 'play', { kind: 'at-primary', text: 'Play', extra: `data-collection="${esc(type)}" data-value="${esc(name)}"` }) : '';
  const settings = playlist ? action('playlist-edit', 'Edit playlist', 'more', { kind: 'at-secondary', text: 'Edit playlist', extra: `data-playlist="${esc(playlist.id)}"` }) : '';
  const more = failed || (Number.isInteger(current.nextOffset) && current.nextOffset > 0)
    ? `<div class="at-discover-more">${action('collection-more', failed ? 'Retry loading tracks' : 'Load more tracks', '', { kind: 'at-secondary', text: failed ? 'Try again' : 'Load more tracks', extra: `id="at-collection-more"${loading ? ' aria-disabled="true"' : ''}` })}</div>`
    : '';
  const count = `${items.length} ${items.length === 1 ? 'track' : 'tracks'}${playlist ? '' : ' shown'}`;
  const artist = type === 'album' && first ? linkFor('artist', first) : '';
  const summary = items.length || playlist ? `${artist ? `${artist} <span aria-hidden="true">·</span> ` : ''}${count}` : artist;
  return `<header class="at-collection">
    ${art(first, type === 'artist' ? 'at-portrait' : '')}
    <div><p class="at-kicker">${type}</p><h1 id="at-collection-heading" tabindex="-1">${esc(title)}</h1>
    ${summary ? `<p>${summary}</p>` : ''}
    <div class="at-actions">${play}${settings}${!playlist ? audiusLink(first) || appleLink(first, true) : ''}</div></div>
  </header>
  ${playlist ? section('Tracks', items.length ? songList(items, playlist) : state('Your playlist is empty', 'Use a song’s menu to add it to this playlist.', searchLink)) : ''}
  ${!playlist && playable.length ? section('Play in Aftertone', songList(playable)) : ''}
  ${!playlist && listings.length ? section('Release listings', songList(listings)) : ''}
  ${!playlist && !items.length && !status && !more ? state('No tracks found', 'Try another album or artist.', searchLink) : ''}
  ${catalogStatus(status, loading)}${more}
  ${type === 'artist' && items.length ? section('Albums', groupCards('album', items)) : ''}`;
}

function refreshPlaying(force = false) {
  const current = playerReady ? player.current() : null;
  const currentId = typeof current === 'string' ? current : current?.id || current?.track?.id;
  if (!force && highlightedTrack === currentId) return;
  highlightedTrack = currentId;
  for (const row of content.querySelectorAll('[data-track-row]')) row.classList.toggle('at-current', row.dataset.trackRow === currentId);
  for (const button of content.querySelectorAll('[data-catalog-action="like"]')) {
    const liked = isLiked(button.dataset.track);
    button.setAttribute('aria-pressed', liked);
    button.setAttribute('aria-label', liked ? 'Remove from liked songs' : 'Add to liked songs');
  }
}

function render(activatedFilter) {
  const [page, value] = route(isLyrics ? previousRoute : undefined);
  const views = { discover, search, library: libraryView, recent: recentView, synced: syncedView };
  const markup = Object.hasOwn(views, page) ? views[page](activatedFilter)
    : ['album', 'artist', 'playlist'].includes(page) ? collection(page, value) : discover();
  const focused = document.activeElement;
  const focusedFilter = focused?.dataset?.filter;
  const routeKey = JSON.stringify([page, value]);
  const shelfPositions = new Map();
  if (renderedRoute === routeKey) {
    for (const shelf of pageElement.querySelectorAll('.at-track-shelf')) shelfPositions.set(shelf.getAttribute('aria-label'), shelf.scrollLeft);
  }
  if (renderedRoute !== routeKey) {
    pageElement = document.createElement('div');
    pageElement.className = 'at-page at-page-entrance';
    content.replaceChildren(pageElement);
    renderedRoute = routeKey;
  }
  pageElement.innerHTML = markup;
  for (const shelf of pageElement.querySelectorAll('.at-track-shelf')) shelf.scrollLeft = shelfPositions.get(shelf.getAttribute('aria-label')) ?? 0;
  if (['at-catalog-market', 'at-discover-genre', 'at-discover-more'].includes(focused?.id)) {
    const replacement = pageElement.querySelector(`#${focused.id}`);
    (replacement || pageElement.querySelector('#at-discover-genre'))?.focus({ preventScroll: true });
  }
  if (focused?.id === 'at-collection-more') {
    const replacement = pageElement.querySelector('#at-collection-more');
    (replacement || pageElement.querySelector('#at-collection-heading'))?.focus({ preventScroll: true });
  }
  if (focusedFilter) {
    const restored = [...pageElement.querySelectorAll('[data-filter]')].find(button => button.dataset.filter === focusedFilter);
    restored?.focus({ preventScroll: true });
  }
  if (focused?.matches('.at-quick-track, .at-mix-card')) {
    const candidates = pageElement.querySelectorAll(`.${focused.classList.contains('at-quick-track') ? 'at-quick-track' : 'at-mix-card'}`);
    [...candidates].find(button => button.dataset.track === focused.dataset.track && button.dataset.mix === focused.dataset.mix)?.focus({ preventScroll: true });
  }
  if (sidebarPlaylists) sidebarPlaylists.innerHTML = [
    `<a href="#library">${icon('heart')} Liked songs</a>`,
    `<a href="#recent"${page === 'recent' ? ' aria-current="page"' : ''}>${icon('clock')} Recently played</a>`,
    `<a href="#synced"${page === 'synced' ? ' aria-current="page"' : ''}>${icon('lyric')} With synced lyrics</a>`,
    ...library.playlists.map(playlist => `<a href="${esc(urlFor('playlist', playlist.id))}"${page === 'playlist' && value === playlist.id ? ' aria-current="page"' : ''}>${esc(playlist.name)}</a>`),
  ].join('');
  refreshPlaying(true);
}

function applyRoute() {
  if (location.hash === '#page-content') {
    if (!pageElement) render();
    return;
  }
  const [page, value] = route();
  if (page === 'lyrics') {
    const track = player.current() || syncedTracks()[0] || findTrack(archiveId);
    if (track && !player.current()) player.load(track, { autoplay: false });
    isLyrics = true;
    if (!pageElement) render();
    player.showLyrics?.();
  } else {
    if (isLyrics) player.hideLyrics?.();
    isLyrics = false;
    previousRoute = location.hash || '#discover';
    if (page === 'search') queueSearch();
    else stopSearch();
    queueCollection(page, value);
    render();
    hydrateSavedTracks();
    scroll.scrollTop = 0;
    window.scrollTo(0, 0);
  }
  for (const link of document.querySelectorAll('[data-route]')) {
    const target = link.dataset.route || link.getAttribute('href') || '';
    const selected = [page, `#${page}`].includes(target) || (page === 'playlist' && ['library', '#library'].includes(target));
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
    link.classList.toggle('is-active', selected);
  }
  if (accountPopover) accountPopover.hidden = true;
  accountButton?.setAttribute('aria-expanded', 'false');
}

function showDialog(title, body) {
  const dialog = document.createElement('dialog');
  dialog.className = 'at-dialog';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<div class="at-dialog-head"><h2>${esc(title)}</h2><button type="button" aria-label="Close">${icon('close')}</button></div>${body}`;
  dialog.querySelector('.at-dialog-head button').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function putInPlaylist(playlist, id) {
  if (playlist.trackIds.includes(id)) return toast('That song is already in the playlist.');
  if (!findTrack(id)) return;
  playlist.trackIds.push(id);
  persist();
  render();
  toast(`Added to ${playlist.name}`);
}

function editPlaylist(item, trackId) {
  const dialog = showDialog(item ? 'Edit playlist' : 'New playlist', `<form class="at-dialog-form">
    <label for="at-playlist-name">Name</label>
    <input id="at-playlist-name" name="name" value="${esc(item?.name)}" maxlength="72" required autocomplete="off">
    <div class="at-actions"><button type="submit" class="at-action at-primary">${item ? 'Save' : 'Create playlist'}</button>
    ${item ? '<button type="button" class="at-action at-secondary" data-delete>Delete playlist</button>' : ''}</div>
  </form>`);
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('name').trim();
    if (!name) return;
    const playlist = item || { id: uid(), name, trackIds: [] };
    playlist.name = name;
    if (!item) library.playlists.push(playlist);
    if (trackId && !playlist.trackIds.includes(trackId)) playlist.trackIds.push(trackId);
    persist();
    dialog.close();
    render();
    if (!trackId) navigate(urlFor('playlist', playlist.id));
    toast(trackId ? `Added to ${name}` : item ? 'Playlist updated' : 'Playlist created');
  });
  dialog.querySelector('[data-delete]')?.addEventListener('click', event => {
    if (!event.currentTarget.dataset.confirmed) {
      event.currentTarget.dataset.confirmed = 'true';
      event.currentTarget.textContent = 'Confirm deletion';
      return;
    }
    library.playlists = library.playlists.filter(playlist => playlist.id !== item.id);
    persist();
    dialog.close();
    navigate('#library');
    toast('Playlist deleted');
  });
}

function choosePlaylist(track) {
  if (!track) return;
  const dialog = showDialog('Add to playlist', `<div class="at-dialog-options">${library.playlists.map(playlist =>
    `<button type="button" data-playlist="${esc(playlist.id)}">${icon('music')}${esc(playlist.name)}</button>`).join('')}
    <button type="button" data-new-playlist>${icon('plus')}New playlist</button></div>`);
  dialog.querySelectorAll('[data-playlist]').forEach(button => button.addEventListener('click', () => {
    putInPlaylist(library.playlists.find(playlist => playlist.id === button.dataset.playlist), track.id);
    dialog.close();
  }));
  dialog.querySelector('[data-new-playlist]').addEventListener('click', () => {
    dialog.close();
    editPlaylist(null, track.id);
  });
}

function openAudioFiles() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/*,.lrc,.mp3,.aac,.m4a,.wav,.ogg,.flac,.opus';
  input.multiple = true;
  input.addEventListener('change', () => importAudio([...input.files]), { once: true });
  input.click();
}

let databasePromise;
function database() {
  if (!databasePromise) databasePromise = new Promise((resolve, reject) => {
    const open = indexedDB.open('aftertone-media', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  return databasePromise;
}

function parseLrc(text) {
  const offset = Number(text.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0) / 1000;
  return text.split(/\r?\n/).flatMap(line => {
    const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const lyric = line.replace(stamp, '').trim();
    return lyric ? Array.from(line.matchAll(stamp), ([, min, sec, fraction]) =>
      [Math.max(0, Number(min) * 60 + Number(sec) + Number(`0.${fraction || 0}`) + offset), lyric]) : [];
  }).sort((a, b) => a[0] - b[0]);
}

function playbackDuration(audio) {
  return new Promise(resolve => {
    const probe = new Audio();
    const timer = setTimeout(() => finish(0), 2600);
    function finish(seconds) {
      clearTimeout(timer);
      probe.onloadedmetadata = probe.onerror = null;
      probe.removeAttribute('src');
      probe.load();
      resolve(Number.isFinite(seconds) ? seconds : 0);
    }
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => finish(probe.duration);
    probe.onerror = () => finish(0);
    probe.src = audio;
  });
}

function hydrate(record) {
  const { file, ...track } = record;
  return { ...track, audio: URL.createObjectURL(file) };
}

async function importAudio(files) {
  const base = name => key(name.replace(/\.[^.]+$/, ''));
  const lrc = new Map(files.filter(file => /\.lrc$/i.test(file.name)).map(file => [base(file.name), file]));
  const audio = files.filter(file => /^audio\//.test(file.type) || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(file.name));
  if (!audio.length) return toast('Choose an audio file to import.');
  const result = await Promise.allSettled(audio.map(async file => {
    const source = lrc.get(base(file.name));
    const [artist, ...title] = file.name.replace(/\.[^.]+$/, '').split(' - ');
    const record = { file, id: `local-${uid()}`, provider: 'local',
      title: title.join(' - ') || artist, artist: title.length ? artist : 'Local artist',
      album: 'Local files', language: '', mood: '', lyrics: source ? parseLrc(await source.text()) : [] };
    const track = hydrate(record);
    track.duration = record.duration = await playbackDuration(track.audio);
    let saved = true;
    try {
      const opened = await database();
      await new Promise((resolve, reject) => {
        const write = opened.transaction('files', 'readwrite');
        write.objectStore('files').put(record);
        write.oncomplete = resolve;
        write.onerror = () => reject(write.error);
        write.onabort = () => reject(write.error);
      });
    } catch { saved = false; }
    return { track, saved };
  }));
  const complete = result.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
  imported.push(...complete.map(item => item.track));
  if (!complete.length) return toast('These audio files could not be imported.');
  navigate('#library');
  toast(complete.some(item => !item.saved) ? 'Audio imported for this session' : `${complete.length} ${complete.length === 1 ? 'track' : 'tracks'} imported`);
}

async function restoreLocal() {
  try {
    const opened = await database();
    const records = await new Promise((resolve, reject) => {
      const read = opened.transaction('files', 'readonly').objectStore('files').getAll();
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    imported.push(...records.filter(record => record?.file instanceof Blob).map(hydrate));
    if (['library', 'search', 'playlist', 'album', 'artist', 'discover', 'recent', 'synced'].includes(route()[0])) render();
  } catch { /* IndexedDB can be unavailable in private browsing. */ }
}

function renderAccount() {
  if (!accountPopover) return;
  const user = session.user;
  const href = safeLink(user ? session.signOutUrl : session.signInUrl);
  accountPopover.innerHTML = `<div class="at-account-info">${icon('person')}<div><strong>${esc(user?.name || 'Guest')}</strong>
    <p>${esc(user?.email || 'Your library is saved on this device.')}</p></div></div>
    ${href ? `<a class="at-account-link" href="${esc(href)}" target="_top">${user ? 'Sign out' : 'Sign in'}</a>` : ''}`;
  const label = accountButton?.querySelector('span');
  if (label) label.textContent = user?.name?.split(/\s+/)[0] || (user ? 'Account' : 'Sign in');
  accountButton?.setAttribute('aria-label', user?.name ? `Account for ${user.name}` : 'Account');
}

async function restoreSession() {
  try {
    const response = await fetch('/api/session', { cache: 'no-store' });
    if (!response.ok) return;
    const account = await response.json();
    session = { user: account.user || null, signInUrl: account.signInUrl, signOutUrl: account.signOutUrl };
    if (session.user?.id) taste = createTaste({ userId: session.user.id });
    library = readLibrary();
    renderAccount();
    if (!session.user) return;
    render();
    hydrateSavedTracks();
    const version = storeVersion;
    const saved = await fetch('/api/library', { cache: 'no-store' });
    if (!saved.ok || version !== storeVersion) return;
    const nextLibrary = normalizeStore(await saved.json());
    if (version !== storeVersion) return;
    library = nextLibrary;
    try { localStorage.setItem(storageKey(), JSON.stringify(library)); } catch { /* Local cache is optional. */ }
    player.refresh?.();
    render();
    hydrateSavedTracks();
  } catch { /* Guest browsing and cached libraries remain available. */ }
}

content.addEventListener('click', event => {
  const target = event.target.closest('[data-catalog-action]');
  if (!target) return;
  const { catalogAction: name, track: id, playlist: playlistId, filter, mood, collection: type, value } = target.dataset;
  const track = findTrack(id);
  target.closest('details')?.removeAttribute('open');
  switch (name) {
    case 'discover-more': loadDiscover(); break;
    case 'collection-more': loadCollection(...route()); break;
    case 'play':
      if (track) player.load(track, { autoplay: true });
      break;
    case 'play-mix': {
      const pool = playablePool();
      const previous = player.current();
      const suggested = personalized(pool);
      const choice = mixes(pool, suggested).find(mix => mix.id === target.dataset.mix);
      if (!choice) break;
      const ranked = personalized(choice.items, { seedTrack: previous });
      const first = ranked.find(candidate => candidate.id !== previous?.id) ?? ranked[0];
      if (first) player.load(first, { autoplay: true, smart: true, queue: ranked, expand: choice.id === 'personal' });
      if (choice.id === 'personal') loadMixCatalog();
      break;
    }
    case 'like': toggleLike(track); break;
    case 'queue':
      if (track) player.append(track);
      break;
    case 'lyrics':
      if (track && player.current()?.id !== track.id) player.load(track, { autoplay: false });
      navigate('#lyrics');
      break;
    case 'live-lyrics':
      if (track) {
        player.load(track, { autoplay: true });
        navigate('#lyrics');
      }
      break;
    case 'playlist-choice': choosePlaylist(track); break;
    case 'playlist-new': editPlaylist(); break;
    case 'playlist-edit': editPlaylist(library.playlists.find(item => item.id === playlistId)); break;
    case 'remove': {
      const playlist = library.playlists.find(item => item.id === playlistId);
      if (playlist) {
        playlist.trackIds = playlist.trackIds.filter(trackId => trackId !== id);
        persist();
        render();
        toast('Removed from playlist');
      }
      break;
    }
    case 'collection-play': {
      const items = tracksForCollection(type, value).filter(canPlayTrack);
      const [first] = items;
      if (first) player.load(first, { autoplay: true, queue: items });
      break;
    }
    case 'filter':
      if (searchType !== filter) {
        searchType = filter;
        render(filter);
      }
      break;
    case 'mood':
      moodFilter = mood;
      searchType = 'All';
      searchText = '';
      if (searchInput) searchInput.value = '';
      navigate('#search');
      break;
    case 'clear-mood': moodFilter = ''; render(); break;
    case 'upload': openAudioFiles(); break;
  }
});

content.addEventListener('error', event => {
  const image = event.target;
  if (!image.matches('.at-art img')) return;
  const id = image.dataset.artTrack;
  if (!/^audius-[A-Za-z0-9]{1,32}$/.test(id ?? '') || image.dataset.artRetried) {
    image.remove();
    return;
  }
  // Audius may return a different official artwork node in its track lookup.
  image.dataset.artRetried = 'true';
  image.style.visibility = 'hidden';
  if (!coverLookups.has(id)) {
    coverLookups.set(id, getCatalog('/tracks', { ids: id }).then(({ items }) =>
      safeLink(items.find(track => track.id === id)?.art)
    ).catch(() => ''));
  }
  coverLookups.get(id).then(replacement => {
    if (!image.isConnected) return;
    if (replacement && replacement !== image.src) {
      image.src = replacement;
      image.style.visibility = '';
    } else image.remove();
  });
}, true);

content.addEventListener('change', event => {
  if (event.target.id === 'at-discover-genre') {
    const genre = event.target.value;
    if (genre === discovery.genre || !discoverGenres.some(([value]) => value === genre)) return;
    discoverRequest?.abort();
    discoverRequest = undefined;
    discovery = { genre, items: [], nextOffset: 0, status: 'idle' };
    loadDiscover();
    return;
  }
  if (event.target.id !== 'at-catalog-market') return;
  musicMarket = event.target.value;
  try { localStorage.setItem('aftertone-market', musicMarket); } catch { /* Market selection remains available. */ }
  queueSearch();
  render();
});

if (searchInput) searchInput.maxLength = 120;
searchInput?.addEventListener('input', () => {
  searchText = searchInput.value;
  if (route()[0] === 'search') {
    queueSearch();
    render();
  }
  else navigate('#search');
});
searchInput?.closest('form')?.addEventListener('submit', event => {
  event.preventDefault();
  searchText = searchInput.value;
  navigate('#search');
});
accountButton?.addEventListener('click', () => {
  if (!accountPopover) return;
  accountPopover.hidden = !accountPopover.hidden;
  accountButton.setAttribute('aria-expanded', String(!accountPopover.hidden));
});
document.addEventListener('click', event => {
  const navLink = event.target.closest('[data-route]');
  if (navLink && navLink.tagName !== 'A' && navLink.dataset.route) navigate(navLink.dataset.route);
  if (accountPopover && !accountPopover.hidden && !event.target.closest('#account-popover, #account-button')) {
    accountPopover.hidden = true;
    accountButton?.setAttribute('aria-expanded', 'false');
  }
  for (const details of content.querySelectorAll('.at-track-menu[open]')) {
    if (!details.contains(event.target)) details.open = false;
  }
});

player = createPlayer({ onChange: () => refreshPlaying(), onToast: toast, isLiked, toggleLike, navigate,
  getTracks: playablePool, rankTracks: personalized,
  onListening: (track, feedback) => {
    if (!taste.record(track, feedback) || listeningRefresh) return;
    listeningRefresh = requestAnimationFrame(() => {
      listeningRefresh = 0;
      if (['discover', 'recent'].includes(route()[0])) render();
    });
  },
});
playerReady = true;
applyRoute();
renderAccount();
window.addEventListener('hashchange', applyRoute);
restoreLocal();
restoreSession();
loadDiscover();
