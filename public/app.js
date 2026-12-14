'use strict';

const state = {
  data: null,
  results: [],
  searchSeq: 0,
  busy: false,
};

const $ = (selector) => document.querySelector(selector);
const T = (de, en) => (window.wt ? window.wt.t(de, en) : de);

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
  }, 4000);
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

function artNode(track, className = 'art') {
  if (track.image) {
    const img = document.createElement('img');
    img.className = className;
    img.src = track.image;
    img.alt = '';
    img.loading = 'lazy';
    return img;
  }
  return el('div', `${className} art-ph`, '♪');
}

function formatScore(score) {
  return score > 0 ? `+${score}` : String(score);
}

function renderNowPlaying(nowPlaying) {
  const card = $('#now-card');
  const track = nowPlaying && nowPlaying.track;
  if (!track) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  const img = $('#now-art');
  const placeholder = $('#now-art-ph');
  if (track.image) {
    img.src = track.image;
    img.alt = '';
    img.hidden = false;
    placeholder.hidden = true;
  } else {
    img.hidden = true;
    placeholder.hidden = false;
  }

  $('#now-title').textContent = track.title;
  $('#now-artists').textContent = track.artists;
  const statePill = $('#now-state');
  statePill.textContent = nowPlaying.playing
    ? T('▶ läuft', '▶ playing')
    : T('⏸ pausiert', '⏸ paused');
  statePill.className = `pill ${nowPlaying.playing ? 'ok' : ''}`;
}

function wishRow(wish, open) {
  const row = el(
    'li',
    `wish${wish.rank === 1 && !wish.played ? ' top' : ''}${wish.played ? ' played' : ''}`,
  );
  const canVote = open && !wish.played;
  row.dataset.id = wish.id;

  row.append(el('span', 'rank', String(wish.rank)), artNode(wish));

  const main = el('div', 'wish-main');
  main.append(el('p', 'wish-title', wish.title));
  const sub = el('p', 'wish-artists', wish.artists);
  if (wish.explicit) {
    const badge = el('span', 'explicit', ' E ');
    badge.title = T('Explizite Lyrics', 'Explicit lyrics');
    sub.append(badge);
  }
  if (wish.played) {
    const badge = el('span', 'tag-played', T('✓ gespielt', '✓ played'));
    badge.title = T('Dieser Song ist schon gelaufen', 'This song already played');
    sub.append(badge);
  }
  main.append(sub);
  row.append(main);

  const votes = el('div', 'votes');
  const up = el('button', `vote up${wish.myVote === 1 ? ' active' : ''}`, '▲');
  up.type = 'button';
  up.dataset.vote = '1';
  up.disabled = !canVote;
  up.title = T('Hochstimmen', 'Vote up');
  up.setAttribute('aria-label', T(`Für ${wish.title} stimmen`, `Vote for ${wish.title}`));

  const score = el('span', 'score', formatScore(wish.score));

  const down = el('button', `vote down${wish.myVote === -1 ? ' active' : ''}`, '▼');
  down.type = 'button';
  down.dataset.vote = '-1';
  down.disabled = !canVote;
  down.title = T('Runterstimmen', 'Vote down');
  down.setAttribute('aria-label', T(`Gegen ${wish.title} stimmen`, `Vote against ${wish.title}`));

  votes.append(up, score, down);
  row.append(votes);
  return row;
}

function renderWishes() {
  const data = state.data;
  if (!data) return;
  const list = $('#wishes');
  list.textContent = '';
  const wishes = data.wishes || [];
  $('#empty').hidden = wishes.length > 0;
  $('#wish-count').textContent = wishes.length
    ? T(
        `${wishes.length} ${wishes.length === 1 ? 'Song' : 'Songs'}`,
        `${wishes.length} ${wishes.length === 1 ? 'song' : 'songs'}`,
      )
    : '';

  for (const wish of wishes) {
    list.append(wishRow(wish, data.requestsOpen));
  }
}

