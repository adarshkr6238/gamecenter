import { connectRealtime } from '/vendor/realtime.js';
import { mountChat } from '/play/chat.js';

// Devil Run: a trap platformer. The level and the traps are deterministic, so
// every player sees the same spikes, crushers and saws at the same moment.
// Players only share their position and the result. Any number of players can
// join one room, and each player runs the level alone.

const canvas = document.querySelector('#board');
const ctx = canvas.getContext('2d');
const statusEl = document.querySelector('#status');
const deathsEl = document.querySelector('#deaths');
const roomEl = document.querySelector('#room');
const overlay = document.querySelector('#overlay');
const verdictEl = document.querySelector('#verdict');

const params = new URLSearchParams(location.search);
const code = (params.get('room') || '').toUpperCase();
// A shared link carries no name, so the guest uses the name saved on this device.
const nick = (params.get('name') || localStorage.getItem('gc_name') || 'Player').slice(0, 20);

let playerId = localStorage.getItem('gc_pid');
if (!playerId) {
  playerId = crypto.randomUUID();
  localStorage.setItem('gc_pid', playerId);
}

// ---------------------------------------------------------------- world

const WORLD_W = 960;
const WORLD_H = 540;
const FLOOR = 500;
const GRAVITY = 1750;
const SPEED = 245;
const JUMP = 690;
const PW = 26;
const PH = 38;
const SPAWN = { x: 56, y: FLOOR - PH };

const SPIKE = { x: 170, y: 470, w: 80, h: 30 };
const CRUSHER = { x: 320, w: 70, h: 60, top: 60, bottom: 460 };
const TILE_X = 430;
const TILE_W = 36;
const TILE_COUNT = 3;
const SAW = { x0: 620, x1: 750, y: 480, r: 20, period: 2400 };
const CEILING_TRAP = { x: 800, w: 70, period: 5000 };
const DOOR = { x: 900, y: 440, w: 34, h: 60 };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

function spikesUp(t) {
  return t % 3000 < 1100;
}

function crusherRect(t) {
  const p = t % 4000;
  let y = CRUSHER.top;
  if (p < 1500) y = CRUSHER.top;
  else if (p < 1900) y = CRUSHER.top + ((p - 1500) / 400) * (CRUSHER.bottom - CRUSHER.top);
  else if (p < 2500) y = CRUSHER.bottom;
  else if (p < 2900) y = CRUSHER.bottom - ((p - 2500) / 400) * (CRUSHER.bottom - CRUSHER.top);
  return { x: CRUSHER.x, y, w: CRUSHER.w, h: CRUSHER.h };
}

function tileSolid(index, t) {
  return ((t / 1000 + index * 0.5) % 2.4) < 1.5;
}

function sawPos(t) {
  const u = (t % SAW.period) / SAW.period;
  const tri = u < 0.5 ? u * 2 : 2 - u * 2;
  return SAW.x0 + tri * (SAW.x1 - SAW.x0);
}

function ceilingRect(t) {
  const p = t % CEILING_TRAP.period;
  let bottom = 20;
  if (p < 2000) bottom = 20;
  else if (p < 2200) bottom = 20 + ((p - 2000) / 200) * 420;
  else if (p < 3000) bottom = 440;
  else if (p < 3200) bottom = 440 - ((p - 3000) / 200) * 420;
  return { x: CEILING_TRAP.x, y: 20, w: CEILING_TRAP.w, h: bottom - 20 };
}

function solids(t) {
  const list = [
    { x: 0, y: 0, w: 20, h: WORLD_H },
    { x: 940, y: 0, w: 20, h: WORLD_H },
    { x: 20, y: FLOOR, w: 410, h: 60 },
    { x: 538, y: FLOOR, w: 402, h: 60 },
  ];
  for (let i = 0; i < TILE_COUNT; i++) {
    if (tileSolid(i, t)) list.push({ x: TILE_X + i * TILE_W, y: FLOOR, w: TILE_W, h: 60 });
  }
  return list;
}

// ---------------------------------------------------------------- state

const controls = { left: false, right: false, jump: false };
const me = { x: SPAWN.x, y: SPAWN.y, w: PW, h: PH, vx: 0, vy: 0, onGround: false, face: 1, dead: false, deadAt: 0 };
// Every other player in the room: id -> { x, y, name }.
const others = new Map();
const RIVAL_COLORS = ['#4c8dff', '#ffd166', '#ff7b72', '#c48bff', '#4ce0d2', '#ff9f43'];

