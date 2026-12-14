'use strict';

// Persistence for wishes and settings. One JSON file, written atomically.
// No native modules, so it runs on any Raspberry Pi Node.js installation.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');

fs.mkdirSync(DATA_DIR, { recursive: true });

const STATE_FILE = path.join(DATA_DIR, 'state.json');

function defaults() {
  return {
    wishes: [],
    events: [],
    nextEventId: 1,
    settings: {
      requestsOpen: true,
      autoSync: true,
      djayAuto: true,
      playlistId: null,
      playlistUrl: null,
      playlistName: null,
      lastSyncAt: null,
      syncError: null,
      notifyToken: crypto.randomBytes(12).toString('hex'),
      ntfyTopic: `wish-tunes-${crypto.randomBytes(16).toString('hex')}`,
    },
  };
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const base = defaults();
    const settings = { ...base.settings, ...(raw.settings || {}) };
    if (!settings.notifyToken) settings.notifyToken = base.settings.notifyToken;
    if (!settings.ntfyTopic) settings.ntfyTopic = base.settings.ntfyTopic;
    return {
      ...base,
      ...raw,
      settings,
      wishes: Array.isArray(raw.wishes) ? raw.wishes : [],
      events: Array.isArray(raw.events) ? raw.events : [],
      nextEventId: Number(raw.nextEventId) || (raw.events || []).reduce((max, e) => Math.max(max, e.id || 0), 0) + 1,
    };
  } catch {
    return defaults();
  }
}

const state = load();

let writeTimer = null;

function writeNow() {
  try {
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.error('[store] Speichern fehlgeschlagen:', err.message);
  }
}

function save() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    writeNow();
  }, 100);
  if (typeof writeTimer.unref === 'function') writeTimer.unref();
}

function flush() {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  writeNow();
}

function scoreOf(wish) {
  let score = 0;
  for (const value of Object.values(wish.voters || {})) score += value;
  return score;
}

// Played songs stay in the list as a record, but drop to the bottom.
function sortWishes(list) {
  return [...list].sort((a, b) => {
    const played = Number(Boolean(a.playedAt)) - Number(Boolean(b.playedAt));
    if (played !== 0) return played;
    const diff = scoreOf(b) - scoreOf(a);
    if (diff !== 0) return diff;
    return (a.addedAt || 0) - (b.addedAt || 0);
  });
}

function publicWish(wish, deviceId) {
  const voters = wish.voters || {};
  return {
    id: wish.id,
    uri: wish.uri,
    title: wish.title,
    artists: wish.artists,
    album: wish.album || '',
    image: wish.image || null,
    durationMs: wish.durationMs || 0,
    explicit: Boolean(wish.explicit),
    addedAt: wish.addedAt,
    played: Boolean(wish.playedAt),
    playedAt: wish.playedAt || null,
    score: scoreOf(wish),
    votes: Object.keys(voters).length,
    myVote: (deviceId && voters[deviceId]) || 0,
  };
}

function findWish(id) {
  return state.wishes.find((w) => w.id === id) || null;
}

function addWish(track) {
  const existing = findWish(track.id);
  if (existing) return { wish: existing, existing: true };

  const wish = {
    id: track.id,
    uri: track.uri || `spotify:track:${track.id}`,
    title: track.title,
    artists: track.artists,
    album: track.album || '',
    image: track.image || null,
    durationMs: track.durationMs || 0,
    explicit: Boolean(track.explicit),
    addedAt: Date.now(),
    voters: {},
  };
  state.wishes.push(wish);
  save();
  addEvent({
    type: 'wish',
    title: 'Neuer Musikwunsch',
    message: `${wish.title} – ${wish.artists}`,
  });
  return { wish, existing: false };
}

function voteWish(id, deviceId, value) {
  const wish = findWish(id);
  if (!wish) return null;

  const topBefore = (sortWishes(state.wishes)[0] || {}).id;

  if (!wish.voters) wish.voters = {};
  if (value === 0) delete wish.voters[deviceId];
  else wish.voters[deviceId] = value > 0 ? 1 : -1;
  save();

  const topAfter = (sortWishes(state.wishes)[0] || {}).id;
  if (topAfter && topAfter !== topBefore && state.wishes.length > 1) {
    const top = findWish(topAfter);
    addEvent({
      type: 'top',
      title: 'Neue Nummer 1',
      message: `${top.title} – ${top.artists} steht jetzt ganz oben.`,
    });
  }
  return wish;
}

// A played song leaves the playlist but stays on the list as a record.
function markPlayed(id, source = 'host') {
  const wish = findWish(id);
  if (!wish || wish.playedAt) return wish;
  wish.playedAt = Date.now();
  wish.playedSource = source;
  save();
  return wish;
}

function unmarkPlayed(id) {
  const wish = findWish(id);
  if (!wish) return null;
  delete wish.playedAt;
  delete wish.playedSource;
  save();
  return wish;
}

function removeWish(id) {
  const index = state.wishes.findIndex((w) => w.id === id);
  if (index === -1) return null;
  const [removed] = state.wishes.splice(index, 1);
  save();
  return removed;
}

function clearWishes() {
  const count = state.wishes.length;
  state.wishes = [];
  save();
  return count;
}

const eventListeners = [];

// Called for every new event, e.g. to send a push message.
function onEvent(listener) {
  if (typeof listener === 'function') eventListeners.push(listener);
}

function addEvent({ type, title, message }) {
  const event = {
    id: state.nextEventId++,
    type: type || 'info',
    title,
    message,
    at: Date.now(),
  };
  state.events.push(event);
  if (state.events.length > 300) state.events.splice(0, state.events.length - 300);
  save();
  for (const listener of eventListeners) {
    try {
      listener(event);
    } catch {
      // A listener must never stop the wish from being stored.
    }
  }
  return event;
}

function eventsSince(afterId) {
  return {
    latest: state.nextEventId - 1,
    events: state.events.filter((e) => e.id > afterId),
  };
}

// Persist once so generated values (e.g. the notification token) stay stable
// across restarts.
save();

module.exports = {
  DATA_DIR,
  state,
  save,
  flush,
  scoreOf,
  sortWishes,
  publicWish,
  findWish,
  addWish,
  voteWish,
  markPlayed,
  unmarkPlayed,
  removeWish,
  clearWishes,
  addEvent,
  onEvent,
  eventsSince,
};
