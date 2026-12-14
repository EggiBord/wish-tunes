'use strict';

require('./lib/env');

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');

const store = require('./lib/store');
const spotify = require('./lib/spotify');
const ntfy = require('./lib/ntfy');
const djay = require('./lib/djay');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_TTL = 12 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Host access: PIN and signed session cookie
// ---------------------------------------------------------------------------

function readOrCreate(fileName, valueFactory, mode = 0o600) {
  const file = path.join(store.DATA_DIR, fileName);
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch {
    /* not there yet */
  }
  const value = valueFactory();
  try {
    fs.writeFileSync(file, `${value}\n`, { mode });
  } catch (err) {
    console.error('[setup] Datei konnte nicht geschrieben werden:', err.message);
  }
  return value;
}

const ADMIN_PIN =
  process.env.ADMIN_PIN ||
  readOrCreate('admin-pin.txt', () => String(crypto.randomInt(100000, 1000000)));

const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  readOrCreate('session-secret.txt', () => crypto.randomBytes(32).toString('hex'));

const NOTIFY_TOKEN = process.env.NOTIFY_TOKEN || store.state.settings.notifyToken;

// Push to Android through ntfy. The topic is generated once and shown on the
// host page, so it works without setup. NTFY_TOPIC overrides it.
const NTFY_SERVER = ntfy.normalizeServer(process.env.NTFY_SERVER);
const NTFY_TOPIC = (process.env.NTFY_TOPIC || '').trim() || store.state.settings.ntfyTopic;

// djay Pro sends title, artist and playback over OSC (UDP). The Pi listens here.
// 0 turns the listener off.
const DJAY_OSC_PORT = Number(process.env.DJAY_OSC_PORT ?? 9000) || 0;

store.onEvent((event) => {
  ntfy.publish({ server: NTFY_SERVER, topic: NTFY_TOPIC, event }).catch((err) => {
    console.error('[ntfy]', err.message);
  });
});

function hmac(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(String(value)).digest('hex');
}

function safeEqual(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}

function createSession() {
  const expires = Date.now() + SESSION_TTL;
  return `${expires}.${hmac(expires)}`;
}

function isValidSession(raw) {
  if (!raw) return false;
  const [expires, signature] = String(raw).split('.');
  if (!expires || !signature) return false;
  if (Number(expires) < Date.now()) return false;
  return safeEqual(signature, hmac(expires));
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

function setCookie(res, name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path || '/'}`);
  parts.push(`Max-Age=${options.maxAge || 31536000}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure) parts.push('Secure');
  const previous = res.getHeader('Set-Cookie');
  const list = previous ? (Array.isArray(previous) ? previous : [previous]) : [];
  list.push(parts.join('; '));
  res.setHeader('Set-Cookie', list);
}

function clearCookie(res, name, options = {}) {
  setCookie(res, name, '', { maxAge: 0, ...options });
}

function lanAddress() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const addresses of Object.values(nets)) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) candidates.push(address.address);
    }
  }
  // Prefer private home network ranges.
  const preferred = candidates.find(
    (ip) => ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.'),
  );
  return preferred || candidates[0] || '127.0.0.1';
}

