# GameHub → Freebuff Sites: Migration Plan

Companion to [01-compatibility-report.md](01-compatibility-report.md). This plan assumes the compatibility findings there. Nothing here is built yet.

## 0. Decision summary

| Decision | Choice | Reason |
|---|---|---|
| Migration style | Strangler port, module by module | Keeps the platform live and gives a behavioural oracle |
| Backend language | TypeScript on Workers | Only runtime Sites supports |
| API style | Keep existing paths and DTO shapes, add a compatibility layer | Both Angular apps stay almost unchanged |
| Database | D1, schema derived from the 61 entities | SQLite-compatible, managed, cheap |
| Files | R2 with presigned direct uploads | Avoids the 100 MB/128 MB Worker limits |
| Realtime | Sites realtime rooms, one room per match | Replaces SignalR + Redis backplane |
| Auth | Sign in with Freebuff + local roles/profile tables | Only auth Sites provides |
| Jobs | Cron if available; otherwise lazy cleanup on read/write | Hangfire cannot run |
| Feature removal | None | User requirement; hide with flags instead |
| WebRTC relay | External TURN provider | Workers cannot relay UDP |

## 1. Principles

1. **Do not remove functionality.** Unported modules stay in the repository, behind a feature flag, and are listed in a parity tracker.
2. **Contracts before code.** Freeze the public API surface (route, method, request, response, error) as contract tests against the .NET API. The Worker must satisfy the same tests.
3. **Data first, UI last.** Get the schema and read paths right before touching admin screens.
4. **One realtime design, not four hubs.** Replace `/signalr`, `/signalr-chat`, `/signalr-match`, `/signalr-network` with one room protocol plus REST for chat history.
5. **No silent scope cuts.** Every deferred item gets an issue and a phase, not a deletion.

## 2. Target architecture

```
                     ┌──────────────────────────────────────────────┐
                     │            Freebuff Sites (Worker)           │
 Browser ────────────▶  Hono-style router                            │
  (Hub SPA)          │  ├─ /api/services/app/*  (ABP-compatible)     │
                     │  ├─ /api/game-assets/*                        │
                     │  ├─ /play-assets/*  → R2 (separate origin)    │
                     │  ├─ /realtime/ticket (auth + room membership) │
                     │  └─ /api/auth/me                              │
                     │                                              │
 Game iframe ────────▶  static assets: Hub SPA                      │
  (separate origin)  │  static assets: Admin SPA (or second site)    │
                     └───────┬───────────────┬──────────────┬───────┘
                             │               │              │
                          D1 (SQL)         R2 (files)   Realtime rooms
                          ├ games          ├ builds      ├ match state
                          ├ builds         ├ images      ├ signalling
                          ├ users/roles    └ recordings  └ presence
                          ├ matches
                          ├ moderation
                          └ analytics
                             │
                        External: TURN provider, ad network, email (later)
```

Key separation: **hub origin ≠ game origin**. The bridge checks `event.origin`, and `allow-same-origin` in the iframe makes this mandatory. Serve game builds from a separate hostname (second Sites project or R2 custom domain) and keep it in `NEXT_PUBLIC`-style config, e.g. `GAME_ORIGIN`.

## 3. Work packages

### WP1 — Foundation (Worker app, D1 schema, auth, compatibility layer)

- Create the Worker project with a router, D1 binding, R2 binding, realtime binding, and static asset serving.
- Write the D1 schema for the **core** tables only: `games`, `game_builds`, `categories`, `tags`, `game_categories`, `game_tags`, `game_placements`, `developer_profiles`, `users`, `user_roles`, `moderation_reviews`, `user_reports`, `game_votes`, `play_sessions`, `match_*`, `preview_tokens`, `feature_flags`.
- Type mapping rules:
  - `Guid` → `TEXT` (36 chars, lowercase) or `BLOB(16)`; choose TEXT for debuggability.
  - `DateTime` (UTC) → `INTEGER` epoch milliseconds.
  - `decimal` (money, ratings) → `INTEGER` minor units.
  - `bool` → `INTEGER` 0/1.
  - JSON payloads (`PayloadJson`, `ResultsJson`, `LevelEvents`) → `TEXT` with `CHECK (json_valid(col))` where useful.
  - `TenantId` → keep as `INTEGER NULL`; single-tenant deployments use NULL.
