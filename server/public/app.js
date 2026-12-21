import { connectRealtime } from '/vendor/realtime.js';

const view = document.querySelector('#view');
const statusEl = document.querySelector('#status');
const profileBtn = document.querySelector('#profile');

const pid =
  localStorage.getItem('gc_pid') ||
  (() => {
    const value = crypto.randomUUID();
    localStorage.setItem('gc_pid', value);
    return value;
  })();

let name = localStorage.getItem('gc_name') || '';
let connection = null;
let chatLines = [];
let roomsTimer = null;
let beatTimer = null;

function stopRoomsTimer() {
  if (roomsTimer) clearInterval(roomsTimer);
  roomsTimer = null;
}

function stopBeat() {
  if (beatTimer) clearInterval(beatTimer);
  beatTimer = null;
}

const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', 'x-player-id': pid, ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Request failed');
  return body.result;
}

function setName() {
  const next = prompt('Your player name (2-20 letters)', name || 'Player');
  if (!next) return;
  const clean = next.trim().slice(0, 20);
  if (clean.length < 2) return;
  name = clean;
  localStorage.setItem('gc_name', name);
  render();
}

function setStatus(text) {
  statusEl.textContent = text;
}

function disconnect() {
  if (connection) connection.close();
  connection = null;
  chatLines = [];
}

function needName() {
  view.innerHTML = `
    <div class="card stack">
      <h1>Pick a name</h1>
      <p class="muted">Other players see this name in the room.</p>
      <input id="nameInput" maxlength="20" placeholder="Player name" value="${esc(name)}" />
      <button id="saveName" type="button">Continue</button>
    </div>`;
  view.querySelector('#saveName').onclick = () => {
    const value = view.querySelector('#nameInput').value.trim();
    if (value.length < 2) return;
    name = value.slice(0, 20);
    localStorage.setItem('gc_name', name);
    render();
  };
}

async function renderHome() {
  setStatus('Online store');
  view.innerHTML = `
    <h1>Open rooms</h1>
    <p class="muted">Anybody can join these rooms. A room is named after its host.</p>
    <div class="rooms" id="rooms"><p class="muted">Loading…</p></div>
    <div class="row" style="margin-top:8px"><button id="refreshRooms" class="ghost" type="button">Refresh</button></div>
    <h2>Join with a code</h2>
    <div class="row"><input id="joinCode" maxlength="6" placeholder="ABC123" autocapitalize="characters" /><button id="joinBtn" type="button">Join</button></div>
    <p id="joinError" class="error"></p>
    <h2>Games</h2><p class="muted">Pick a game. For online games, share the room code.</p><div class="games" id="games"><p class="muted">Loading…</p></div>`;
  const list = view.querySelector('#games');
  try {
    const games = await api('/api/games');
    list.innerHTML = games
      .map(
        (game) => `
      <article class="game">
        <div class="thumb">${esc(game.title.slice(0, 1))}</div>
        <div style="flex:1">
          <h3>${esc(game.title)} ${game.online ? '<span class="badge on">online</span>' : ''}</h3>
          <p>${esc(game.description)}</p>
        </div>
        <button type="button" data-slug="${esc(game.slug)}" data-online="${game.online}" data-url="${esc(game.url)}">${game.online ? 'Host' : 'Play'}</button>
      </article>`,
      )
      .join('');
    list.querySelectorAll('button[data-slug]').forEach((button) => {
      button.onclick = () => {
        if (button.dataset.online === '1') createRoom(button.dataset.slug);
        else window.location.href = button.dataset.url;
      };
    });
  } catch (error) {
    list.innerHTML = `<p class="error">${esc(error.message)}</p>`;
  }
  const loadRooms = async () => {
    const listEl = view.querySelector('#rooms');
    if (!listEl) return stopRoomsTimer();
    try {
      const rooms = await api('/api/rooms');
      if (!view.querySelector('#rooms')) return;
      if (!rooms.length) {
        listEl.innerHTML = '<p class="muted">No open rooms now. Host a game to make one.</p>';
        return;
      }
      listEl.innerHTML = rooms
        .map((room) => {
          // max_players 0 means the room takes any number of players.
          const full = (room.max_players || 0) > 0 && room.players >= room.max_players;
          return `
        <article class="room">
          <div style="flex:1">
            <h3>${esc(room.host_name || 'Player')}</h3>
            <p>${esc(room.game_title || room.game_slug)} · Code ${esc(room.code)} · ${room.players} ${room.players === 1 ? 'player' : 'players'}</p>
          </div>
          <button type="button" data-code="${esc(room.code)}" ${full ? 'disabled' : ''}>${full ? 'Full' : 'Join'}</button>
        </article>`;
        })
        .join('');
      // A guest from this list goes straight into the game, not the lobby.
      listEl.querySelectorAll('button[data-code]:not([disabled])').forEach((button) => {
        button.onclick = () => joinFromList(button.dataset.code, button);
      });
    } catch (error) {
      listEl.innerHTML = `<p class="error">${esc(error.message)}</p>`;
    }
  };
  view.querySelector('#refreshRooms').onclick = loadRooms;
  loadRooms();
  stopRoomsTimer();
  roomsTimer = setInterval(loadRooms, 15000);

  view.querySelector('#joinBtn').onclick = () => {
    const code = view.querySelector('#joinCode').value.trim().toUpperCase();
    if (code.length !== 6) {
      view.querySelector('#joinError').textContent = 'A room code has 6 characters.';
      return;
    }
    window.location.hash = `#/room/${code}`;
  };
}

