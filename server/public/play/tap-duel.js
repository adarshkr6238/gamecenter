import { connectRealtime } from '/vendor/realtime.js';
import { mountChat } from '/play/chat.js';

// Tap Duel: an online tap race for any number of players in one room.
// The first player to 50 taps wins. Every player sends their own score, and
// each page shows the whole room.

const params = new URLSearchParams(location.search);
const code = (params.get('room') || '').toUpperCase();
// A shared link carries no name, so the guest uses the name saved on this device.
const name = (params.get('name') || localStorage.getItem('gc_name') || 'Player').slice(0, 20);

let playerId = localStorage.getItem('gc_pid');
if (!playerId) {
  playerId = crypto.randomUUID();
  localStorage.setItem('gc_pid', playerId);
}

const scoresEl = document.querySelector('#scores');
const statusEl = document.querySelector('#status');
const resultEl = document.querySelector('#result');
const tapBtn = document.querySelector('#tap');

const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// id -> { name, score } for every other player in the room.
const others = new Map();
let mine = 0;
let over = false;

function renderScores() {
  const rows = [
    { id: playerId, name, score: mine, you: true },
    ...[...others.entries()].map(([id, other]) => ({ id, name: other.name || 'Player', score: other.score || 0 })),
  ].sort((a, b) => b.score - a.score);
  scoresEl.innerHTML = rows
    .map(
      (row) =>
        `<div class="card${row.you ? ' on' : ''}"><p class="muted">${esc(row.name)}${row.you ? ' · you' : ''}</p><p class="big">${row.score}</p></div>`,
    )
    .join('');
}

async function main() {
  renderScores();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    statusEl.textContent = 'No room code';
    return;
  }

  // A shared play link must also register the player in the room, because the
  // realtime ticket checks room membership in D1.
  const joined = await fetch(`/api/rooms/${code}/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-player-id': playerId },
    body: JSON.stringify({ name }),
  }).catch(() => null);
  if (!joined || !joined.ok) {
    statusEl.textContent = joined && joined.status === 410 ? 'Room closed' : 'Cannot join room';
    return;
  }

  const chat = mountChat({ room: code, name, playerId });

  const connection = connectRealtime({
    room: 'match:' + code,
    ticketUrl: `/api/rooms/${code}/ticket`,
    headers: { 'x-player-id': playerId },
    onStatus(state) {
      statusEl.textContent =
        state === 'connected' ? 'Online' : state === 'connecting' ? 'Connecting…' : state === 'unauthorized' ? 'Not allowed' : 'Offline';
      tapBtn.disabled = state !== 'connected' || over;
      if (state === 'connected') {
        chat?.attach((event, data) => connection.broadcast(event, data));
        connection.broadcast('tap', { name, score: mine });
      } else {
        chat?.detach();
      }
    },
    onMessage(message) {
      chat?.handle(message);
      if (message.type !== 'broadcast' || message.event !== 'tap') return;
      if (message.userId === playerId) return;
      const value = Number(message.data?.score);
      if (!Number.isFinite(value) || value < 0) return;
      let other = others.get(message.userId);
      if (!other) {
        other = { name: '', score: 0 };
        others.set(message.userId, other);
      }
      other.name = String(message.data?.name || 'Player').slice(0, 20);
      other.score = value;
      renderScores();
      checkEnd();
    },
  });

  function checkEnd() {
    if (over) return;
    if (mine >= 50) return end('You win!');
    for (const other of others.values()) {
      if ((other.score || 0) >= 50) return end(`You lose. ${other.name} reached 50 first.`);
    }
  }

  function end(text) {
    over = true;
    tapBtn.disabled = true;
    resultEl.innerHTML = `<h2>${esc(text)}</h2><a class="btn" href="/">Back to games</a>`;
    connection.close();
  }

  tapBtn.onclick = () => {
    if (over) return;
    mine += 1;
    renderScores();
    connection.broadcast('tap', { name, score: mine });
    checkEnd();
  };

  // A late joiner must still see the other scores, so every player repeats
  // their own score.
  setInterval(() => {
    if (!over) connection.broadcast('tap', { name, score: mine });
  }, 2500);
}

main();
