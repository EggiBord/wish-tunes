'use strict';

// Spotify Web API client for a single host account.
// Uses the authorization code flow; the refresh token is stored in data/tokens.json.
// API changes from February 2026 are respected: playlist items live at /items,
// search returns at most 10 results per request.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const store = require('./store');

const ACCOUNTS = process.env.SPOTIFY_ACCOUNTS_BASE || 'https://accounts.spotify.com';
const API = process.env.SPOTIFY_API_BASE || 'https://api.spotify.com/v1';
const MOCK = process.env.SPOTIFY_MOCK === '1';

const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || '';
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const REDIRECT_URI =
  process.env.SPOTIFY_REDIRECT_URI ||
  (PUBLIC_URL
    ? `${PUBLIC_URL}/auth/callback`
    : `http://127.0.0.1:${PORT}/auth/callback`);
const MARKET = process.env.SPOTIFY_MARKET || 'DE';
const PLAYLIST_NAME = process.env.PLAYLIST_NAME || 'wish-tunes';

const SCOPES = [
  'playlist-modify-private',
  'playlist-modify-public',
  'user-read-playback-state',
];

const TOKEN_FILE = path.join(store.DATA_DIR, 'tokens.json');

class SpotifyError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.name = 'SpotifyError';
    this.status = status;
    this.body = body;
  }
}

function isConfigured() {
  return MOCK || Boolean(CLIENT_ID && CLIENT_SECRET);
}

let tokens = null;

function loadTokens() {
  try {
    tokens = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
    if (!tokens || !tokens.refresh_token) tokens = null;
  } catch {
    tokens = null;
  }
}

function saveTokens(next) {
  tokens = next;
  try {
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  } catch (err) {
    console.error('[spotify] Token konnte nicht gespeichert werden:', err.message);
  }
}

loadTokens();

function isLoggedIn() {
  return MOCK || Boolean(tokens && tokens.refresh_token);
}

function authUrl(state) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: SCOPES.join(' '),
    state,
    show_dialog: 'false',
  });
  return `${ACCOUNTS}/authorize?${params.toString()}`;
}

function basicAuth() {
  return 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
}

async function requestToken(body) {
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(),
    },
    body: new URLSearchParams(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok || !data || !data.access_token) {
    const reason = data && (data.error_description || data.error);
    throw new SpotifyError(
      reason ? `Spotify-Login fehlgeschlagen: ${reason}` : `Spotify-Login fehlgeschlagen (HTTP ${res.status})`,
      res.status,
      data,
    );
  }
  return data;
}

async function exchangeCode(code) {
  const data = await requestToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
  });
  saveTokens({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000 - 30_000,
    scope: data.scope || '',
    connected_at: Date.now(),
  });
  profileCache = null;
  return tokens;
}

async function refreshToken() {
  if (!tokens || !tokens.refresh_token) {
    throw new SpotifyError('Spotify ist nicht verbunden.', 401);
  }
  const data = await requestToken({
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
  });
  saveTokens({
    ...tokens,
    access_token: data.access_token,
    refresh_token: data.refresh_token || tokens.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000 - 30_000,
    scope: data.scope || tokens.scope || '',
  });
  return tokens.access_token;
}

async function accessToken(forceRefresh = false) {
  if (!tokens) throw new SpotifyError('Spotify ist nicht verbunden.', 401);
  if (!forceRefresh && tokens.access_token && tokens.expires_at > Date.now()) {
    return tokens.access_token;
  }
  return refreshToken();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(pathname, options = {}, attempt = 0) {
  const token = await accessToken(attempt > 0);
  const headers = { Authorization: `Bearer ${token}` };
  let body;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${API}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body,
  });

  if (res.status === 401 && attempt === 0) {
    return api(pathname, options, attempt + 1);
  }
  if (res.status === 429 && attempt < 2) {
    const wait = Number(res.headers.get('retry-after')) || 2;
    await sleep(wait * 1000);
    return api(pathname, options, attempt + 1);
  }
  if (res.status === 204) return null;

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message =
      (data && data.error && (data.error.message || data.error)) ||
      `Spotify meldet einen Fehler (HTTP ${res.status}).`;
    throw new SpotifyError(String(message), res.status, data);
  }
  return data;
}

