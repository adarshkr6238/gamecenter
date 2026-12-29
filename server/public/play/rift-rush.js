import { connectRealtime } from '/vendor/realtime.js';
import { mountChat } from '/play/chat.js';

// Rift Rush: a top-down survival arena for any number of players in one room.
// Collect energy, knock rivals into the void, and finish with the highest score.
// A death resets your score to 0 and scatters the points around the arena.
//
// The arena, the fragments, the reactor cores and the platform collapses come
// from the room code and the match clock, so every phone builds the same world.
// Each phone owns its own drone: it moves it and reports its position. A
// shockwave is broadcast, and every phone pushes its own drone, so no phone has
// to trust another about where it is.

// ---------------------------------------------------------------- constants

const WORLD = 1600;
const C = WORLD / 2;
const MATCH = 240; // 4 minutes
const SPEED = 250;
const KNOCK = 640;
const WAVE_RANGE = 215;
const WAVE_HALF = 0.62; // half of the shockwave cone, in radians
const WAVE_CD = 4;
const DASH_CD = 3;
const DASH_IMPULSE = 1150;
const FALL_LIMIT = 0.55;
const RESPAWN = 2;
const PROTECT = 1;
const PICK_R = 32;
const KILL_BONUS = 5;

const SMALL_EVERY = 1.5;
const SMALL_LIFE = 16;
const SMALL_N = 3;
const CRYSTAL_FIRST = 5;
const CRYSTAL_EVERY = 9;
const CRYSTAL_LIFE = 18;
const CRYSTAL_N = 2;
const CORE_FIRST = 12;
const CORE_EVERY = 22;
const CORE_WARN = 3;
const CORE_LIFE = 12;
const CORE_VALUE = 8;

const COLORS = ['#35d07f', '#4c8dff', '#ffd166', '#ff7b72', '#c48bff', '#4ce0d2', '#ff9f43', '#9aa7ff'];

// ---------------------------------------------------------------- elements

const canvas = document.querySelector('#board');
const ctx = canvas.getContext('2d');
const statusEl = document.querySelector('#status');
const timerEl = document.querySelector('#timer');
const phaseEl = document.querySelector('#phase');
const rankEl = document.querySelector('#rank');
const bannerEl = document.querySelector('#banner');
const waitingEl = document.querySelector('#waiting');
const roomEl = document.querySelector('#roomCode');
const overlay = document.querySelector('#overlay');
const verdictEl = document.querySelector('#verdict');
const finalListEl = document.querySelector('#finalList');
const statsEl = document.querySelector('#stats');
const againBtn = document.querySelector('#again');
const attackBtn = document.querySelector('#attack');
const dashBtn = document.querySelector('#dash');
const joyZone = document.querySelector('#joy');
const aimZone = document.querySelector('#aim');
const joyBase = document.querySelector('#joyBase');
const joyKnob = document.querySelector('#joyKnob');
const hitFlash = document.querySelector('#hitflash');

const params = new URLSearchParams(location.search);
const code = (params.get('room') || '').toUpperCase();
const nick = (params.get('name') || localStorage.getItem('gc_name') || 'Player').slice(0, 20);
const seedText = code || 'RIFTRUSH';
const seed = hashString(seedText);

let playerId = localStorage.getItem('gc_pid');
if (!playerId) {
  playerId = crypto.randomUUID();
  localStorage.setItem('gc_pid', playerId);
}

// ---------------------------------------------------------------- helpers

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const esc = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortId = (id) => String(id).slice(0, 8);

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rngFor(text) {
  let a = hashString(text) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rng) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

const colorOf = (id) => COLORS[hashString(String(id)) % COLORS.length];

// ---------------------------------------------------------------- arena

// Discs that float over the void. Neighbours overlap a little, so a drone can
// walk from disc to disc, but the gaps between them are lethal.
function buildPlatforms() {
  const rng = rngFor(seedText + '|arena');
  const list = [
    { id: 'core', x: C, y: C, r: 250, ring: 'core', collapseAt: Infinity },
  ];
  const midTimes = shuffle([128, 152, 178, 206], rng);
  for (let i = 0; i < 8; i++) {
    const a = ((-90 + i * 45) * Math.PI) / 180;
    list.push({
      id: 'm' + i,
      x: C + Math.cos(a) * 360 + (rng() - 0.5) * 12,
      y: C + Math.sin(a) * 360 + (rng() - 0.5) * 12,
      r: 125,
      ring: 'mid',
      // Half of the middle ring breaks late in the match.
      collapseAt: i % 2 === 0 ? midTimes[i / 2] : Infinity,
    });
  }
  const outerTimes = shuffle([68, 82, 96, 110, 124, 138, 152, 166, 180, 194, 208, 222], rng);
  for (let i = 0; i < 12; i++) {
    const a = ((-90 + i * 30 + 15) * Math.PI) / 180;
    list.push({
      id: 'o' + i,
      x: C + Math.cos(a) * 580 + (rng() - 0.5) * 12,
      y: C + Math.sin(a) * 580 + (rng() - 0.5) * 12,
      r: 115,
      ring: 'outer',
      collapseAt: outerTimes[i],
    });
  }
  return list;
}

const platforms = buildPlatforms();

const alivePlatforms = (t) => platforms.filter((p) => t < p.collapseAt);

function onPlatform(x, y, t) {
  for (const p of platforms) {
    if (t >= p.collapseAt) continue;
    const dx = x - p.x;
    const dy = y - p.y;
    if (dx * dx + dy * dy <= p.r * p.r) return true;
  }
  return false;
}

// ---------------------------------------------------------------- fragments

