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

// ---------------------------------------------------------------- fx engine

// A small particle pool and cached glow sprites keep the neon look cheap: no
// shadowBlur in the hot loop, only ready-made images.
const P_CAP = 320;
const particles = [];
let shake = 0;

function hexRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const rgba = (hex, a) => {
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

const glowCache = new Map();
function glowSprite(hex) {
  const cached = glowCache.get(hex);
  if (cached) return cached;
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grd.addColorStop(0, rgba(hex, 1));
  grd.addColorStop(0.25, rgba(hex, 0.55));
  grd.addColorStop(0.6, rgba(hex, 0.16));
  grd.addColorStop(1, rgba(hex, 0));
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  glowCache.set(hex, c);
  return c;
}

function drawGlow(x, y, r, hex, a) {
  if (a <= 0.01 || r <= 0) return;
  ctx.globalAlpha = Math.min(1, a);
  ctx.drawImage(glowSprite(hex), x - r, y - r, r * 2, r * 2);
  ctx.globalAlpha = 1;
}

function kick(amount) {
  shake = Math.min(24, shake + amount);
}

function emit(x, y, o = {}) {
  if (particles.length >= P_CAP) particles.shift();
  const ttl = o.ttl ?? 0.6;
  particles.push({
    x,
    y,
    vx: o.vx ?? 0,
    vy: o.vy ?? 0,
    ttl,
    max: ttl,
    size: o.size ?? 4,
    hex: o.hex ?? '#7df9ff',
    drag: o.drag ?? 2.4,
    grav: o.grav ?? 0,
    spin: o.spin ?? 0,
    rot: o.rot ?? 0,
    kind: o.kind ?? 'spark',
    glow: o.glow ?? 1,
  });
}

function burst(x, y, n, hex, o = {}) {
  const speed = o.speed ?? 260;
  for (let i = 0; i < n; i++) {
    const dir = (o.angle ?? Math.random() * Math.PI * 2) + (Math.random() - 0.5) * (o.spread ?? Math.PI * 2);
    const sp = speed * (0.35 + Math.random() * 0.8);
    emit(x, y, {
      vx: Math.cos(dir) * sp,
      vy: Math.sin(dir) * sp,
      ttl: 0.35 + Math.random() * (o.ttl ?? 0.6),
      size: (o.size ?? 5) * (0.6 + Math.random() * 0.8),
      hex: o.hex2 && Math.random() < 0.4 ? o.hex2 : hex,
      drag: o.drag ?? 2.6,
      grav: o.grav ?? 0,
      kind: o.kind ?? 'spark',
      spin: (Math.random() - 0.5) * 8,
      rot: Math.random() * Math.PI,
      glow: o.glow ?? 1,
    });
  }
}

function stepParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.ttl -= dt;
    if (p.ttl <= 0) {
      particles.splice(i, 1);
      continue;
    }
    const d = Math.exp(-p.drag * dt);
    p.vx *= d;
    p.vy *= d;
    p.vy += p.grav * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rot += p.spin * dt;
  }
}

