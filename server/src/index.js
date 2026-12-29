// GameCenter API Worker for Freebuff Sites.
// Plain ES module, no build step: Sites uploads this file as-is.

import { createRealtimeTicket, publishRealtime } from '../../freebuff-realtime/server.js';

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PLAYER_ID = /^[A-Za-z0-9-]{8,64}$/;
const ROOM_CODE = /^[A-HJ-NP-Z2-9]{6}$/;
const ROOM_TTL_MS = 4 * 60 * 60 * 1000;

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function playerId(request) {
  const value = request.headers.get('x-player-id');
  return value && PLAYER_ID.test(value) ? value : null;
}

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20);
  return name.length >= 2 ? name : null;
}

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'local',
      url TEXT NOT NULL, thumb TEXT, min_players INTEGER NOT NULL DEFAULT 1,
      max_players INTEGER NOT NULL DEFAULT 1, online INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 100, created_at INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY, game_slug TEXT NOT NULL, host_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS room_members (
      room_code TEXT NOT NULL, player_id TEXT NOT NULL, name TEXT NOT NULL,
      joined_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY (room_code, player_id))`),
  ]);
  // INSERT OR IGNORE keeps the catalogue current on an existing database, so a
  // new game appears without a migration.
  const seed = env.DB.prepare(
    `INSERT OR IGNORE INTO games (id, slug, title, description, kind, url, min_players, max_players, online, sort_order, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await env.DB.batch([
    // max_players 0 means no limit: any number of players can join the room.
    seed.bind('g_rift', 'rift-rush', 'Rift Rush',
      'Top-down arena survival. Grab fragments, knock rivals into the void, and keep your score. Any number of players.',
      'local', '/play/rift-rush.html', 2, 0, 1, 0, Date.now()),
    seed.bind('g_rivals', 'web-rivals', 'Web Rivals',
      'Arena shooter for up to 6 players. Rocket jumps, slides and fast fights. Best on a computer with a mouse.',
      'local', '/play/web-rivals/', 2, 6, 1, 2, Date.now()),
    seed.bind('g_worm', 'wormzone', 'WormZone',
      'Dig in and blow the ground apart. Turn-based artillery. Any number of players.',
      'local', '/play/wormzone.html', 2, 0, 1, 1, Date.now()),
    seed.bind('g_devil', 'devil-run', 'Devil Run',
      'Trap platformer. One deadly level; the first to the door wins. Any number of players.',
      'local', '/play/devil.html', 2, 0, 1, 5, Date.now()),
    seed.bind('g_duel', 'tap-duel', 'Tap Duel',
      'Tap faster than your friends. Online, one room code, any number of players.',
      'local', '/play/tap-duel.html', 2, 0, 1, 10, Date.now()),
    seed.bind('g_snake', 'snake', 'Snake', 'Classic snake. Single player, offline.',
      'local', '/play/snake.html', 1, 1, 0, 20, Date.now()),
  ]);
  // Existing rows keep their old limit, so lift it here as well.
  await env.DB.prepare("UPDATE games SET max_players = 0 WHERE online = 1 AND slug <> 'web-rivals'").run();
  schemaReady = true;
}

async function listGames(env) {
  const { results } = await env.DB.prepare(
    'SELECT slug, title, description, kind, url, thumb, min_players, max_players, online FROM games ORDER BY sort_order, title',
  ).all();
  return json({ result: results });
}

const ACTIVE_MS = 5 * 60 * 1000;

async function listRooms(env) {
  const now = Date.now();
  // Only a room with someone active in it in the last 5 minutes is listed, so
  // an abandoned room does not fill the home screen.
  const active = now - ACTIVE_MS;
  const { results } = await env.DB.prepare(
    `SELECT r.code, r.game_slug, g.title AS game_title, g.max_players, h.name AS host_name,
            (SELECT COUNT(*) FROM room_members m
              WHERE m.room_code = r.code AND m.last_seen >= ?) AS players
       FROM rooms r LEFT JOIN games g ON g.slug = r.game_slug
       LEFT JOIN room_members h ON h.room_code = r.code AND h.player_id = r.host_id
      WHERE r.status = 'open' AND r.updated_at >= ?
        AND EXISTS (SELECT 1 FROM room_members m2
                     WHERE m2.room_code = r.code AND m2.last_seen >= ?)
      ORDER BY r.updated_at DESC LIMIT 30`,
  ).bind(active, now - ROOM_TTL_MS, active).all();
  return json({ result: results });
}

async function createRoom(request, env) {
  const id = playerId(request);
  if (!id) return json({ error: 'player id required' }, 401);
  const body = await request.json().catch(() => null);
  const name = cleanName(body?.name);
  const slug = typeof body?.gameSlug === 'string' ? body.gameSlug : '';
  if (!name) return json({ error: 'invalid name' }, 400);
  const game = await env.DB.prepare('SELECT slug, online FROM games WHERE slug = ?').bind(slug).first();
  if (!game) return json({ error: 'unknown game' }, 404);
  if (!game.online) return json({ error: 'game has no online mode' }, 400);

  const now = Date.now();
  await env.DB.prepare('DELETE FROM rooms WHERE updated_at < ?').bind(now - ROOM_TTL_MS).run();

  let code = newCode();
  for (let i = 0; i < 5; i++) {
    const clash = await env.DB.prepare('SELECT 1 FROM rooms WHERE code = ?').bind(code).first();
    if (!clash) break;
    code = newCode();
  }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO rooms (code, game_slug, host_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .bind(code, slug, id, 'open', now, now),
    env.DB.prepare('INSERT OR REPLACE INTO room_members (room_code, player_id, name, joined_at, last_seen) VALUES (?,?,?,?,?)')
      .bind(code, id, name, now, now),
  ]);
  return json({ result: { code, gameSlug: slug } });
}

