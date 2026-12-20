-- GameCenter D1 schema. Applied by hand with wrangler d1 execute, and at
-- startup by ensureSchema() so a fresh preview database works on first call.

CREATE TABLE IF NOT EXISTS games (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'local',  -- 'local' (bundled) or 'remote' (url)
  url         TEXT NOT NULL,
  thumb       TEXT,
  min_players INTEGER NOT NULL DEFAULT 1,
  max_players INTEGER NOT NULL DEFAULT 1,
  online      INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 100,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  code       TEXT PRIMARY KEY,
  game_slug  TEXT NOT NULL,
  host_id    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open', -- 'open' or 'closed'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_code TEXT NOT NULL,
  player_id TEXT NOT NULL,
  name      TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (room_code, player_id)
);

CREATE INDEX IF NOT EXISTS idx_rooms_updated ON rooms (updated_at);
CREATE INDEX IF NOT EXISTS idx_members_seen ON room_members (room_code, last_seen);
