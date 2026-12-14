'use strict';

// Reads what djay Pro plays from its OSC output (UDP) and matches the tracks
// against the wish list.
//
// djay Pro sends (see the djay OSC spec):
//   /djay/turntable1/song/title     string
//   /djay/turntable1/song/artist    string
//   /djay/turntable1/song/album     string
//   /djay/turntable1/song/duration  float, seconds
//   /djay/turntable1/playback/playing  1 or 0
//   /djay/turntable1/playback/time     float, seconds
//   /djay/mixer/crossfader             0 = left, 0.5 = middle, 1 = right
//   /djay/mixer/turntable1/lineFader   0 to 1
//   /djay/mixer/turntable1/externalLineFader  0 to 1, USB mixer
//
// Only the deck the room can hear counts: the one whose line fader is open and
// whose side of the crossfader is open. A deck that runs with its fader down
// (headphone preview, cue) keeps its timer but is not marked as played.
//
// A track counts as played when it has been audible for 20 seconds. Matching
// uses the title and artist strings, so small spelling differences are fine.
// No dependencies: a plain UDP socket and a small OSC reader.

const dgram = require('node:dgram');

// Seconds a track must run before the wish counts as played.
const PLAYED_AFTER_SECONDS = 20;

const DECK_ADDRESS = /^\/djay\/turntable(\d)\/(.+)$/;
const MIXER_ADDRESS = /^\/djay\/mixer\/(?:turntable(\d)\/(externalLineFader|lineFader)|(crossfader))$/;

// Below this fader position the deck counts as silent.
const FADER_CUT = 0.02;

const decks = new Map();
let socket = null;
let boundPort = 0;
let lastMessageAt = 0;
let enabled = true;
let onPlayed = () => {};
// djay sends the crossfader only when it changes. Middle until told otherwise,
// so both decks count as audible when the crossfader is not used.
let crossfader = 0.5;

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

// --- OSC reading -----------------------------------------------------------

function readString(buffer, offset) {
  let end = offset;
  while (end < buffer.length && buffer[end] !== 0) end += 1;
  const value = buffer.toString('utf8', offset, end);
  let next = end + 1;
  while (next % 4 !== 0) next += 1;
  return { value, next };
}

function readPacket(buffer) {
  const messages = [];
  if (buffer.length < 4) return messages;

  if (buffer.toString('ascii', 0, 7) === '#bundle') {
    let offset = 16; // "#bundle" + 0 byte + 8 byte time tag
    while (offset + 4 <= buffer.length) {
      const size = buffer.readInt32BE(offset);
      offset += 4;
      if (size <= 0 || offset + size > buffer.length) break;
      messages.push(...readPacket(buffer.subarray(offset, offset + size)));
      offset += size;
    }
    return messages;
  }

  const address = readString(buffer, 0);
  if (!address.value.startsWith('/')) return messages;
  if (address.next >= buffer.length || buffer[address.next] !== 0x2c) {
    return [{ address: address.value, args: [] }];
  }

  const tags = readString(buffer, address.next);
  let offset = tags.next;
  const args = [];
  for (const tag of tags.value.slice(1)) {
    if (tag === 's') {
      const item = readString(buffer, offset);
      args.push(item.value);
      offset = item.next;
    } else if (tag === 'i') {
      args.push(buffer.readInt32BE(offset));
      offset += 4;
    } else if (tag === 'f') {
      args.push(buffer.readFloatBE(offset));
      offset += 4;
    } else if (tag === 'd') {
      args.push(buffer.readDoubleBE(offset));
      offset += 8;
    } else if (tag === 'T') {
      args.push(true);
    } else if (tag === 'F') {
      args.push(false);
    } else if (tag === 'N') {
      args.push(null);
    } else {
      break;
    }
  }
  return [{ address: address.value, args }];
}

// --- deck state ------------------------------------------------------------