// PUBLIC_URL wins (set it to the Tailscale Funnel address). Without it, use
// the address under which the host opened this page, then the LAN address.
function publicBase(req) {
  const configured = (process.env.PUBLIC_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (req && req.get('host')) return `${req.protocol}://${req.get('host')}`;
  return `http://${lanAddress()}:${PORT}`;
}

const buckets = new Map();

function rateLimit(req, key, limit, windowMs, identity) {
  // Guests are limited per anonymous device, not per IP: behind Tailscale
  // Funnel several guests can share one forwarded address.
  const id = `${key}:${identity || req.ip || 'unknown'}`;
  const now = Date.now();
  let bucket = buckets.get(id);
  if (!bucket || bucket.reset < now) {
    bucket = { count: 0, reset: now + windowMs };
    buckets.set(id, bucket);
  }
  bucket.count += 1;
  if (buckets.size > 5000) buckets.clear();
  return bucket.count <= limit;
}

function trackInfo(track) {
  return {
    id: track.id,
    uri: track.uri,
    title: track.title,
    artists: track.artists,
    album: track.album,
    image: track.image,
    durationMs: track.durationMs,
    explicit: track.explicit,
  };
}

// ---------------------------------------------------------------------------
// Spotify data with short caches (guest page polls often)
// ---------------------------------------------------------------------------

let playbackCache = { at: 0, value: { playing: false, track: null, device: null } };
let profileCache = { at: 0, value: null };
let lastSpotifyError = null;

async function currentPlayback(force = false) {
  if (!spotify.isLoggedIn()) {
    return { playing: false, track: null, device: null, progressMs: 0 };
  }
  if (!force && Date.now() - playbackCache.at < 5000) return playbackCache.value;
  try {
    const value = await spotify.getPlayback();
    playbackCache = { at: Date.now(), value };
    lastSpotifyError = null;
    return value;
  } catch (err) {
    lastSpotifyError = err.message;
    playbackCache = {
      at: Date.now(),
      value: { playing: false, track: null, device: null, progressMs: 0 },
    };
    return playbackCache.value;
  }
}

async function currentProfile() {
  if (!spotify.isLoggedIn()) return null;
  if (Date.now() - profileCache.at < 300000) return profileCache.value;
  try {
    const value = await spotify.getProfile();
    profileCache = { at: Date.now(), value };
    return value;
  } catch {
    return profileCache.value;
  }
}

// ---------------------------------------------------------------------------
// Playlist sync
// ---------------------------------------------------------------------------

let syncing = false;
let syncTimer = null;
let lastSyncError = null;

async function syncNow() {
  if (!spotify.isLoggedIn()) {
    const err = new spotify.SpotifyError('Spotify ist nicht verbunden.', 401);
    throw err;
  }
  if (syncing) return { started: false };
  syncing = true;
  try {
    const result = await spotify.syncPlaylist(store.state.wishes);
    store.state.settings.syncError = null;
    lastSyncError = null;
    store.save();
    return result;
  } catch (err) {
    const message =
      err.status === 429
        ? 'Spotify drosselt die Anfragen (429). Bitte später erneut versuchen.'
        : err.message || 'Unbekannter Fehler beim Abgleich.';
    store.state.settings.syncError = message;
    if (lastSyncError !== message) {
      lastSyncError = message;
      store.addEvent({
        type: 'error',
        title: 'Playlist-Abgleich fehlgeschlagen',
        message,
      });
    }
    store.save();
    throw err;
  } finally {
    syncing = false;
  }
}

// djay reported a played track: match it, mark it and drop it from the playlist.
function handleDjayPlayed(track) {
  const wish = djay.matchWish(
    store.state.wishes.filter((w) => !w.playedAt),
    track,
  );
  if (!wish) {
    console.log(`[djay] Gespielt, aber kein Wunsch dazu: ${track.title} – ${track.artist}`);
    return;
  }
  store.markPlayed(wish.id, 'djay');
  store.addEvent({
    type: 'played',
    title: 'Song gespielt',
    message: `${wish.title} – ${wish.artists} ist gelaufen.`,
  });
  scheduleSync();
  console.log(`[djay] Gespielt: ${wish.title} – ${wish.artists}`);
}

function scheduleSync() {
  if (!store.state.settings.autoSync) return;
  if (!spotify.isLoggedIn()) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    syncNow().catch(() => {});
  }, 8000);
  if (typeof syncTimer.unref === 'function') syncTimer.unref();
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = express();
app.disable('x-powered-by');
// Tailscale Funnel terminates TLS on this machine and forwards from loopback.
// Trusting only loopback lets Express read X-Forwarded-For/-Proto safely.
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

const wrap = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

// One anonymous device ID per browser. No login, but one vote per track.
app.use((req, res, next) => {
  req.cookies = parseCookies(req.headers.cookie);
  let deviceId = req.cookies.gwid;
  if (!/^[a-f0-9]{32}$/.test(deviceId || '')) {
    deviceId = crypto.randomBytes(16).toString('hex');
    setCookie(res, 'gwid', deviceId, { maxAge: 31536000 });
  }
  req.deviceId = deviceId;
  req.isAdmin = isValidSession(req.cookies.admin);
  next();
});

function requireAdmin(req, res, next) {
  if (!req.isAdmin) {
    return res.status(401).json({ error: 'unauthorized', message: 'Bitte zuerst anmelden.' });
  }
  next();
}

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: 0 }));

// --- Guest API -------------------------------------------------------------

// djay does not report to Spotify, so its OSC output is the better source.
// Falls back to Spotify when djay is silent.
function djayPlayback() {
  const live = djay.nowPlaying();
  if (!live) return null;
  if (!live.track.image) {
    const wish = djay.matchWish(store.state.wishes, {
      title: live.track.title,
      artist: live.track.artists,
    });
    if (wish && wish.image) live.track.image = wish.image;
  }
  return live;
}

