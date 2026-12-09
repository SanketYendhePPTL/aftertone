const historyLimit = 120;
const featureWeights = { artist: 4, genre: 2.5, mood: 1.6, language: 1.2 };
const feedbackWeights = { listen: 1, complete: 1.35, skip: -.24 };
const features = Object.keys(featureWeights);

function browserStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function trackId(track) {
  const id = track?.id;
  return typeof id === 'string' && id.trim() && id.length <= 180 ? id : '';
}

function tagsFor(track) {
  const tags = {};
  for (const feature of features) {
    const value = track?.[feature];
    if (typeof value !== 'string') continue;
    const tag = value.normalize('NFKD').replace(/\p{Diacritic}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 160);
    if (tag) tags[feature] = tag;
  }
  return tags;
}

function readHistory(storage, key) {
  if (!key) return [];
  try {
    const stored = JSON.parse(storage?.getItem(key));
    if (!Array.isArray(stored)) return [];
    return stored.slice(0, historyLimit).flatMap(event => {
      const id = trackId(event);
      if (!id || typeof event.type !== 'string' || !Object.hasOwn(feedbackWeights, event.type)
        || !Number.isFinite(event.at) || event.at < 0) return [];
      return [{ id, type: event.type, at: event.at, tags: tagsFor(event.tags) }];
    });
  } catch { return []; }
}

const validDuration = value => Number.isFinite(value) && value > 0;

export function listenThreshold(duration) {
  return validDuration(duration) ? Math.min(20, duration * .22) : 20;
}

function resultLimit(limit, length) {
  return Number.isFinite(limit) ? Math.min(length, Math.max(0, Math.floor(limit))) : length;
}

function affinityScores(history, likedTracks, seedTrack) {
  const scores = Object.fromEntries(features.map(feature => [feature, new Map()]));
  function add(tags, weight) {
    for (const feature of features) {
      const tag = tags[feature];
      if (!tag) continue;
      const values = scores[feature];
      values.set(tag, (values.get(tag) ?? 0) + weight);
    }
  }

  let listens = 0;
  history.forEach(({ tags, type }, index) => {
    if (type !== 'skip') listens++;
    const weight = feedbackWeights[type] * Math.max(.24, 1 - index / historyLimit);
    add(tags, weight);
  });
  for (const track of likedTracks) add(tagsFor(track), .65);
  if (seedTrack) add(tagsFor(seedTrack), .65 / (1 + Math.min(listens, 3) * .4));
  return scores;
}

function varyOrder(sorted, limit) {
  const picks = [];
  const artists = new Map();
  const genres = new Map();
  const variedCount = Math.min(limit, 32);
  while (picks.length < variedCount) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < sorted.length; i++) {
      const { tags, score } = sorted[i];
      const sameArtist = Math.min(7, (artists.get(tags.artist) ?? 0) * 2.3);
      const sameGenre = Math.min(2.2, (genres.get(tags.genre) ?? 0) * .55);
      const adjusted = score - sameArtist - sameGenre;
      if (adjusted <= bestScore) continue;
      bestIndex = i;
      bestScore = adjusted;
    }
    const [candidate] = sorted.splice(bestIndex, 1);
    if (candidate.tags.artist) artists.set(candidate.tags.artist, (artists.get(candidate.tags.artist) ?? 0) + 1);
    if (candidate.tags.genre) genres.set(candidate.tags.genre, (genres.get(candidate.tags.genre) ?? 0) + 1);
    picks.push(candidate.track);
  }
  return picks.concat(sorted.slice(0, limit - picks.length).map(candidate => candidate.track));
}

export function createTaste({ userId, storage = browserStorage(), now = Date.now } = {}) {
  const key = typeof userId === 'string' && userId.trim() ? `aftertone-taste:v1:${userId}` : '';
  const history = readHistory(storage, key);

  function record(track, { type, listenedSeconds, duration = track?.duration } = {}) {
    const id = trackId(track);
    if (!id || typeof type !== 'string' || !Object.hasOwn(feedbackWeights, type)
      || !Number.isFinite(listenedSeconds) || listenedSeconds <= 0) return false;
    const threshold = listenThreshold(duration);
    if (type === 'listen' && listenedSeconds < threshold) return false;
    if (type === 'skip' && listenedSeconds >= threshold) return false;
    if (type === 'complete' && listenedSeconds < (validDuration(duration) ? duration * .7 : threshold)) return false;
    const at = now();
    if (!Number.isFinite(at) || at < 0) return false;
    history.unshift({ id, type, at, tags: tagsFor(track) });
    history.length = Math.min(history.length, historyLimit);
    if (key) {
      try { storage?.setItem(key, JSON.stringify(history)); } catch { /* Keep this session's feedback in memory. */ }
    }
    return true;
  }

  function recents(limit = 20) {
    const played = new Map();
    for (const { id, type, at } of history) {
      if (type !== 'skip' && !played.has(id)) played.set(id, { id, playedAt: at });
    }
    return [...played.values()].slice(0, resultLimit(limit, played.size));
  }

  function rank(tracks, { likedTracks = [], seedTrack, limit } = {}) {
    const candidates = Array.from(tracks ?? []);
    const count = resultLimit(limit, candidates.length);
    const likes = [...new Map(Array.from(likedTracks, track => [trackId(track), track]).filter(([id]) => id)).values()];
    if (count === 0 || candidates.length < 2 || (!history.length && !likes.length && !seedTrack)) return candidates.slice(0, count);

    const affinity = affinityScores(history, likes, seedTrack);
    const likedIds = new Set(likes.map(trackId));
    const recentPenalty = new Map(recents(12).map(({ id }, index) => [id, 8 - index * .55]));
    const latest = new Map();
    history.forEach(({ id, type }, index) => {
      if (!latest.has(id)) latest.set(id, type === 'skip' ? 25 - Math.min(index, 24) * .35 : 0);
    });

    const sorted = candidates.map((track, index) => {
      const id = trackId(track);
      const tags = tagsFor(track);
      let score = (likedIds.has(id) ? 3 : 0) - (recentPenalty.get(id) ?? 0) - (latest.get(id) ?? 0);
      for (const feature of features) {
        const weight = affinity[feature].get(tags[feature]) ?? 0;
        score += featureWeights[feature] * Math.max(-.8, Math.min(2.2, weight));
      }
      return { track, tags, score, index };
    }).sort((a, b) => b.score - a.score || a.index - b.index);
    return varyOrder(sorted, count);
  }

  return { record, rank, recents };
}
