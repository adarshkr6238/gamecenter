import { connectRealtime } from '/vendor/realtime.js';
import { mountChat } from '/play/chat.js';

// WormZone: a two-player artillery duel in an underground cave.
// The terrain is a pixel grid, so a shell cuts a real hole in the ground.
// Both players build the same map from the room code, so both see the same
// explosion in the same place. One shot per turn.

const W = 960;
const H = 540;
const CELL = 4;
const GW = W / CELL;
const GH = H / CELL;
const GRAVITY = 470;
const WALK_SPEED = 100;
const WORM_W = 20;
const WORM_H = 26;
const MAX_HP = 100;
const BLAST = 46;
const START_ANGLE = 45;

const canvas = document.querySelector('#board');
const ctx = canvas.getContext('2d');
const statusEl = document.querySelector('#status');
const roomEl = document.querySelector('#room');
const turnEl = document.querySelector('#turn');
const powerEl = document.querySelector('#power');
const hpMeEl = document.querySelector('#hpMe');
const hpRivalEl = document.querySelector('#hpRival');
const cardMe = document.querySelector('#cardMe');
const cardRival = document.querySelector('#cardRival');
const nameMeEl = document.querySelector('#nameMe');
const nameRivalEl = document.querySelector('#nameRival');
const fireBtn = document.querySelector('#fire');
const overlay = document.querySelector('#overlay');
const verdictEl = document.querySelector('#verdict');

const params = new URLSearchParams(location.search);
const code = (params.get('room') || '').toUpperCase();
const nick = (params.get('name') || localStorage.getItem('gc_name') || 'Player').slice(0, 20);

let playerId = localStorage.getItem('gc_pid');
if (!playerId) {
  playerId = crypto.randomUUID();
  localStorage.setItem('gc_pid', playerId);
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------- terrain

const grid = new Uint8Array(GW * GH);
const pix = new Uint8ClampedArray(GW * GH * 4);
const tex = document.createElement('canvas');
tex.width = GW;
tex.height = GH;
const texCtx = tex.getContext('2d');
let texDirty = true;

const solid = (x, y) => {
  const cx = Math.floor(x / CELL);
  const cy = Math.floor(y / CELL);
  if (cx < 0 || cx >= GW) return true; // side walls
  if (cy < 0) return false;
  if (cy >= GH) return true; // floor under the bottom edge
  return grid[cy * GW + cx] === 1;
};

function paintCell(cx, cy) {
  const i = (cy * GW + cx) * 4;
  const solidHere = grid[cy * GW + cx] === 1;
  if (!solidHere) {
    pix[i + 3] = 0;
    return;
  }
  const openAbove = cy === 0 || grid[(cy - 1) * GW + cx] === 0;
  if (openAbove) {
    pix[i] = 96;
    pix[i + 1] = 128;
    pix[i + 2] = 78;
  } else {
    pix[i] = 66;
    pix[i + 1] = 82;
    pix[i + 2] = 104;
  }
  pix[i + 3] = 255;
}

function repaint(x0, x1, y0, y1) {
  const ax = clamp(x0, 0, GW - 1);
  const bx = clamp(x1, 0, GW - 1);
  const ay = clamp(y0, 0, GH - 1);
  const by = clamp(y1, 0, GH - 1);
  for (let cy = ay; cy <= by; cy++) {
    for (let cx = ax; cx <= bx; cx++) paintCell(cx, cy);
  }
  texDirty = true;
}

function carveCells(cx, cy, radius) {
  const r2 = radius * radius;
  for (let y = Math.max(0, cy - radius); y <= Math.min(GH - 1, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(GW - 1, cx + radius); x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) grid[y * GW + x] = 0;
    }
  }
}

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SPAWN_L = 130;
const SPAWN_R = W - 130;