async function guestState(deviceId) {
  const wishes = store
    .sortWishes(store.state.wishes)
    .map((wish, index) => ({ ...store.publicWish(wish, deviceId), rank: index + 1 }));

  return {
    requestsOpen: store.state.settings.requestsOpen,
    wishes,
    nowPlaying: djayPlayback() || (await currentPlayback()),
    spotifyConnected: spotify.isLoggedIn(),
    serverNow: Date.now(),
  };
}

app.get(
  '/api/state',
  wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await guestState(req.deviceId));
  }),
);

app.get(
  '/api/search',
  wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!spotify.isLoggedIn()) {
      return res.status(503).json({
        error: 'spotify_offline',
        message: 'Spotify ist noch nicht verbunden. Bitte an den Gastgeber wenden.',
      });
    }
    if (!rateLimit(req, 'search', 60, 60 * 1000, req.deviceId)) {
      return res.status(429).json({ error: 'rate_limited', message: 'Zu viele Suchen. Kurz warten.' });
    }
    const query = String(req.query.q || '').trim();
    const results = await spotify.searchTracks(query);
    const onList = new Set(store.state.wishes.map((w) => w.id));
    res.json({
      query,
      results: results.map((track) => ({ ...track, onList: onList.has(track.id) })),
    });
  }),
);

app.post(
  '/api/wishes',
  wrap(async (req, res) => {
    if (!store.state.settings.requestsOpen) {
      return res.status(403).json({
        error: 'closed',
        message: 'Die Wunschliste ist gerade geschlossen.',
      });
    }
    if (!rateLimit(req, 'wish', 20, 10 * 60 * 1000, req.deviceId)) {
      return res.status(429).json({
        error: 'rate_limited',
        message: 'Zu viele Wünsche in kurzer Zeit. Bitte später noch einmal.',
      });
    }
    const trackId = String((req.body && req.body.trackId) || '');
    const track = trackInfo(await spotify.getTrack(trackId));
    const result = store.addWish(track);
    if (result.existing) {
      return res.status(409).json({
        error: 'duplicate',
        message: 'Dieser Song steht schon auf der Liste. Gib ihm deine Stimme!',
      });
    }
    // Your own wish counts as your vote.
    store.voteWish(track.id, req.deviceId, 1);
    scheduleSync();
    res.json({ ok: true, wish: store.publicWish(store.findWish(track.id), req.deviceId) });
  }),
);

app.post(
  '/api/wishes/:id/vote',
  wrap(async (req, res) => {
    if (!store.state.settings.requestsOpen) {
      return res.status(403).json({
        error: 'closed',
        message: 'Die Wunschliste ist gerade geschlossen.',
      });
    }
    if (!rateLimit(req, 'vote', 400, 10 * 60 * 1000, req.deviceId)) {
      return res.status(429).json({
        error: 'rate_limited',
        message: 'Zu viele Stimmen in kurzer Zeit. Bitte kurz warten.',
      });
    }
    const value = Number(req.body && req.body.value);
    if (![1, -1, 0].includes(value)) {
      return res.status(400).json({ error: 'invalid_vote', message: 'Ungültige Stimme.' });
    }
    const wish = store.voteWish(String(req.params.id), req.deviceId, value);
    if (!wish) {
      return res.status(404).json({ error: 'not_found', message: 'Dieser Wunsch existiert nicht mehr.' });
    }
    scheduleSync();
    res.json({ ok: true, wish: store.publicWish(wish, req.deviceId) });
  }),
);

app.get(
  '/api/notifications',
  (req, res) => {
    if (!safeEqual(String(req.query.token || ''), NOTIFY_TOKEN)) {
      return res.status(401).json({ error: 'unauthorized', message: 'Token fehlt oder ist falsch.' });
    }
    const after = Number(req.query.after) || 0;
    res.set('Cache-Control', 'no-store');
    res.json(store.eventsSince(after));
  },
);

app.get(
  '/api/qr.png',
  wrap(async (req, res) => {
    const size = Math.min(2048, Math.max(200, Number(req.query.size) || 640));
    const png = await QRCode.toBuffer(publicBase(req), {
      type: 'png',
      width: size,
      margin: 2,
      color: { dark: '#0b2b20', light: '#ffffff' },
    });
    res.set('Cache-Control', 'no-store');
    res.type('png').send(png);
  }),
);