function ensureOther(id) {
  let other = others.get(id);
  if (!other) {
    other = { x: null, y: null, name: '' };
    others.set(id, other);
  }
  return other;
}
let deaths = 0;
let frozen = false;

let clockOffset = 0; // rival clock minus local clock, milliseconds
let bestRtt = Infinity;
let connection = null;
let connected = false;
let lastSend = 0;

const clock = () => Date.now() + clockOffset;

// ---------------------------------------------------------------- physics

function respawn() {
  me.x = SPAWN.x;
  me.y = SPAWN.y;
  me.vx = 0;
  me.vy = 0;
  me.dead = false;
}

function die() {
  if (me.dead || frozen) return;
  me.dead = true;
  me.deadAt = performance.now();
  deaths += 1;
  deathsEl.textContent = String(deaths);
}

function update(dt, t) {
  if (frozen) return;
  if (me.dead) {
    if (performance.now() - me.deadAt > 900) respawn();
    return;
  }

  me.vx = (controls.right ? 1 : 0) - (controls.left ? 1 : 0);
  if (me.vx !== 0) {
    me.face = me.vx > 0 ? 1 : -1;
    me.vx *= SPEED;
  }
  if (controls.jump && me.onGround) {
    me.vy = -JUMP;
    me.onGround = false;
  }

  const blocks = solids(t);

  me.x += me.vx * dt;
  for (const b of blocks) {
    if (!hit(me, b)) continue;
    if (me.vx > 0) me.x = b.x - me.w;
    else if (me.vx < 0) me.x = b.x + b.w;
    me.vx = 0;
  }

  me.vy = clamp(me.vy + GRAVITY * dt, -1400, 1300);
  me.onGround = false;
  me.y += me.vy * dt;
  for (const b of blocks) {
    if (!hit(me, b)) continue;
    if (me.vy > 0) {
      me.y = b.y - me.h;
      me.onGround = true;
    } else {
      me.y = b.y + b.h;
    }
    me.vy = 0;
  }

  // Traps that kill on touch.
  if (spikesUp(t) && hit(me, SPIKE)) return die();
  if (hit(me, crusherRect(t))) return die();
  if (hit(me, ceilingRect(t))) return die();
  const cx = me.x + me.w / 2;
  const cy = me.y + me.h / 2;
  const sx = sawPos(t);
  if (Math.hypot(cx - sx, cy - SAW.y) < SAW.r + 12) return die();
  if (me.y > WORLD_H + 60) return die();

  if (hit(me, DOOR)) win();

  // Send a position update at about 14 per second.
  const now = performance.now();
  if (connected && now - lastSend > 70) {
    lastSend = now;
    connection.broadcast('pos', { x: Math.round(me.x), y: Math.round(me.y), f: me.face });
  }
}

function win() {
  if (frozen) return;
  frozen = true;
  verdictEl.textContent = 'You win!';
  overlay.classList.add('on');
  if (connection) connection.broadcast('win', { name: nick });
}

// ---------------------------------------------------------------- drawing

function drawSpikes(up) {
  if (!up) return;
  ctx.fillStyle = '#ff5b52';
  const teeth = 8;
  const step = SPIKE.w / teeth;
  for (let i = 0; i < teeth; i++) {
    const x = SPIKE.x + i * step;
    ctx.beginPath();
    ctx.moveTo(x, SPIKE.y + SPIKE.h);
    ctx.lineTo(x + step / 2, SPIKE.y);
    ctx.lineTo(x + step, SPIKE.y + SPIKE.h);
    ctx.closePath();
    ctx.fill();
  }
}