// A fragment is a pure function of its id and its spawn time, so every phone
// puts it on the same disc in the same spot.
function fragSpot(id, spawnAt, kind) {
  const alive = alivePlatforms(spawnAt);
  if (!alive.length) return null;
  let pool = alive;
  if (kind === 'crystal') {
    const edge = alive.filter((p) => p.ring !== 'core');
    if (edge.length) pool = edge;
  }
  const rng = rngFor(seedText + '|f|' + id);
  const p = pool[Math.floor(rng() * pool.length) % pool.length];
  const a = rng() * Math.PI * 2;
  const r = Math.sqrt(rng()) * p.r * 0.82;
  return { x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r };
}

// Fragments taken by anyone. A late joiner only sees fragments that appeared
// after arriving, so an old match does not start with a full arena.
const gone = new Set();
const shards = new Map();
let seenFrom = -1;

function visibleFrags(t) {
  const out = [];
  if (t < 0) return out;

  const lastK = Math.floor(t / SMALL_EVERY);
  const firstK = Math.max(0, Math.floor((t - SMALL_LIFE) / SMALL_EVERY));
  for (let k = firstK; k <= lastK; k++) {
    const spawnAt = k * SMALL_EVERY;
    if (t - spawnAt > SMALL_LIFE) continue;
    if (spawnAt < seenFrom) continue;
    for (let i = 0; i < SMALL_N; i++) {
      const id = 's' + k + '_' + i;
      if (gone.has(id)) continue;
      const spot = fragSpot(id, spawnAt, 'small');
      if (!spot) continue;
      out.push({ id, x: spot.x, y: spot.y, v: 1, kind: 'small', at: spawnAt });
    }
  }

  if (t >= CRYSTAL_FIRST) {
    const lastC = Math.floor((t - CRYSTAL_FIRST) / CRYSTAL_EVERY);
    const firstC = Math.max(0, Math.floor((t - CRYSTAL_FIRST - CRYSTAL_LIFE) / CRYSTAL_EVERY));
    for (let k = firstC; k <= lastC; k++) {
      const spawnAt = CRYSTAL_FIRST + k * CRYSTAL_EVERY;
      if (t - spawnAt > CRYSTAL_LIFE) continue;
      if (spawnAt < seenFrom) continue;
      for (let i = 0; i < CRYSTAL_N; i++) {
        const id = 'c' + k + '_' + i;
        if (gone.has(id)) continue;
        const spot = fragSpot(id, spawnAt, 'crystal');
        if (!spot) continue;
        out.push({ id, x: spot.x, y: spot.y, v: 3, kind: 'crystal', at: spawnAt });
      }
    }
  }

  return out;
}

// The reactor core appears in the middle of the arena on a timer.
function coreAt(t) {
  if (t < CORE_FIRST) return null;
  const n = Math.floor((t - CORE_FIRST) / CORE_EVERY);
  const start = CORE_FIRST + n * CORE_EVERY;
  const local = t - start;
  if (local < CORE_WARN) return { state: 'warn', n, left: CORE_WARN - local };
  const id = 'r' + n;
  if (local >= CORE_WARN + CORE_LIFE || gone.has(id)) return null;
  const rng = rngFor(seedText + '|core|' + n);
  const a = rng() * Math.PI * 2;
  const rad = rng() * 140;
  return {
    state: 'live',
    id,
    n,
    x: C + Math.cos(a) * rad,
    y: C + Math.sin(a) * rad,
    v: CORE_VALUE,
    left: CORE_WARN + CORE_LIFE - local,
    life: CORE_LIFE,
  };
}

// A dead player's points fall on the floor as small shards. The spot comes from
// the drop id, so every phone scatters them in the same place.
function spawnDrop(dropId, x, y, n, v) {
  const rng = rngFor(seedText + '|drop|' + dropId);
  for (let i = 0; i < n; i++) {
    const id = 'd' + dropId + '#' + i;
    if (gone.has(id) || shards.has(id)) continue;
    const a = rng() * Math.PI * 2;
    const rad = 24 + rng() * 78;
    shards.set(id, {
      id,
      x: clamp(x + Math.cos(a) * rad, 8, WORLD - 8),
      y: clamp(y + Math.sin(a) * rad, 8, WORLD - 8),
      v,
      until: elapsed + 14,
    });
  }
}

// ---------------------------------------------------------------- players

const peers = new Map(); // other players, by id

const me = {
  id: playerId,
  name: nick,
  x: C,
  y: C,
  vx: 0,
  vy: 0,
  kvx: 0,
  kvy: 0,
  dvx: 0,
  dvy: 0,
  angle: 0,
  score: 0,
  dead: false,
  respawnAt: 0,
  invulnUntil: 0,
  attackCd: 0,
  dashCd: 0,
  knockT: 0,
  fallT: 0,
  hitFlash: 0,
  deaths: 0,
  kills: 0,
  frags: 0,
  best: 0,
  streak: 0,
  bestStreak: 0,
  lastHitBy: null,
  lastHitAt: -99,
  dropSeq: 0,
};

let elapsed = -3;
let over = false;
let connected = false;
let connection = null;
let hostId = playerId;
let hostSilence = 0;
let sendTimer = 0;
let msgCount = 0;
let hudTimer = 0;
let barTimer = 0;
let barHeight = 0;
let pruneTimer = 0;
let camX = C;
let camY = C;
let view = { w: 1, h: 1, scale: 1, dpr: 1 };
let mouseAim = null;
let aimStickUntil = 0;
let visible = [];

// A phone in full screen turned by CSS shows the page 90° on its side, so a
// finger delta must turn back into a page delta.
const rotated = () => document.body.classList.contains('fs-rotate');
const pageDelta = (dx, dy) => (rotated() ? { x: dy, y: -dx } : { x: dx, y: dy });
// A screen point as a page point, for a page that turned by CSS.
const screenToPage = (sx, sy) => (rotated() ? { x: sy, y: innerWidth - sx } : { x: sx, y: sy });