// Address of the guest page, used by the printable flyer.
app.get('/api/info', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ publicUrl: publicBase(req) });
});

// --- Admin API -------------------------------------------------------------

app.post('/api/admin/login', (req, res) => {
  if (!rateLimit(req, 'login', 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Zu viele Versuche. Bitte warten.' });
  }
  const pin = String((req.body && req.body.pin) || '');
  if (!safeEqual(pin, ADMIN_PIN)) {
    return res.status(401).json({ error: 'wrong_pin', message: 'Die PIN ist falsch.' });
  }
  setCookie(res, 'admin', createSession(), {
    maxAge: SESSION_TTL / 1000,
    secure: req.secure,
  });
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  clearCookie(res, 'admin', { secure: req.secure });
  res.json({ ok: true });
});

app.get(
  '/api/admin/state',
  requireAdmin,
  wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const settings = store.state.settings;
    const profile = await currentProfile();
    const wishCount = store.state.wishes.length;

    res.json({
      ok: true,
      spotify: {
        configured: spotify.isConfigured(),
        connected: spotify.isLoggedIn(),
        demo: spotify.MOCK,
        profile,
        error: lastSpotifyError,
        playlist: {
          id: settings.playlistId,
          url: settings.playlistUrl,
          name: settings.playlistName,
          lastSyncAt: settings.lastSyncAt,
          syncError: settings.syncError,
          syncing,
        },
        redirectUri: spotify.REDIRECT_URI,
      },
      wishes: store
        .sortWishes(store.state.wishes)
        .map((wish, index) => ({ ...store.publicWish(wish, req.deviceId), rank: index + 1 })),
      settings: {
        requestsOpen: settings.requestsOpen,
        autoSync: settings.autoSync,
        djayAuto: settings.djayAuto,
        wishCount,
        playedCount: store.state.wishes.filter((w) => w.playedAt).length,
      },
      djay: djay.status(),
      notify: {
        token: NOTIFY_TOKEN,
        endpoint: `${publicBase(req)}/api/notifications`,
        publicUrl: publicBase(req),
        ntfy: {
          server: NTFY_SERVER,
          topic: NTFY_TOPIC,
          url: ntfy.topicUrl(NTFY_SERVER, NTFY_TOPIC),
        },
      },
      events: store.eventsSince(0).events.slice(-40).reverse(),
    });
  }),
);

app.post(
  '/api/admin/sync',
  requireAdmin,
  wrap(async (req, res) => {
    const result = await syncNow();
    res.json({ ok: true, ...result });
  }),
);

app.post(
  '/api/admin/playlist/new',
  requireAdmin,
  wrap(async (req, res) => {
    store.state.settings.playlistId = null;
    store.state.settings.playlistUrl = null;
    store.state.settings.playlistName = null;
    store.save();
    const result = await syncNow();
    res.json({ ok: true, ...result, url: store.state.settings.playlistUrl });
  }),
);

app.post(
  '/api/admin/wishes',
  requireAdmin,
  wrap(async (req, res) => {
    const trackId = String((req.body && req.body.trackId) || '');
    const track = trackInfo(await spotify.getTrack(trackId));
    const result = store.addWish(track);
    if (result.existing) {
      return res.status(409).json({ error: 'duplicate', message: 'Dieser Song steht schon auf der Liste.' });
    }
    scheduleSync();
    res.json({ ok: true, wish: store.publicWish(store.findWish(track.id), req.deviceId) });
  }),
);

app.delete(
  '/api/admin/wishes/:id',
  requireAdmin,
  (req, res) => {
    const removed = store.removeWish(String(req.params.id));
    if (!removed) {
      return res.status(404).json({ error: 'not_found', message: 'Wunsch nicht gefunden.' });
    }
    scheduleSync();
    res.json({ ok: true });
  },
);

// Mark a wish as played (or take the mark back). Played songs leave the
// playlist but stay on the list as a record.
app.post('/api/admin/wishes/:id/played', requireAdmin, (req, res) => {
  const id = String(req.params.id);
  const played = Boolean(req.body && req.body.played);
  const wish = played ? store.markPlayed(id, 'host') : store.unmarkPlayed(id);
  if (!wish) {
    return res.status(404).json({ error: 'not_found', message: 'Wunsch nicht gefunden.' });
  }
  scheduleSync();
  res.json({ ok: true, wish: store.publicWish(wish, req.deviceId) });
});

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const settings = store.state.settings;
  const body = req.body || {};
  if (typeof body.requestsOpen === 'boolean') settings.requestsOpen = body.requestsOpen;
  if (typeof body.autoSync === 'boolean') settings.autoSync = body.autoSync;
  if (typeof body.djayAuto === 'boolean') {
    settings.djayAuto = body.djayAuto;
    djay.setEnabled(body.djayAuto);
  }
  store.save();
  res.json({ ok: true });
});

