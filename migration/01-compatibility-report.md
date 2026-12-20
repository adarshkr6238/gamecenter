# GameHub → Freebuff Sites: Technical Compatibility Report

Status: analysis only. No code was changed and nothing was deployed.

Source: `https://github.com/afonsoft/gamehub`
Commit inspected: `7195c2ca548e43e00578cd27c774a7c0e6365563` (2026-10-30, "Merge pull request #181 … eaf-9.5-upgrade")
Local copy for inspection: `gamehub/` in this workspace (1,973 tracked files, 39 MB, .git 7.1 MB).

Target platform: Freebuff Sites. Sites runs prebuilt Cloudflare Worker code (ES modules, optional WASM) plus static assets, with D1 (SQLite), R2 (object storage), realtime rooms (broadcast + presence, ticket-authenticated) and "Sign in with Freebuff". Sites does not run containers, .NET, Node or Bun servers, daemons, or a persistent filesystem, and it does not build on the server.

---

## 1. Snapshot of the project

| Item | Value |
|---|---|
| Shape | Modular monolith (Clean Architecture + DDD) plus two Angular SPAs |
| Backend | .NET 10, ASP.NET Core, EAF 9.5.0 on AspNetBoilerplate 10.4, EF Core 10, AutoMapper, Hangfire |
| Data | PostgreSQL 16 (or SQL Server), Redis 7, MinIO / S3 |
| Public frontend | Angular 20.3, TypeScript strict, RxJS, custom CSS. ~9,400 lines of TS/HTML |
| Admin frontend | Angular 20.3, EAF Angular template, PrimeNG 17, Bootstrap. ~82,300 lines of TS/HTML |
| Backend code | ~184,900 lines of C# across 507 files |
| Persistence model | 61 `DbSet` entities, 34 EF Core migrations applied automatically at runtime |
| Tests | 130 C# test files (README: 310 passed, 2 skipped), 4 Angular specs |
| Specs and docs | `.specs/` (40+ files), `docs/` (architecture, API, features, known issues) |
| Containers | 6 services in Docker Compose: API, Hub, Admin, PostgreSQL, Redis, MinIO |

### Runtime topology as built

```
Browser (Angular Hub :4600) ──HTTP /api/services/app/*──┐
Browser (Admin :4602)       ──HTTP /api/*───────────────┤
Game iframe (games.afonsoft.dev) ─postMessage→ Hub      │
                                                        ▼
                                            ASP.NET Core API :4601
                                            ├─ ABP dynamic API + JWT
                                            ├─ SignalR: /signalr, /signalr-chat,
                                            │           /signalr-match, /signalr-network
                                            ├─ Hangfire server (3 recurring jobs)
                                            └─ EF Core ──┬─ PostgreSQL
                                                         ├─ Redis (cache, leaderboards,
                                                         │         presence, backplane)
                                                         └─ MinIO (builds, images)
```

### What the backend actually depends on

- **ABP/EAF conventions**, not just libraries: dynamic API controllers generated from `I*AppService`, unit of work, `IRepository<T>`, permission checks, multi-tenancy filters (`IMayHaveTenant`), audit logging, localization, settings, feature flags, background workers.
- **JWT bearer auth** with tenant claims and a short-lived "game token" for iframe and SignalR use (`GameTokenProvider`).
- **EF Core + Npgsql**; 34 migrations run automatically at startup (`GameHubDbContext.MigrateDatabase`).
- **Redis** for catalog cache, leaderboard sorted sets, presence store, rate limiting, SignalR backplane.
- **MinIO/S3 SDK** for zip builds and images, with presigned URLs.
- **Hangfire** for three recurring jobs: metrics aggregation, AUDS cleanup, multiplayer cleanup.
- **Serilog + OpenTelemetry**, Data Protection keys persisted to disk.
- **System.IO** for zip handling and the data-protection key folder.

---

## 2. Licensing findings