function placeAt(platform, spread = 0.6) {
  const a = Math.random() * Math.PI * 2;
  const r = Math.sqrt(Math.random()) * platform.r * spread;
  return { x: platform.x + Math.cos(a) * r, y: platform.y + Math.sin(a) * r };
}

function spawnSpot() {
  const alive = alivePlatforms(Math.max(0, elapsed));
  if (!alive.length) return { x: C, y: C };
  // Prefer a disc where no other drone is near, so a respawn is not a free hit.
  let best = null;
  let bestDist = -1;
  for (const p of alive) {
    let near = Infinity;
    for (const q of [me, ...peers.values()]) {
      if (q === me || q.dead) continue;
      near = Math.min(near, Math.hypot(q.x - p.x, q.y - p.y));
    }
    if (!Number.isFinite(near)) near = 2000;
    const score = near + Math.random() * 60 + (p.ring === 'core' ? 40 : 0);
    if (score > bestDist) {
      bestDist = score;
      best = p;
    }
  }
  return placeAt(best || alive[0]);
}

function respawn() {
  const spot = spawnSpot();
  me.x = spot.x;
  me.y = spot.y;
  me.vx = me.vy = me.kvx = me.kvy = me.dvx = me.dvy = 0;
  me.knockT = 0;
  me.fallT = 0;
  me.dead = false;
  me.invulnUntil = Math.max(elapsed, 0) + PROTECT;
  me.lastHitBy = null;
  me.lastHitAt = -99;
  broadcastState();
}

function allPlayers() {
  return [me, ...peers.values()];
}

function ranking() {
  const list = allPlayers().map((p) => ({
    id: p.id,
    name: p.name,
    score: p.score || 0,
    me: p.id === playerId,
    dead: !!p.dead,
  }));
  list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return list;
}

function ensurePeer(id, name) {
  let peer = peers.get(id);
  if (!peer) {
    peer = {
      id,
      name: name || 'Player',
      x: C,
      y: C,
      tx: C,
      ty: C,
      angle: 0,
      score: 0,
      dead: false,
      seen: performance.now(),
    };
    peers.set(id, peer);
  } else {
    if (name && peer.name !== name) peer.name = name;
    peer.seen = performance.now();
  }
  return peer;
}

// ---------------------------------------------------------------- growth / death

function die() {
  if (me.dead || over || elapsed < 0) return;
  const lost = me.score;
  const killedBy = elapsed - me.lastHitAt < 3 ? me.lastHitBy : null;

  me.dead = true;
  me.deadX = me.x;
  me.deadY = me.y;
  me.score = 0;
  me.streak = 0;
  me.deaths += 1;
  me.respawnAt = elapsed + RESPAWN;
  me.fallT = 0;
  me.kvx = me.kvy = me.dvx = me.dvy = 0;
  me.dropSeq += 1;

  const n = Math.min(lost, 16);
  const v = n > 0 ? Math.max(1, Math.round(lost / n)) : 0;
  const dropId = shortId(playerId) + '-' + me.deaths;
  if (n > 0) {
    spawnDrop(dropId, me.x, me.y, n, v);
  }
  if (connected && connection) {
    connection.broadcast('dead', {
      by: killedBy || '',
      x: Math.round(me.x),
      y: Math.round(me.y),
      n,
      v,
      drop: dropId,
      name: nick,
    });
  }
  broadcastState();
}

function collect() {
  if (me.dead || over || elapsed < 0) return;
  const picked = [];
  for (const f of visible) {
    if (gone.has(f.id)) continue;
    if (Math.hypot(me.x - f.x, me.y - f.y) > PICK_R) continue;
    gone.add(f.id);
    me.score += f.v;
    me.frags += 1;
    picked.push(f.id);
  }
  for (const shard of [...shards.values()]) {
    if (gone.has(shard.id)) continue;
    if (Math.hypot(me.x - shard.x, me.y - shard.y) > PICK_R) continue;
    gone.add(shard.id);
    shards.delete(shard.id);
    me.score += shard.v;
    me.frags += 1;
    picked.push(shard.id);
  }
  if (!picked.length) return;
  me.best = Math.max(me.best, me.score);
  if (connected && connection) connection.broadcast('pick', { ids: picked });
}

// ---------------------------------------------------------------- shockwave

const waves = [];

function canAct() {
  return !me.dead && !over && elapsed >= 0 && elapsed < MATCH;
}

function fireWave() {
  if (!canAct() || me.attackCd > 0) return;
  me.attackCd = WAVE_CD;
  waves.push({ x: me.x, y: me.y, a: me.angle, t0: performance.now(), own: true });
  if (connected && connection) {
    connection.broadcast('wave', {
      x: Math.round(me.x),
      y: Math.round(me.y),
      a: Math.round(me.angle * 100),
    });
  }
}

// Every phone pushes its own drone. A wave is only a request.
function takeWave(x, y, a, from) {
  if (!canAct()) return;
  if (elapsed < me.invulnUntil) return;
  const dx = me.x - x;
  const dy = me.y - y;
  const dist = Math.hypot(dx, dy);
  if (dist > WAVE_RANGE + 14) return;
  let diff = Math.atan2(dy, dx) - a;
  diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  if (Math.abs(diff) > WAVE_HALF && dist > 40) return;

  const falloff = 1 - 0.45 * Math.min(1, dist / WAVE_RANGE);
  const nx = dist > 1 ? dx / dist : Math.cos(a);
  const ny = dist > 1 ? dy / dist : Math.sin(a);
  me.kvx += nx * KNOCK * falloff;
  me.kvy += ny * KNOCK * falloff;
  me.knockT = 0.4;
  me.lastHitBy = from;
  me.lastHitAt = elapsed;
  me.hitFlash = 0.3;
  hitFlash.style.opacity = '1';
  setTimeout(() => (hitFlash.style.opacity = '0'), 140);
}