async function joinRoom(code, request, env) {
  const id = playerId(request);
  if (!id) return json({ error: 'player id required' }, 401);
  if (!ROOM_CODE.test(code)) return json({ error: 'invalid code' }, 400);
  const body = await request.json().catch(() => null);
  const name = cleanName(body?.name);
  if (!name) return json({ error: 'invalid name' }, 400);
  const room = await env.DB.prepare('SELECT code, game_slug, status, updated_at FROM rooms WHERE code = ?').bind(code).first();
  if (!room) return json({ error: 'room not found' }, 404);
  if (room.status !== 'open' || room.updated_at < Date.now() - ROOM_TTL_MS)
    return json({ error: 'room closed' }, 410);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO room_members (room_code, player_id, name, joined_at, last_seen) VALUES (?,?,?,?,?) ON CONFLICT(room_code, player_id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen')
      .bind(code, id, name, now, now),
    env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code),
  ]);
  return json({ result: { code, gameSlug: room.game_slug } });
}

async function getRoom(code, env) {
  if (!ROOM_CODE.test(code)) return json({ error: 'invalid code' }, 400);
  const room = await env.DB.prepare('SELECT code, game_slug, host_id, status, updated_at FROM rooms WHERE code = ?').bind(code).first();
  if (!room) return json({ error: 'room not found' }, 404);
  const { results } = await env.DB.prepare(
    'SELECT player_id, name, joined_at FROM room_members WHERE room_code = ? ORDER BY joined_at',
  ).bind(code).all();
  return json({ result: { ...room, members: results } });
}

// The room page sends this every minute, so its room stays in the open list
// while the host waits for players.
async function heartbeat(code, request, env) {
  const id = playerId(request);
  if (!id) return json({ error: 'player id required' }, 401);
  if (!ROOM_CODE.test(code)) return json({ error: 'invalid code' }, 400);
  const now = Date.now();
  const result = await env.DB.prepare(
    'UPDATE room_members SET last_seen = ? WHERE room_code = ? AND player_id = ?',
  ).bind(now, code, id).run();
  if (!result.meta?.changes) return json({ error: 'not a member' }, 403);
  await env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE code = ?').bind(now, code).run();
  return json({ result: 'ok' });
}

async function ticket(code, request, env) {
  const id = playerId(request);
  if (!id) return json({ error: 'player id required' }, 401);
  if (!ROOM_CODE.test(code)) return json({ error: 'invalid code' }, 400);
  const member = await env.DB.prepare(
    'SELECT 1 FROM room_members WHERE room_code = ? AND player_id = ?',
  ).bind(code, id).first();
  if (!member) return json({ error: 'not a member' }, 403);
  if (!env.REALTIME) return json({ error: 'realtime not enabled' }, 503);

  const value = await createRealtimeTicket(env, {
    room: 'match:' + code,
    userId: id,
    origin: new URL(request.url).origin,
    publish: true,
    presence: true,
  });
  await env.DB.prepare('UPDATE room_members SET last_seen = ? WHERE room_code = ? AND player_id = ?')
    .bind(Date.now(), code, id).run();
  // The realtime client reads ticket fields at the top level, not under result.
  return json(value);
}

// Voice chat needs a relay (TURN) when two phones cannot reach each other.
// The Worker makes short-lived TURN credentials, so no key reaches the phone.
// TURN_KEY_ID and TURN_KEY_API_TOKEN are Sites secrets from the Cloudflare
// dashboard (Realtime > TURN Server). Without them we use the free public
// relay of the Open Relay Project.
async function turnServers(env) {
  const relays = [];
  if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) {
    try {
      const response = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ ttl: 86400 }),
        },
      );
      const body = await response.json().catch(() => null);
      const list = body?.iceServers;
      if (Array.isArray(list)) relays.push(...list);
      else if (list?.urls) relays.push(list);
    } catch {
      // A relay that cannot be made must not stop STUN.
    }
  }
  if (!relays.length) {
    // No key, so use the shared free relay. It needs no account, but it is
    // shared with everyone else, so it can refuse a busy connection.
    relays.push({
      urls: [
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:443',
        'turn:openrelay.metered.ca:443?transport=tcp',
      ],
      username: 'openrelayproject',
      credential: 'openrelayproject',
    });
  }
  return relays;
}

async function ice(env) {
  const relays = await turnServers(env);
  return json({
    result: {
      iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }, ...relays],
      relay: env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN ? 'cloudflare' : 'openrelay',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);

    // Reject cross-origin writes. The APK uses the same Sites origin.
    if (request.method !== 'GET') {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return json({ error: 'origin denied' }, 403);
    }

    try {
      await ensureSchema(env);
      if (path === '/api/health') return json({ result: 'ok' });
      if (path === '/api/games' && request.method === 'GET') return listGames(env);
      if (path === '/api/ice' && request.method === 'GET') return ice(env);
      if (path === '/api/rooms' && request.method === 'POST') return createRoom(request, env);
      if (path === '/api/rooms' && request.method === 'GET') return listRooms(env);

      const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,10})(\/join|\/ticket|\/heartbeat)?$/);
      if (roomMatch) {
        const code = roomMatch[1].toUpperCase();
        const action = roomMatch[2];
        if (!action && request.method === 'GET') return getRoom(code, env);
        if (action === '/join' && request.method === 'POST') return joinRoom(code, request, env);
        if (action === '/ticket' && request.method === 'POST') return ticket(code, request, env);
        if (action === '/heartbeat' && request.method === 'POST') return heartbeat(code, request, env);
      }
      return json({ error: 'not found' }, 404);
    } catch (error) {
      return json({ error: 'server error', detail: String(error && error.message) }, 500);
    }
  },
};