function deckOf(number) {
  if (!decks.has(number)) {
    decks.set(number, {
      number,
      title: '',
      artists: '',
      album: '',
      duration: 0,
      playing: false,
      time: 0,
      // An open fader is the normal state, even when djay never reports one.
      lineFader: 1,
      externalLineFader: 0,
      // Seconds this track has really been heard in the room.
      audibleTime: 0,
      fired: false,
    });
  }
  return decks.get(number);
}

// How far this deck's side of the crossfader is open. djay does not report how
// the decks are routed in the 4-deck view, so we assume deck 1 and 3 are left
// and deck 2 and 4 are right.
function crossfaderOpen(deck) {
  return deck.number % 2 === 1 ? 1 - crossfader : crossfader;
}

// True when the room can hear this deck.
function isAudible(deck) {
  const line = Math.max(deck.lineFader, deck.externalLineFader);
  return line > FADER_CUT && crossfaderOpen(deck) > FADER_CUT;
}

function maybePlayed(deck) {
  if (!enabled || deck.fired || !deck.playing || !deck.title) return;
  if (!isAudible(deck)) return;
  if (deck.audibleTime < PLAYED_AFTER_SECONDS) return;
  deck.fired = true;
  try {
    onPlayed({
      deck: deck.number,
      title: deck.title,
      artist: deck.artists,
      album: deck.album,
      duration: deck.duration,
    });
  } catch (err) {
    console.error('[djay] Fehler beim Melden:', err.message);
  }
}

function apply(address, args) {
  const mixer = MIXER_ADDRESS.exec(address);
  if (mixer) {
    const value = Number(args[0]);
    if (!Number.isFinite(value)) return;
    if (mixer[3]) {
      crossfader = clamp01(value);
      return;
    }
    const deck = deckOf(Number(mixer[1]));
    if (mixer[2] === 'externalLineFader') deck.externalLineFader = clamp01(value);
    else deck.lineFader = clamp01(value);
    return;
  }

  const match = DECK_ADDRESS.exec(address);
  if (!match) return;
  const deck = deckOf(Number(match[1]));
  const field = match[2];
  const value = args[0];

  switch (field) {
    case 'song/title': {
      const title = typeof value === 'string' ? value : '';
      if (title !== deck.title) {
        deck.title = title;
        deck.fired = false;
        deck.time = 0;
        deck.audibleTime = 0;
      }
      break;
    }
    case 'song/artist':
      deck.artists = typeof value === 'string' ? value : '';
      break;
    case 'song/album':
      deck.album = typeof value === 'string' ? value : '';
      break;
    case 'song/duration':
      deck.duration = Number(value) || 0;
      break;
    case 'playback/playing':
      deck.playing = value === true || Number(value) === 1;
      if (!deck.playing && deck.time < PLAYED_AFTER_SECONDS) deck.fired = false;
      break;
    case 'playback/time': {
      const next = Number(value) || 0;
      const delta = next - deck.time;
      deck.time = next;
      // Only the time the room hears adds up. A jump (seek) adds nothing.
      if (deck.playing && isAudible(deck) && delta > 0 && delta < 5) {
        deck.audibleTime += delta;
      }
      maybePlayed(deck);
      break;
    }
    default:
      break;
  }
}