function resultRow(track) {
  const row = el('li', 'result');
  row.append(artNode(track));
  const main = el('div', 'result-main');
  main.append(el('p', 'result-title', track.title));
  main.append(el('p', 'result-sub', track.artists));
  row.append(main);

  const button = el(
    'button',
    'btn small',
    track.onList ? T('Auf der Liste', 'On the list') : T('＋ Wünschen', '＋ Wish'),
  );
  button.type = 'button';
  button.disabled = Boolean(track.onList) || !state.data || !state.data.requestsOpen;
  button.addEventListener('click', () => addWish(track, button));
  row.append(button);
  return row;
}

function renderResults() {
  const list = $('#results');
  list.textContent = '';
  for (const track of state.results) list.append(resultRow(track));
  const hint = $('#search-hint');
  if (state.results.length) {
    hint.textContent = T(
      'Tippe auf „Wünschen“, um den Song auf die Liste zu setzen.',
      'Tap “Wish” to put the song on the list.',
    );
  } else if ($('#search-input').value.trim().length >= 2) {
    hint.textContent = T(
      'Nichts gefunden. Versuche einen anderen Suchbegriff.',
      'Nothing found. Try another search term.',
    );
  } else {
    hint.textContent = T('Mindestens 2 Zeichen eingeben.', 'Type at least 2 characters.');
  }
}

async function addWish(track, button) {
  if (state.busy) return;
  state.busy = true;
  button.disabled = true;
  button.textContent = '…';
  try {
    await api('/api/wishes', {
      method: 'POST',
      body: JSON.stringify({ trackId: track.id }),
    });
    track.onList = true;
    toast(T(`„${track.title}“ steht auf der Liste.`, `“${track.title}” is on the list.`), 'ok');
    await loadState();
  } catch (err) {
    if (err.status === 409) {
      track.onList = true;
      toast(err.message, 'error');
    } else {
      toast(err.message, 'error');
      button.textContent = T('＋ Wünschen', '＋ Wish');
      button.disabled = false;
    }
  } finally {
    state.busy = false;
    renderResults();
  }
}

async function vote(wishId, value) {
  const current = state.data && state.data.wishes.find((w) => w.id === wishId);
  const next = current && current.myVote === value ? 0 : value;
  try {
    await api(`/api/wishes/${encodeURIComponent(wishId)}/vote`, {
      method: 'POST',
      body: JSON.stringify({ value: next }),
    });
    await loadState();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function search() {
  const input = $('#search-input');
  const query = input.value.trim();
  if (query.length < 2) {
    state.results = [];
    renderResults();
    return;
  }
  const seq = ++state.searchSeq;
  $('#search-hint').textContent = T('Suche läuft …', 'Searching …');
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(query)}`);
    if (seq !== state.searchSeq) return;
    state.results = data.results || [];
    renderResults();
  } catch (err) {
    if (seq !== state.searchSeq) return;
    state.results = [];
    renderResults();
    $('#search-hint').textContent = err.message;
  }
}

function applyState(data) {
  state.data = data;
  $('#closed').hidden = data.requestsOpen;
  $('#offline').hidden = data.spotifyConnected;
  $('#search-card').hidden = !data.requestsOpen;
  renderNowPlaying(data.nowPlaying);
  renderWishes();

  const ids = new Set((data.wishes || []).map((w) => w.id));
  for (const track of state.results) {
    if (ids.has(track.id)) track.onList = true;
  }
  if (state.results.length) renderResults();
}

async function loadState() {
  try {
    const data = await api('/api/state');
    applyState(data);
  } catch {
    /* keep the last state; the next poll tries again */
  }
}

let searchTimer = null;

function setup() {
  $('#search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(searchTimer);
    search();
  });

  $('#search-input').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(search, 450);
  });

  $('#wishes').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-vote]');
    if (!button) return;
    const row = button.closest('li[data-id]');
    if (!row) return;
    vote(row.dataset.id, Number(button.dataset.vote));
  });

  if (window.wt) {
    window.wt.onChange(() => {
      if (state.data) {
        renderNowPlaying(state.data.nowPlaying);
        renderWishes();
        if (state.results.length) renderResults();
      }
    });
  }

  loadState();
  setInterval(() => {
    if (!document.hidden) loadState();
  }, 7000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) loadState();
  });
}

document.addEventListener('DOMContentLoaded', setup);
