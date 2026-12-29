# GameCenter

A small game center that runs on Android, iPhone/iPad, Windows, macOS and Linux.
It is one web app, so every platform gets the same games.

- **Android:** the APK is a thin WebView shell.
- **iPhone/iPad, Windows, macOS, Linux:** open the site and tap **Install**. The
  page then runs as its own app, in full screen, and works offline for the menu.

The catalogue, rooms and online matches run on a Freebuff Sites Worker (free plan).

**Status:** early prototype. Four online games for any number of players
(Rift Rush, WormZone, Devil Run, Tap Duel), one online arena shooter for up to
6 players (Web Rivals), one offline game (Snake), room codes, text chat and
voice chat work on the production site.
An Android app with a launcher icon exists (version 0.2.0). Sign-in, game uploads
and the admin dashboard are not built yet.

- Backend: https://gamecenter-f48oo8.freebuff.site
- App icon source: `logo.png` (512 px copy in `logo-512.png`)
- APK: https://github.com/adarshkr6238/gamecenter/releases/latest

## Layout

```
server/               Freebuff Sites Worker + web app (no build step)
  src/index.js        API: catalogue, rooms, realtime tickets, ICE
  public/             Hub UI, Tap Duel, Snake, vendored realtime client
  schema.sql          D1 tables
deploy.manifest.json  Sites deploy manifest (realtime: true)
freebuff-realtime/    Local realtime helper from Sites; server.js is used at runtime
web-rivals/           Web Rivals source (Three.js). Builds into public/play/web-rivals/
android/              Kotlin WebView app (no AndroidX, one activity)
migration/            Earlier GameHub analysis (reference only, not used)
```

## Online multiplayer

There is **no LAN mode**. A match needs the internet.

1. The host opens a game and gets a 6-character room code.
2. Friends join with the code, with a shared play link, or from **Open rooms**
   on the home screen. That list shows every room with a player active in the
   last 5 minutes, so an abandoned room drops off by itself. App players and
   browser players see the same rooms and the same code. A guest who taps
   **Join** in that list goes straight into the game, not the lobby. Any number
   of players can join a room. Every online game takes any number of players
   (the catalogue limit is 0, which means no limit).
3. On Android, a shared play link opens in the GameCenter app. A link from a
   browser player and a link from an app player both work.
4. The app asks the Worker for a short-lived realtime ticket. The Worker checks
   that the player is a member of that room in D1.
5. The Sites realtime room carries presence and game events. A room holds 32
   connections and each message is at most 16 KiB.