function drawSaw(x) {
  ctx.save();
  ctx.translate(x, SAW.y);
  ctx.fillStyle = '#ff7b72';
  ctx.beginPath();
  const teeth = 10;
  for (let i = 0; i < teeth * 2; i++) {
    const r = i % 2 === 0 ? SAW.r : SAW.r * 0.66;
    const a = (i / (teeth * 2)) * Math.PI * 2;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#2a0f12';
  ctx.beginPath();
  ctx.arc(0, 0, SAW.r * 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function roundedRect(x, y, w, h, r) {
  // Older Android WebViews have no roundRect.
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    return;
  }
  ctx.fillRect(x, y, w, h);
}

function drawPlayer(x, y, face, color, name) {
  ctx.fillStyle = color;
  roundedRect(x, y, PW, PH, 7);
  ctx.fillStyle = '#04160d';
  const eyeX = x + (face > 0 ? 15 : 6);
  ctx.fillRect(eyeX, y + 10, 5, 5);
  ctx.fillStyle = '#0d1117';
  ctx.fillRect(x + (face > 0 ? 7 : 15), y + 10, 5, 5);
  ctx.globalAlpha = 1;
  if (name) {
    ctx.fillStyle = '#8b98a9';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(name.slice(0, 14), x + PW / 2, y - 8);
  }
}

function draw(t) {
  ctx.clearRect(0, 0, WORLD_W, WORLD_H);
  const sky = ctx.createLinearGradient(0, 0, 0, WORLD_H);
  sky.addColorStop(0, '#0d1117');
  sky.addColorStop(1, '#121a23');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  // Floor blocks.
  ctx.fillStyle = '#263041';
  for (const b of solids(t)) {
    if (b.y < FLOOR) continue;
    ctx.fillRect(b.x, b.y, b.w, b.h);
  }

  // Holes show where the vanishing tiles are.
  ctx.strokeStyle = '#263041';
  ctx.lineWidth = 2;
  for (let i = 0; i < TILE_COUNT; i++) {
    if (tileSolid(i, t)) continue;
    ctx.strokeRect(TILE_X + i * TILE_W + 1, FLOOR + 1, TILE_W - 2, 58);
  }

  drawSpikes(spikesUp(t));

  const c = crusherRect(t);
  ctx.fillStyle = '#3a4757';
  ctx.fillRect(c.x, c.y, c.w, c.h);
  ctx.fillStyle = '#ff5b52';
  for (let i = 0; i < 5; i++) {
    const x = c.x + (i * c.w) / 5;
    ctx.beginPath();
    ctx.moveTo(x, c.y + c.h);
    ctx.lineTo(x + c.w / 10, c.y + c.h + 14);
    ctx.lineTo(x + c.w / 5, c.y + c.h);
    ctx.closePath();
    ctx.fill();
  }

  const cr = ceilingRect(t);
  ctx.fillStyle = '#ff5b52';
  if (cr.h > 0) {
    for (let i = 0; i < 5; i++) {
      const x = cr.x + (i * cr.w) / 5;
      ctx.beginPath();
      ctx.moveTo(x, cr.y + cr.h);
      ctx.lineTo(x + cr.w / 10, cr.y + cr.h + 14);
      ctx.lineTo(x + cr.w / 5, cr.y + cr.h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#3a4757';
    ctx.fillRect(cr.x, cr.y, cr.w, Math.max(0, cr.h - 6));
  }

  drawSaw(sawPos(t));

  // Door.
  ctx.fillStyle = '#f0c419';
  roundedRect(DOOR.x, DOOR.y, DOOR.w, DOOR.h, 6);
  ctx.fillStyle = '#7a5c00';
  ctx.fillRect(DOOR.x + DOOR.w - 10, DOOR.y + DOOR.h / 2, 5, 5);

  // Other players first, then me.
  let slot = 0;
  for (const other of others.values()) {
    if (other.x !== null) {
      const face = other.x < me.x + PW / 2 ? 1 : -1;
      drawPlayer(other.x, other.y, face, RIVAL_COLORS[slot % RIVAL_COLORS.length], other.name);
    }
    slot += 1;
  }
  if (!me.dead) drawPlayer(me.x, me.y, me.face, '#35d07f', '');

  if (me.dead && !frozen) {
    ctx.fillStyle = '#e6edf3';
    ctx.font = '700 26px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Respawning…', WORLD_W / 2, 90);
  }
  if (!connected) {
    ctx.fillStyle = '#8b98a9';
    ctx.font = '600 16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(statusEl.textContent, WORLD_W / 2, 60);
  }
}

// ---------------------------------------------------------------- loop

let last = performance.now();
let acc = 0;

function frame(now) {
  const real = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += real;
  const step = 1 / 60;
  let guard = 0;
  while (acc >= step && guard++ < 5) {
    update(step, clock());
    acc -= step;
  }
  draw(clock());
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- input

function setControl(name, value) {
  controls[name] = value;
}

addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (event.key === 'ArrowLeft' || event.key === 'a' || event.key === 'A') setControl('left', true);
  if (event.key === 'ArrowRight' || event.key === 'd' || event.key === 'D') setControl('right', true);
  if (event.key === ' ' || event.key === 'ArrowUp' || event.key === 'w' || event.key === 'W') {
    setControl('jump', true);
    event.preventDefault();
  }
});

addEventListener('keyup', (event) => {
  if (event.key === 'ArrowLeft' || event.key === 'a' || event.key === 'A') setControl('left', false);
  if (event.key === 'ArrowRight' || event.key === 'd' || event.key === 'D') setControl('right', false);
  if (event.key === ' ' || event.key === 'ArrowUp' || event.key === 'w' || event.key === 'W') setControl('jump', false);
});

for (const [id, name] of [['left', 'left'], ['right', 'right'], ['jump', 'jump']]) {
  const button = document.querySelector('#' + id);
  const on = (event) => {
    event.preventDefault();
    setControl(name, true);
  };
  const off = (event) => {
    event.preventDefault();
    setControl(name, false);
  };
  button.addEventListener('pointerdown', on);
  button.addEventListener('pointerup', off);
  button.addEventListener('pointercancel', off);
  button.addEventListener('pointerleave', off);
}

document.querySelector('#again').onclick = () => location.reload();

// Read-only state, used by the two-client test.
window.devilState = () => ({
  x: Math.round(me.x),
  y: Math.round(me.y),
  dead: me.dead,
  deaths,
  frozen,
  others: [...others.values()].map((other) => ({ x: other.x === null ? null : Math.round(other.x), name: other.name })),
  offset: Math.round(clockOffset),
});

// ---------------------------------------------------------------- network

function setStatus(text) {
  statusEl.textContent = text;
}

async function main() {
  roomEl.textContent = code || '—';
  const chat = mountChat({ room: code, name: nick, playerId });
  requestAnimationFrame(frame);

  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    setStatus('No room code. Start from the hub.');
    return;
  }

  // A shared play link must register the player first: the ticket route checks
  // room membership in D1.
  const joined = await fetch(`/api/rooms/${code}/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-player-id': playerId },
    body: JSON.stringify({ name: nick }),
  }).catch(() => null);
  if (!joined || !joined.ok) {
    setStatus(joined && joined.status === 410 ? 'Room closed' : 'Cannot join room');
    return;
  }

  connection = connectRealtime({
    room: 'match:' + code,
    ticketUrl: `/api/rooms/${code}/ticket`,
    headers: { 'x-player-id': playerId },
    onStatus(state) {
      connected = state === 'connected';
      setStatus(
        state === 'connected'
          ? 'Online'
          : state === 'connecting'
            ? 'Connecting…'
            : state === 'unauthorized'
              ? 'Not allowed'
              : 'Offline',
      );
      if (connected) {
        chat?.attach((event, data) => connection.broadcast(event, data));
        connection.broadcast('hello', { name: nick });
      } else {
        chat?.detach();
      }
    },
    onMessage(message) {
      chat?.handle(message);
      if (message.type !== 'broadcast') return;
      if (message.userId === playerId) return;
      const data = message.data || {};

      // Do not answer hello with hello: the clients would loop forever.
      if (message.event === 'hello') {
        const other = ensureOther(message.userId);
        other.name = String(data.name || 'Player').slice(0, 20);
        if (connected && me.x === SPAWN.x) connection.broadcast('pos', { x: Math.round(me.x), y: Math.round(me.y), f: me.face });
        return;
      }

      if (message.event === 'pos') {
        const x = Number(data.x);
        const y = Number(data.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const other = ensureOther(message.userId);
        other.x = clamp(x, 0, WORLD_W);
        other.y = clamp(y, -50, WORLD_H);
        return;
      }

      if (message.event === 'win') {
        if (frozen) return;
        frozen = true;
        verdictEl.textContent = 'You lose.';
        overlay.classList.add('on');
        return;
      }

      if (message.event === 'sync') {
        connection.broadcast('syncreply', { echo: Number(data.s) || 0, s: Date.now() });
        return;
      }

      if (message.event === 'syncreply') {
        const echo = Number(data.echo) || 0;
        const theirs = Number(data.s) || 0;
        const rtt = Date.now() - echo;
        if (rtt >= 0 && rtt < bestRtt && rtt < 2000) {
          bestRtt = rtt;
          clockOffset = theirs + rtt / 2 - Date.now();
        }
      }
    },
  });

  // A player who joins later must still learn the other player's name.
  setInterval(() => {
    if (!connected) return;
    connection.broadcast('hello', { name: nick });
    connection.broadcast('sync', { s: Date.now() });
  }, 5000);
}

main();
