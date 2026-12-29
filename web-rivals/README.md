# Web Rivals — GameCenter port

This folder is the source of the Web Rivals game on GameCenter. It is a port of
the open project [georgi/web-rivals](https://github.com/georgi/web-rivals) by
georgi (Three.js + Rapier + TypeScript arena shooter). The upstream README is in
`UPSTREAM-README.md`. The upstream repo has no license file; keep the credit to
the author if this game stays on the site.

## What changed for GameCenter

- **No separate game server.** Sites gives a Worker, static files, D1 and a
  realtime room, but no long-lived WebSocket server process. The authoritative
  `Room` (in `server/src/room.ts`) now runs in the room creator's browser tab.
- **Transport.** `client/src/net/room.ts` moves the original JSON protocol onto
  the Sites realtime room:
  - peer to host: `{k:'c', s:session, n:name, d:protocol}`
  - host to peer: `{k:'s', to:session|null, d:protocol}`
  - `Room` got a small `RoomSink` hook so one broadcast goes out once instead of
    once per player.
- **Start panel.** The original lobby (quick match, 5-letter codes) is replaced
  by `client/src/ui/gate.ts`. The hub makes the room and passes `?room=CODE`.
- **Build output** goes to `../server/public/play/web-rivals/` with fixed file
  names, so `server/public/sw.js` can list them.

## Build

```
npm install
npm run build     # -> server/public/play/web-rivals/
```

## Limits to remember

- Realtime messages are at most 16 KiB and a room holds 32 connections. The game
  itself stops at 6 players.
- Every player's input goes to every tab (realtime rooms have no private send),
  so keep the player count low.
- If the host tab closes, the match ends for everyone. The remaining players
  return to the start panel.
