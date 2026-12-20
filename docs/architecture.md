# GameCenter architecture

## Goal

An Android app for playing small games, with online multiplayer and no monthly
cost. The zero-budget rule decides most choices.

## Pieces

| Piece | What it does | Cost |
|---|---|---|
| Android shell (`android/`) | One activity with a WebView. Loads the Sites origin. | $0 |
| Sites Worker (`server/src/index.js`) | Catalogue, rooms, membership, realtime tickets, ICE config | $0 (free plan) |
| D1 (`DB`) | `games`, `rooms`, `room_members` | $0 up to limits |
| Sites realtime | Presence and match events | $0, fixed limits |
| STUN (`stun.cloudflare.com`) | Lets two browsers find each other | $0 |
| TURN | Relay when direct fails | Not set up; needs a free tier or a paid one |

The WebView loads the hosted app instead of bundling it, so a UI fix ships
without a new APK. The trade-off is that the app needs the network to open, and
a WebView app may fail Google Play review.

## Match flow

```
APK -> Worker: POST /api/rooms            (host, returns 6-char code)
APK -> Worker: POST /api/rooms/:code/join (guest, writes membership in D1)
APK -> Worker: POST /api/rooms/:code/ticket
Worker -> realtime helper: createRealtimeTicket(room='match:CODE', userId=playerId)
APK -> Sites realtime WebSocket: presence + broadcast events
```

Rules taken from the Sites realtime README:

- Ticket is single use, expires in 30 seconds; the socket reauthorises every
  5 minutes.
- Room capacity 32 sockets, 128 per environment, 32 rooms.
- Message size 16 KiB, presence data 1 KiB. No storage, no replay.
- The ticket route checks room membership in D1 before minting.

So game state must stay small. Scores and inventories belong in D1; the realtime
room carries events only. A 64 KiB state blob (like GameHub used) will not fit.

## Identity

`gc_pid` is a UUID in `localStorage`, sent as `x-player-id`. The Worker checks
room membership by that id. This is enough for a prototype and not secure:
there is no sign-in, and ids are guessable only by leaking them, but any holder
can act as the player. Freebuff sign-in can be added later; it needs a working
OAuth redirect into the WebView.

## WebRTC

`GET /api/ice` returns STUN servers. Peer-to-peer data channels need a TURN
relay when both players sit behind strict NAT. Free options: Cloudflare Realtime
TURN (1,000 GB per month, but billing setup may be required) or Metered Open
Relay (20 GB per month, no card). The relay key must be a Sites secret and
short-lived credentials must come from the Worker. Not implemented yet.

## Known gaps

- No accounts, profiles, leaderboards or cloud saves.
- No game upload flow, no R2 use, no moderation, no admin.
- No TURN credentials; some players will fail to connect peer to peer.
- No rate limiting on room creation.
- The catalogue is seeded in `ensureSchema`; there is no admin editor.
- The APK is debug-signed and was not run on a device.