function dash() {
  if (!canAct() || me.dashCd > 0) return;
  me.dashCd = DASH_CD;
  let dx = moveX;
  let dy = moveY;
  if (Math.hypot(dx, dy) < 0.2) {
    dx = Math.cos(me.angle);
    dy = Math.sin(me.angle);
  }
  const len = Math.hypot(dx, dy) || 1;
  me.dvx += (dx / len) * DASH_IMPULSE;
  me.dvy += (dy / len) * DASH_IMPULSE;
}

// ---------------------------------------------------------------- input

const held = { left: false, right: false, up: false, down: false };
let joyId = null;
let joyX = 0;
let joyY = 0;
let joyOX = 0;
let joyOY = 0;
let moveX = 0;
let moveY = 0;
let aimId = null;
let aimX = 0;
let aimY = 0;

function readMove() {
  let x = 0;
  let y = 0;
  if (held.left) x -= 1;
  if (held.right) x += 1;
  if (held.up) y -= 1;
  if (held.down) y += 1;
  if (joyId !== null) {
    x = joyX;
    y = joyY;
  }
  const len = Math.hypot(x, y);
  if (len > 1) {
    x /= len;
    y /= len;
  }
  moveX = x;
  moveY = y;
}

function joyStart(event) {
  if (joyId !== null) return;
  joyId = event.pointerId;
  joyOX = event.clientX;
  joyOY = event.clientY;
  const p = screenToPage(joyOX, joyOY);
  joyBase.style.left = p.x + 'px';
  joyBase.style.top = p.y + 'px';
  joyBase.classList.add('on');
  joyKnob.style.transform = 'translate(0px, 0px)';
  joyX = 0;
  joyY = 0;
  try {
    joyZone.setPointerCapture?.(event.pointerId);
  } catch {}
  event.preventDefault();
}

function joyMove(event) {
  if (event.pointerId !== joyId) return;
  const d = pageDelta(event.clientX - joyOX, event.clientY - joyOY);
  const len = Math.hypot(d.x, d.y);
  const cap = 54;
  const k = len > cap ? cap / len : 1;
  const kx = d.x * k;
  const ky = d.y * k;
  joyKnob.style.transform = `translate(${kx}px, ${ky}px)`;
  joyX = kx / cap;
  joyY = ky / cap;
  event.preventDefault();
}

function joyEnd(event) {
  if (event.pointerId !== joyId) return;
  joyId = null;
  joyX = 0;
  joyY = 0;
  joyBase.classList.remove('on');
}

joyZone.addEventListener('pointerdown', joyStart);
joyZone.addEventListener('pointermove', joyMove);
joyZone.addEventListener('pointerup', joyEnd);
joyZone.addEventListener('pointercancel', joyEnd);

function aimStart(event) {
  aimId = event.pointerId;
  aimX = event.clientX;
  aimY = event.clientY;
  try {
    aimZone.setPointerCapture?.(event.pointerId);
  } catch {}
  event.preventDefault();
}

function aimMove(event) {
  if (event.pointerId !== aimId) return;
  const d = pageDelta(event.clientX - aimX, event.clientY - aimY);
  if (Math.hypot(d.x, d.y) < 10) return;
  me.angle = Math.atan2(d.y, d.x);
  aimStickUntil = performance.now() + 1600;
  aimX = event.clientX;
  aimY = event.clientY;
  event.preventDefault();
}

function aimEnd(event) {
  if (event.pointerId !== aimId) return;
  aimId = null;
}

aimZone.addEventListener('pointerdown', aimStart);
aimZone.addEventListener('pointermove', aimMove);
aimZone.addEventListener('pointerup', aimEnd);
aimZone.addEventListener('pointercancel', aimEnd);

attackBtn.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  event.stopPropagation();
  fireWave();
});
dashBtn.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  event.stopPropagation();
  dash();
});

addEventListener('keydown', (event) => {
  const k = event.key;
  if (k === 'a' || k === 'A' || k === 'ArrowLeft') held.left = true;
  if (k === 'd' || k === 'D' || k === 'ArrowRight') held.right = true;
  if (k === 'w' || k === 'W' || k === 'ArrowUp') held.up = true;
  if (k === 's' || k === 'S' || k === 'ArrowDown') held.down = true;
  if (k === ' ' || k === 'Shift') {
    event.preventDefault();
    if (!event.repeat) dash();
  }
  if (k === 'e' || k === 'E') fireWave();
});

addEventListener('keyup', (event) => {
  const k = event.key;
  if (k === 'a' || k === 'A' || k === 'ArrowLeft') held.left = false;
  if (k === 'd' || k === 'D' || k === 'ArrowRight') held.right = false;
  if (k === 'w' || k === 'W' || k === 'ArrowUp') held.up = false;
  if (k === 's' || k === 'S' || k === 'ArrowDown') held.down = false;
});

addEventListener('pointermove', (event) => {
  if (event.pointerType === 'mouse') mouseAim = { x: event.clientX, y: event.clientY };
});
addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'mouse' || event.button !== 0) return;
  const target = event.target;
  if (target !== canvas && !target.classList?.contains('zone')) return;
  mouseAim = { x: event.clientX, y: event.clientY };
  fireWave();
});

// ---------------------------------------------------------------- step

