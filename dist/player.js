import { licensedReleases } from './catalog.js';
import { listenThreshold } from './taste.js';

const SPOTIFY = 'open.spotify.com';
const APPLE_MUSIC = 'music.apple.com';
const AUDIUS_STREAM = 'https://discoveryprovider.audius.co';
const AUDIUS_ARTWORK_HOST = /(^|\.)(audius\.co|audiusindex\.org|open-audio-validator\.com|monophonic\.digital|figment\.io|altego\.net|theblueprint\.xyz|staked\.cloud|rickyrombo\.com)$/;
const ARCHIVE_TRACK = 'auld-lang-syne-1910';
const MOOD_HUES = new Map([['tender', 349], ['reflective', 219], ['cinematic', 278], ['upbeat', 30]]);
const licensedById = new Map(licensedReleases.map((track) => [track.id, track]));
const PREFERENCES_KEY = 'aftertone.playback';
const CONTROL_ICONS = {
  shuffle: '<path d="M3 6h2c5 0 5 12 10 12h5m-4-4 4 4-4 4M3 18h2c1.6 0 2.8-1.3 3.8-3m3-6c1-1.7 2-3 3.2-3h5m-4-4 4 4-4 4"/>',
  mute: '<path d="M3 9v6h4l5 4V5L7 9H3z"/><path class="ap-sound-on" d="M15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/><path class="ap-sound-off" d="m16 10 4 4m0-4-4 4"/>',
  'lyric-motion': '<path d="M2 12c3 0 3-6 6-6s3 12 6 12 3-6 8-6"/>',
};

function readPreferences() {
  try { return JSON.parse(localStorage.getItem(PREFERENCES_KEY)) ?? {}; }
  catch { return {}; }
}

function archiveAsset(track, value, file) {
  return track?.id === ARCHIVE_TRACK && value === `./assets/${file}` && address(value)?.origin === location.origin;
}

function address(value) {
  if (typeof value !== 'string' || !value) return null;
  try { return new URL(value, document.baseURI); } catch { return null; }
}

function officialLink(track) {
  const url = address(track?.url);
  return url?.protocol === 'https:' && !url.username && !url.password
    && [SPOTIFY, APPLE_MUSIC, 'audius.co'].includes(url.hostname) ? url.href : null;
}

function localSource(track) {
  const url = address(track?.audio);
  return url && (url.protocol === 'blob:' || archiveAsset(track, track.audio, 'auld-lang-syne.mp3'))
    ? url.href : null;
}

function nativeSource(track) {
  const release = licensedById.get(track?.id);
  if (release && track.audio === release.audio) return release.audio;
  if (track?.provider !== 'audius') return localSource(track);
  const url = address(track.streamUrl);
  return url?.origin === AUDIUS_STREAM && !url.username && !url.password && !url.hash
    && /^\/v1\/tracks\/[a-zA-Z0-9]{1,32}\/stream$/.test(url.pathname)
    && url.search === '?app_name=Aftertone' ? url.href : null;
}

export function canPlayTrack(track) { return Boolean(nativeSource(track)); }

function title(track) { return track?.title || 'Untitled track'; }
function artist(track) { return track?.artist || 'Unknown artist'; }
function key(track) { return track?.id ?? track?.audio ?? track?.url ?? null; }