function mapTrack(track) {
  if (!track || track.type === 'episode') return null;
  return {
    id: track.id,
    uri: track.uri,
    title: track.name,
    artists: (track.artists || []).map((a) => a.name).join(', '),
    album: track.album ? track.album.name : '',
    image:
      (track.album && track.album.images && track.album.images.length
        ? track.album.images[Math.min(1, track.album.images.length - 1)].url
        : null) || null,
    durationMs: track.duration_ms || 0,
    explicit: Boolean(track.explicit),
  };
}

const trackCache = new Map();

async function getTrack(id) {
  if (!/^[A-Za-z0-9]{10,40}$/.test(id || '')) {
    throw new SpotifyError('Ungültige Track-ID.', 400);
  }
  if (MOCK) {
    const track = MOCK_CATALOG.find((t) => t.id === id);
    if (!track) throw new SpotifyError('Track nicht gefunden.', 404);
    return track;
  }
  if (trackCache.has(id)) return trackCache.get(id);
  const data = await api(`/tracks/${encodeURIComponent(id)}`);
  const track = mapTrack(data);
  if (!track) throw new SpotifyError('Das ist kein abspielbarer Song.', 400);
  trackCache.set(id, track);
  if (trackCache.size > 500) trackCache.delete(trackCache.keys().next().value);
  return track;
}

let searchCache = { key: '', at: 0, value: [] };

async function searchTracks(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return [];
  if (MOCK) {
    const needle = q.toLowerCase();
    return MOCK_CATALOG.filter(
      (t) =>
        t.title.toLowerCase().includes(needle) ||
        t.artists.toLowerCase().includes(needle),
    ).slice(0, 10);
  }
  const key = q.toLowerCase();
  if (searchCache.key === key && Date.now() - searchCache.at < 60_000) {
    return searchCache.value;
  }
  const params = new URLSearchParams({
    q,
    type: 'track',
    limit: '10',
    market: MARKET,
  });
  const data = await api(`/search?${params.toString()}`);
  const items = (data && data.tracks && data.tracks.items) || [];
  const results = items.map(mapTrack).filter(Boolean);
  searchCache = { key, at: Date.now(), value: results };
  return results;
}

let profileCache = null;

async function getProfile() {
  if (MOCK) return { id: 'demo', name: 'Demo-Gastgeber' };
  if (!isLoggedIn()) return null;
  if (profileCache && Date.now() - profileCache.at < 300_000) return profileCache.value;
  const me = await api('/me');
  const value = { id: me.id, name: me.display_name || me.id };
  profileCache = { at: Date.now(), value };
  return value;
}

// An existing playlist follows the name from PLAYLIST_NAME, so a rename in the
// .env also reaches the playlist that is already in the Spotify account.
async function renamePlaylistIfNeeded(id) {
  const settings = store.state.settings;
  if (MOCK || settings.playlistName === PLAYLIST_NAME) return;
  try {
    await api(`/playlists/${id}`, {
      method: 'PUT',
      body: { name: PLAYLIST_NAME },
    });
    settings.playlistName = PLAYLIST_NAME;
    store.save();
  } catch (err) {
    console.warn('[spotify] Playlist umbenennen fehlgeschlagen:', err.message);
  }
}

async function ensurePlaylist() {
  const settings = store.state.settings;
  if (settings.playlistId) {
    await renamePlaylistIfNeeded(settings.playlistId);
    return { id: settings.playlistId, url: settings.playlistUrl };
  }
  if (MOCK) {
    settings.playlistId = 'demoPlaylistId';
    settings.playlistUrl = 'https://open.spotify.com/playlist/demoPlaylistId';
    settings.playlistName = PLAYLIST_NAME;
    store.save();
    return { id: settings.playlistId, url: settings.playlistUrl };
  }
  const playlist = await api('/me/playlists', {
    method: 'POST',
    body: {
      name: PLAYLIST_NAME,
      description:
        'Musikwünsche der Gäste, sortiert nach Stimmen. Wird von wish-tunes automatisch aktualisiert.',
      public: false,
    },
  });
  settings.playlistId = playlist.id;
  settings.playlistUrl =
    (playlist.external_urls && playlist.external_urls.spotify) || null;
  settings.playlistName = playlist.name || PLAYLIST_NAME;
  store.save();
  return { id: settings.playlistId, url: settings.playlistUrl };
}