function stepMe(dt) {
  me.attackCd = Math.max(0, me.attackCd - dt);
  me.dashCd = Math.max(0, me.dashCd - dt);
  me.knockT = Math.max(0, me.knockT - dt);
  me.hitFlash = Math.max(0, me.hitFlash - dt);

  if (over) return;

  if (me.dead) {
    if (elapsed >= me.respawnAt && elapsed < MATCH) respawn();
    return;
  }
  // The countdown and the wait for a second player still let a drone move, so
  // the joystick never feels dead. A drone can not fall before the start.
  const warmup = elapsed < 0;

  const ctrl = me.knockT > 0 ? 0.18 : 1;
  const k = Math.min(1, dt * 12);
  me.vx += (moveX * SPEED * ctrl - me.vx) * k;
  me.vy += (moveY * SPEED * ctrl - me.vy) * k;

  const kd = Math.exp(-4.2 * dt);
  me.kvx *= kd;
  me.kvy *= kd;
  const dd = Math.exp(-7.5 * dt);
  me.dvx *= dd;
  me.dvy *= dd;

  const vx = me.vx + me.kvx + me.dvx;
  const vy = me.vy + me.kvy + me.dvy;
  const nx = clamp(me.x + vx * dt, 0, WORLD);
  const ny = clamp(me.y + vy * dt, 0, WORLD);

  if (warmup) {
    // Before the start the discs are a safe floor: bump into the void, no fall.
    if (onPlatform(nx, ny, 0)) {
      me.x = nx;
      me.y = ny;
    } else {
      me.vx *= 0.3;
      me.vy *= 0.3;
    }
    me.fallT = 0;
  } else {
    me.x = nx;
    me.y = ny;
  }

  if (warmup || onPlatform(me.x, me.y, elapsed)) {
    me.fallT = Math.max(0, me.fallT - dt * 3);
  } else {
    me.fallT += dt;
    if (me.fallT > FALL_LIMIT) {
      die();
      return;
    }
  }

  // Aim: the mouse wins, then the aim stick, then the direction of travel.
  if (mouseAim && matchMedia('(hover: hover)').matches) {
    const w = screenToWorld(mouseAim.x, mouseAim.y);
    if (w) me.angle = Math.atan2(w.y - me.y, w.x - me.x);
  } else if (performance.now() > aimStickUntil && Math.hypot(moveX, moveY) > 0.2) {
    me.angle = Math.atan2(moveY, moveX);
  }

  if (!warmup) collect();
}

function stepPeers(dt) {
  const k = Math.min(1, dt * 12);
  for (const peer of peers.values()) {
    peer.x += (peer.tx - peer.x) * k;
    peer.y += (peer.ty - peer.y) * k;
  }
}

function prunePeers() {
  const now = performance.now();
  for (const [id, peer] of [...peers]) {
    if (now - peer.seen > 12000) peers.delete(id);
  }
}

function stepClock(dt) {
  hostId = allPlayers()
    .map((p) => p.id)
    .reduce((a, b) => (a < b ? a : b), playerId);

  const active = allPlayers().length >= 2;
  if (!active || over) return;

  if (hostId === playerId) {
    elapsed += dt;
    hostSilence = 0;
  } else {
    hostSilence += dt;
    // The host may have dropped. Keep the match running on this phone.
    if (hostSilence > 2) elapsed += dt;
  }
  if (elapsed >= MATCH) endMatch();
}

function stepWaves() {
  const now = performance.now();
  for (let i = waves.length - 1; i >= 0; i--) {
    if (now - waves[i].t0 > 420) waves.splice(i, 1);
  }
}

function stepShards() {
  for (const [id, shard] of [...shards]) {
    if (shard.until < elapsed) shards.delete(id);
  }
}

function endMatch() {
  if (over) return;
  over = true;
  const list = ranking();
  const winner = list[0];
  verdictEl.textContent = winner && winner.score > 0 ? (winner.me ? 'You win!' : winner.name + ' wins') : 'Draw';
  verdictEl.classList.toggle('win', Boolean(winner?.me && winner.score > 0));
  finalListEl.innerHTML = list
    .slice(0, 8)
    .map(
      (p, i) =>
        `<div class="fl${p.me ? ' me' : ''}"><span>${i + 1}. ${esc(p.name)}</span><b>${p.score}</b></div>`,
    )
    .join('');
  const rank = list.findIndex((p) => p.me) + 1;
  statsEl.innerHTML = `
    <div>Your best score<b>${me.best}</b></div>
    <div>Your place<b>${rank || '—'}</b></div>
    <div>Eliminations<b>${me.kills}</b></div>
    <div>Fragments<b>${me.frags}</b></div>
    <div>Deaths<b>${me.deaths}</b></div>
    <div>Best streak<b>${me.bestStreak}</b></div>`;
  overlay.classList.add('on');
  attackBtn.disabled = true;
  dashBtn.disabled = true;
}

function restart() {
  over = false;
  elapsed = -3;
  hostSilence = 0;
  gone.clear();
  shards.clear();
  waves.length = 0;
  seenFrom = -1;
  for (const p of peers.values()) {
    p.score = 0;
    p.dead = false;
  }
  for (const key of ['score', 'deaths', 'kills', 'frags', 'best', 'streak', 'bestStreak']) me[key] = 0;
  me.dead = false;
  me.respawnAt = 0;
  me.invulnUntil = 0;
  me.attackCd = 0;
  me.dashCd = 0;
  me.knockT = 0;
  me.fallT = 0;
  me.kvx = me.kvy = me.dvx = me.dvy = me.vx = me.vy = 0;
  me.lastHitBy = null;
  me.lastHitAt = -99;
  const spot = spawnSpot();
  me.x = spot.x;
  me.y = spot.y;
  camX = me.x;
  camY = me.y;
  overlay.classList.remove('on');
  attackBtn.disabled = false;
  dashBtn.disabled = false;
  broadcastState();
}