function drawParticles() {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const p of particles) {
    const k = p.ttl / p.max;
    drawGlow(p.x, p.y, p.size * 3.2 * (0.5 + k), p.hex, 0.5 * k * p.glow);
    ctx.globalAlpha = Math.min(1, k * 1.4);
    ctx.fillStyle = p.hex;
    if (p.kind === 'shard') {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillRect(-p.size * 0.5, -p.size * 0.18, p.size, p.size * 0.36);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.6, p.size * k), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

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
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    emit(me.x + Math.cos(a) * 18, me.y + Math.sin(a) * 18, {
      vx: Math.cos(a) * 150,
      vy: Math.sin(a) * 150,
      ttl: 0.5,
      size: 3,
      hex: '#7df9ff',
      drag: 2,
    });
  }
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
  burst(me.x, me.y, 36, colorOf(playerId), { speed: 430, size: 5, ttl: 0.9, hex2: '#ffffff' });
  kick(18);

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
    burst(f.x, f.y, f.kind === 'small' ? 8 : 16, f.kind === 'small' ? '#6fb2ff' : '#c48bff', {
      speed: 180,
      size: 3.4,
      hex2: '#ffffff',
    });
  }
  for (const shard of [...shards.values()]) {
    if (gone.has(shard.id)) continue;
    if (Math.hypot(me.x - shard.x, me.y - shard.y) > PICK_R) continue;
    gone.add(shard.id);
    shards.delete(shard.id);
    me.score += shard.v;
    me.frags += 1;
    picked.push(shard.id);
    burst(shard.x, shard.y, 10, '#ffd166', { speed: 160, size: 3, hex2: '#ffffff' });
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
  burst(me.x + Math.cos(me.angle) * 30, me.y + Math.sin(me.angle) * 30, 12, '#7df9ff', {
    speed: 230,
    angle: me.angle,
    spread: WAVE_HALF * 2,
    size: 3.5,
  });
  kick(3);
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
  burst(me.x, me.y, 16, '#ff7b72', { speed: 260, size: 4, hex2: '#ffd166' });
  kick(8);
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
  burst(me.x, me.y, 16, colorOf(playerId), { speed: 220, angle: Math.atan2(dy, dx) + Math.PI, spread: 1.4, size: 3.2 });
  kick(4);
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
  return Array.from({ length: 260 }, (_, i) => ({
    x: rng() * 3200 - 800,
    y: rng() * 3200 - 800,
    r: 0.5 + rng() * 2.2,
    a: 0.14 + rng() * 0.7,
    depth: 0.12 + rng() * 0.9,
    tw: 0.5 + rng() * 2.6,
    hex: i % 13 === 0 ? '#9fd8ff' : i % 19 === 0 ? '#f0c6ff' : '#cfe0f5',
  }));
})();

// One soft painted nebula for the whole world, drawn once and reused.
let nebula = null;
function buildNebula() {
  const S = 1400;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rng = rngFor(seedText + '|nebula');
  const clouds = ['#2a1a66', '#0e3d5c', '#43155c', '#123a52', '#5a1b3a', '#1b2f7a'];
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 34; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const r = 120 + rng() * 330;
    const hex = clouds[i % clouds.length];
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, rgba(hex, 0.34 + rng() * 0.25));
    grd.addColorStop(0.45, rgba(hex, 0.14));
    grd.addColorStop(1, rgba(hex, 0));
    g.fillStyle = grd;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  for (let i = 0; i < 480; i++) {
    g.fillStyle = `rgba(210,230,255,${0.05 + rng() * 0.25})`;
    g.beginPath();
    g.arc(rng() * S, rng() * S, 0.5 + rng() * 1.3, 0, Math.PI * 2);
    g.fill();
  }
  nebula = c;
}

// Platform floor texture: plates, rings and cracks, painted once per disc.
const discTex = new Map();
function discTexture(p) {
  const cached = discTex.get(p.id);
  if (cached) return cached;
  const S = Math.ceil(p.r * 2) + 8;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const r = p.r;
  g.translate(S / 2, S / 2);
  const base = g.createRadialGradient(0, 0, r * 0.04, 0, 0, r);
  base.addColorStop(0, '#22384f');
  base.addColorStop(0.55, '#132132');
  base.addColorStop(1, '#080e18');
  g.fillStyle = base;
  g.beginPath();
  g.arc(0, 0, r, 0, Math.PI * 2);
  g.fill();

  const rng = rngFor(seedText + '|tex|' + p.id);
  g.save();
  g.beginPath();
  g.arc(0, 0, r - 3, 0, Math.PI * 2);
  g.clip();
  // Soft patches of colour, like light under ice.
  for (let i = 0; i < 22; i++) {
    const a = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * r;
    const s = 16 + rng() * 60;
    const px = Math.cos(a) * rad;
    const py = Math.sin(a) * rad;
    const grd = g.createRadialGradient(px, py, 0, px, py, s);
    const hex = i % 3 === 0 ? '#57c8ff' : i % 3 === 1 ? '#7d6bff' : '#35d07f';
    grd.addColorStop(0, rgba(hex, 0.1 + rng() * 0.12));
    grd.addColorStop(1, rgba(hex, 0));
    g.fillStyle = grd;
    g.fillRect(-r, -r, r * 2, r * 2);
  }
  // Plate seams.
  g.strokeStyle = 'rgba(120,190,255,0.10)';
  g.lineWidth = 1.4;
  for (let rr = 22; rr < r; rr += 26) {
    g.beginPath();
    g.arc(0, 0, rr, 0, Math.PI * 2);
    g.stroke();
  }
  const spokes = p.ring === 'core' ? 24 : 16;
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    g.beginPath();
    g.moveTo(Math.cos(a) * 20, Math.sin(a) * 20);
    g.lineTo(Math.cos(a) * (r - 8), Math.sin(a) * (r - 8));
    g.stroke();
  }
  // Cracks on the discs that will fall.
  if (p.collapseAt !== Infinity) {
    g.strokeStyle = 'rgba(255,110,90,0.30)';
    g.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      let a = rng() * Math.PI * 2;
      let rad = r * (0.25 + rng() * 0.3);
      g.beginPath();
      g.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
      for (let k = 0; k < 5; k++) {
        a += (rng() - 0.5) * 0.9;
        rad += r * 0.12;
        g.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      g.stroke();
    }
  }
  g.restore();

  g.strokeStyle = 'rgba(150,220,255,0.20)';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(0, 0, r - 3, 0, Math.PI * 2);
  g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.10)';
  g.lineWidth = 10;
  g.beginPath();
  g.arc(0, 0, r - 12, 0, Math.PI * 2);
  g.stroke();

  discTex.set(p.id, c);
  return c;
}

