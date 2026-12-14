'use strict';

// Push messages to an Android phone through ntfy (https://ntfy.sh or your own
// server). One JSON POST, no dependency, no account.

const TIMEOUT_MS = 5000;

const TAGS = {
  wish: ['bell'],
  top: ['trophy'],
  played: ['white_check_mark'],
  error: ['warning'],
};

const PRIORITY = {
  wish: 3,
  top: 4,
  played: 2,
  error: 4,
};

function normalizeServer(server) {
  return String(server || 'https://ntfy.sh').trim().replace(/\/+$/, '');
}

// Address a phone subscribes to.
function topicUrl(server, topic) {
  return `${normalizeServer(server)}/${encodeURIComponent(topic)}`;
}

async function publish({ server, topic, event }) {
  if (!topic) return { ok: false, skipped: true };
  if (!event || !event.message) return { ok: false, skipped: true };

  const body = JSON.stringify({
    topic,
    title: event.title || 'wish-tunes',
    message: event.message,
    tags: TAGS[event.type] || ['christmas_tree'],
    priority: PRIORITY[event.type] || 3,
  });

  const res = await fetch(normalizeServer(server), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!res.ok) throw new Error(`ntfy antwortet mit ${res.status}`);
  return { ok: true };
}

module.exports = { publish, topicUrl, normalizeServer };