// Played songs stay off the playlist. The list keeps them as a record.
function sortedUris(wishes) {
  return store
    .sortWishes(wishes)
    .filter((w) => !w.playedAt)
    .map((w) => w.uri || `spotify:track:${w.id}`)
    .filter(Boolean);
}

async function syncPlaylist(wishes) {
  const settings = store.state.settings;
  const uris = sortedUris(wishes);

  if (MOCK) {
    await ensurePlaylist();
    settings.lastSyncAt = Date.now();
    settings.syncError = null;
    store.save();
    return { total: uris.length };
  }

  const playlist = await ensurePlaylist();
  const chunks = [];
  for (let i = 0; i < uris.length; i += 100) chunks.push(uris.slice(i, i + 100));

  // Replace the first 100 items, then append the rest. This rewrites the order
  // so that the Spotify playlist matches the vote ranking.
  await api(`/playlists/${playlist.id}/items`, {
    method: 'PUT',
    body: { uris: chunks[0] || [] },
  });
  for (let i = 1; i < chunks.length; i += 1) {
    await api(`/playlists/${playlist.id}/items`, {
      method: 'POST',
      body: { uris: chunks[i] },
    });
  }

  settings.lastSyncAt = Date.now();
  settings.syncError = null;
  store.save();
  return { total: uris.length };
}

async function getPlayback() {
  // The app only shows what is playing. It does not control playback.
  if (MOCK) return { playing: false, track: null, device: null, progressMs: 0 };
  const data = await api('/me/player');
  if (!data || !data.item) {
    return { playing: false, track: null, device: null, progressMs: 0 };
  }
  return {
    playing: Boolean(data.is_playing),
    track: mapTrack(data.item),
    device: data.device ? data.device.name : null,
    progressMs: data.progress_ms || 0,
  };
}

// ---------------------------------------------------------------------------
// Demo mode: lets the app run and be tested without Spotify credentials.
// ---------------------------------------------------------------------------

const MOCK_CATALOG = [
  ['All I Want for Christmas Is You', 'Mariah Carey', 'Merry Christmas'],
  ['Last Christmas', 'Wham!', 'Last Christmas'],
  ['Driving Home for Christmas', 'Chris Rea', 'New Light Through Old Windows'],
  ['White Christmas', 'Bing Crosby', 'White Christmas'],
  ['Rockin’ Around the Christmas Tree', 'Brenda Lee', 'Merry Christmas from Brenda Lee'],
  ['Feliz Navidad', 'José Feliciano', 'Feliz Navidad'],
  ['Do They Know It’s Christmas?', 'Band Aid', 'Do They Know It’s Christmas?'],
  ['Let It Snow! Let It Snow! Let It Snow!', 'Frank Sinatra', 'A Jolly Christmas'],
  ['Underneath the Tree', 'Kelly Clarkson', 'Wrapped in Red'],
  ['It’s Beginning to Look a Lot Like Christmas', 'Michael Bublé', 'Christmas'],
  ['Santa Tell Me', 'Ariana Grande', 'Santa Tell Me'],
  ['Christmas Time', 'Bryan Adams', 'Christmas Time'],
].map(([title, artists, album], index) => ({
  id: `mock${String(index + 1).padStart(10, '0')}`,
  uri: `spotify:track:mock${String(index + 1).padStart(10, '0')}`,
  title,
  artists,
  album,
  image: null,
  durationMs: 180000 + index * 7000,
  explicit: false,
}));

module.exports = {
  SpotifyError,
  REDIRECT_URI,
  PLAYLIST_NAME,
  isConfigured,
  isLoggedIn,
  authUrl,
  exchangeCode,
  getProfile,
  searchTracks,
  getTrack,
  ensurePlaylist,
  syncPlaylist,
  getPlayback,
  MOCK,
};