| Component | Declared license | Note |
|---|---|---|
| Repository `LICENSE` file | **MIT** | Copyright 2026 Afonso Dutra Nogueira Filho |
| `README.md` badge and License section | **GPL-3.0-or-later** | Contradicts the `LICENSE` file |
| `angular-admin/GameHub.UI/package.json` | MIT | |
| Swagger metadata in `Startup.cs` | "MIT License" | |
| AspNetBoilerplate (framework) | MIT | Per upstream project |
| Hangfire Core | LGPL-3.0 | Used as a library; no modification |
| PrimeNG / Angular / Bootstrap | MIT | |

**This contradiction must be resolved in writing before any port.** The two cases are very different:

- If MIT applies: you may reuse the code in a closed-source, commercial product, provided you keep the copyright and permission notice.
- If GPL-3.0 applies: a deployed derivative that combines GameHub code with your code must be distributed under GPL-3.0, with source available to users. That is usually unacceptable for a commercial Poki-style platform.

Action: ask the author to state the license, or treat the work as GPL-3.0 until clarified. Do not copy source into a proprietary codebase on the assumption that MIT wins. The safe alternative is a clean-room port of behaviour and data contracts (no copied source), which this plan supports.

Also confirm the license of the `Eaf.*` NuGet packages; it is not declared inside this repository. They are not needed after migration, but they matter for the current deployment.

---

## 3. What Freebuff Sites provides and does not provide

| Capability | Sites / Workers | Consequence for GameHub |
|---|---|---|
| HTTP API | Worker fetch handler, Hono-style routing | Port API to TypeScript |
| Static SPA hosting | Static assets, `env.ASSETS.fetch` | Both Angular apps can ship unchanged as build output |
| SQL | D1 (SQLite), 10 GB per database (paid), 500 MB (free), 100 bound parameters, 1,000 queries per invocation (paid) | Schema redesign; no EF Core, no Npgsql |
| Files | R2 bucket (`env.FILES`) | Replaces MinIO; builds and images |
| Realtime | Sites realtime rooms: ticket-authenticated WebSocket, broadcast + presence | Replaces all four SignalR hubs |
| Background jobs | Cron Triggers exist on Workers, but the Sites guide does not expose them | Hangfire jobs need another mechanism |
| Auth | Sign in with Freebuff (`@freebuff/auth`, `getUser`, `user.sub`) | Replaces ABP identity, login, registration, roles |
| Persistent filesystem | Not available | Data Protection keys, log files, extracted build folders must go |
| Server-side build | Not available | All output must be prebuilt before deploy |
| Containers / .NET / Node servers / daemons | Not available | The entire current runtime is out of scope |
| Raw TCP/UDP | Not available | No TURN server on Sites (see WebRTC below) |
| Request body | 100 MB on Workers Free/Pro (plan-dependent) | A 100 MB build upload is exactly at the edge of the limit |
| CPU per request | 10 ms free, 30 s default paid (max 5 min) | Zip validation and hashing must stream |
| Memory | 128 MB per isolate | Never hold a 100 MB zip in memory |
| Custom domains | Not documented in the Sites guide | Must be confirmed before launch; affects the separate game origin |

**Unverified items** (need a spike, not assumptions): realtime room capacity and message size limits, whether the realtime helper can write D1, whether Cron Triggers are available in Sites, whether a second published site (or route) can serve games on a separate origin, and whether R2 can be served directly on a custom domain.

---

## 4. Compatibility matrix for the eight priorities

Verdicts: **Reuse** = works as is. **Modify** = concept survives, implementation changes. **Incompatible** = cannot run on Sites, must be replaced.

### 4.1 Game catalogue — Modify (high reuse of logic and contracts)

- `GameCatalogAppService` (733 lines) implements home sections, search, filters and mapping. The behaviour is reusable; the code is not (ABP repositories, EF `Include`, in-memory sorting of all published games).
- `Game` aggregate is rich and worth keeping as the schema and rule source: status workflow (`Publish`, `SetPublishedBuild`), placements, categories, tags, vote counters, device/orientation flags, multiplayer flags.
- Current cache (`IGameCatalogCache`, Redis or memory) has no direct equivalent. Use HTTP caching plus D1 queries.
- Risks: the home endpoint loads every published game with 6 includes. On D1 this must become separate indexed queries, or one denormalised projection table.
- **Port cost:** moderate. **Behaviour risk:** low.

