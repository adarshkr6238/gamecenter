-- Reference copy of the catalogue that the Worker writes on first use.
-- The Worker uses INSERT OR IGNORE, so it also adds missing games to a live database.
INSERT OR IGNORE INTO games
  (id, slug, title, description, kind, url, thumb, min_players, max_players, online, sort_order, created_at)
VALUES
  ('g_devil', 'devil-run', 'Devil Run',
   'Trap platformer for two players. One deadly level; the first to the door wins.',
   'local', '/play/devil.html', NULL, 2, 2, 1, 5, unixepoch()),
  ('g_duel', 'tap-duel', 'Tap Duel',
   'Tap faster than your friend. Online, 2 players, one room code.',
   'local', '/play/tap-duel.html', NULL, 2, 2, 1, 10, unixepoch()),
  ('g_snake', 'snake', 'Snake',
   'Classic snake. Single player, offline.',
   'local', '/play/snake.html', NULL, 1, 1, 0, 20, unixepoch());
