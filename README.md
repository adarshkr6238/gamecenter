# GameCenter

A small Android game center. The app is a thin Android shell. The catalogue,
rooms and online matches run on a Freebuff Sites Worker (free plan).

**Status:** early prototype. Two online games (Devil Run, Tap Duel), one offline
game (Snake), room codes and live chat work on the production site. Sign-in, game
uploads and the admin dashboard are not built yet.

- Backend: https://gamecenter-f48oo8.freebuff.site
- APK: https://github.com/adarshkr6238/gamecenter/releases/latest

## Layout

```
server/               Freebuff Sites Worker + web app (no build step)
  src/index.js        API: catalogue, rooms, realtime tickets, ICE
  public/             Hub UI, Tap Duel, Snake, vendored realtime client
  schema.sql          D1 tables
deploy.manifest.json  Sites deploy manifest (realtime: true)
freebuff-realtime/    Local realtime helper from Sites; server.js is used at runtime
android/              Kotlin WebView app (no AndroidX, one activity)
migration/            Earlier GameHub analysis (reference only, not used)
```

## Online multiplayer

There is **no LAN mode**. A match needs the internet.

1. The host opens a game and gets a 6-character room code.
2. Friends join with the code, or with a shared play link.
3. The app asks the Worker for a short-lived realtime ticket. The Worker checks
   that the player is a member of that room in D1.
4. The Sites realtime room carries presence and game events. A room holds 32
   connections and each message is at most 16 KiB.
5. WebRTC (with STUN) is scaffolded at `GET /api/ice` but not used by any game
   yet. Without TURN, some networks cannot connect peer to peer.

### Devil Run

A two-player trap platformer in the style of a rage platformer. It is an original
level and art, not a copy of any existing game.

- Both players run the same level at the same time and see each other.
- Spikes, crushers, vanishing floor, a saw and a ceiling trap move on a clock
  cycle. The two clients sync their clocks, so both see the same trap state.
- A hit sends you back to the start. The first player to touch the door wins.

## Free plan limits that shape the design

- 100,000 Worker requests per day, 10 ms CPU per request.
- D1: 500 MB per database, 100,000 rows written per day.
- Realtime: 16 KiB messages, 32 connections per room, 128 per environment.
- No TURN relay included. STUN only for now.

## Run and deploy

Local Workers test:

```
npx wrangler dev --local -c freebuff-realtime/wrangler.jsonc --inspector-port 9230
npx wrangler dev --local -c wrangler.jsonc --inspector-port 9229
```

Deploy with the Sites tool and `deploy.manifest.json`. Preview and production each
need their own D1 database named `DB`.

## Build the APK

Needs JDK 21 and Android SDK 35.

```
cd android
echo "sdk.dir=$ANDROID_HOME" > local.properties
gradle assembleDebug
# android/app/build/outputs/apk/debug/app-debug.apk
```

`SITE_URL` in `android/app/build.gradle.kts` points at production. Change that one
value to test against a preview. The debug APK is signed with the debug key, so a
phone needs "install unknown apps" turned on.

## Notes

- Player identity is a random device id in `localStorage`. There are no accounts
  and no password. Anyone who knows a player id can act as that player.
- The APK loads the remote site, so it needs internet on first open.
- No GameHub code is included; this is a new codebase.