againBtn.onclick = () => {
  restart();
  if (connected && connection) connection.broadcast('restart', {});
};

// ---------------------------------------------------------------- HUD

const fmt = (seconds) => {
  const s = Math.max(0, Math.ceil(seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

function phaseLabel(t) {
  if (t < 0) return 'Get ready';
  if (t < 60) return 'Collect and fight';
  if (t < 120) return 'Platforms start to break';
  if (t < 180) return 'Outer ring is falling';
  return 'Final chaos';
}

function paintHud() {
  const left = MATCH - Math.max(0, elapsed);
  timerEl.textContent = elapsed < 0 ? '4:00' : fmt(left);
  const list = ranking();
  const top = list.slice(0, 5);
  const mine = list.findIndex((p) => p.me);
  const rows = top.map(
    (p, i) =>
      `<div class="row top${i + 1}${p.me ? ' me' : ''}"><span class="pos">${i + 1}</span><span class="nm">${esc(p.name)}</span><span class="sc">${p.score}</span></div>`,
  );
  if (mine > 4) {
    const p = list[mine];
    rows.push('<div class="sep"></div>');
    rows.push(
      `<div class="row me"><span class="pos">${mine + 1}</span><span class="nm">${esc(p.name)}</span><span class="sc">${p.score}</span></div>`,
    );
  }
  rankEl.innerHTML = rows.join('');

  const core = coreAt(elapsed);
  if (over) {
    bannerEl.textContent = '';
    bannerEl.className = '';
  } else if (elapsed < 0) {
    bannerEl.textContent = 'Get ready: ' + Math.max(1, Math.ceil(-elapsed));
    bannerEl.className = 'start';
  } else if (core?.state === 'warn') {
    bannerEl.textContent = 'Reactor core in ' + Math.ceil(core.left) + '…';
    bannerEl.className = '';
  } else if (core?.state === 'live') {
    bannerEl.textContent = 'Reactor core: ' + CORE_VALUE + ' points in the middle';
    bannerEl.className = '';
  } else {
    bannerEl.textContent = '';
    bannerEl.className = '';
  }

  const ready = allPlayers().length >= 2;
  waitingEl.hidden = ready;
  if (!ready) waitingEl.innerHTML = `Waiting for more players… Share the room code <b>${esc(code || '—')}</b>.`;
  phaseEl.textContent = over ? 'Match over' : phaseLabel(elapsed) + (code ? ' · ' + code : '');
  attackBtn.classList.toggle('cool', me.attackCd > 0 || !canAct());
  dashBtn.classList.toggle('cool', me.dashCd > 0 || !canAct());
}

// ---------------------------------------------------------------- camera

function layout() {
  const w = canvas.clientWidth || innerWidth;
  const h = canvas.clientHeight || innerHeight;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  view = { w, h, dpr, scale: clamp(Math.min(w, h) / 600, 0.45, 1.4) };
}

function screenToWorld(sx, sy) {
  const { w, h, scale } = view;
  return {
    x: (sx - w / 2) / scale + camX,
    y: (sy - h / 2) / scale + camY,
  };
}

// ---------------------------------------------------------------- draw

const stars = (() => {
  const rng = rngFor(seedText + '|stars');
  return Array.from({ length: 160 }, () => ({
    x: rng() * 2600 - 500,
    y: rng() * 2600 - 500,
    r: 0.6 + rng() * 1.8,
    a: 0.2 + rng() * 0.6,
  }));
})();

function disc(p, t) {
  const flashing = p.collapseAt - t < 1.2;
  const pulse = 0.5 + 0.5 * Math.sin(t * 26);
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  const g = ctx.createRadialGradient(p.x, p.y, p.r * 0.15, p.x, p.y, p.r);
  g.addColorStop(0, flashing ? '#3a1216' : '#151f2d');
  g.addColorStop(1, flashing ? '#1a0a0d' : '#0a111c');
  ctx.fillStyle = g;
  ctx.fill();

  const ring = flashing ? `rgba(255,77,77,${0.55 + pulse * 0.45})` : p.ring === 'core' ? '#3a6f8f' : '#2a3a52';
  ctx.lineWidth = flashing ? 5 : 4;
  ctx.strokeStyle = ring;
  ctx.stroke();

  if (p.ring === 'core') {
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.62, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(76,224,210,0.28)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.3, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(76,224,210,0.22)';
    ctx.stroke();
  }
}

function drawFrag(f, t) {
  const bob = Math.sin(t * 4 + f.x * 0.01) * 2;
  if (f.kind === 'small') {
    ctx.shadowColor = '#4c8dff';
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#8fc2ff';
    ctx.beginPath();
    ctx.arc(f.x, f.y + bob, 7, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.shadowColor = '#c48bff';
    ctx.shadowBlur = 16;
    ctx.fillStyle = '#c48bff';
    ctx.save();
    ctx.translate(f.x, f.y + bob);
    ctx.rotate(t * 1.2);
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(10, 0);
    ctx.lineTo(0, 12);
    ctx.lineTo(-10, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.shadowBlur = 0;
}

function drawCore(core, t) {
  if (core.state === 'warn') return;
  const pulse = 0.5 + 0.5 * Math.sin(t * 6);
  ctx.save();
  ctx.shadowColor = '#ff9f43';
  ctx.shadowBlur = 26;
  ctx.fillStyle = '#ffb347';
  ctx.beginPath();
  ctx.arc(core.x, core.y, 17 + pulse * 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = `rgba(255,179,71,${0.25 + pulse * 0.3})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(core.x, core.y, 34 + pulse * 8, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawWave(w) {
  const age = (performance.now() - w.t0) / 420;
  if (age > 1) return;
  const rad = 40 + age * (WAVE_RANGE - 40);
  const alpha = (1 - age) * 0.85;
  ctx.save();
  ctx.strokeStyle = `rgba(125,249,255,${alpha})`;
  ctx.lineWidth = 8 * (1 - age * 0.6);
  ctx.beginPath();
  ctx.arc(w.x, w.y, rad, w.a - WAVE_HALF, w.a + WAVE_HALF);
  ctx.stroke();
  ctx.strokeStyle = `rgba(255,255,255,${alpha * 0.55})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(w.x, w.y, rad * 0.72, w.a - WAVE_HALF, w.a + WAVE_HALF);
  ctx.stroke();
  ctx.restore();
}

function drawDrone(x, y, angle, color, name, opts = {}) {
  const { me: mine, dead, fall = 0, invuln = false, rank = 0, score = 0, hit = 0 } = opts;
  const scale = dead ? 1 : 1 - fall * 0.7;
  const alpha = dead ? 0 : 1 - fall * 0.8;
  if (alpha <= 0.02) return;
  const ang = angle + (dead ? 0 : fall * 14);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.scale(scale, scale);

  ctx.shadowColor = color;
  ctx.shadowBlur = mine ? 20 : 14;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(22, 0);
  ctx.lineTo(-12, -14);
  ctx.lineTo(-5, 0);
  ctx.lineTo(-12, 14);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath();
  ctx.arc(2, 0, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Top three carry a visible glow, so everyone can see the leader.
  if (rank > 0 && rank <= 3 && !dead) {
    const rc = rank === 1 ? '255,209,102' : rank === 2 ? '207,216,227' : '224,154,92';
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = `rgba(${rc},0.9)`;
    ctx.lineWidth = 2.5;
    ctx.shadowColor = `rgba(${rc},0.9)`;
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.arc(x, y, 26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = alpha * 0.35;
    ctx.fillStyle = `rgba(${rc},0.25)`;
    ctx.fill();
    ctx.restore();
  }

  if (invuln && !dead) {
    ctx.save();
    ctx.strokeStyle = 'rgba(125,249,255,0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 30, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (hit > 0) {
    ctx.save();
    ctx.strokeStyle = `rgba(255,80,80,${hit * 2})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 24, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (!dead) {
    ctx.font = `600 ${12 / view.scale}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = mine ? '#ffffff' : '#c7d2e0';
    ctx.fillText(String(name).slice(0, 14), x, y - 18 / view.scale);
    if (score > 0) {
      ctx.font = `700 ${11 / view.scale}px system-ui, sans-serif`;
      ctx.fillStyle = rank > 3 ? '#8b98a9' : '#ffd166';
      ctx.fillText(String(score), x, y + 34);
    }
  }
}

function draw() {
  layout();
  const t = elapsed;
  const { w, h, dpr, scale } = view;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const sky = ctx.createLinearGradient(0, 0, 0, canvas.height);
  sky.addColorStop(0, '#060910');
  sky.addColorStop(1, '#020408');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Camera follows my drone, with a little lag.
  const focus = me;
  const lerp = 0.14;
  camX += (focus.x - camX) * lerp;
  camY += (focus.y - camY) * lerp;

  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (w / 2 - camX * scale), dpr * (h / 2 - camY * scale));

  // Stars drift far behind the arena.
  for (const s of stars) {
    ctx.globalAlpha = s.a;
    ctx.fillStyle = '#9fb4d0';
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  for (const p of platforms) {
    if (t >= p.collapseAt) {
      // A broken disc leaves only a faint ring in the void.
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.strokeStyle = '#3a4a60';
      ctx.setLineDash([10, 10]);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * 0.85, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    disc(p, Math.max(0, t));
  }

  for (const f of visible) drawFrag(f, Math.max(0, t));
  for (const shard of shards.values()) {
    if (gone.has(shard.id)) continue;
    ctx.fillStyle = '#ffd166';
    ctx.shadowColor = '#ffd166';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(shard.x, shard.y, 5 + Math.min(4, shard.v), 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  const core = coreAt(t);
  if (core) drawCore(core, Math.max(0, t));
  for (const wv of waves) drawWave(wv);

  const list = ranking();
  const rankOf = new Map(list.map((p, i) => [p.id, i + 1]));

  for (const p of peers.values()) {
    drawDrone(p.x, p.y, p.angle || 0, colorOf(p.id), p.name, {
      dead: p.dead,
      rank: rankOf.get(p.id) || 0,
      score: p.score || 0,
    });
  }
  drawDrone(me.x, me.y, me.angle, colorOf(playerId), nick, {
    me: true,
    dead: me.dead,
    fall: clamp(me.fallT / FALL_LIMIT, 0, 1),
    invuln: elapsed < me.invulnUntil,
    rank: rankOf.get(playerId) || 0,
    score: me.score,
    hit: me.hitFlash,
  });

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (!connected) {
    ctx.fillStyle = '#8b98a9';
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(statusEl.textContent, canvas.width / 2, canvas.height * 0.6);
  }
}

// ---------------------------------------------------------------- loop

let lastFrame = performance.now();

function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;

  readMove();
  stepClock(dt);
  stepMe(dt);
  visible = visibleFrags(elapsed);
  stepWaves();
  stepShards();

  if (hudTimer > 0.2) {
    hudTimer = 0;
    paintHud();
  } else {
    hudTimer += dt;
  }
  stepPeers(dt);

  // The HUD sits below the top bar. Its height changes in full screen, so
  // measure it now and then and hand it to the CSS.
  barTimer += dt;
  if (barTimer > 0.5) {
    barTimer = 0;
    const bar = document.querySelector('.topbar');
    const h = bar ? bar.offsetHeight : 0;
    if (h && h !== barHeight) {
      barHeight = h;
      document.documentElement.style.setProperty('--tb', h + 'px');
    }
  }

  if (pruneTimer > 0.5) {
    pruneTimer = 0;
    prunePeers();
  } else {
    pruneTimer += dt;
  }

  sendTimer += dt;
  if (sendTimer > 0.15) {
    sendTimer = 0;
    broadcastState();
  }

  draw();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- network

function setStatus(text) {
  statusEl.textContent = text;
}

function broadcastState() {
  if (!connected || !connection) return;
  connection.broadcast('state', {
    n: nick,
    x: Math.round(me.x),
    y: Math.round(me.y),
    a: Math.round(me.angle * 100),
    s: me.score,
    t: Math.round(elapsed * 10),
    d: me.dead ? 1 : 0,
  });
}

function handleMessage(message) {
  if (message.type !== 'broadcast') return;
  if (message.userId === playerId) return;
  msgCount += 1;
  const from = message.userId;
  const data = message.data || {};

  if (message.event === 'hello') {
    ensurePeer(from, String(data.name || 'Player').slice(0, 20));
    broadcastState();
    return;
  }

  if (message.event === 'state') {
    const peer = ensurePeer(from, String(data.n || 'Player').slice(0, 20));
    const x = Number(data.x);
    const y = Number(data.y);
    const a = Number(data.a);
    const s = Number(data.s);
    const t = Number(data.t);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      peer.tx = clamp(x, 0, WORLD);
      peer.ty = clamp(y, 0, WORLD);
      if (!peer.moved) {
        peer.x = peer.tx;
        peer.y = peer.ty;
        peer.moved = true;
      }
    }
    if (Number.isFinite(a)) peer.angle = a / 100;
    if (Number.isFinite(s)) peer.score = Math.max(0, Math.round(s));
    peer.dead = data.d === 1;
    // The lowest player id owns the match clock. Everyone follows it.
    if (from === hostId && Number.isFinite(t)) {
      elapsed = Math.max(elapsed, t / 10);
      hostSilence = 0;
    }
    return;
  }

  if (message.event === 'wave') {
    const x = Number(data.x);
    const y = Number(data.y);
    const a = Number(data.a) / 100;
    if (![x, y, a].every(Number.isFinite)) return;
    waves.push({ x, y, a, t0: performance.now() });
    takeWave(x, y, a, from);
    return;
  }

  if (message.event === 'pick') {
    if (!Array.isArray(data.ids)) return;
    for (const id of data.ids) {
      if (typeof id !== 'string' || id.length > 90) continue;
      gone.add(id);
      shards.delete(id);
    }
    return;
  }

  if (message.event === 'dead') {
    const peer = ensurePeer(from, String(data.name || 'Player').slice(0, 20));
    peer.score = 0;
    peer.dead = true;
    if (data.by === playerId) {
      me.kills += 1;
      me.streak += 1;
      me.bestStreak = Math.max(me.bestStreak, me.streak);
      me.score += KILL_BONUS;
      me.best = Math.max(me.best, me.score);
    }
    const n = Math.floor(Number(data.n) || 0);
    const v = Math.max(0, Math.floor(Number(data.v) || 0));
    const x = Number(data.x);
    const y = Number(data.y);
    if (n > 0 && v > 0 && Number.isFinite(x) && Number.isFinite(y) && typeof data.drop === 'string') {
      spawnDrop(data.drop.slice(0, 40), x, y, Math.min(n, 16), v);
    }
    return;
  }

  if (message.event === 'restart') {
    restart();
  }
}

async function main() {
  roomEl.textContent = code || '—';
  layout();
  const start = spawnSpot();
  me.x = start.x;
  me.y = start.y;
  camX = me.x;
  camY = me.y;
  paintHud();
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
      if (connected) {
        // A player who arrives mid-match only sees new fragments, so the arena
        // does not start full of old pickups.
        if (seenFrom < 0 && elapsed > 2) seenFrom = elapsed - 0.5;
        chat?.attach((event, data) => connection.broadcast(event, data));
        connection.broadcast('hello', { name: nick });
        broadcastState();
      } else {
        chat?.detach();
      }
    },
    onMessage(message) {
      chat?.handle(message);
      handleMessage(message);
    },
  });

  // A late joiner must learn the names and the clock, and the room must learn
  // who is still here.
  setInterval(() => {
    if (!connected || !connection) return;
    connection.broadcast('hello', { name: nick });
    broadcastState();
  }, 2000);
}

// Read-only state for the browser test.
window.riftState = () => ({
  id: shortId(playerId),
  name: nick,
  elapsed: Math.round(elapsed * 10) / 10,
  over,
  connected,
  msgs: msgCount,
  host: shortId(hostId),
  players: allPlayers().length,
  arena: alivePlatforms(elapsed).length,
  me: {
    x: Math.round(me.x),
    y: Math.round(me.y),
    score: me.score,
    dead: me.dead,
    deaths: me.deaths,
    kills: me.kills,
    frags: me.frags,
    fall: Math.round(me.fallT * 100) / 100,
    knock: Math.round(me.knockT * 100) / 100,
    attackCd: Math.round(me.attackCd * 10) / 10,
    dashCd: Math.round(me.dashCd * 10) / 10,
  },
  peers: [...peers.values()].map((p) => ({
    id: shortId(p.id),
    name: p.name,
    x: Math.round(p.x),
    y: Math.round(p.y),
    score: p.score,
    dead: p.dead,
  })),
  rank: ranking().map((p) => ({ name: p.name, score: p.score, me: p.me })),
  frags: visible.length,
  fragList: visible.slice(0, 8).map((f) => ({ x: Math.round(f.x), y: Math.round(f.y), v: f.v })),
});

main();
