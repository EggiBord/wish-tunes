'use strict';

const ui = {
  data: null,
  loading: false,
  loggedIn: false,
  wishTitles: new Map(),
};

const $ = (selector) => document.querySelector(selector);
const T = (de, en) => (window.wt ? window.wt.t(de, en) : de);
const locale = () => (window.wt && window.wt.lang() === 'en' ? 'en-GB' : 'de-DE');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let toastTimer = null;

function toast(message, kind) {
  const node = $('#toast');
  node.textContent = message;
  node.className = `toast${kind ? ` ${kind}` : ''}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 4200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || T('Das hat nicht geklappt.', 'That did not work.'));
    error.status = response.status;
    throw error;
  }
  return data;
}

function fmtTime(timestamp) {
  if (!timestamp) return '–';
  return new Date(timestamp).toLocaleTimeString(locale(), {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtDateTime(timestamp) {
  if (!timestamp) return T('noch nie', 'never');
  const date = new Date(timestamp);
  return `${date.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })} ${date.toLocaleTimeString(
    locale(),
    { hour: '2-digit', minute: '2-digit' },
  )}`;
}

async function copyText(text, label) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    toast(T(`${label} kopiert.`, `${label} copied.`), 'ok');
  } catch {
    toast(
      T('Kopieren nicht möglich. Bitte den Text markieren.', 'Cannot copy. Please select the text.'),
      'error',
    );
  }
}

function showLogin() {
  ui.loggedIn = false;
  $('#admin-view').hidden = true;
  $('#login-view').hidden = false;
  $('#logout').hidden = true;
  $('#pin').focus();
}

function showAdmin() {
  ui.loggedIn = true;
  $('#login-view').hidden = true;
  $('#admin-view').hidden = false;
  $('#logout').hidden = false;
}

// --- rendering -------------------------------------------------------------

function renderBanner(data) {
  const messages = [];
  if (data.spotify.demo) {
    messages.push(
      T(
        'Demo-Modus: Spotify wird nur simuliert. Entferne SPOTIFY_MOCK aus der .env für die echte Feier.',
        'Demo mode: Spotify is simulated. Remove SPOTIFY_MOCK from the .env for the real party.',
      ),
    );
  }
  if (data.spotify.playlist.syncError) {
    messages.push(T(`Playlist-Abgleich: ${data.spotify.playlist.syncError}`, `Playlist sync: ${data.spotify.playlist.syncError}`));
  }
  if (!data.settings.requestsOpen) {
    messages.push(
      T('Wünsche sind geschlossen. Gäste können nicht abstimmen.', 'Wishes are closed. Guests cannot vote.'),
    );
  }
  const banner = $('#banner');
  banner.textContent = messages.join(' ');
  banner.hidden = messages.length === 0;
}

function renderSpotify(data) {
  const spotify = data.spotify;
  const body = $('#spotify-body');
  const pill = $('#spotify-pill');
  body.textContent = '';

  pill.textContent = spotify.connected
    ? T('verbunden', 'connected')
    : spotify.configured
      ? T('nicht verbunden', 'not connected')
      : T('nicht eingerichtet', 'not set up');
  pill.className = `pill ${spotify.connected ? 'ok' : 'warn'}`;

  if (!spotify.configured) {
    body.append(
      el(
        'p',
        'muted small',
        T(
          'Trage SPOTIFY_CLIENT_ID und SPOTIFY_CLIENT_SECRET in die .env ein und starte die App neu.',
          'Enter SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in the .env and restart the app.',
        ),
      ),
      el(
        'p',
        'hint mono',
        T(
          `Redirect-URI im Spotify-Dashboard: ${spotify.redirectUri}`,
          `Redirect URI in the Spotify dashboard: ${spotify.redirectUri}`,
        ),
      ),
    );
    return;
  }

  if (!spotify.connected) {
    body.append(
      el(
        'p',
        'muted small',
        T('Verbinde dein Spotify-Konto. Dafür ist Spotify Premium nötig.', 'Connect your Spotify account. Spotify Premium is required.'),
      ),
    );
    const link = el('a', 'btn primary', T('Mit Spotify verbinden', 'Connect Spotify'));
    link.href = '/auth/login';
    link.style.marginTop = '10px';
    body.append(link);

    const details = el('details', 'manual');
    details.append(el('summary', '', T('Login auf einem anderen Gerät?', 'Log in on another device?')));
    details.append(
      el(
        'p',
        'hint',
        T(
          'Öffne den Login dort. Wenn die Seite nicht lädt, kopiere die ganze Adresse aus der Adresszeile und füge sie hier ein.',
          'Open the login there. If the page does not load, copy the full address from the address bar and paste it here.',
        ),
      ),
    );
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'http://127.0.0.1:3000/auth/callback?code=…';
    input.setAttribute('aria-label', 'Adresse nach dem Spotify-Login');
    const button = el('button', 'btn ghost small', T('Code einfügen', 'Paste the code'));
    button.type = 'button';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await api('/api/admin/auth-code', {
          method: 'POST',
          body: JSON.stringify({ url: input.value }),
        });
        toast(T('Spotify verbunden.', 'Spotify connected.'), 'ok');
        await load({ silent: true });
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        button.disabled = false;
      }
    });
    details.append(input, button);
    body.append(details);
    return;
  }

  const profile = spotify.profile;
  body.append(
    el(
      'p',
      'muted small',
      T(
        `Verbunden als ${profile ? profile.name : 'Spotify-Konto'}${spotify.demo ? ' (Demo)' : ''}.`,
        `Connected as ${profile ? profile.name : 'Spotify account'}${spotify.demo ? ' (demo)' : ''}.`,
      ),
    ),
  );

  const playlist = spotify.playlist;
  if (playlist.url) {
    const link = el('a', 'playlist-link');
    link.href = playlist.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.append(
      el('strong', '', playlist.name || 'Spotify-Playlist'),
      el('span', 'muted small', T('In Spotify öffnen ↗', 'Open in Spotify ↗')),
    );
    body.append(link);
    body.append(
      el(
        'p',
        'hint',
        T(
          `Zuletzt abgeglichen: ${fmtDateTime(playlist.lastSyncAt)} · ${data.settings.wishCount} Songs`,
          `Last synced: ${fmtDateTime(playlist.lastSyncAt)} · ${data.settings.wishCount} songs`,
        ),
      ),
    );
  } else {
    body.append(
      el(
        'p',
        'hint',
        T(
          'Noch keine Playlist. Sie wird beim ersten Wunsch automatisch erstellt.',
          'No playlist yet. It is created automatically with the first wish.',
        ),
      ),
    );
  }

  if (playlist.syncError) {
    body.append(el('p', 'error', playlist.syncError));
  }

  const row = el('div', 'row');
  row.style.marginTop = '12px';

  const syncButton = el(
    'button',
    'btn small',
    playlist.syncing ? T('Gleiche ab …', 'Syncing …') : T('Jetzt abgleichen', 'Sync now'),
  );
  syncButton.type = 'button';
  syncButton.disabled = playlist.syncing;
  syncButton.addEventListener('click', () => syncPlaylist());

  const newButton = el('button', 'btn ghost small', T('Neue Playlist', 'New playlist'));
  newButton.type = 'button';
  newButton.addEventListener('click', async () => {
    if (
      !confirm(
        T(
          'Neue Playlist erstellen? Die bisherige bleibt in Spotify erhalten.',
          'Create a new playlist? The old one stays in Spotify.',
        ),
      )
    )
      return;
    try {
      await api('/api/admin/playlist/new', { method: 'POST' });
      toast(T('Neue Playlist erstellt.', 'New playlist created.'), 'ok');
      await load({ silent: true });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  row.append(syncButton, newButton);
  body.append(row);
}

async function syncPlaylist() {
  try {
    toast(T('Playlist wird abgeglichen …', 'Syncing the playlist …'), 'ok');
    await api('/api/admin/sync', { method: 'POST' });
    toast(T('Playlist ist aktuell.', 'Playlist is up to date.'), 'ok');
    await load({ silent: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderQr(data) {
  $('#public-url').value = data.notify.publicUrl;
  $('#notify-token').value = data.notify.token;
  if (data.notify.ntfy) $('#ntfy-topic').value = data.notify.ntfy.topic;
  const image = $('#qr-img');
  if (!image.getAttribute('src')) image.src = '/api/qr.png';
}

function renderSettings(data) {
  $('#opt-requests').checked = data.settings.requestsOpen;
  $('#opt-autosync').checked = data.settings.autoSync;
  $('#opt-djay').checked = Boolean(data.settings.djayAuto);
}

function renderDjay(data) {
  const info = data.djay || {};
  const pill = $('#djay-pill');
  const body = $('#djay-body');
  body.textContent = '';

  const fresh = info.lastMessageAt && Date.now() - info.lastMessageAt < 60000;
  pill.textContent = info.listening
    ? fresh
      ? T('verbunden', 'connected')
      : T('wartet', 'waiting')
    : T('aus', 'off');
  pill.className = `pill ${fresh ? 'ok' : info.listening ? 'warn' : ''}`;

  if (!info.listening) {
    body.append(
      el(
        'p',
        'muted small',
        T(
          'Der Empfang ist aus. Trage DJAY_OSC_PORT in die .env ein (Standard 9000) und starte die App neu.',
          'Receiving is off. Enter DJAY_OSC_PORT in the .env (default 9000) and restart the app.',
        ),
      ),
    );
    return;
  }

  body.append(
    el('p', 'muted small', T(`Empfang auf UDP-Port ${info.port}.`, `Listening on UDP port ${info.port}.`)),
  );

  if (!info.lastMessageAt) {
    body.append(
      el(
        'p',
        'hint',
        T(
          'Noch keine Nachricht von djay. Prüfe die OSC-Adresse in djay Pro.',
          'No message from djay yet. Check the OSC address in djay Pro.',
        ),
      ),
    );
    return;
  }

  body.append(
    el(
      'p',
      'hint',
      T(`Letzte Nachricht: ${fmtTime(info.lastMessageAt)} Uhr.`, `Last message: ${fmtTime(info.lastMessageAt)}.`),
    ),
  );

  if (info.current) {
    const current = info.current;
    const state = current.playing
      ? current.audible
        ? T('hörbar', 'audible')
        : T('nicht hörbar (Fader zu, nur Vorhören)', 'not audible (fader closed, pre-listening)')
      : T('pausiert', 'paused');
    body.append(
      el('p', 'muted small', `djay Deck ${current.deck}: ${current.title} – ${current.artists} (${state})`),
    );
  } else {
    body.append(el('p', 'muted small', T('djay hat noch keinen Song geladen.', 'djay has not loaded a song yet.')));
  }
}

function renderWishes(data) {
  const rows = $('#wish-rows');
  rows.textContent = '';
  ui.wishTitles.clear();
  const wishes = data.wishes || [];
  $('#wish-empty').hidden = wishes.length > 0;
  $('#wish-meta').textContent = wishes.length
    ? T(
        `${wishes.length} ${wishes.length === 1 ? 'Song' : 'Songs'}`,
        `${wishes.length} ${wishes.length === 1 ? 'song' : 'songs'}`,
      )
    : '';

  for (const wish of wishes) {
    ui.wishTitles.set(wish.id, wish.title);
    const row = document.createElement('tr');
    if (wish.played) row.className = 'played';

    row.append(el('td', 'rank', wish.played ? '✓' : String(wish.rank)));

    const songCell = document.createElement('td');
    const title = el('strong', '', wish.title);
    if (wish.played) title.append(el('span', 'tag-played', T('gespielt', 'played')));
    const artists = el('div', 'muted small', wish.artists);
    songCell.append(title, artists);
    row.append(songCell);

    const scoreCell = document.createElement('td');
    scoreCell.append(el('span', 'score', wish.score > 0 ? `+${wish.score}` : String(wish.score)));
    scoreCell.append(
      el(
        'span',
        'muted',
        T(
          ` · ${wish.votes} ${wish.votes === 1 ? 'Gerät' : 'Geräte'}`,
          ` · ${wish.votes} ${wish.votes === 1 ? 'device' : 'devices'}`,
        ),
      ),
    );
    row.append(scoreCell);

    const actionCell = el('td', 'actions');
    const playedButton = el(
      'button',
      `btn ${wish.played ? 'ghost ' : ''}small`,
      wish.played ? T('Zurückholen', 'Put back') : T('Gespielt', 'Played'),
    );
    playedButton.type = 'button';
    playedButton.dataset.played = wish.id;
    playedButton.dataset.playedNext = wish.played ? '0' : '1';
    playedButton.title = wish.played
      ? T('Song wieder in die Playlist nehmen', 'Put the song back into the playlist')
      : T(
          'Song als gespielt markieren und aus der Playlist nehmen',
          'Mark the song as played and remove it from the playlist',
        );

    const remove = el('button', 'btn danger small', T('Entfernen', 'Remove'));
    remove.type = 'button';
    remove.dataset.remove = wish.id;
    actionCell.append(playedButton, remove);
    row.append(actionCell);

    rows.append(row);
  }
}

function renderEvents(data) {
  const list = $('#events');
  list.textContent = '';
  const events = data.events || [];
  $('#events-empty').hidden = events.length > 0;

  for (const event of events) {
    const item = document.createElement('li');
    const time = el('time', '', fmtTime(event.at));
    time.dateTime = new Date(event.at).toISOString();
    const body = el('div');
    body.append(el('strong', '', event.title));
    body.append(el('span', '', event.message));
    item.append(time, body);
    list.append(item);
  }
}

function render(data) {
  renderBanner(data);
  renderSpotify(data);
  renderQr(data);
  renderSettings(data);
  renderDjay(data);
  renderWishes(data);
  renderEvents(data);
}

// --- data loading ----------------------------------------------------------

async function load(options = {}) {
  if (ui.loading) return;
  ui.loading = true;
  try {
    const data = await api('/api/admin/state');
    ui.data = data;
    showAdmin();
    render(data);
  } catch (err) {
    if (err.status === 401) {
      showLogin();
    } else if (!options.silent) {
      toast(err.message, 'error');
    }
  } finally {
    ui.loading = false;
  }
}

async function setSetting(patch) {
  try {
    await api('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
    await load({ silent: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

// --- setup -----------------------------------------------------------------

function bind() {
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorNode = $('#login-error');
    errorNode.hidden = true;
    try {
      await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ pin: $('#pin').value }),
      });
      $('#pin').value = '';
      await load();
    } catch (err) {
      errorNode.textContent = err.message;
      errorNode.hidden = false;
    }
  });

  $('#logout').addEventListener('click', async () => {
    try {
      await api('/api/admin/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    ui.data = null;
    showLogin();
  });

  $('#opt-requests').addEventListener('change', (event) => {
    setSetting({ requestsOpen: event.target.checked });
  });

  $('#opt-autosync').addEventListener('change', (event) => {
    setSetting({ autoSync: event.target.checked });
  });

  $('#opt-djay').addEventListener('change', (event) => {
    setSetting({ djayAuto: event.target.checked });
  });

  $('#qr-refresh').addEventListener('click', () => {
    $('#qr-img').src = `/api/qr.png?t=${Date.now()}`;
    toast(T('QR-Code neu geladen.', 'QR code reloaded.'), 'ok');
  });

  $('#copy-url').addEventListener('click', () => copyText($('#public-url').value, T('Adresse', 'Address')));
  $('#copy-token').addEventListener('click', () => copyText($('#notify-token').value, T('Token', 'Token')));
  $('#copy-ntfy').addEventListener('click', () => copyText($('#ntfy-topic').value, T('ntfy-Thema', 'ntfy topic')));

  $('#wish-rows').addEventListener('click', async (event) => {
    const playedButton = event.target.closest('button[data-played]');
    if (playedButton) {
      const id = playedButton.dataset.played;
      const played = playedButton.dataset.playedNext === '1';
      playedButton.disabled = true;
      try {
        await api(`/api/admin/wishes/${encodeURIComponent(id)}/played`, {
          method: 'POST',
          body: JSON.stringify({ played }),
        });
        toast(
          played ? T('Als gespielt markiert.', 'Marked as played.') : T('Wieder auf der Liste.', 'Back on the list.'),
          'ok',
        );
        await load({ silent: true });
      } catch (err) {
        toast(err.message, 'error');
        playedButton.disabled = false;
      }
      return;
    }

    const button = event.target.closest('button[data-remove]');
    if (!button) return;
    const id = button.dataset.remove;
    const title = ui.wishTitles.get(id) || T('Diesen Song', 'This song');
    if (!confirm(T(`„${title}“ von der Liste entfernen?`, `Remove “${title}” from the list?`))) return;
    try {
      await api(`/api/admin/wishes/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast(T('Wunsch entfernt.', 'Wish removed.'), 'ok');
      await load({ silent: true });
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function handleUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const error = params.get('error');
  if (params.get('spotify') === 'ok') {
    toast(T('Spotify verbunden.', 'Spotify connected.'), 'ok');
  } else if (error) {
    const messages = {
      state: T(
        'Der Login ist abgelaufen. Bitte erneut mit Spotify verbinden.',
        'The login expired. Please connect Spotify again.',
      ),
      denied: T('Der Spotify-Login wurde abgebrochen.', 'The Spotify login was cancelled.'),
      exchange: T(
        'Spotify hat den Login abgelehnt. Prüfe Client-ID, Secret und Redirect-URI.',
        'Spotify refused the login. Check client ID, secret and redirect URI.',
      ),
      not_configured: T('Spotify ist in der .env noch nicht eingerichtet.', 'Spotify is not set up in the .env yet.'),
    };
    toast(messages[error] || T('Spotify-Login fehlgeschlagen.', 'Spotify login failed.'), 'error');
  }
  if (params.has('spotify') || params.has('error')) {
    window.history.replaceState(null, '', '/admin');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  bind();
  handleUrlParams();
  load();
  if (window.wt) {
    window.wt.onChange(() => {
      if (ui.data) render(ui.data);
    });
  }
  setInterval(() => {
    if (!document.hidden && ui.loggedIn) load({ silent: true });
  }, 4000);
});