async function joinFromList(code, button) {
  button.disabled = true;
  button.textContent = 'Joining…';
  try {
    await api(`/api/rooms/${code}/join`, { method: 'POST', body: JSON.stringify({ name }) });
    const [room, games] = await Promise.all([api(`/api/rooms/${code}`), api('/api/games')]);
    const game = games.find((item) => item.slug === room.game_slug);
    if (!game) throw new Error('This game is not available');
    window.location.href = `${game.url}?room=${code}&name=${encodeURIComponent(name)}`;
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Join';
    alert(error.message);
  }
}

async function createRoom(slug) {
  try {
    const room = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ gameSlug: slug, name }) });
    window.location.hash = `#/room/${room.code}`;
  } catch (error) {
    alert(error.message);
  }
}

async function renderRoom(code) {
  if (!name) return needName();
  stopRoomsTimer();
  disconnect();
  setStatus('Joining room…');
  view.innerHTML = `<p class="muted">Joining room ${esc(code)}…</p>`;
  try {
    await api(`/api/rooms/${code}/join`, { method: 'POST', body: JSON.stringify({ name }) });
  } catch (error) {
    view.innerHTML = `<div class="card stack"><h1>Cannot join</h1><p class="error">${esc(error.message)}</p><a class="btn" href="#/">Back to games</a></div>`;
    setStatus('Offline');
    return;
  }

  const room = await api(`/api/rooms/${code}`);
  const game = (await api('/api/games')).find((item) => item.slug === room.game_slug);
  const playUrl = game ? `${game.url}?room=${code}&name=${encodeURIComponent(name)}` : null;
  // The invite link carries no name, so a guest keeps their own name. App and
  // browser players open the same link and land in the same room.
  const inviteUrl = game ? `${location.origin}${game.url}?room=${code}` : null;

  view.innerHTML = `
    <div class="card stack">
      <div class="row" style="justify-content:space-between">
        <span class="muted">Room code</span>
        <button id="copy" class="ghost" type="button">Copy code</button>
      </div>
      <div class="code">${esc(code)}</div>
      <p class="muted">${esc(game ? game.title : room.game_slug)} · app and browser players join the same room</p>
      ${inviteUrl ? '<button id="copyLink" class="ghost" type="button">Copy invite link</button>' : ''}
      <h2 style="margin:4px 0 0">Players</h2>
      <ul class="members" id="members"><li><span>${esc(name)}</span><span class="muted">you</span></li></ul>
      <div class="chat" id="chat"></div>
      <div class="row"><input id="chatInput" maxlength="120" placeholder="Say something" /><button id="send" type="button">Send</button></div>
      ${playUrl ? `<a class="btn center" href="${esc(playUrl)}">Start game</a>` : ''}
      <a class="ghost btn center" href="#/">Leave room</a>
    </div>`;

  const copy = async (text, button) => {
    const label = button.textContent;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = label), 1200);
    } catch {
      button.textContent = text;
    }
  };
  view.querySelector('#copy').onclick = (event) => copy(code, event.currentTarget);
  const copyLink = view.querySelector('#copyLink');
  if (copyLink) copyLink.onclick = (event) => copy(inviteUrl, event.currentTarget);

  const chat = view.querySelector('#chat');
  const drawChat = () => {
    chat.innerHTML = chatLines
      .map((line) => `<div class="line"><span class="who">${esc(line.name)}</span> ${esc(line.text)}</div>`)
      .join('');
    chat.scrollTop = chat.scrollHeight;
  };

  const send = () => {
    const input = view.querySelector('#chatInput');
    const text = input.value.trim().slice(0, 120);
    if (!text || !connection) return;
    if (connection.broadcast('chat', { name, text })) {
      chatLines.push({ name, text });
      drawChat();
      input.value = '';
    }
  };
  view.querySelector('#send').onclick = send;
  view.querySelector('#chatInput').onkeydown = (event) => {
    if (event.key === 'Enter') send();
  };

  // Tell the Worker this player is still here, so the room stays listed.
  stopBeat();
  const beat = () => api(`/api/rooms/${code}/heartbeat`, { method: 'POST', body: '{}' }).catch(() => {});
  beat();
  beatTimer = setInterval(beat, 60000);

  connection = connectRealtime({
    room: 'match:' + code,
    ticketUrl: `/api/rooms/${code}/ticket`,
    headers: { 'x-player-id': pid },
    onStatus: (state) => {
      setStatus(
        state === 'connected' ? 'Connected' : state === 'connecting' ? 'Connecting…' : state === 'unauthorized' ? 'Not allowed' : 'Offline',
      );
    },
    onMessage(message) {
      if (message.type === 'presence') {
        const members = view.querySelector('#members');
        if (!members) return;
        const list = message.members.filter((member) => member.userId !== pid);
        members.innerHTML =
          `<li><span>${esc(name)}</span><span class="muted">you</span></li>` +
          list.map((member) => `<li><span>${esc(member.userId.slice(0, 8))}</span><span class="muted">online</span></li>`).join('');
      }
      if (message.type === 'broadcast' && message.event === 'chat') {
        chatLines.push({ name: String(message.data?.name || 'Player').slice(0, 20), text: String(message.data?.text || '').slice(0, 120) });
        drawChat();
      }
    },
  });
}

function render() {
  const hash = window.location.hash || '#/';
  stopBeat();
  const match = hash.match(/^#\/room\/([A-Za-z0-9]{6})$/);
  profileBtn.textContent = name ? name : 'Set name';
  if (match) renderRoom(match[1].toUpperCase());
  else if (!name) needName();
  else {
    disconnect();
    renderHome();
  }
}

profileBtn.onclick = setName;
window.addEventListener('hashchange', render);
render();
