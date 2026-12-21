-- Reference copy of the catalogue that the Worker writes on first use.
-- The Worker uses INSERT OR IGNORE, so it also adds missing games to a live database.
-- max_players 0 means no limit: any number of players can join an online room.
INSERT OR IGNORE INTO games
  (id, slug, title, description, kind, url, thumb, min_players, max_players, online, sort_order, created_at)
VALUES
  ('g_worm', 'wormzone', 'WormZone',
   'Dig in and blow the ground apart. Turn-based artillery. Any number of players.',
   'local', '/play/wormzone.html', NULL, 2, 0, 1, 1, unixepoch()),
  ('g_devil', 'devil-run', 'Devil Run',
   'Trap platformer. One deadly level; the first to the door wins. Any number of players.',
   'local', '/play/devil.html', NULL, 2, 0, 1, 5, unixepoch()),
  ('g_duel', 'tap-duel', 'Tap Duel',
   'Tap faster than your friends. Online, one room code, any number of players.',
   'local', '/play/tap-duel.html', NULL, 2, 0, 1, 10, unixepoch()),
  ('g_snake', 'snake', 'Snake',
   'Classic snake. Single player, offline.',
   'local', '/play/snake.html', NULL, 1, 1, 0, 20, unixepoch());
