import { connectRealtime } from '/vendor/realtime.js';
import { mountChat } from '/play/chat.js';

const params = new URLSearchParams(location.search);
const code = (params.get('room') || '').toUpperCase();
// A shared link carries no name, so the guest uses the name saved on this device.
const name = (params.get('name') || localStorage.getItem('gc_name') || 'Player').slice(0, 20);

let playerId = localStorage.getItem('gc_pid');
if (!playerId) {
  playerId = crypto.randomUUID();
  localStorage.setItem('gc_pid', playerId);
}

const mineEl = document.querySelector('#mine');
const theirsEl = document.querySelector('#theirs');
const statusEl = document.querySelector('#status');
const resultEl = document.querySelector('#result');
const tapBtn = document.querySelector('#tap');

let mine = 0;
let theirs = 0;
let over = false;

async function main() {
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
      if (state === 'connected') chat?.attach((event, data) => connection.broadcast(event, data));
      else chat?.detach();
    },
    onMessage(message) {
      chat?.handle(message);
      if (message.type !== 'broadcast' || message.event !== 'tap') return;
      if (message.userId === playerId) return;
      const value = Number(message.data?.score);
      if (!Number.isFinite(value) || value < 0) return;
      theirs = value;
      theirsEl.textContent = String(theirs);
      checkEnd();
    },
  });

  function checkEnd() {
    if (over) return;
    if (mine >= 50) end('You win!');
    else if (theirs >= 50) end('You lose.');
  }

  function end(text) {
    over = true;
    tapBtn.disabled = true;
    resultEl.innerHTML = `<h2>${text}</h2><a class="btn" href="/">Back to games</a>`;
    connection.close();
  }

  tapBtn.onclick = () => {
    if (over) return;
    mine += 1;
    mineEl.textContent = String(mine);
    connection.broadcast('tap', { name, score: mine });
    checkEnd();
  };
}

main();