function buildMap(seed) {
  const rnd = mulberry32(seed);
  grid.fill(0);
  pix.fill(0);

  // A rolling rock surface.
  const top = new Float32Array(GW);
  let level = 70 + rnd() * 12;
  for (let x = 0; x < GW; x++) {
    level += (rnd() - 0.5) * 2.4;
    level = clamp(level, 46, 100);
    top[x] = level;
  }
  for (let pass = 0; pass < 3; pass++) {
    for (let x = 0; x < GW; x++) {
      const a = top[Math.max(0, x - 1)];
      const b = top[x];
      const c = top[Math.min(GW - 1, x + 1)];
      top[x] = (a + b * 2 + c) / 4;
    }
  }
  for (let x = 0; x < GW; x++) {
    for (let y = Math.round(top[x]); y < GH; y++) grid[y * GW + x] = 1;
  }

  // Caves and tunnels inside the rock.
  for (let i = 0; i < 26; i++) {
    const cx = 6 + Math.floor(rnd() * (GW - 12));
    const from = Math.ceil(top[cx]) + 5;
    if (from > GH - 8) continue;
    const cy = from + Math.floor(rnd() * Math.max(1, GH - 8 - from));
    carveCells(cx, cy, 3 + Math.floor(rnd() * 8));
  }

  // Both spawns need firm ground under the worm.
  for (const spawnX of [SPAWN_L, SPAWN_R]) {
    const col = Math.floor(spawnX / CELL);
    const from = Math.ceil(top[col]);
    for (let x = col - 3; x <= col + 3; x++) {
      if (x < 0 || x >= GW) continue;
      for (let y = from; y < GH; y++) grid[y * GW + x] = 1;
    }
  }

  for (let cy = 0; cy < GH; cy++) {
    for (let cx = 0; cx < GW; cx++) paintCell(cx, cy);
  }
  texDirty = true;
}

function groundY(px) {
  const col = clamp(Math.floor(px / CELL), 0, GW - 1);
  for (let y = 0; y < GH; y++) {
    if (grid[y * GW + col] === 1) return y * CELL;
  }
  return H;
}

// ---------------------------------------------------------------- worms

const me = { x: SPAWN_L, y: 0, vy: 0, hp: MAX_HP, angle: START_ANGLE, onGround: false };
const rival = { x: null, y: null, vy: 0, hp: MAX_HP, angle: 180 - START_ANGLE, onGround: false, name: '' };
let rivalId = null;
let myTurn = false;
let gameOver = false;
let connected = false;
let connection = null;

function resetWorms() {
  me.x = SPAWN_L;
  me.y = groundY(SPAWN_L);
  me.vy = 0;
  me.hp = MAX_HP;
  me.angle = START_ANGLE;
  rival.x = SPAWN_R;
  rival.y = groundY(SPAWN_R);
  rival.hp = MAX_HP;
  rival.angle = 180 - START_ANGLE;
  updateHud();
}

function walk(worm, dir, dt) {
  const nx = worm.x + dir * WALK_SPEED * dt;
  if (nx < 6 || nx > W - 6) return;
  const free = (x, y) => !solid(x, y - 4) && !solid(x, y - WORM_H + 4);
  if (free(nx, worm.y)) {
    worm.x = nx;
    return;
  }
  // A worm climbs out of a shell hole instead of staying trapped in it.
  for (let lift = 6; lift <= 26; lift += 6) {
    if (free(worm.x, worm.y - lift) && free(nx, worm.y - lift)) {
      worm.x = nx;
      worm.y -= lift;
      return;
    }
  }
}

function settle(worm, dt) {
  if (solid(worm.x, worm.y + 1)) {
    worm.vy = 0;
    worm.onGround = true;
    return;
  }
  worm.onGround = false;
  worm.vy = Math.min(worm.vy + 1200 * dt, 900);
  let move = worm.vy * dt;
  while (move > 0) {
    const step = Math.min(2, move);
    if (solid(worm.x, worm.y + step)) {
      worm.vy = 0;
      worm.onGround = true;
      break;
    }
    worm.y += step;
    move -= step;
  }
  // A worm that falls into a deep cave comes back at the top of the heap.
  if (worm.y > H) {
    worm.y = groundY(worm.x);
    worm.vy = 0;
  }
}

// ---------------------------------------------------------------- shell

const shell = { active: false, x: 0, y: 0, vx: 0, vy: 0, mine: false, life: 0 };
const trail = [];

function launch(x, y, angleDeg, power, mine) {
  const rad = ((Number(angleDeg) || 45) * Math.PI) / 180;
  const speed = 280 + clamp(Number(power) || 0, 0, 1) * 470;
  shell.active = true;
  shell.x = x + Math.cos(rad) * 24;
  shell.y = y - 18 - Math.sin(rad) * 24;
  shell.vx = Math.cos(rad) * speed;
  shell.vy = -Math.sin(rad) * speed;
  shell.mine = mine;
  shell.life = 0;
  trail.length = 0;
}

function endShot() {
  if (!shell.active) return;
  shell.active = false;
  if (shell.mine) {
    myTurn = false;
    updateHud();
    setTimeout(() => {
      if (gameOver || !connection) return;
      connection.broadcast('turn', { from: playerId });
    }, 900);
  }
}