function formatTime(raw) {
  const seconds = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function trackList(tracks) {
  const entries = new Map();
  for (const track of tracks ?? []) {
    const id = key(track);
    if (id !== null && canPlayTrack(track) && !entries.has(id)) entries.set(id, track);
  }
  return [...entries.values()];
}

function art(img, track) {
  const url = address(track?.art);
  const safe = url && (['https:', 'blob:'].includes(url.protocol)
    || archiveAsset(track, track.art, 'auld-lang-syne-score.jpg'));
  if (safe) img.src = url.href;
  else img.removeAttribute('src');
  img.hidden = !safe;
}

function lyricCover(track) {
  const url = address(track?.art);
  if (archiveAsset(track, track?.art, 'auld-lang-syne-score.jpg')) return url;
  if (url?.protocol !== 'https:' || url.username || url.password) return null;
  return url.hostname.endsWith('.mzstatic.com') || url.hostname === 'i.scdn.co'
    || url.hostname.endsWith('.spotifycdn.com') || (track?.provider === 'audius' && !url.port
      && AUDIUS_ARTWORK_HOST.test(url.hostname)) ? url : null;
}

function fallbackHue(track) {
  if (!track) return 349;
  let hash = 0;
  for (const character of `${title(track)} ${artist(track)}`) hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
  const mood = MOOD_HUES.get(String(track.mood || '').trim().toLowerCase());
  return mood === undefined ? hash % 360 : (mood + (hash % 27) - 13 + 360) % 360;
}

function coverHue(image) {
  const size = 44;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, size, size);
  const pixels = context.getImageData(0, 0, size, size).data;
  const buckets = Array.from({ length: 24 }, () => ({ middle: 0, edge: 0, angle: 0 }));
  let middleWeight = 0;
  let edgeWeight = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const [red, green, blue] = [pixels[index], pixels[index + 1], pixels[index + 2]];
    const high = Math.max(red, green, blue);
    const low = Math.min(red, green, blue);
    const range = high - low;
    const lightness = (high + low) / 510;
    if (pixels[index + 3] < 220 || range < 34 || lightness < .13 || lightness > .84) continue;
    const sector = high === red ? (green - blue) / range
      : high === green ? (blue - red) / range + 2 : (red - green) / range + 4;
    const hue = (sector * 60 + 360) % 360;
    const bucket = buckets[Math.floor((hue + 7.5) / 15) % buckets.length];
    const weight = range / 255 * (1 - Math.abs(lightness - .52));
    const pixel = index / 4;
    const x = pixel % size;
    const y = Math.floor(pixel / size);
    if (x < 7 || y < 7 || x >= size - 7 || y >= size - 7) {
      bucket.edge += weight;
      edgeWeight += weight;
    } else {
      bucket.middle += weight;
      bucket.angle += weight * (hue >= 352.5 ? hue - 360 : hue);
      middleWeight += weight;
    }
  }

  let bestScore = 0;
  let bestHue = null;
  for (const bucket of buckets) {
    if (bucket.middle < 4 || bucket.middle < middleWeight * .025) continue;
    const interior = bucket.middle / middleWeight;
    const border = edgeWeight ? bucket.edge / edgeWeight : 0;
    // Colors common to both the center and the border are likely the background.
    if (border > .70 && interior > .72) continue;
    const score = bucket.middle * Math.max(.10, 1 - .86 * border / (interior + .06));
    if (score <= bestScore) continue;
    bestScore = score;
    bestHue = Math.round((bucket.angle / bucket.middle + 360) % 360) % 360;
  }
  return bestHue;
}

function labeledControl(button, label) {
  button.setAttribute('aria-label', label);
  button.title = label;
}