// Screen vignette and scanlines, rebuilt only when the canvas size changes.
let vignette = null;
let vignetteKey = '';
function buildVignette(pw, ph) {
  const key = pw + 'x' + ph;
  if (vignette && vignetteKey === key) return;
  vignetteKey = key;
  const c = document.createElement('canvas');
  c.width = pw;
  c.height = ph;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(pw / 2, ph / 2, Math.min(pw, ph) * 0.32, pw / 2, ph / 2, Math.max(pw, ph) * 0.78);
  grd.addColorStop(0, 'rgba(0,0,0,0)');
  grd.addColorStop(0.7, 'rgba(2,4,10,0.35)');
  grd.addColorStop(1, 'rgba(1,2,6,0.82)');
  g.fillStyle = grd;
  g.fillRect(0, 0, pw, ph);
  g.fillStyle = 'rgba(160,200,255,0.035)';
  for (let y = 0; y < ph; y += 3) g.fillRect(0, y, pw, 1);
  vignette = c;
}

function disc(p, t) {
  const left = p.collapseAt - t;
  const alarms = p.collapseAt !== Infinity;
  const flash = alarms && left < 1.2;
  const alarm = alarms && left < 6;
  const pulse = 0.5 + 0.5 * Math.sin(t * 22);
  const hex = flash || alarm ? '#ff6b5a' : p.ring === 'core' ? '#4ce0d2' : p.ring === 'mid' ? '#6ea8ff' : '#a98bff';

  drawGlow(p.x, p.y, p.r * 1.2, hex, flash ? 0.5 : alarm ? 0.36 : 0.2);
  ctx.drawImage(discTexture(p), p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);

  // Rotating light arcs.
  const spin = t * (p.ring === 'core' ? 0.4 : 0.2) * (p.id.charCodeAt(p.id.length - 1) % 2 ? 1 : -1);
  const segs = p.ring === 'core' ? 5 : 3;
  ctx.lineWidth = 4;
  for (let i = 0; i < segs; i++) {
    const a0 = spin + (i / segs) * Math.PI * 2;
    ctx.strokeStyle = rgba(hex, 0.28 + pulse * 0.22);
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.88, a0, a0 + 0.42);
    ctx.stroke();
  }

  ctx.lineWidth = 2;
  ctx.strokeStyle = rgba(hex, flash ? 0.95 : alarm ? 0.6 + pulse * 0.35 : 0.45);
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r - 1.5, 0, Math.PI * 2);
  ctx.stroke();

  // A disc that will fall glows red and shows a countdown ring.
  if (alarm) {
    ctx.save();
    ctx.globalAlpha = flash ? 0.5 : 0.22 + pulse * 0.12;
    ctx.fillStyle = '#ff4433';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.96, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.setLineDash([14, 12]);
    ctx.lineDashOffset = -t * 40;
    ctx.strokeStyle = 'rgba(255,233,168,0.6)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.72, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (p.ring === 'core') {
    const spin2 = -t * 0.55;
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgba('#4ce0d2', 0.3);
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.64, spin2, spin2 + 2.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.64, spin2 + Math.PI, spin2 + Math.PI + 2.2);
    ctx.stroke();
    drawGlow(p.x, p.y, p.r * 0.42, '#4ce0d2', 0.26 + pulse * 0.14);
    ctx.strokeStyle = rgba('#7df9ff', 0.25 + pulse * 0.2);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.3 + pulse * 6, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawFrag(f, t) {
  const bob = Math.sin(t * 4 + f.x * 0.01) * 2.5;
  const y = f.y + bob;
  const pulse = 0.5 + 0.5 * Math.sin(t * 6 + f.x * 0.02);
  const big = f.kind !== 'small';
  const hex = big ? '#c48bff' : '#6fb2ff';

  drawGlow(f.x, y, big ? 52 : 34, hex, 0.5 + pulse * 0.3);
  ctx.save();
  ctx.translate(f.x, y);
  if (big) {
    ctx.rotate(t * 1.1);
    const grd = ctx.createLinearGradient(-14, -14, 14, 14);
    grd.addColorStop(0, '#f4d9ff');
    grd.addColorStop(0.5, '#c48bff');
    grd.addColorStop(1, '#6a3cff');
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.moveTo(0, -15);
    ctx.lineTo(12, -2);
    ctx.lineTo(0, 16);
    ctx.lineTo(-12, -2);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -15);
    ctx.lineTo(0, 16);
    ctx.moveTo(-12, -2);
    ctx.lineTo(12, -2);
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 1;
    ctx.stroke();
  } else {
    ctx.rotate(t * 1.8);
    const grd = ctx.createLinearGradient(-8, -8, 8, 8);
    grd.addColorStop(0, '#e8f4ff');
    grd.addColorStop(1, '#4c8dff');
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(7, 0);
    ctx.lineTo(0, 9);
    ctx.lineTo(-7, 0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  ctx.strokeStyle = rgba(hex, 0.18 + pulse * 0.2);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(f.x, y, big ? 24 : 16, 0, Math.PI * 2);
  ctx.stroke();
}

function drawCore(core, t) {
  if (core.state === 'warn') return;
  const pulse = 0.5 + 0.5 * Math.sin(t * 6);
  drawGlow(core.x, core.y, 86 + pulse * 26, '#ff9f43', 0.7);

  // Star rays that turn around it.
  ctx.save();
  ctx.translate(core.x, core.y);
  ctx.rotate(t * 1.4);
  ctx.strokeStyle = rgba('#ffd166', 0.5);
  ctx.lineWidth = 3;
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(24, 0);
    ctx.lineTo(42 + pulse * 16, 0);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.translate(core.x, core.y);
  const grd = ctx.createRadialGradient(-4, -4, 2, 0, 0, 22);
  grd.addColorStop(0, '#fff6dc');
  grd.addColorStop(0.5, '#ffbb50');
  grd.addColorStop(1, '#c25f10');
  ctx.fillStyle = grd;
  ctx.beginPath();
  ctx.arc(0, 0, 18 + pulse * 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,240,200,0.9)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.rotate(-t * 2.2);
  ctx.strokeStyle = 'rgba(255,233,168,0.7)';
  ctx.setLineDash([6, 8]);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 34 + pulse * 8, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // It shows how long it stays on the floor.
  const k = clamp(core.left / core.life, 0, 1);
  ctx.strokeStyle = 'rgba(255,209,102,0.55)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(core.x, core.y, 52, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2);
  ctx.stroke();
}

function drawWave(w) {
  const age = (performance.now() - w.t0) / 420;
  if (age > 1) return;
  const rad = 40 + age * (WAVE_RANGE - 40);
  const alpha = (1 - age) * 0.95;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // A wide cone of light.
  ctx.fillStyle = rgba('#7df9ff', alpha * 0.13);
  ctx.beginPath();
  ctx.moveTo(w.x, w.y);
  ctx.arc(w.x, w.y, rad, w.a - WAVE_HALF, w.a + WAVE_HALF);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = rgba('#7df9ff', alpha);
  ctx.lineWidth = 9 * (1 - age * 0.6);
  ctx.beginPath();
  ctx.arc(w.x, w.y, rad, w.a - WAVE_HALF, w.a + WAVE_HALF);
  ctx.stroke();
  ctx.strokeStyle = rgba('#ffffff', alpha * 0.75);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(w.x, w.y, rad * 0.7, w.a - WAVE_HALF, w.a + WAVE_HALF);
  ctx.stroke();
  // Thin fins at the cone edges.
  for (const side of [-1, 1]) {
    const a = w.a + side * WAVE_HALF;
    ctx.strokeStyle = rgba('#bffcff', alpha * 0.6);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w.x + Math.cos(a) * rad * 0.55, w.y + Math.sin(a) * rad * 0.55);
    ctx.lineTo(w.x + Math.cos(a) * rad * 1.06, w.y + Math.sin(a) * rad * 1.06);
    ctx.stroke();
  }
  drawGlow(w.x, w.y, 40 * (1 - age) + 10, '#7df9ff', alpha * 0.5);
  ctx.restore();
}