function damage(worm, x, y) {
  if (worm.x === null) return;
  const d = Math.hypot(worm.x - x, worm.y - WORM_H / 2 - y);
  const reach = BLAST + 16;
  if (d > reach) return;
  const amount = Math.max(6, Math.round(72 * (1 - d / reach)));
  worm.hp = Math.max(0, worm.hp - amount);
}

function explode(x, y) {
  const cx = Math.floor(x / CELL);
  const cy = Math.floor(y / CELL);
  const cells = Math.ceil(BLAST / CELL);
  carveCells(cx, cy, cells);
  repaint(cx - cells - 1, cx + cells + 1, cy - cells - 1, cy + cells + 1);
  damage(me, x, y);
  damage(rival, x, y);
  updateHud();
  endShot();
  checkOver();
}

function stepShell(dt) {
  if (!shell.active) return;
  const parts = 6;
  const h = dt / parts;
  for (let i = 0; i < parts && shell.active; i++) {
    shell.vy += GRAVITY * h;
    shell.x += shell.vx * h;
    shell.y += shell.vy * h;
    if (shell.x < -40 || shell.x > W + 40 || shell.y < -400 || shell.y > H + 40) {
      endShot();
      return;
    }
    // The shell only stops on the ground. Both clients keep the same grid, so
    // both explosions land on the same pixel. A worm takes damage from the blast.
    if (solid(shell.x, shell.y)) {
      explode(shell.x, shell.y);
      return;
    }
  }
  shell.life += dt;
  trail.push({ x: shell.x, y: shell.y });
  if (trail.length > 40) trail.shift();
  if (shell.life > 8) endShot();
}

function checkOver() {
  if (gameOver) return;
  if (me.hp <= 0 || rival.hp <= 0) {
    gameOver = true;
    const draw = me.hp <= 0 && rival.hp <= 0;
    const won = me.hp > 0 && rival.hp <= 0;
    // The winner id is the other player's id when I lost, so both sides agree.
    const winner = draw ? null : won ? playerId : rivalId;
    showResult(draw ? 'Draw.' : won ? 'You win!' : 'You lose.');
    if (connection) connection.broadcast('over', { winner });
  }
}

function showResult(text) {
  overlay.classList.add('on');
  verdictEl.textContent = text;
  fireBtn.disabled = true;
}

// ---------------------------------------------------------------- input

let charging = false;
let power = 0;
let powerDir = 1;
const held = { left: false, right: false, up: false, down: false };

function canShoot() {
  return connected && myTurn && !shell.active && !gameOver && rival.x !== null;
}

function aim(delta) {
  me.angle = clamp(me.angle + delta, 8, 172);
}

function update(dt) {
  if (!gameOver) {
    if (held.left) walk(me, -1, dt);
    if (held.right) walk(me, 1, dt);
    if (held.up) aim(24 * dt);
    if (held.down) aim(-24 * dt);
    if (charging) {
      power += powerDir * dt / 1.1;
      if (power > 1) {
        power = 1;
        powerDir = -1;
      }
      if (power < 0) {
        power = 0;
        powerDir = 1;
      }
      powerEl.textContent = Math.round(power * 100) + '%';
    }
    settle(me, dt);
    if (rival.x !== null) {
      settle(rival, dt);
      // The rival slides down when its own ground is gone.
      if (!solid(rival.x, rival.y + 1) && rival.vy === 0) rival.vy = 120;
    }
    stepShell(dt);
  }
  fireBtn.disabled = !canShoot();
}

function shoot() {
  if (!canShoot()) return;
  launch(me.x, me.y, me.angle, power, true);
  connection.broadcast('fire', { x: Math.round(me.x), y: Math.round(me.y), angle: me.angle, power: Number(power.toFixed(3)) });
  myTurn = false;
  power = 0;
  powerEl.textContent = '0%';
  updateHud();
}

function updateHud() {
  hpMeEl.style.width = me.hp + '%';
  hpRivalEl.style.width = rival.hp + '%';
  const turnText = !connected
    ? 'Offline'
    : rival.x === null
      ? 'Waiting for the other player…'
      : gameOver
        ? 'Game over'
        : myTurn
          ? 'Your turn'
          : 'Rival’s turn';
  turnEl.textContent = turnText;
  cardMe.classList.toggle('on', connected && myTurn && !gameOver);
  cardRival.classList.toggle('on', connected && !myTurn && !gameOver);
  nameMeEl.textContent = nick;
  nameRivalEl.textContent = rival.name || 'Rival';
}