### 4.2 Game submission system — Modify (workflow reusable, upload path redesigned)

- Five-step wizard in `angular/src/app/developer/*` is plain Angular and portable.
- `GameBuildAppService` + `GameBuildPackageValidator` implement real rules: `index.html` at the root, max 100 MB (`MaxBuildPackageSizeBytes`), SHA-256, blocked extensions (`.exe`, `.dll`, `.bat`, `.cmd`, `.ps1`, `.sh`), image-size warnings, external-resource checks. These rules are the valuable part and must be preserved one-for-one.
- Upload today: multipart into API memory, then MinIO store, then zip extraction to `builds/{gameId}/{buildId}/`.
- On Sites: upload must go **direct to R2** with a presigned PUT (Worker not in the data path), then a finalize call that streams the object from R2 for validation. A 100 MB body through a Worker is at the plan limit and risks 128 MB memory.
- **Incompatible parts:** MinIO SDK, in-memory `IFormFile`, synchronous zip extraction inside the request, `MemoryStream` package handling.
- **Port cost:** high (security-sensitive). **Behaviour risk:** medium.

### 4.3 User accounts — Incompatible (replace identity, keep profile data)

- Built on ABP identity: `AbpUsers`, roles, permissions, `Player` tenant, `Default` tenant, company tenants, shadow users, `UserTenantMembership`, `TenantUserManager`, tenancy selection after login.
- Also `RegistrationAppService`, JWT issuance (`JwtTokenAuthenticationService`), refresh tokens, email confirmation (`MimeKit`), password reset.
- Sites gives **Sign in with Freebuff** only. There is no user table to manage, no password, no tenants, no shadow users.
- Plan: keep `users` (mirror of `user.sub`), `user_roles`, `developer_profiles`, `developer_teams`, `company` + `company_members` tables. Company tenancy becomes row-level scoping, not ABP tenant isolation. Keep `tenant_id` columns so existing contracts and future isolation still work.
- **Port cost:** moderate. **Behaviour risk:** medium (role mapping and first-admin seeding).

### 4.4 Admin dashboard — Modify (SPA reusable, template shell must be trimmed or bridged)

- Admin is the largest asset (82,300 lines). GameHub pages exist for games, moderation, categories, tags, uploads, users, dashboard, feature flags, audit logs, inspector, playtests, companies, reports.
- It also carries the whole EAF template: tenants, editions, subscriptions, payments, organization units, dynamic properties, languages, mass notifications, user delegations, UI customization. Those are template features, not GameHub features, and several of them depend on ABP endpoints that will not exist.
- The SPA itself is static output and can be served by Sites. The blocker is the API and auth layer (`/api/TokenAuth/Authenticate`, `/api/services/app/*`, `/api/AbpUserConfiguration`, localization, settings).
- **Strategy:** build a compatibility API on Workers that serves the ABP route shape and `{result: …}` envelope for the endpoints the admin actually calls. Hide template-only pages behind a flag; do not delete them.
- **Port cost:** high for API compatibility, low for static hosting. **Behaviour risk:** medium.

### 4.5 Game embedding — Reuse (frontend only)

- `GameFrameComponent` + `GameplayBridgeService` are pure browser code: sandboxed iframe (`allow-scripts allow-pointer-lock allow-same-origin allow-forms`), fullscreen, focus handling, origin check, Poki-style pill, rewarded-ad overlay, skip button, privacy consent.
- The game URL comes from the catalogue (`publishedBuildUrl`), and `gameOrigin` is derived from it. This only needs a stable, separate origin for game files.
- The only backend coupling is `POST /Gameplay/StartSession`, `StopSession`, `CaptureError`, `UpdateFps` and the cloud-save/AUDS calls.
- **Constraint to keep:** games must be served from a **different origin** than the hub, because the bridge requires `event.origin === gameOrigin` and the iframe uses `allow-same-origin`.
- **Port cost:** very low. **Behaviour risk:** low.

### 4.6 Multiplayer matchmaking — Modify (logic reusable, runtime replaced)