- Indexes: `games(slug) UNIQUE`, `games(status, creation_time)`, `game_builds(game_id, build_number)`, `matches(room_code) UNIQUE`, `matches(expires_at)`, `match_participants(match_id, is_active)`, `users(freebuff_sub) UNIQUE`, `play_sessions(game_id, started_at)`.
- Auth: `@freebuff/auth` `getUser`; on first request upsert `users(sub, email, display_name)`. Roles in `user_roles`. Seed the first admin by explicit configuration, never by "first user wins".
- Compatibility layer: mount `/api/services/app/:service/:method` and return `{ result: … }` (or `{ error: { message, code } }`). This keeps `HttpClient` calls in both SPAs working. Start with the endpoints actually used; enumerate them from a build-time scan of the Angular source.
- Game tokens for the iframe and realtime: HMAC-signed JWT via Web Crypto, 15-minute TTL, claims `sub`, `game_id`, `match_id?`, `role`. Store the signing key in Sites secrets.

**Exit criteria:** one deployed preview serves the Hub shell, `GetHome`, `GetBySlug`, `StartSession`; a signed-in user gets their profile; contract tests for those routes pass against both backends.

### WP2 — Catalogue and embedding

- Port `GameCatalogAppService` behaviour: home sections (highlights, new, most played, trending, recommendations, web exclusives, categories), search, filters (category, tag, device, orientation, exclusivity, min rating), `GetBySlug`, vote, report.
- Replace the "load all published games and sort in memory" pattern with indexed queries. If query count grows past ~10 per home request, add a `home_projection` table refreshed on publish, not on every read.
- Serve the existing Angular Hub build as static assets. Change only: API base URL, auth calls, SignalR → realtime client.
- R2 for thumbnails/hero images; a Worker route or R2 custom domain returns them with long cache headers.
- Preview builds: `/preview/:slug/:version?token=…` stays; token is HMAC-signed, 30-minute TTL, validated by the Worker before returning the R2 URL.

**Exit criteria:** browse → search → game detail → play works end to end; iframe loads a build from the game origin; SDK events (`GameLoadingStarted`, `GameplayStarted`, `save`/`load`) reach the API; preview links work.

### WP3 — Accounts, developer portal, submission, moderation, admin

- Users: profile, favorites, recent games, language, privacy consent, cloud saves.
- Developer portal: wizard, game CRUD, build versions, metrics, teams (roles Developer/Support/Billing), API-key CLI upload.
- Upload pipeline:
  1. Client asks `POST /api/services/app/GameBuild/CreateUpload` → Worker returns a presigned R2 PUT for `builds/{gameId}/{buildId}.zip` plus the max size.
  2. Client uploads directly to R2 (no Worker in the path).
  3. Client calls `FinalizeUpload` → Worker streams the object from R2, validates (root `index.html`, size, SHA-256, blocked extensions, image warnings, external resources), writes `game_builds` + `build_validation_reports`, and either publishes or routes to moderation.
  4. On approval, the build is served from `builds/{gameId}/{version}/index.html` (R2 prefix) at the game origin.