function bindHold(id, key) {
  const button = document.querySelector('#' + id);
  const on = (event) => {
    event.preventDefault();
    held[key] = true;
  };
  const off = (event) => {
    event.preventDefault();
    held[key] = false;
  };
  button.addEventListener('pointerdown', on);
  button.addEventListener('pointerup', off);
  button.addEventListener('pointercancel', off);
  button.addEventListener('pointerleave', off);
}

bindHold('left', 'left');
bindHold('right', 'right');
bindHold('up', 'up');
bindHold('down', 'down');

fireBtn.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  if (!canShoot()) return;
  charging = true;
  power = 0;
  powerDir = 1;
  powerEl.textContent = '0%';
});
fireBtn.addEventListener('pointerup', (event) => {
  event.preventDefault();
  if (!charging) return;
  charging = false;
  shoot();
});
fireBtn.addEventListener('pointercancel', () => {
  charging = false;
});
// A finger that slides off the button still fires on release.
addEventListener('pointerup', () => {
  if (!charging) return;
  charging = false;
  shoot();
});

addEventListener('keydown', (event) => {
  if (event.repeat) return;
  const k = event.key;
  if (k === 'ArrowLeft' || k === 'a' || k === 'A') held.left = true;
  if (k === 'ArrowRight' || k === 'd' || k === 'D') held.right = true;
  if (k === 'ArrowUp' || k === 'w' || k === 'W') held.up = true;
  if (k === 'ArrowDown' || k === 's' || k === 'S') held.down = true;
  if (k === ' ') {
    event.preventDefault();
    if (canShoot()) {
      charging = true;
      power = 0;
      powerDir = 1;
    }
  }
});

addEventListener('keyup', (event) => {
  const k = event.key;
  if (k === 'ArrowLeft' || k === 'a' || k === 'A') held.left = false;
  if (k === 'ArrowRight' || k === 'd' || k === 'D') held.right = false;
  if (k === 'ArrowUp' || k === 'w' || k === 'W') held.up = false;
  if (k === 'ArrowDown' || k === 's' || k === 'S') held.down = false;
  if (k === ' ') {
    event.preventDefault();
    if (charging) {
      charging = false;
      shoot();
    }
  }
});

document.querySelector('#again').onclick = () => location.reload();

// ---------------------------------------------------------------- drawing

function roundedRect(x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    return;
  }
  ctx.fillRect(x, y, w, h);
}