// --- matching --------------------------------------------------------------

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\((?:feat|ft|with|prod)[^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(?:feat|ft)\.?\s+.*$/, ' ')
    .replace(/\s+-\s+.*$/, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text) {
  return normalize(text)
    .split(' ')
    .filter((word) => word.length > 1);
}

// "Song (Remastered 2019)" and "Song" should score the same. The text inside
// brackets only decides a match when the full title is not close enough.
function titleVariants(text) {
  const full = tokens(text);
  const bare = tokens(String(text || '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
  const list = [full];
  if (bare.length && bare.join(' ') !== full.join(' ')) list.push(bare);
  return list;
}

function dice(left, right) {
  if (!left.length || !right.length) return 0;
  const a = new Set(left);
  const b = new Set(right);
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

// Picks the wish that best matches a track reported by djay. Returns null when
// nothing is close enough.
function matchWish(wishes, track) {
  const trackTitles = titleVariants(track.title);
  const trackArtist = tokens(track.artist || track.artists);
  let best = null;
  let bestScore = 0;

  const wishTitles = wishes.map((wish) => titleVariants(wish.title));

  for (const [index, wish] of wishes.entries()) {
    let titleScore = 0;
    for (const left of trackTitles) {
      for (const right of wishTitles[index]) {
        titleScore = Math.max(titleScore, dice(left, right));
      }
    }
    if (titleScore < 0.7) continue;

    const wishArtist = tokens(wish.artists);
    const artistScore = dice(trackArtist, wishArtist);
    if (trackArtist.length && wishArtist.length && artistScore < 0.25) continue;

    const score = titleScore * 0.8 + artistScore * 0.2;
    if (score > bestScore) {
      best = wish;
      bestScore = score;
    }
  }
  return best;
}

// --- public API ------------------------------------------------------------

function start({ port = 0, onTrackPlayed = null } = {}) {
  if (onTrackPlayed) onPlayed = onTrackPlayed;
  if (!port) {
    console.log('    djay:      OSC aus (kein DJAY_OSC_PORT gesetzt).');
    return null;
  }
  if (socket) return socket;

  socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  socket.on('message', (buffer) => {
    lastMessageAt = Date.now();
    for (const message of readPacket(buffer)) apply(message.address, message.args);
  });

  socket.on('error', (err) => {
    console.error(`[djay] OSC-Fehler auf Port ${port}:`, err.message);
    try {
      socket.close();
    } catch {
      /* already closed */
    }
    socket = null;
  });

  socket.bind(port, '0.0.0.0', () => {
    boundPort = port;
    console.log(`    djay:      OSC auf UDP ${port} (djay Advanced → Ziel-IP eintragen).`);
  });

  return socket;
}

function stop() {
  if (!socket) return;
  try {
    socket.close();
  } catch {
    /* already closed */
  }
  socket = null;
  boundPort = 0;
}

function setEnabled(value) {
  enabled = Boolean(value);
}

// What the room hears right now, in the shape of the guest page. A deck that
// only runs in the headphones stays out of it.
function nowPlaying() {
  const live = [...decks.values()].filter(
    (deck) => deck.title && deck.playing && isAudible(deck),
  );
  if (!live.length) return null;
  live.sort((a, b) => Math.max(b.lineFader, b.externalLineFader) - Math.max(a.lineFader, a.externalLineFader));
  const deck = live[0];
  return {
    playing: true,
    device: 'djay Pro',
    progressMs: Math.round(deck.time * 1000),
    track: {
      title: deck.title,
      artists: deck.artists,
      album: deck.album,
      image: null,
      durationMs: Math.round(deck.duration * 1000),
    },
  };
}

function status() {
  const live = [...decks.values()].filter((deck) => deck.title);
  // The audible deck first, then the one with the most progress.
  live.sort((a, b) => Number(isAudible(b)) - Number(isAudible(a)) || b.time - a.time);
  const current = live[0] || null;
  return {
    listening: Boolean(socket) && Boolean(boundPort),
    port: boundPort,
    enabled,
    lastMessageAt: lastMessageAt || null,
    current: current
      ? {
          deck: current.number,
          title: current.title,
          artists: current.artists,
          playing: current.playing,
          audible: isAudible(current),
          lineFader: Math.max(current.lineFader, current.externalLineFader),
          time: current.time,
          audibleTime: current.audibleTime,
        }
      : null,
  };
}

module.exports = {
  PLAYED_AFTER_SECONDS,
  start,
  stop,
  setEnabled,
  nowPlaying,
  status,
  matchWish,
  // Exported for tests.
  readPacket,
  normalize,
  apply,
  isAudible,
};