- Streaming validation: parse the zip central directory, reject oversized entries early, hash with `crypto.subtle` in chunks. Never buffer the archive. Consider a size cap below 100 MB (for example 60 MB) for the first release, with the limit visible in the UI; keep the 100 MB business rule configurable.
- Moderation: review queue, approve/reject/request-changes, report queue, audit trail, profanity filter, thumbnail rules. Port the pure rules (`ProfanityFilter`, `ImageHeaderAnalyzer`, `Slug`, `RevenueSplitCalculator`) directly, with the existing tests as the specification.
- Admin SPA: serve the static build, point it at the compatibility API, replace token auth with the Freebuff session. Hide template-only modules (tenants, editions, subscriptions, payments, organization units, dynamic properties, user delegations) behind a flag. They stay in the source tree.

**Exit criteria:** a developer submits a build, a moderator approves it, the game appears in the catalogue and plays; admin can list/edit/suspend games and handle reports; CLI upload with an API key works.

### WP4 — Multiplayer, room codes, WebRTC signalling

- Data: `matches`, `match_participants`, `match_history`, `replay_metadata`, `ranked_seasons`, `player_ratings`, `ranked_queue_entries`, `multiplayer_security_events`.
- Room protocol (one WebSocket per match):
  - `join` (ticket), `leave`, `state`, `signal`, `broadcast`, `heartbeat`, `end`.
  - Server keeps authoritative transient state in the room and writes checkpoints to D1 on create/join/leave/end and at most once every ~5 s per room.
- Ticket route: validates the HMAC game token or the Freebuff session, resolves room code → match id in D1, verifies membership/spectator slot, then issues a short-lived room ticket. The room must never trust a `match_id` or `user_id` from the client.
- Room codes: 6 chars, `UNIQUE` index, retry on conflict, case-insensitive lookup, 4-hour expiry, lazy cleanup plus a scheduled job if available.
- Reconnect: keep the 30 s grace and participant reactivation by `user_id` or anonymous hash. Store `grace_period_ends_at` and sweep on join/read.
- Spectators: cap 10 per match, receive `state` and `signal` but cannot write.
- Payload limits: 64 KB JSON, per-room message rate limit, participant-only `state` writes.
- WebRTC: keep the existing bridge actions (`signal`, `broadcast`, `joinLobby`, `heartbeat`) and payload shapes. Peer ids become room-scoped ids, not SignalR connection ids — keep the field names to avoid touching game SDKs.
- TURN: issue short-lived ICE credentials from a Worker route (`/api/realtime/ice`) backed by the chosen provider. Add a fallback message to games when TURN is unavailable.
- Ranked: queue entry → candidate match within ±200 rating, one D1 batch (D1 is single-threaded per database, which reduces races but does not remove the need for a conditional insert/unique constraint).

**Exit criteria:** two browsers create and join by room code, exchange state, reconnect after a forced disconnect, spectate; a third peer connects over WebRTC through TURN when STUN fails; payload and rate limits reject abuse; a match survives a room restart with a persisted checkpoint.

### WP5 — Secondary features (parity, not removal)

Order by user value, all behind flags until verified:

1. Leaderboards (D1 `ORDER BY score DESC` with index; per-game and global).
2. AUDS (arbitrary user data, 100 keys, 64 KB per value, TTL) — direct D1 port.
3. Ads (commercial/rewarded) with the existing `IAdProvider` abstraction; static VAST first, real network later.
4. Analytics: `play_sessions`, `gameplay_events`, `game_metric_snapshots`, `game_error_logs`, conversion funnel, retention, FPS alerts. Batch writes; keep raw events for a short window.
5. Chat and social (notifications, invites, presence).
6. Playtests and recordings (R2 for video, metadata in D1).
7. Teams and billing profiles, revenue contracts, ad reports.
8. Company tenancy UI and tenant association (row-level scoping, not ABP tenants).
9. Inspector/QA v2, error scanner, featured placements.
10. Email-dependent flows (invites, reset) — use an external email service or drop to Freebuff identity flows.

## 4. Data migration