- `MatchmakingService` (core rules): 6-character room code, 4-hour expiry, `Waiting → InProgress → Ended`, max players from `Game.MaxPlayersPerMatch`, 30 s reconnect grace, max 10 spectators, 64 KB JSON payload, state updates only by active non-spectator participants.
- Transport today: SignalR hub `/signalr-match` with one group per match id, plus a Redis-backed presence store and Redis backplane for scale-out.
- On Sites: one realtime room per match. Room id must be unguessable and the ticket route must check match membership. Room code → match lookup stays in D1.
- Important change: realtime messages are **not stored**. Match state must be persisted to D1 at sensible points (create, join, leave, end) and by throttled snapshots, not on every message. A D1 write per state tick will exhaust quota and hit the 1,000-query limit.
- In-memory rate limiting (`ConcurrentDictionary` in the hub) does not survive isolation changes; replace with per-room counters or a D1 token bucket.
- Ranked queue (`RankedQueueEntry`, `PlayerRating`, seasons, match history, replay metadata) is standard SQL and ports well, but matching "find a candidate" needs a transaction; D1 is single-threaded per database, which actually helps, but `SELECT … then INSERT` needs care.
- **Port cost:** high. **Behaviour risk:** high (this is the least forgiving area).

### 4.7 Room codes — Reuse concept, modify storage

- Generation and collision check are simple and portable. Move the uniqueness check into a `UNIQUE` index on `matches(room_code)` and retry on conflict.
- Room codes must stay short, human-readable and case-insensitive; keep the current alphabet (A–Z, 0–9, 6 chars).
- Add expiry cleanup (currently Hangfire); use lazy cleanup on read/lookup plus any available scheduled job.
- **Port cost:** low. **Behaviour risk:** low.

### 4.8 WebRTC signalling — Modify (protocol kept, carrier replaced)

- `NetworkSignalRHub` implements `/signalr-network`: `JoinLobby`, `Signal(peerId, payload)`, `Broadcast(channel, payload)`, `Heartbeat`, peer registry in cache with TTL.
- This is pure message relay: join room, send to one peer, broadcast to room. That maps directly to a realtime room with membership tickets.
- The client side is one file (`gameplay-bridge.service.ts`): three `HubConnection`s. Replace with one WebSocket client; keep the same bridge actions and payloads so games do not change.
- **Hard limit:** WebRTC needs STUN and TURN. STUN is public; TURN needs a relay with UDP/TCP, which Workers cannot provide. You must use a managed TURN provider (for example Cloudflare Realtime TURN, Twilio Network Traversal Service, Metered) or self-host coturn outside Freebuff. No TURN option is available inside the Freebuff service catalog; this is an external dependency and an operating cost.
- **Port cost:** medium. **Behaviour risk:** medium (NAT traversal failures are invisible without TURN tests).

---

## 5. Full component verdicts

| Area | GameHub implementation | Verdict | Replacement on Sites |
|---|---|---|---|
| API host | ASP.NET Core, EAF middleware | **Incompatible** | Worker fetch router (TypeScript) |
| DI / UoW / repositories | ABP conventions | **Incompatible** | Plain functions + D1 queries |
| Dynamic API + Swagger | ABP + Swashbuckle | **Incompatible** | Explicit routes + OpenAPI file |
| Data access | EF Core + Npgsql, runtime migration | **Incompatible** | D1 + SQL migrations |
| Identity / auth | ABP identity, JWT, tenants, roles | **Incompatible** | Freebuff Sign-in + roles table; JWT only for game tokens |
| Background jobs | Hangfire, 3 recurring jobs | **Incompatible** | Cron (if available) or lazy cleanup |
| Cache | Redis + memory fallbacks | **Incompatible** | HTTP/Cache API + D1 |
| Leaderboards | Redis sorted sets | **Modify** | D1 `ORDER BY score` + index |
| Presence | Redis/ABP cache keyed by connection | **Incompatible** | Realtime room presence |
| Rate limiting | In-memory middleware + hub dictionary | **Modify** | D1 counters per room/user |
| Object storage | MinIO SDK, presigned URLs | **Modify** | R2 + presigned PUT, Worker route for reads |
| Zip build storage | Extracted folder in bucket | **Modify** | R2 prefix per game/version |
| Build validation | C# validator, 100 MB, SHA-256, blocklist | **Modify** (rules reused) | Streaming TS validator |
| Email (MimeKit) | Invites, password reset | **Incompatible** | External email service or Freebuff identity emails |
| Observability | Serilog JSON + OTLP | **Modify** | Worker logs + `error_logs`/`game_metric_snapshot` tables |
| Security headers / CSP | Custom middleware | **Modify** | Worker response headers |
| Data protection keys | Filesystem | **Incompatible** | Web Crypto HMAC keys from secrets |
| Webhooks | `WebHookReceiver` | **Modify** | Worker route |
| Public Hub SPA | Angular 20 | **Reuse** | Static assets, change API base and auth |
| Admin SPA | Angular 20 + EAF template | **Modify** | Static assets + compat API |
| Iframe player / SDK bridge | TypeScript | **Reuse** | Unchanged |
| Public preview tokens | Short-lived JWT | **Reuse** | HMAC via Web Crypto |