function control(name, label, extra = '') {
  const shape = CONTROL_ICONS[name];
  const icon = shape ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>` : '<span aria-hidden="true"></span>';
  return `<button type="button" class="ap-control ap-${name} ${extra}" data-player="${name}" aria-label="${label}" title="${label}">${icon}</button>`;
}

function seekBar(scope) {
  return `<div class="ap-seek" data-player="${scope}-seek" hidden>
    <span data-player="${scope}-elapsed">0:00</span>
    <input type="range" data-player="${scope}-position" min="0" max="1" value="0" step="0.01" aria-label="Playback position">
    <span data-player="${scope}-duration">0:00</span>
  </div>`;
}

function volumeControl() {
  return `<div class="ap-volume">
    ${control('mute', 'Mute')}
    <input type="range" data-player="volume" min="0" max="100" value="100" step="1" aria-label="Volume" title="Volume">
  </div>`;
}

function sourceLabel(track) {
  if (!track) return '';
  if (licensedById.has(track.id) && nativeSource(track)) return 'Artist release';
  if (archiveAsset(track, track.audio, 'auld-lang-syne.mp3')) return 'Historical recording';
  if (localSource(track)) return 'Local audio';
  if (track.provider === 'audius') return 'Audius';
  const host = address(officialLink(track))?.hostname;
  if (host === APPLE_MUSIC) return 'Apple Music';
  if (host === SPOTIFY) return 'Spotify';
  return typeof track.provider === 'string' ? track.provider : '';
}

export function createPlayer({ onChange, onToast, isLiked, toggleLike, navigate, getTracks, rankTracks, onListening } = {}) {
  const mount = document.getElementById('player-mount');
  const layer = document.getElementById('lyrics-layer');
  if (!mount || !layer) throw new Error('Aftertone player and lyric mounts are required.');

  mount.innerHTML = `<section class="ap-shell" aria-label="Playback">
    <div class="ap-track">
      <div class="ap-art" aria-hidden="true"><img class="ap-cover" data-player="art" alt="" hidden></div>
      <div class="ap-track-copy">
        <strong data-player="title">Choose a track</strong><small data-player="artist"></small>
        <small class="ap-playback-status" data-player="playback-status" role="status" hidden></small>
      </div>
      ${control('like', 'Like track')}
    </div>
    <div class="ap-transport">
      <div class="ap-actions">
        ${control('shuffle', 'Shuffle')}
        ${control('previous', 'Previous track')}
        ${control('play', 'Play', 'ap-primary')}
        ${control('next', 'Next track')}
      </div>
      ${seekBar('main')}
    </div>
    <div class="ap-extras">
      <span class="ap-source" data-player="source"></span>
      ${volumeControl()}
      ${control('lyrics', 'Open lyrics')}
      ${control('queue', 'Up next')}
    </div>
  </section>
  <section class="ap-panel ap-queue-panel" id="ap-queue" hidden aria-labelledby="ap-queue-heading">
    <div class="ap-panel-head"><h2 id="ap-queue-heading">Up next</h2>${control('close-queue', 'Close queue')}</div>
    <div class="ap-queue-body" data-player="queue-body"></div>
  </section>`;

  layer.innerHTML = `<dialog class="al-dialog" aria-labelledby="al-dialog-label al-heading">
    <div class="al-atmosphere" aria-hidden="true"><img data-player="lyric-backdrop" alt="" hidden></div>
    <div class="al-pane">
      <header class="al-top">
        <div class="al-track">
          <div class="al-cover" aria-hidden="true"><img data-player="lyric-art" alt="" hidden></div>
          <div class="al-track-copy">
            <span id="al-dialog-label" class="al-sr-only">Lyrics</span>
            <h2 id="al-heading" data-player="lyric-title">Choose a track</h2>
            <span class="al-artist" data-player="lyric-artist"></span>
            <small class="ap-playback-status" data-player="lyric-playback-status" role="status" hidden></small>
          </div>
        </div>
        <span class="al-source" data-player="lyric-source"></span>
        <details class="al-credit-menu" data-player="lyric-credits" hidden>
          <summary class="al-credit-toggle" data-player="lyric-credit-toggle" aria-label="Recording and lyric credits" title="Recording and lyric credits"></summary>
          <div class="al-credit-panel">
            <a data-player="lyric-credit-source" target="_blank" rel="noopener noreferrer"></a>
            <a data-player="lyric-credit-license" target="_blank" rel="noopener noreferrer" hidden>CC BY 4.0</a>
            <small data-player="lyric-credit-timing" hidden>Estimated line timing by Aftertone</small>
          </div>
        </details>
        ${control('lyric-motion', 'Animate lyric background')}
        ${control('close-lyrics', 'Back to music')}
      </header>
      <div class="al-stage">
        <div class="al-stage-media">
          <div class="al-stage-art al-cover" aria-hidden="true"><img data-player="lyric-stage-art" alt="" hidden></div>
        </div>
        <section class="al-content" aria-label="Song lyrics">
          <ol class="al-lines" data-player="lyric-lines" hidden></ol>
          <div class="al-empty" data-player="lyric-empty">
            <h3 data-player="lyric-empty-title">Lyrics unavailable</h3>
            <p data-player="lyric-empty-message">Aftertone doesn’t have lyrics for this recording.</p>
            <button class="al-example" data-player="lyric-example" type="button" hidden>Try synced lyrics</button>
            <a data-player="lyric-link" class="al-link" target="_blank" rel="noopener noreferrer" hidden></a>
          </div>
        </section>
      </div>
      <div class="al-transport" data-player="lyric-transport" hidden>
        <div class="ap-actions">
          ${control('shuffle', 'Shuffle')}
          ${control('previous', 'Previous track')}
          ${control('play', 'Play', 'ap-primary')}
          ${control('next', 'Next track')}
        </div>
        ${seekBar('lyric')}
        ${volumeControl()}
      </div>
    </div>
  </dialog>`;

  const controls = new Map();
  for (const element of [...mount.querySelectorAll('[data-player]'), ...layer.querySelectorAll('[data-player]')]) {
    if (!controls.has(element.dataset.player)) controls.set(element.dataset.player, []);
    controls.get(element.dataset.player).push(element);
  }
  const all = (name) => controls.get(name) ?? [];
  const one = (name) => all(name)[0];
  const dialog = layer.querySelector('dialog');
  const lyricCredits = one('lyric-credits');
  const queuePanel = mount.querySelector('#ap-queue');
  const lyricLines = one('lyric-lines');
  const audio = new Audio();
  audio.preload = 'metadata';
  const saved = readPreferences();
  audio.volume = .5;
  const supportsVolume = audio.volume === .5;
  audio.volume = Number.isFinite(saved.volume) ? Math.min(1, Math.max(0, saved.volume)) : 1;
  audio.muted = saved.muted === true;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const navigation = mount.closest('.site-shell')?.querySelector('.site-sidebar');
  if (navigation) {
    const positionAboveNavigation = () => {
      const height = getComputedStyle(navigation).position === 'fixed'
        ? Math.ceil(navigation.getBoundingClientRect().height) : 0;
      mount.style.setProperty('--ap-bottom', `${height}px`);
    };
    positionAboveNavigation();
    new ResizeObserver(positionAboveNavigation).observe(navigation);
  }

  let queue = [];
  let position = -1;
  let reached = -1;
  let priority = [];
  let order = new Map();
  let shuffled = saved.shuffle === true;
  let lyricMotion = saved.lyricMotion === true;
  let seedTrack = null;
  let expandQueue = true;
  let listening = null;
  let unmutedVolume = audio.volume || 1;
  let playingSource = null;
  let playbackError = false;
  let resumeAt = 0;
  let playAttempt = 0;
  let lyricEntries = [];
  let lyricButtons = [];
  let activeLine = -1;
  let animation = 0;
  let lastFocus = null;
  let paletteSource = '';
  let paletteVersion = 0;

  function current() { return queue[position] ?? null; }

  function notify() {
    onChange?.(current(), {
      playing: Boolean(playingSource && !audio.paused && !audio.ended && !playbackError),
      queue: queue.slice(), index: position,
    });
  }

  function renderQueue() {
    const list = one('queue-body');
    list.replaceChildren();
    const upcoming = queue.map((track, index) => ({ track, index }))
      .filter(({ track, index }) => index > position && canPlayTrack(track));
    if (!upcoming.length) {
      const text = document.createElement('p');
      text.className = 'ap-queue-empty';
      text.textContent = current() ? 'You’ve reached the end of the queue.' : 'Choose a track to start a queue.';
      list.append(text);
      return;
    }
    for (const { track, index } of upcoming) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ap-queue-track';
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      art(image, track);
      const thumbnail = document.createElement('span');
      thumbnail.className = 'ap-queue-art';
      thumbnail.append(image);
      const meta = document.createElement('span');
      const trackTitle = document.createElement('strong');
      const trackArtist = document.createElement('small');
      trackTitle.textContent = title(track);
      trackArtist.textContent = artist(track);
      meta.append(trackTitle, trackArtist);
      button.append(thumbnail, meta);
      button.addEventListener('click', () => {
        setQueueOpen(false);
        chooseFromQueue(index);
        one('play').focus();
      });
      list.append(button);
    }
  }

  function setQueueOpen(open) {
    queuePanel.hidden = !open;
    one('queue').setAttribute('aria-expanded', String(open));
    if (open) renderQueue();
  }

  function renderTransport() {
    const playing = Boolean(playingSource && !audio.paused && !audio.ended && !playbackError);
    const label = playbackError ? 'Retry playback' : playing ? 'Pause' : 'Play';
    for (const button of all('play')) {
      labeledControl(button, current() && !playingSource ? 'Playback unavailable' : label);
      button.classList.toggle('is-playing', playing);
      button.disabled = !playingSource;
    }
    for (const button of all('previous')) button.disabled = adjacent(-1) < 0;
    for (const button of all('next')) button.disabled = adjacent(1) < 0;
    for (const button of all('shuffle')) button.setAttribute('aria-pressed', String(shuffled));
  }

  function renderVolume() {
    const quiet = audio.muted || audio.volume === 0;
    const percent = quiet ? 0 : Math.round(audio.volume * 100);
    for (const button of all('mute')) button.setAttribute('aria-pressed', String(quiet));
    for (const range of all('volume')) {
      range.value = percent;
      range.setAttribute('aria-valuetext', `${percent}%`);
      range.style.setProperty('--ap-progress', `${percent}%`);
    }
  }

  function savePreferences() {
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ volume: audio.volume, muted: audio.muted, shuffle: shuffled, lyricMotion }));
    } catch { /* Playback still works if storage is unavailable. */ }
  }

  function renderLyricMotion() {
    const button = one('lyric-motion');
    button.hidden = !reducedMotion.matches;
    button.setAttribute('aria-pressed', String(lyricMotion));
    if (reducedMotion.matches && lyricMotion) dialog.dataset.motion = 'on';
    else delete dialog.dataset.motion;
  }

  function adjacent(direction) {
    for (let index = position + direction; index >= 0 && index < queue.length; index += direction) {
      if (canPlayTrack(queue[index])) return index;
    }
    return -1;
  }

  function playbackStatus(message = '') {
    for (const name of ['playback-status', 'lyric-playback-status']) {
      const status = one(name);
      status.textContent = message;
      status.hidden = !message;
    }
  }

  function renderPosition() {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const time = playingSource ? audio.currentTime : 0;
    for (const prefix of ['main', 'lyric']) {
      const range = one(`${prefix}-position`);
      range.max = duration || 1;
      range.value = time;
      range.disabled = !duration;
      range.style.setProperty('--ap-progress', `${duration ? 100 * time / duration : 0}%`);
      range.setAttribute('aria-valuetext', `${formatTime(time)} of ${formatTime(duration)}`);
      one(`${prefix}-elapsed`).textContent = formatTime(time);
      one(`${prefix}-duration`).textContent = formatTime(duration);
    }
    if (!lyricEntries.length) return;
    let left = 0;
    let right = lyricEntries.length;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (lyricEntries[middle][0] <= time) left = middle + 1;
      else right = middle;
    }
    const line = left - 1;
    if (line === activeLine) return;
    lyricButtons[activeLine]?.removeAttribute('aria-current');
    activeLine = line;
    const button = lyricButtons[line];
    button?.setAttribute('aria-current', 'true');
    if (dialog.open && button) scrollToLine(button);
  }

  function scrollToLine(button) {
    lyricLines.scrollTo({
      top: button.offsetTop - (lyricLines.clientHeight - button.offsetHeight) / 2,
      behavior: reducedMotion.matches ? 'auto' : 'smooth',
    });
  }

  function refresh() {
    const track = current();
    const button = one('like');
    const liked = Boolean(track && isLiked?.(track));
    button.classList.toggle('is-liked', liked);
    button.setAttribute('aria-pressed', String(liked));
    labeledControl(button, liked ? 'Remove from favorites' : 'Add to favorites');
    button.disabled = !track || !toggleLike;
    if (!queuePanel.hidden) renderQueue();
    renderTransport();
    renderPosition();
  }

  function link(element, url, label) {
    if (url) element.href = url;
    else element.removeAttribute('href');
    element.textContent = label;
    element.hidden = !url;
  }

  function seek(seconds) {
    if (!playingSource || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(Math.max(0, seconds), audio.duration);
    renderPosition();
  }

  function renderLyrics(track) {
    lyricEntries = playingSource && Array.isArray(track?.lyrics)
      ? track.lyrics.filter((line) => Array.isArray(line) && Number.isFinite(line[0]) && line[0] >= 0
        && typeof line[1] === 'string' && line[1].trim()).sort((a, b) => a[0] - b[0]) : [];
    lyricLines.replaceChildren();
    lyricLines.hidden = !lyricEntries.length;
    one('lyric-empty').hidden = Boolean(lyricEntries.length);
    const instrumental = track?.instrumental === true;
    one('lyric-empty-title').textContent = instrumental ? 'Instrumental' : 'Lyrics unavailable';
    one('lyric-empty-message').textContent = instrumental ? 'The label released this track as an instrumental.' : 'Aftertone doesn’t have lyrics for this recording.';
    const example = one('lyric-example');
    const demonstration = lyricExample();
    example.hidden = instrumental || !demonstration || Boolean(lyricEntries.length);
    if (demonstration) example.textContent = `Try synced lyrics with ${title(demonstration)}`;
    const destination = playingSource ? null : officialLink(track);
    link(one('lyric-link'), destination, `Open in ${sourceLabel(track)}`);
    const release = licensedById.get(track?.id);
    const artistRelease = release && playingSource === release.audio ? release : null;
    const credits = artistRelease ? artistRelease.credits
      : archiveAsset(track, track?.credits, 'auld-lang-syne-credits.txt') ? track.credits : null;
    lyricCredits.open = false;
    lyricCredits.hidden = !credits;
    one('lyric-source').hidden = Boolean(credits);
    one('lyric-credit-toggle').textContent = sourceLabel(track);
    link(one('lyric-credit-source'), credits, artistRelease ? `Recording and lyrics by ${artistRelease.artist}` : 'Recording and lyric credits');
    link(one('lyric-credit-license'), artistRelease?.license, 'CC BY 4.0');
    one('lyric-credit-timing').hidden = !artistRelease || !lyricEntries.length;
    activeLine = -1;
    lyricButtons = lyricEntries.map(([time, line]) => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'al-line';
      button.textContent = line;
      button.setAttribute('aria-label', `${line}, seek to ${formatTime(time)}`);
      button.addEventListener('click', () => seek(time));
      row.append(button);
      lyricLines.append(row);
      return button;
    });
    lyricLines.scrollTop = 0;
  }

  function lyricExample() {
    return licensedReleases.find((track) => track.lyrics.length) ?? getTracks?.().find((track) => track.id === ARCHIVE_TRACK);
  }

  function renderTrack(track) {
    for (const name of ['art', 'lyric-art', 'lyric-stage-art', 'lyric-backdrop']) art(one(name), track);
    for (const name of ['title', 'lyric-title']) one(name).textContent = track ? title(track) : 'Choose a track';
    for (const name of ['artist', 'lyric-artist']) one(name).textContent = track ? artist(track) : '';
    const source = sourceLabel(track);
    for (const name of ['source', 'lyric-source']) one(name).textContent = source;
    one('main-seek').hidden = !playingSource;
    one('lyric-seek').hidden = !playingSource;
    one('lyric-transport').hidden = !playingSource;
    setLyricPalette(track);
    renderLyrics(track);
    refresh();
  }

  function setLyricPalette(track) {
    const url = lyricCover(track);
    const fallback = fallbackHue(track);
    const source = `${key(track)}\n${url?.href ?? ''}\n${fallback}`;
    if (source === paletteSource) return;
    paletteSource = source;
    const version = ++paletteVersion;
    dialog.style.setProperty('--al-hue', fallback);
    if (!url) return;

    const image = new Image();
    if (url.origin !== location.origin) image.crossOrigin = 'anonymous';
    image.onload = () => {
      if (version !== paletteVersion) return;
      try {
        const hue = coverHue(image);
        if (hue !== null) dialog.style.setProperty('--al-hue', hue);
      } catch { /* Leave the fallback in place if artwork cannot be sampled. */ }
    };
    image.src = url.href;
  }

  function reportPlaybackError(error) {
    if (!playingSource || playbackError) return;
    playbackError = true;
    audio.pause();
    const restricted = error?.name === 'NotAllowedError';
    playbackStatus(restricted ? 'Select Play to start' : 'Playback error');
    onToast?.(restricted ? 'Select Play to start playback.'
      : current()?.provider === 'audius' ? 'This stream couldn’t play. Try playback again.' : 'This audio couldn’t play. Try another file.');
    updateAudio();
  }

  function playNative() {
    const source = playingSource;
    if (!source) return;
    if (!listening) listening = newListening(current());
    const attempt = ++playAttempt;
    if (audio.src !== source) audio.src = source;
    if (audio.error) {
      resumeAt = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      audio.load();
    }
    playbackError = false;
    playbackStatus(current()?.provider === 'audius' && audio.readyState < 3 ? 'Connecting…' : '');
    renderTransport();
    audio.play().catch((error) => {
      if (source === playingSource && attempt === playAttempt && error.name !== 'AbortError') reportPlaybackError(error);
    });
  }

  function select(index, autoplay) {
    if (index < 0 || index >= queue.length) return;
    position = index;
    reached = Math.max(reached, position);
    const track = current();
    if (key(listening?.track) !== key(track)) listening = newListening(track);
    const remaining = new Set(queue.slice(position + 1).map(key));
    priority = priority.filter((id) => remaining.has(id));
    const nextSource = nativeSource(track);
    if (nextSource !== playingSource) {
      playAttempt++;
      playbackError = false;
      resumeAt = 0;
      audio.pause();
      playingSource = nextSource;
      const remote = track.provider === 'audius';
      audio.preload = remote ? 'none' : 'metadata';
      if (nextSource && !remote) audio.src = nextSource;
      else audio.removeAttribute('src');
      audio.load();
    }
    if (!playbackError) playbackStatus(nextSource ? '' : 'Playback unavailable');
    renderTrack(track);
    if (autoplay) playNative();
    notify();
  }

  function arrangeUpcoming(currentIndex = position) {
    const start = Math.max(currentIndex, reached) + 1 + priority.length;
    const upcoming = queue.slice(start);
    if (shuffled) {
      const mix = rankTracks?.(upcoming, { seedTrack }) ?? upcoming;
      queue.splice(start, upcoming.length, ...mix);
    } else {
      upcoming.sort((first, second) => order.get(key(first)) - order.get(key(second)));
      queue.splice(start, upcoming.length, ...upcoming);
    }
  }

  function refreshUpcoming() {
    if (shuffled && expandQueue && current()) {
      const known = new Set(queue.map(key));
      for (const track of trackList(getTracks?.())) {
        const id = key(track);
        if (known.has(id)) continue;
        known.add(id);
        order.set(id, order.size);
        queue.push(track);
      }
    }
    arrangeUpcoming();
  }

  function listeningDuration() {
    return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(listening?.track?.duration) || 0;
  }

  function newListening(track) {
    return { track, seconds: 0, previousTime: null, sampledAt: 0, earnedListen: false };
  }

  function resetSample() {
    if (listening) listening.previousTime = null;
  }

  function sampleListening() {
    if (!listening || !playingSource || audio.seeking || playbackError) return;
    const now = performance.now();
    const time = audio.currentTime;
    const { previousTime, sampledAt } = listening;
    if (previousTime !== null && now > sampledAt && Number.isFinite(time)) {
      const elapsed = time - previousTime;
      const clock = (now - sampledAt) / 1000 * audio.playbackRate;
      if (elapsed > 0 && elapsed <= clock + .12) listening.seconds += elapsed;
    }
    listening.previousTime = time;
    listening.sampledAt = now;
    const duration = listeningDuration();
    if (!listening.earnedListen && listening.seconds >= listenThreshold(duration)) {
      listening.earnedListen = true;
      onListening?.(listening.track, { type: 'listen', listenedSeconds: listening.seconds, duration });
    }
  }

  function reportListening(type) {
    if (!listening || playbackError || !playingSource) return;
    sampleListening();
    onListening?.(listening.track, { type, listenedSeconds: listening.seconds, duration: listeningDuration() });
    listening = null;
  }

  function chooseFromQueue(index) {
    const track = queue[index];
    if (!track) return;
    reportListening('skip');
    seedTrack = track;
    selectFromQueue(index, true);
    if (shuffled) {
      refreshUpcoming();
      refresh();
      notify();
    }
  }

  function selectFromQueue(index, autoplay, promote = shuffled) {
    if (promote && index > reached + 1) {
      const [track] = queue.splice(index, 1);
      index = reached + 1;
      queue.splice(index, 0, track);
    }
    select(index, autoplay);
  }

  function load(track, { autoplay = false, queue: explicitQueue, smart = false, expand = false } = {}) {
    const id = key(track);
    if (id === null) return;
    if (autoplay && !canPlayTrack(track)) {
      onToast?.('This track is unavailable for in-app playback.');
      return;
    }
    if (autoplay) {
      if (current() && key(current()) !== id) reportListening('skip');
      seedTrack = track;
    }
    if (smart && !shuffled) {
      shuffled = true;
      savePreferences();
    }
    const newQueue = Boolean(explicitQueue || !queue.length);
    if (newQueue) {
      queue = trackList(explicitQueue ?? getTracks?.());
      order = new Map(queue.map((candidate, index) => [key(candidate), index]));
      priority = [];
      reached = -1;
      position = -1;
      expandQueue = !explicitQueue || expand;
    }
    if (!order.has(id)) order.set(id, order.size);
    let index = !newQueue && key(current()) === id ? position : queue.findIndex((candidate, index) => index > reached && key(candidate) === id);
    if (index < 0) index = queue.findIndex((candidate) => key(candidate) === id);
    if (index < 0) index = queue.push(track) - 1;
    else queue[index] = track;
    if (newQueue && (shuffled || !explicitQueue)) {
      queue.splice(index, 1);
      queue.unshift(track);
      arrangeUpcoming(0);
      index = 0;
    } else if (index !== position && (shuffled || (expandQueue && autoplay))) {
      // Choosing a previously heard song adds a new occurrence to playback history.
      if (index < position) {
        index = reached + 1;
        queue.splice(index, 0, track);
      }
      selectFromQueue(index, autoplay, true);
      if (shuffled) {
        refreshUpcoming();
        refresh();
        notify();
      }
      return;
    }
    select(index, autoplay);
  }

  function toggle() {
    if (!playingSource) return;
    if (audio.paused || audio.ended || playbackError) {
      if (!seedTrack) {
        seedTrack = current();
        if (shuffled) refreshUpcoming();
      }
      playNative();
    } else {
      playAttempt++;
      audio.pause();
    }
  }

  function append(track) {
    const id = key(track);
    if (id === null || id === key(current())) return;
    if (!canPlayTrack(track)) {
      onToast?.('Only playable tracks can be added to Up next.');
      return;
    }
    if (!current()) {
      load(track, { queue: [track] });
    } else if (!priority.includes(id)) {
      if (!order.has(id)) order.set(id, order.size);
      queue = queue.filter((candidate, index) => index <= reached || key(candidate) !== id);
      // Replay a past track by queuing a fresh occurrence without changing history.
      queue.splice(reached + 1 + priority.length, 0, track);
      priority.push(id);
      refresh();
      notify();
    }
    onToast?.('Added to Up next');
  }

  function showLyrics() {
    if (dialog.open) return;
    lastFocus = document.activeElement;
    setQueueOpen(false);
    layer.hidden = false;
    dialog.showModal();
    one('close-lyrics').focus();
    renderPosition();
    if (lyricButtons[activeLine]) scrollToLine(lyricButtons[activeLine]);
  }

  function hideLyrics() {
    if (!dialog.open) return;
    lyricCredits.open = false;
    dialog.close();
    layer.hidden = true;
    if (lastFocus instanceof HTMLElement && lastFocus.isConnected && lastFocus !== document.body) lastFocus.focus();
    lastFocus = null;
  }

  function closeLyrics() {
    if (navigate) navigate('back');
    else hideLyrics();
  }

  function tick() {
    animation = 0;
    renderPosition();
    if (playingSource && !audio.paused && !audio.ended && !playbackError) animation = requestAnimationFrame(tick);
  }

  function updateAudio() {
    refresh();
    if (!animation && playingSource && !audio.paused && !audio.ended && !playbackError) animation = requestAnimationFrame(tick);
    notify();
  }

  for (const name of ['durationchange', 'seeked', 'timeupdate']) audio.addEventListener(name, renderPosition);
  audio.addEventListener('timeupdate', () => { if (!audio.paused) sampleListening(); });
  audio.addEventListener('seeking', resetSample);
  audio.addEventListener('loadedmetadata', () => {
    if (resumeAt > 0) {
      const seconds = resumeAt;
      resumeAt = 0;
      seek(seconds);
    } else renderPosition();
  });
  audio.addEventListener('play', updateAudio);
  audio.addEventListener('playing', () => {
    resetSample();
    sampleListening();
    playbackStatus();
    updateAudio();
  });
  audio.addEventListener('pause', () => {
    if (!audio.ended) sampleListening();
    resetSample();
    if (!playbackError && playingSource) playbackStatus();
    updateAudio();
  });
  audio.addEventListener('waiting', () => {
    if (current()?.provider === 'audius' && playingSource && !audio.paused && !playbackError) playbackStatus('Buffering…');
  });
  audio.addEventListener('error', () => {
    if (audio.error && audio.error.code !== 1) reportPlaybackError(audio.error);
  });
  audio.addEventListener('ended', () => {
    reportListening('complete');
    if (shuffled) refreshUpcoming();
    const next = adjacent(1);
    if (next >= 0) select(next, true);
    else updateAudio();
  });
  for (const button of all('play')) button.addEventListener('click', toggle);
  for (const button of all('previous')) button.addEventListener('click', () => select(adjacent(-1), true));
  for (const button of all('next')) button.addEventListener('click', () => {
    reportListening('skip');
    if (shuffled) refreshUpcoming();
    select(adjacent(1), true);
  });
  for (const button of all('shuffle')) button.addEventListener('click', () => {
    shuffled = !shuffled;
    if (shuffled && !seedTrack) seedTrack = current();
    refreshUpcoming();
    savePreferences();
    refresh();
    notify();
  });
  audio.addEventListener('volumechange', () => {
    if (audio.volume > 0) unmutedVolume = audio.volume;
    renderVolume();
    savePreferences();
  });
  for (const button of all('mute')) button.addEventListener('click', () => {
    if (audio.volume === 0) {
      audio.volume = unmutedVolume;
      audio.muted = false;
    } else {
      audio.muted = !audio.muted;
    }
    renderVolume();
  });
  for (const range of all('volume')) {
    range.disabled = !supportsVolume;
    if (!supportsVolume) range.title = 'Use your device’s volume controls';
    range.addEventListener('input', () => {
      audio.volume = Number(range.value) / 100;
      audio.muted = false;
      renderVolume();
    });
  }
  for (const name of ['main-position', 'lyric-position']) {
    one(name).addEventListener('input', (event) => seek(Number(event.target.value)));
  }
  for (const name of ['art', 'lyric-art', 'lyric-stage-art', 'lyric-backdrop']) {
    one(name).addEventListener('error', () => { one(name).hidden = true; });
  }
  one('like').addEventListener('click', () => {
    if (current()) toggleLike?.(current());
    refresh();
  });
  one('lyrics').addEventListener('click', () => navigate ? navigate('#lyrics') : showLyrics());
  one('lyric-example').addEventListener('click', () => {
    const example = lyricExample();
    if (!example) return;
    load(example, { autoplay: true });
    one('close-lyrics').focus();
  });
  one('queue').setAttribute('aria-controls', 'ap-queue');
  one('queue').setAttribute('aria-expanded', 'false');
  one('queue').addEventListener('click', () => setQueueOpen(queuePanel.hidden));
  one('close-queue').addEventListener('click', () => {
    setQueueOpen(false);
    one('queue').focus();
  });
  one('close-lyrics').addEventListener('click', closeLyrics);
  one('lyric-motion').addEventListener('click', () => {
    lyricMotion = !lyricMotion;
    renderLyricMotion();
    savePreferences();
  });
  reducedMotion.addEventListener?.('change', renderLyricMotion);
  dialog.addEventListener('click', (event) => {
    if (lyricCredits.open && !lyricCredits.contains(event.target)) lyricCredits.open = false;
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (lyricCredits.open) {
      lyricCredits.open = false;
      one('lyric-credit-toggle').focus();
      return;
    }
    closeLyrics();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || dialog.open) return;
    if (!queuePanel.hidden) {
      setQueueOpen(false);
      one('queue').focus();
    }
  });

  renderVolume();
  renderLyricMotion();
  renderTrack(null);
  return { load, toggle, append, current, showLyrics, hideLyrics, refresh };
}