app.post(
  '/api/admin/auth-code',
  requireAdmin,
  wrap(async (req, res) => {
    const input = String((req.body && req.body.url) || '').trim();
    let code = null;
    try {
      code = new URL(input).searchParams.get('code');
    } catch {
      const match = input.match(/[?&]code=([^&\s]+)/);
      code = match ? decodeURIComponent(match[1]) : null;
    }
    if (!code) {
      return res.status(400).json({
        error: 'no_code',
        message: 'In der eingefügten Adresse ist kein Spotify-Code (code=...) enthalten.',
      });
    }
    await spotify.exchangeCode(code);
    res.json({ ok: true });
  }),
);

// The OAuth state lives on the server, not in a cookie: the callback host
// (127.0.0.1) can differ from the host where the login started.
let oauthState = null;

app.get('/auth/login', (req, res) => {
  if (!req.isAdmin) return res.redirect('/admin');
  if (!spotify.isConfigured()) return res.redirect('/admin?error=not_configured');
  oauthState = { value: crypto.randomBytes(16).toString('hex'), at: Date.now() };
  res.redirect(spotify.authUrl(oauthState.value));
});

app.get(
  '/auth/callback',
  wrap(async (req, res) => {
    const expected = oauthState && Date.now() - oauthState.at < 600000 ? oauthState.value : null;
    if (!expected || expected !== req.query.state) {
      return res.redirect('/admin?error=state');
    }
    oauthState = null;
    if (!req.query.code) return res.redirect('/admin?error=denied');
    try {
      await spotify.exchangeCode(String(req.query.code));
      res.redirect('/admin?spotify=ok');
    } catch (err) {
      console.error('[spotify] Login fehlgeschlagen:', err.message);
      res.redirect('/admin?error=exchange');
    }
  }),
);

// --- errors ---------------------------------------------------------------

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'not_found', message: 'Unbekannter Aufruf.' });
  }
  res.status(404).send('Nicht gefunden');
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err instanceof spotify.SpotifyError ? err.status || 502 : 500;
  const message = err.message || 'Interner Fehler.';
  if (!(err instanceof spotify.SpotifyError) || status >= 500) {
    console.error('[server]', err);
  }
  if (req.path.startsWith('/api/')) {
    return res.status(status < 400 ? 500 : status).json({
      error: err instanceof spotify.SpotifyError ? 'spotify_error' : 'server_error',
      message,
    });
  }
  res.status(500).send('Interner Fehler');
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

const server = app.listen(PORT, HOST, () => {
  console.log('');
  console.log('🎄  wish-tunes läuft');
  console.log(`    Gäste:     ${publicBase(null)}/`);
  console.log(`    Gastgeber: ${publicBase(null)}/admin`);
  console.log(`    QR-Code:   ${publicBase(null)}/api/qr.png`);
  console.log(`    Spotify-Redirect: ${spotify.REDIRECT_URI}`);
  console.log(`    Push (ntfy): ${ntfy.topicUrl(NTFY_SERVER, NTFY_TOPIC)}`);
  djay.setEnabled(store.state.settings.djayAuto);
  djay.start({ port: DJAY_OSC_PORT, onTrackPlayed: handleDjayPlayed });
  if (spotify.MOCK) {
    console.log('    Demo-Modus aktiv (SPOTIFY_MOCK=1): Spotify-Aufrufe werden simuliert.');
  } else if (!spotify.isConfigured()) {
    console.log('    Spotify ist noch nicht eingerichtet (SPOTIFY_CLIENT_ID/SECRET in .env fehlen).');
  } else if (!spotify.isLoggedIn()) {
    console.log('    Spotify ist noch nicht verbunden. Auf der Gastgeber-Seite anmelden.');
  }
  if (spotify.isLoggedIn() && store.state.settings.autoSync) {
    setTimeout(() => {
      syncNow().catch(() => {});
    }, 4000);
  }
});

function shutdown(signal) {
  console.log(`\n[server] ${signal} – Daten werden gespeichert …`);
  store.flush();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  console.error('[server] Unerwarteter Fehler:', err);
  store.flush();
});