---

## 6. Blockers and hard limits

1. **No .NET runtime.** Every line of backend logic must be re-expressed in TypeScript. This is a port, not a deployment change. Estimated 185k lines of C#, of which perhaps 60–70k are business logic worth porting and the rest is framework plumbing.
2. **No Redis.** SignalR scale-out, presence, catalog cache, leaderboards and rate limits all lose their store. Each needs a D1 or room-state design.
3. **No persistent filesystem.** Data Protection keys, Serilog file sinks and the `data-protection-keys` folder fail. Secrets must come from Sites secrets.
4. **No server-side build.** Both Angular apps must be built in CI or locally and uploaded as static assets.
5. **Upload limit vs. business rule.** The build limit is 100 MB and the Workers body limit is 100 MB. Direct-to-R2 upload is mandatory.
6. **CPU and memory.** 128 MB memory forbids buffering a build; 30 s default CPU forbids naive full-zip processing.
7. **Realtime durability.** Room messages are not stored, and presence is best-effort. Current code assumes the server holds match state and can replay it. The design must persist checkpoints and survive a room restart.
8. **TURN.** WebRTC peer connections will fail for a large share of users without a TURN relay. No in-catalog provider; external dependency.
9. **Admin API surface.** The EAF admin calls many ABP endpoints (`AbpUserConfiguration`, localization, settings, audit logs, tenants). Full parity is a large task; partial parity will break template pages.
10. **D1 write economics.** Match state updates, play sessions, gameplay events and metrics are write-heavy. At pilot scale this is fine; at Poki scale the event tables need batching or a different sink.
11. **Licensing contradiction.** MIT vs GPL-3.0. This is a gate, not a detail.

---

## 7. Reuse estimate

| Layer | Reuse as code | Reuse as specification |
|---|---|---|
| Domain rules (Game, MatchState, moderation workflow, validators) | None (C#) | High |
| API contracts and DTO shapes | None | High — keep route and field names |
| Public Hub SPA | 85–90% | — |
| Admin SPA | 60–75% of GameHub pages; template pages need API parity | — |
| Iframe bridge and player | 95% | — |
| Infrastructure config (Docker, Redis, MinIO, Hangfire) | None | Low |

A realistic summary: **the frontend is largely reusable, the contracts are reusable, the backend is a rewrite in TypeScript with the C# code as the reference implementation and test oracle.**

---

## 8. Recommendation

Proceed with a **strangler-style port**, not a fork-and-deploy. Keep the .NET solution running as the reference implementation and behavioural oracle until each module has a Workers equivalent with contract tests. Preserve all eight priority features; the platform limits force new implementations, not removal of features.

Two decisions must be made before engineering starts:

1. **License**: written clarification from the author, or a clean-room port with no copied source.
2. **WebRTC relay**: choose a TURN provider and budget, or accept that peer connections will fail behind symmetric NAT.

The full sequence, data mapping, API compatibility approach and estimates are in [02-migration-plan.md](02-migration-plan.md).