1. **Schema generation:** write SQL by hand from the EF configurations and entities, not an automated EF-to-SQLite dump. Add a review step per aggregate. The 34 existing migrations (`20260721121054_Initial` onwards) are a useful checklist, not a source of DDL.
2. **Export:** read-only export from PostgreSQL per table (CSV or JSON Lines), ordered by `CreationTime` where relevant.
3. **Transform:** a one-off script maps Guids to lowercase text, timestamps to epoch ms, decimals to minor units, and strips ABP-only columns (`ConcurrencyStamp`, `ExtraProperties` unless used, shadow-user links).
4. **Load:** `wrangler d1 import` in chunks. Batch inserts to stay under 100 bound parameters per statement.
5. **Verify:** row counts, foreign-key orphans, slug uniqueness, room-code collisions, published games have a published build, sum of plays equals source.
6. **Historical payloads:** keep `TenantId` values as-is (`NULL` for host, `1` for the seeded `Player` tenant if it must stay stable).

Do not move binaries into D1. Builds and images go to R2, keyed by the same `gameId/buildId` used today.

## 5. Compatibility API details

- Response envelope: `{ "result": … }` on success, `{ "error": { "message", "details", "code" } }` on failure, HTTP status preserved. ABP clients in the SPAs already read `.result`.
- Auth: `Authorization: Bearer <token>` accepted if present; otherwise the Freebuff session cookie. Never read identity from the request body or query.
- Localization: `AbpLocalization` headers can be ignored at first; return single-language strings, then add i18n.
- Errors: map domain errors to stable codes so the UI can keep its current messages.
- Pagination: keep `SkipCount`/`MaxResultCount` and `{ totalCount, items }`.
- Swagger: publish a static OpenAPI file generated from route definitions; Swashbuckle is not available.

## 6. Jobs and operations

| Job today | Replacement |
|---|---|
| `GameMetricsAggregationJob` (daily) | Cron Trigger if Sites exposes it; otherwise aggregate lazily on dashboard read and cache the result |
| `CleanupExpiredArbitraryUserDataJob` | Delete-on-read plus opportunistic sweep on write |
| `CleanupMultiplayerJob` (matches, disconnected participants) | Sweep on match lookup and on ticket issue; also on room end |
| Serilog / OTel | Worker logs, plus `error_logs` and `game_metric_snapshots` tables for product visibility |
| Data Protection keys | Web Crypto HMAC keys from Sites secrets, versioned with a key id |

**Unverified:** Cron Triggers and Analytics Engine bindings inside Sites. Confirm in WP1; if absent, the lazy strategy above is the fallback, not a blocker.

## 7. Testing strategy

1. **Contract tests:** a JSON fixture set of request/response pairs captured from the .NET API. Run against the Worker in `wrangler dev`. This is the main safety net.
2. **Port the .NET tests:** 130 test files, 310 tests. Pure rules (validators, profanity filter, slug, revenue split, room-code format, match transitions, payload limits) become Vitest unit tests with the same cases.
3. **Data tests:** migration verification queries and a seeded fixture database.
4. **Realtime tests:** two and three clients, join by code, state broadcast, reconnect inside and outside the grace window, spectator write rejection, oversized payload rejection.
5. **Auth/authorization tests:** signed-out 401, player vs developer vs moderator vs admin, another user's data not reachable, CSRF/origin checks on writes.
6. **Upload tests:** valid zip, missing `index.html`, oversized entry, executable inside, wrong hash, direct-to-R2 then finalize.
7. **Visual check:** the Hub and Admin pages you touch, on the deployed preview. A local dev server does not prove Workers behaviour.

## 8. Phases, effort and gates

Estimates assume one senior full-stack engineer; parallel work on Angular reduces the backend critical path.

