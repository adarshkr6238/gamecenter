-- Starter catalogue. The two remote entries are placeholder demos.
INSERT OR IGNORE INTO games
  (id, slug, title, description, kind, url, thumb, min_players, max_players, online, sort_order, created_at)
VALUES
  ('g_hex', 'hex-tactics', 'Hex Tactics', 'Turn-based strategy on a hex board. Play online with 2 players.',
   'local', '/games/hex/index.html', NULL, 2, 2, 1, 10, unixepoch()),
  ('g_snake', 'snake', 'Snake', 'Classic snake. Single player, saved score on this device.',
   'local', '/games/snake/index.html', NULL, 1, 1, 0, 20, unixepoch()),
  ('g_chess', 'chess-demo', 'Chess Demo', 'Placeholder remote game to test embedding.',
   'remote', 'https://example.com/chess', NULL, 2, 2, 1, 90, unixepoch());