function drawWorm(worm, color, label, showAim) {
  if (worm.x === null) return;
  const x = worm.x - WORM_W / 2;
  const y = worm.y - WORM_H;
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath();
  ctx.ellipse(worm.x, worm.y + 2, WORM_W * 0.62, 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = color;
  roundedRect(x, y, WORM_W, WORM_H, 9);
  ctx.fillStyle = '#04160d';
  ctx.fillRect(x + 5, y + 9, 4, 4);
  ctx.fillRect(x + 12, y + 9, 4, 4);
  if (label) {
    ctx.fillStyle = '#8b98a9';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label.slice(0, 14), worm.x, y - 8);
  }
  // Health pip above the worm.
  const w = 32;
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(worm.x - w / 2, y - 20, w, 4);
  ctx.fillStyle = color;
  ctx.fillRect(worm.x - w / 2, y - 20, (w * worm.hp) / MAX_HP, 4);

  if (showAim) {
    const rad = (worm.angle * Math.PI) / 180;
    const len = 26 + power * 60;
    ctx.strokeStyle = '#35d07f';
    ctx.lineWidth = 3;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.moveTo(worm.x + Math.cos(rad) * 16, y + 6 - Math.sin(rad) * 16);
    ctx.lineTo(worm.x + Math.cos(rad) * len, y + 6 - Math.sin(rad) * len);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function draw() {
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#101820');
  sky.addColorStop(1, '#1a232f');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  if (texDirty) {
    texCtx.putImageData(new ImageData(pix, GW, GH), 0, 0);
    texDirty = false;
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tex, 0, 0, GW, GH, 0, 0, W, H);
  ctx.imageSmoothingEnabled = true;

  if (trail.length > 1) {
    ctx.strokeStyle = 'rgba(255,209,102,0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    trail.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  }

  drawWorm(rival, '#4c8dff', rival.name, false);
  drawWorm(me, '#35d07f', '', connected && myTurn && !gameOver);

  if (shell.active) {
    ctx.fillStyle = '#ffd166';
    ctx.beginPath();
    ctx.arc(shell.x, shell.y, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  if (!connected) {
    ctx.fillStyle = '#8b98a9';
    ctx.font = '600 17px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(statusEl.textContent, W / 2, 60);
  } else if (rival.x === null) {
    ctx.fillStyle = '#8b98a9';
    ctx.font = '600 17px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Waiting for the other player to join…', W / 2, 60);
  }
}

// ---------------------------------------------------------------- loop

buildMap(hashString(code || 'wormzone'));
resetWorms();

let lastFrame = performance.now();
let accumulator = 0;
const STEP = 1 / 60;

function frame(now) {
  const real = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  accumulator += real;
  let guard = 0;
  while (accumulator >= STEP && guard++ < 5) {
    update(STEP);
    accumulator -= STEP;
  }
  draw();
  requestAnimationFrame(frame);
}

// Read-only state for the two-window test.
window.wormzoneState = () => ({
  myTurn,
  rivalId,
  hpMe: me.hp,
  hpRival: rival.hp,
  myX: Math.round(me.x),
  myY: Math.round(me.y),
  angle: Math.round(me.angle),
  rivalX: rival.x === null ? null : Math.round(rival.x),
  rivalY: rival.y === null ? null : Math.round(rival.y),
  shell: shell.active,
  gameOver,
  terrainHole: (() => {
    let count = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === 0) count++;
    return count;
  })(),
});

// ---------------------------------------------------------------- network

function setStatus(text) {
  statusEl.textContent = text;
}

async function main() {
  roomEl.textContent = code || '—';
  requestAnimationFrame(frame);

  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    setStatus('No room code. Start from the hub.');
    return;
  }

  const joined = await fetch(`/api/rooms/${code}/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-player-id': playerId },
    body: JSON.stringify({ name: nick }),
  }).catch(() => null);
  if (!joined || !joined.ok) {
    setStatus(joined && joined.status === 410 ? 'Room closed' : 'Cannot join room');
    return;
  }

  const chat = mountChat({ room: code, name: nick, playerId });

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
      updateHud();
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

      if (message.event === 'hello') {
        rival.name = String(data.name || 'Rival').slice(0, 20);
        if (rivalId === null) {
          rivalId = message.userId;
          // The player with the smaller id shoots first and stands on the left.
          // Both sides make the same choice, so the worms never share a spot.
          myTurn = playerId < rivalId;
          me.x = myTurn ? SPAWN_L : SPAWN_R;
          me.y = groundY(me.x);
          me.vy = 0;
          me.angle = myTurn ? START_ANGLE : 180 - START_ANGLE;
          rival.x = myTurn ? SPAWN_R : SPAWN_L;
          rival.y = groundY(rival.x);
          rival.vy = 0;
        }
        updateHud();
        if (connected) connection.broadcast('state', { hp: me.hp, x: Math.round(me.x), y: Math.round(me.y), angle: me.angle });
        return;
      }

      if (message.event === 'state') {
        const hp = Number(data.hp);
        const x = Number(data.x);
        const y = Number(data.y);
        if (Number.isFinite(hp)) rival.hp = clamp(Math.round(hp), 0, MAX_HP);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          rival.x = clamp(x, 0, W);
          if (!shell.active) {
            rival.y = clamp(y, 0, H);
            rival.vy = 0;
          }
        }
        if (Number.isFinite(Number(data.angle))) rival.angle = Number(data.angle);
        updateHud();
        checkOver();
        return;
      }

      if (message.event === 'fire') {
        const x = Number(data.x);
        const y = Number(data.y);
        const angle = Number(data.angle);
        const shotPower = Number(data.power);
        if (![x, y, angle, shotPower].every(Number.isFinite)) return;
        rival.x = clamp(x, 0, W);
        rival.y = clamp(y, 0, H);
        rival.angle = angle;
        launch(x, y, angle, clamp(shotPower, 0, 1), false);
        return;
      }

      if (message.event === 'turn') {
        if (gameOver) return;
        myTurn = data.from !== playerId;
        updateHud();
        return;
      }

      if (message.event === 'over') {
        if (gameOver) return;
        gameOver = true;
        const won = data.winner && data.winner === playerId;
        showResult(won ? 'You win!' : 'You lose.');
        return;
      }
    },
  });

  // A late joiner must still learn the other player's name and the state.
  setInterval(() => {
    if (!connected) return;
    connection.broadcast('hello', { name: nick });
    connection.broadcast('state', { hp: me.hp, x: Math.round(me.x), y: Math.round(me.y), angle: me.angle });
  }, 2000);
}

main();