// The cone shows which way the next shockwave goes.
function drawAimCone(t) {
  if (over || me.dead) return;
  const ready = me.attackCd <= 0 && canAct();
  const a = me.angle;
  const rad = 66;
  ctx.save();
  ctx.globalAlpha = ready ? 0.28 + 0.12 * Math.sin(t * 6) : 0.1;
  ctx.fillStyle = ready ? '#7df9ff' : '#8b98a9';
  ctx.beginPath();
  ctx.moveTo(me.x, me.y);
  ctx.arc(me.x, me.y, rad, a - WAVE_HALF, a + WAVE_HALF);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = ready ? 0.8 : 0.3;
  ctx.strokeStyle = ready ? '#9dfbff' : '#8b98a9';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(me.x, me.y, rad, a - WAVE_HALF, a + WAVE_HALF);
  ctx.stroke();
  ctx.restore();
}

function drawDrone(x, y, angle, color, name, opts = {}) {
  const { me: mine, dead, fall = 0, invuln = false, rank = 0, score = 0, hit = 0, vx = 0, vy = 0 } = opts;
  const scale = dead ? 1 : 1 - fall * 0.7;
  const alpha = dead ? 0 : 1 - fall * 0.8;
  if (alpha <= 0.02) return;
  const ang = angle + (dead ? 0 : fall * 14);
  const t = Math.max(0, elapsed);
  const speed = Math.hypot(vx, vy);
  const thrust = dead ? 0 : Math.min(1, speed / 280);

  if (!dead) {
    // A shadow under the floating hull.
    ctx.save();
    ctx.globalAlpha = alpha * 0.35;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(x + 5, y + 11, 17, 8, ang, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Engine light and flame.
    const bx = x - Math.cos(ang) * 15;
    const by = y - Math.sin(ang) * 15;
    drawGlow(bx, by, 26 + thrust * 20, color, alpha * (0.35 + thrust * 0.4));
    const flame = 8 + thrust * 16 + Math.sin(t * 34) * 2.5;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha * (0.5 + thrust * 0.4);
    ctx.translate(bx, by);
    ctx.rotate(ang);
    const fg = ctx.createLinearGradient(0, 0, -flame, 0);
    fg.addColorStop(0, '#ffffff');
    fg.addColorStop(0.35, rgba(color, 0.9));
    fg.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(-flame, 0);
    ctx.lineTo(0, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.scale(scale, scale);

  // Swept wings.
  ctx.fillStyle = 'rgba(9,16,26,0.9)';
  ctx.strokeStyle = rgba(color, 0.8);
  ctx.lineWidth = 1.5;
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(-1, 6 * s);
    ctx.lineTo(-19, 17 * s);
    ctx.lineTo(-9, 4 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Hull.
  const hull = ctx.createLinearGradient(-16, 0, 24, 0);
  hull.addColorStop(0, rgba(color, 0.35));
  hull.addColorStop(0.45, color);
  hull.addColorStop(1, '#ffffff');
  ctx.fillStyle = hull;
  ctx.beginPath();
  ctx.moveTo(25, 0);
  ctx.lineTo(-5, -12);
  ctx.lineTo(-17, 0);
  ctx.lineTo(-5, 12);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Cockpit.
  const cock = ctx.createRadialGradient(6, -3, 0, 5, 0, 9);
  cock.addColorStop(0, '#ffffff');
  cock.addColorStop(0.5, '#bfe9ff');
  cock.addColorStop(1, 'rgba(10,30,50,0.9)');
  ctx.fillStyle = cock;
  ctx.beginPath();
  ctx.ellipse(5, 0, 9, 5.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Nose light.
  drawGlow(26, 0, 8, '#ffffff', 0.7);
  ctx.restore();

  // The top three carry a dashed ring, so everyone can see the leader.
  if (rank > 0 && rank <= 3 && !dead) {
    const rc = rank === 1 ? '#ffd166' : rank === 2 ? '#cfd8e3' : '#e09a5c';
    drawGlow(x, y, 34, rc, alpha * 0.35);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = rc;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 7]);
    ctx.lineDashOffset = -t * 26;
    ctx.beginPath();
    ctx.arc(x, y, 27, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // A spawn shield: a turning hex bubble.
  if (invuln && !dead) {
    ctx.save();
    ctx.globalAlpha = alpha * 0.8;
    ctx.strokeStyle = '#7df9ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) {
      const a = t * 1.2 + (i / 6) * Math.PI * 2;
      const px = x + Math.cos(a) * 31;
      const py = y + Math.sin(a) * 31;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
    drawGlow(x, y, 44, '#7df9ff', alpha * 0.25);
  }

  if (hit > 0) {
    ctx.save();
    ctx.strokeStyle = `rgba(255,80,80,${Math.min(1, hit * 2.2)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 24 + (0.3 - hit) * 40, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (!dead) {
    ctx.save();
    ctx.font = `700 ${12 / view.scale}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 4;
    ctx.fillStyle = mine ? '#ffffff' : '#c7d2e0';
    ctx.fillText(String(name).slice(0, 14), x, y - 22 / view.scale);
    if (score > 0) {
      ctx.font = `800 ${11 / view.scale}px system-ui, sans-serif`;
      ctx.fillStyle = rank > 3 ? '#8b98a9' : '#ffd166';
      ctx.fillText(String(score), x, y + 36);
    }
    ctx.restore();
  }
}

function draw() {
  layout();
  const t = elapsed;
  const tw = Math.max(0, t);
  const { w, h, dpr, scale } = view;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const sky = ctx.createLinearGradient(0, 0, 0, canvas.height);
  sky.addColorStop(0, '#080c18');
  sky.addColorStop(0.55, '#04060d');
  sky.addColorStop(1, '#0a0518');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Camera follows my drone, with a little lag.
  camX += (me.x - camX) * 0.14;
  camY += (me.y - camY) * 0.14;
  const shx = (Math.random() - 0.5) * shake;
  const shy = (Math.random() - 0.5) * shake;

  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (w / 2 - camX * scale) + shx, dpr * (h / 2 - camY * scale) + shy);

  // Deep space: a painted nebula, then the stars.
  if (!nebula) buildNebula();
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.55;
  // The sky canvas is bigger than the view and follows the camera, so its
  // edges never show, while a small offset keeps the parallax.
  ctx.drawImage(
    nebula,
    camX - 1000 + (C - camX) * 0.1,
    camY - 1000 + (C - camY) * 0.1,
    2000,
    2000,
  );
  ctx.restore();

  for (const s of stars) {
    const px = s.x - (camX - C) * s.depth * 0.25;
    const py = s.y - (camY - C) * s.depth * 0.25;
    const a = s.a * (0.6 + 0.4 * Math.sin(tw * s.tw + s.x));
    if (a <= 0.01) continue;
    ctx.globalAlpha = Math.min(1, a);
    ctx.fillStyle = s.hex;
    ctx.beginPath();
    ctx.arc(px, py, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  for (const p of platforms) {
    if (t >= p.collapseAt) {
      // A broken disc leaves only a faint ring in the void.
      ctx.save();
      ctx.globalAlpha = 0.2;
      ctx.strokeStyle = '#3a4a60';
      ctx.setLineDash([12, 12]);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * 0.85, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    disc(p, tw);
  }

  for (const f of visible) drawFrag(f, tw);
  for (const shard of shards.values()) {
    if (gone.has(shard.id)) continue;
    const pulse = 0.5 + 0.5 * Math.sin(tw * 8 + shard.x * 0.05);
    drawGlow(shard.x, shard.y, 20 + pulse * 10, '#ffd166', 0.6);
    ctx.save();
    ctx.translate(shard.x, shard.y);
    ctx.rotate(tw * 2 + shard.x);
    ctx.fillStyle = '#ffe9a8';
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(5, 0);
    ctx.lineTo(0, 6);
    ctx.lineTo(-5, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  const core = coreAt(t);
  if (core) drawCore(core, tw);
  for (const wv of waves) drawWave(wv);

  drawAimCone(tw);

  const list = ranking();
  const rankOf = new Map(list.map((p, i) => [p.id, i + 1]));

  for (const p of peers.values()) {
    drawDrone(p.x, p.y, p.angle || 0, colorOf(p.id), p.name, {
      dead: p.dead,
      rank: rankOf.get(p.id) || 0,
      score: p.score || 0,
      vx: (p.tx - p.x) * 8,
      vy: (p.ty - p.y) * 8,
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
    vx: me.vx + me.kvx + me.dvx,
    vy: me.vy + me.kvy + me.dvy,
  });

  drawParticles();

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  buildVignette(canvas.width, canvas.height);
  if (vignette) ctx.drawImage(vignette, 0, 0);

  if (!connected) {
    ctx.fillStyle = '#8b98a9';
    ctx.font = `600 ${15 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(statusEl.textContent, canvas.width / 2, canvas.height * 0.6);
  }
}

// ---------------------------------------------------------------- loop

let lastFrame = performance.now();

let fxTimer = 0;

function emitFx(dt) {
  if (over) return;
  const tw = Math.max(0, elapsed);
  // My drone leaves a light trail.
  if (!me.dead) {
    const vx = me.vx + me.kvx + me.dvx;
    const vy = me.vy + me.kvy + me.dvy;
    const speed = Math.hypot(vx, vy);
    if (speed > 70 && Math.random() < 0.55) {
      const a = Math.atan2(vy, vx);
      emit(me.x - Math.cos(a) * 18, me.y - Math.sin(a) * 18, {
        vx: -Math.cos(a) * 30 + (Math.random() - 0.5) * 40,
        vy: -Math.sin(a) * 30 + (Math.random() - 0.5) * 40,
        ttl: 0.35 + Math.random() * 0.25,
        size: 2.4 + Math.random() * 2,
        hex: colorOf(playerId),
        drag: 3,
      });
    }
  }
  // Other drones leave a thin trail too.
  for (const p of peers.values()) {
    if (p.dead || Math.hypot(p.tx - p.x, p.ty - p.y) < 3) continue;
    if (Math.random() > 0.18) continue;
    emit(p.x, p.y, {
      vx: (Math.random() - 0.5) * 40,
      vy: (Math.random() - 0.5) * 40,
      ttl: 0.3,
      size: 2,
      hex: colorOf(p.id),
      drag: 3,
    });
  }
  // Discs that will fall throw sparks and dust.
  if (tw > 0) {
    for (const p of platforms) {
      const left = p.collapseAt - elapsed;
      if (left <= 0 || left > 4) continue;
      if (Math.random() > 0.06) continue;
      const a = Math.random() * Math.PI * 2;
      emit(p.x + Math.cos(a) * p.r * 0.94, p.y + Math.sin(a) * p.r * 0.94, {
        vx: Math.cos(a) * 24,
        vy: Math.sin(a) * 24 - 50,
        ttl: 0.7 + Math.random() * 0.5,
        size: 2.4,
        hex: Math.random() < 0.5 ? '#ff8f5a' : '#ffd166',
        grav: 160,
        drag: 0.8,
      });
    }
  }
  // Slow dust drifts over the void.
  fxTimer += dt;
  if (fxTimer > 0.06) {
    fxTimer = 0;
    emit(camX + (Math.random() - 0.5) * 900, camY + (Math.random() - 0.5) * 900, {
      vx: (Math.random() - 0.5) * 12,
      vy: -6 - Math.random() * 10,
      ttl: 1.6,
      size: 1.4,
      hex: '#8fb4e0',
      drag: 0.3,
      glow: 0.6,
    });
  }
}

function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;

  readMove();
  stepClock(dt);
  stepMe(dt);
  visible = visibleFrags(elapsed);
  stepWaves();
  stepShards();
  shake *= Math.exp(-7 * dt);
  stepParticles(dt);
  emitFx(dt);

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
    if (Number.isFinite(x) && Number.isFinite(y)) {
      burst(x, y, 26, '#ff7b72', { speed: 380, size: 5, ttl: 0.8, hex2: '#ffd166' });
      if (data.by === playerId) kick(10);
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