| Phase | Scope | Effort | Gate |
|---|---|---|---|
| 0 | License answer, TURN provider choice, Sites capability spike (realtime limits, cron, second origin, R2 domain) | 1 week | Written license decision; spike results recorded |
| 1 | WP1 foundation + compat layer + first deploy | 3–4 weeks | Contract tests for auth, catalogue read, session start |
| 2 | WP2 catalogue + embedding | 3 weeks | Browse → play end to end on preview |
| 3 | WP3 accounts, developer portal, uploads, moderation, admin | 5–6 weeks | Submission → approval → published build |
| 4 | WP4 multiplayer, room codes, signalling, TURN | 4–5 weeks | Two-client match + reconnect + TURN path |
| 5 | WP5 secondary features | 6–8 weeks | Parity tracker complete or items explicitly deferred |
| 6 | Cutover | 1–2 weeks | Parallel run, data verified, DNS switch, rollback rehearsed |

Total: about 22–27 person-weeks for full parity; a usable MVP (phases 0–2) in about 7–8 weeks.

## 9. Cutover and rollback

1. Run the Worker stack on a preview URL with a copy of production data (anonymised).
2. Keep the .NET stack live and point a small share of read traffic at the Worker (route or feature flag in the SPA).
3. Compare catalogue output, play counts and error rates for a fixed period.
4. Switch the hub origin, then the API origin, then the admin origin. Games move last, because cached iframe URLs and saved progress depend on the game origin.
5. Rollback: DNS back to the .NET host; D1 remains the system of record only after the write cutover, so plan the write cutover as a short, explicit maintenance window.

**Do not** delete the .NET deployment, the PostgreSQL data, or the MinIO bucket until the D1/R2 copy has been verified and a full export is archived.

## 10. Risk register

| Risk | Impact | Mitigation |
|---|---|---|
| License is GPL-3.0 | Cannot keep source closed | Get written clarification in phase 0; otherwise clean-room port |
| Realtime room limits unknown | Matchmaking design invalid | Spike first; fall back to a single room with sub-channels or an external realtime provider |
| D1 write cost at scale | High bills, throttling | Batch events, snapshot sparingly, keep raw events short-lived |
| 100 MB upload edge | Failed large uploads | Direct-to-R2, configurable size cap, clear UI error |
| TURN cost and quality | Failed peer connections | Managed TURN, ICE fallback, telemetry on failure rates |
| Admin API parity | Broken admin pages | Enumerate calls, implement in order, hide unsupported modules |
| Realtime state loss | Players see stale matches | Checkpoints in D1, resume on reconnect, clear "match ended" states |
| Two origins | Broken bridge / CORS | Explicit `GAME_ORIGIN` config, CSP and `frame-ancestors`, origin-check tests |
| Scope creep from 61 entities | Never ships | Phase gates, flags, parity tracker |

## 11. Parity tracker (must stay green)

| Feature | Owner phase | State |
|---|---|---|
| Game catalogue | 2 | Planned |
| Game embedding / SDK bridge | 2 | Planned |
| Preview builds | 2 | Planned |
| User accounts / profiles | 3 | Planned |
| Developer submission + CLI | 3 | Planned |
| Admin dashboard | 3 | Planned |
| Moderation / reports | 3 | Planned |
| Multiplayer matchmaking | 4 | Planned |
| Room codes | 4 | Planned |
| WebRTC signalling | 4 | Planned |
| Leaderboards | 5 | Planned |
| Cloud saves / AUDS | 5 | Planned |
| Ads | 5 | Planned |
| Analytics / metrics | 5 | Planned |
| Chat / social | 5 | Planned |
| Playtests / teams / billing | 5 | Planned |
| Company tenancy UI | 5 | Planned |

## 12. Open questions

1. Which license applies: MIT or GPL-3.0? (blocks copying)
2. Which TURN provider, and what monthly budget?
3. Is a second origin available for game builds on the chosen plan?
4. Are Cron Triggers and non-request execution available in Sites?
5. Full admin template parity, or GameHub modules only at launch?
6. Keep public/guest play without sign-in? (Current code supports anonymous play and saves to `localStorage`.)
7. What is the maximum build size for launch: 100 MB as today, or lower?