6. Voice chat is WebRTC, and it is a mesh: every player with voice on holds one
   connection to every other player with voice on. A mesh grows fast, so voice
   stops at 5 players in a room. A phone above that limit takes no new voice
   connection, and the chat panel says why. Text chat has no limit.
   `GET /api/ice` returns STUN plus a TURN relay, so two phones on strict
   mobile networks can still hear each other.
   - Each player can switch voice off and on, mute and unmute their own mic,
     and mute or unmute each other player in the chat panel. A muted player
     stays in the call and keeps hearing the others.
   - With the Sites secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`, the Worker
     makes short-lived Cloudflare TURN credentials. The key never reaches the
     phone. Make the key in the Cloudflare dashboard under Realtime > TURN
     Server.
   - Without those secrets it uses the free shared relay of the Open Relay
     Project (`openrelay.metered.ca`, 20 GB a month).
   - Fallbacks run for each connection, not for the room. If the direct path
     fails, that one connection is closed and a new one is made that may use
     the relay only (`iceTransportPolicy: relay`, TURN servers only). The old
     settings are not reused. If that fails too, the chat panel says so and
     text chat keeps working on any network. A connection that stays silent for
     20 seconds counts as failed. Text chat uses the realtime room, not voice.

The APK loads the production site, so it speaks to the same Worker, the same D1
rooms and the same realtime rooms as a browser. One player can use the APK and
the other can use a browser; no extra setup is needed.

### Page features

- Every page keeps one control at the top right: the three-dot **⋮** button.
  **Back**, **Chat**, **Full screen** and **Install** are inside it, so the top
  bar stays clear for the game.
- The games run in landscape or reverse landscape. The installed app and the
  APK lock the screen to landscape; a browser tab follows the phone.
- The site is a Progressive Web App: `/manifest.webmanifest` sets the name,
  colours and icons, and `/sw.js` keeps the menu and the game pages offline.
  The cache answers only when the network fails, so a new deploy shows at once.
- Desktop input works too: Devil Run uses the arrow keys or A/D and Space, and
  Snake uses the arrow keys. The touch buttons stay for phones.
- **Full screen** asks for the real full screen view, then tries to lock the
  screen to landscape. When the browser has no lock (Safari on iPhone, for
  one), the page turns itself by CSS and keeps the landscape layout, so a
  phone held upright still shows the game the wide way. A second tap on
  **Full screen** turns it back.
- Long press on a button or a game board does not open the copy/paste menu. Text
  in a chat message or an input stays selectable.
- **Chat** opens a panel with text chat and a microphone button. Chat uses the
  same realtime socket as the game, so the two never compete.

### Rift Rush

A top-down survival arena for any number of players in one room. A match lasts
4 minutes and the highest score wins. It is a new game.

- Collect energy: small fragment +1, energy crystal +3, reactor core +8. The
  core appears in the middle every 22 seconds, with a warning first.
- **Attack** sends a shockwave in the direction you aim. It pushes rivals away,
  and a push near the edge throws them into the void. Cooldown 4 seconds.
- **Dash** is a short burst of speed. Use it to dodge a wave or to reach the
  core first. Cooldown 3 seconds.
- A drone that falls into the void loses **all** its points. Its points fall
  around the spot as shards, and anyone can pick them up. It respawns after 2
  seconds with 1 second of spawn protection. An elimination gives +5 points.
- The arena is a central disc, a middle ring and an outer ring of discs over the
  void. Discs flash red, then break: the outer ring goes from 1:08, half of the
  middle ring from 2:08. The last 25 seconds keep only the centre and four discs.
- The top three players carry a glowing ring, so they are easy to find. The
  leaderboard sits top right and updates live.
- Controls: WASD or the left joystick to move, the right side to aim, the
  **ATTACK** and **DASH** buttons (mouse, left click and Space on a computer).
- The arena, the fragments, the reactor cores and the collapse times all come
  from the room code and the match clock, so every phone builds the same world.
  Each phone moves its own drone. A wave is a request; every phone pushes its
  own drone. The lowest player id in the room owns the clock.
- A realtime room holds 32 connections, so a room can hold up to 32 players.

### WormZone

An artillery duel in a cave, in the style of Worms, for any number of players in
one room. It is an original game, not a copy of any existing title.

- Each player has one worm. The room code builds the same cave on every phone,
  so every shell hits the same spot.
- A shell cuts a hole out of the ground. Every worm near the blast loses health,
  the shooter included.
- Players take turns in id order. Hold **FIRE** to set the power, then let go.
  Walk with the arrows and aim with **▲** and **▼**.
- A worm takes 100 damage. The last worm standing wins. **Play again** restarts
  the room for every player: full health on a fresh copy of the same map.

### Devil Run

A trap platformer in the style of a rage platformer, for any number of players
in one room. It is an original level and art, not a copy of any existing game.

- Every player runs the same level at the same time and sees the others.
- Spikes, crushers, vanishing floor, a saw and a ceiling trap move on a clock
  cycle. The clients sync their clocks, so all see the same trap state.
- A hit sends you back to the start. The first player to touch the door wins.

### Tap Duel

A tap race for any number of players in one room. Each page shows every
player's score. The first player to 50 taps wins.

### Web Rivals

A first-person arena shooter for up to 6 players in one room, one against all.
First to 15 frags wins, then the room starts a new match by itself. It is a port
of the open project [georgi/web-rivals](https://github.com/georgi/web-rivals)
(Three.js, Rapier, TypeScript). All art and sound are made in code.

- Sprint, slide and rocket-jump. Four weapons: rifle, rocket launcher, knife
  and grenade.
- Controls: `WASD` to move, mouse to look, `Shift` to sprint, `Ctrl` or `C` to
  slide, `Space` to jump, left click to fire, `1`-`4` to pick a weapon, `R` to
  reload. A mouse and a keyboard are needed.
- The room creator's tab runs the match and checks every hit. The other tabs
  send their own movement and read the match state. If the host closes the tab,
  the other players go back to the start panel.
- A room holds 6 players. A full room says Full on the home screen.
- The game builds to fixed file names under `server/public/play/web-rivals/`.
  To rebuild it: `cd web-rivals && npm install && npm run build`.

## Free plan limits that shape the design

- 100,000 Worker requests per day, 10 ms CPU per request.
- D1: 500 MB per database, 100,000 rows written per day.
- Realtime: 16 KiB messages, 32 connections per room, 128 per environment.
- TURN: free with Cloudflare Realtime only when it is used with the SFU;
  otherwise it is billed per GB. The default here is the free Open Relay relay.

## Run and deploy

Local Workers test:

```
npx wrangler dev --local -c freebuff-realtime/wrangler.jsonc --inspector-port 9230
npx wrangler dev --local -c wrangler.jsonc --inspector-port 9229
```

Deploy with the Sites tool and `deploy.manifest.json`. Preview and production each
need their own D1 database named `DB`.

## Install on other platforms

- Android phone: install the APK (version 0.3.0 or newer), or open the site in
  Chrome and install it. Both installs join the same online rooms.
- iPhone/iPad: open the site in Safari, tap Share, then Add to Home Screen.
- Windows, macOS, Linux: open the site in Chrome or Edge and click the install
  icon in the address bar. The app opens in its own window.

The installed app needs internet for online games. Snake works offline.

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
