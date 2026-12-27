# Krikbuzz Live — Architecture

Krikbuzz Live is a single-process **MERN** real-time cricket match centre: one Node.js/Express HTTP server hosts the REST API, the native `ws` WebSocket hub (`/ws`), the always-live `demo` match simulator, background workers (over scoring, commentary queue, innings summaries), and the built React 18 PWA (`client/dist`) in production.

---

## 1. Component & Data Flow Diagram

```mermaid
flowchart LR
  subgraph Client["React 18 + Vite PWA"]
    UI["Scoreboard / Tabs / Reconnect Lab"]
    Hook["useMatchSocket (since=lastSeq, exp backoff)"]
    SW["Service Worker (app shell + public GET /api/matches)"]
  end

  subgraph Server["Single Node.js Process (Express + ws)"]
    API["REST API (/api/*) + Helmet + Zod + JWT"]
    Sim["MatchSimulator (demo, 3s interval, cycleId)"]
    Bus["matchEvents (EventEmitter)"]
    Hub["WebSocket Hub (/ws, buffering + batched replay)"]
    Scorer["Prediction Scorer (async, insert-first)"]
    CommQ["CommentaryQueue (concurrency=2, cap=50, 3s timeout)"]
    Summ["SummaryWorker (3 highlights, idempotent)"]
    Ask["Ask the Match (rules-first + fact validator)"]
    Mod["Moderation Pipeline (Zod + local + AI fail-open)"]
  end

  subgraph External["Data & AI"]
    DB[("MongoDB Atlas M0 / Mongo 7")]
    LLM["Gemini API (swappable llm.js)"]
  end

  UI -->|REST fetch| API
  UI <-->|WS /ws?matchId&since| Hub
  UI --- Hook
  Hook <-->|wss://| Hub
  UI --- SW

  Sim -->|1. appendBallAtomic + $inc| DB
  Sim -->|2. emit 'ball' / 'inningsEnd'| Bus
  Bus --> Hub
  Bus --> Scorer
  Bus --> CommQ
  Bus --> Summ

  API --> DB
  API --> Ask
  API --> Mod
  Scorer --> DB
  Scorer -->|emit 'leaderboard'| Bus
  CommQ --> DB
  CommQ --> LLM
  CommQ -->|emit 'commentary'| Bus
  Summ --> DB
  Summ --> LLM
  Summ -->|emit 'summary'| Bus
  Ask --> DB
  Ask --> LLM
  Mod --> LLM
```

**Critical invariant:** On every delivery, the simulator persists to MongoDB **before** emitting `'ball'` on `matchEvents`. The WebSocket hub serializes each ball **once** and fans out synchronously to live sockets. Nothing slow (AI commentary, prediction scoring, summaries) ever sits in front of the broadcast.

---

## 2. MongoDB Data Model (Mongoose)

No multi-document transactions or change streams are used so the app runs cleanly on standalone MongoDB and MongoDB Atlas M0.

| Collection | Purpose | Key Fields & Unique/Query Indexes |
| --- | --- | --- |
| `users` | Auth & roles (M1) | `email` (lowercase, trim, **UNIQUE** `{ email: 1 }`), `name`, `passwordHash` (`select: false`), `role` (`fan` \| `admin`), `createdAt`. |
| `matches` | Match state & seq counter (M2) | `_id` (string, e.g. `"demo"`, `"classic-1"`), `title`, `teams`, `status`, `format` (20), `lastSeq` (global monotonic counter), `cycle` (numeric counter for retention), `cycleId` (UUID per simulator run), `currentInnings`, `target`, `resultText`. |
| `balls` | Ball-by-ball feed (M2/M3/M6) | `matchId`, `seq`, `cycle`, `cycleId`, `innings`, `over` (0-based), `ballInOver`, `legal`, `batter`, `nonStriker`, `bowler`, `runsBat`, `extras`, `extraType`, `wicket`, `wicketKind`, `dismissed`, `commentary: { en, hinglish, hi, ta }`. **UNIQUE** `{ matchId: 1, seq: 1 }`; `{ matchId: 1, innings: 1, over: 1 }`; `{ matchId: 1, cycle: 1, seq: 1 }`. |
| `predictions` | Over bucket predictions (M4) | `userId`, `matchId`, `cycleId`, `innings`, `over`, `bucket` (`0-5`\|`6-10`\|`11+`), `points`, `scored`. **UNIQUE** `{ userId: 1, matchId: 1, cycleId: 1, innings: 1, over: 1 }` (race-safe duplicate guard: `E11000` → `409`); `{ matchId: 1, cycleId: 1, innings: 1, over: 1 }`. |
| `overResults` | Idempotent scoring guard (M4) | `matchId`, `cycle`, `cycleId`, `innings`, `over`, `runs`, `bucket`, `scoredAt`. **UNIQUE** `{ matchId: 1, cycleId: 1, innings: 1, over: 1 }` (insert-first guard). |
| `chatMessages` | Fan chat (M5) | `matchId`, `userId`, `userName`, `text` (plain text), `createdAt`. Index `{ matchId: 1, createdAt: -1 }`. |
| `summaries` | Innings summaries (G2) | `matchId`, `cycleId`, `innings`, `highlights` (length 3), `text`, `facts`. **UNIQUE** `{ matchId: 1, cycleId: 1, innings: 1 }`. |

**Legacy index migration:** On boot, `ensureAllIndexes()` safely drops superseded pre-`cycleId` unique indexes (ignoring `IndexNotFound` / `NamespaceNotFound`) before creating the `cycleId`-scoped unique indexes.

---

## 3. Atomic `seq` Allocation & Crash-Gap Reconciliation

1. `appendBallAtomic()` calls `Match.findOneAndUpdate({ _id: matchId }, { $inc: { lastSeq: 1 } }, { new: true })`.
2. It inserts the ball using that `seq`, retrying up to 3 times with the **same `seq`** on transient failure. If a retry hits `E11000` because a prior attempt actually committed, it reads and returns the committed document.
3. On server startup (`index.js`), `reconcileLastSeq()` aggregates `max(seq)` per match from `balls` (`0` if empty) and resets `matches.lastSeq` if a previous crash occurred between `$inc` and insert, then runs `pruneOldCycles()` on `demo`.
4. **Demo cycle rollover & durable replay:** Starting a new `demo` cycle (auto-loop or admin `restart`) increments `cycle`, generates a fresh UUID `cycleId`, and **leaves `lastSeq` untouched**. `predictions`, `overResults`, and `summaries` stay isolated per `cycleId` with full history preserved. By default (`DEMO_PRUNE_OLD_CYCLES=false`), **every ball is preserved durably in MongoDB** so reconnect replay never silently loses history across cycles. If an operator explicitly enables `DEMO_PRUNE_OLD_CYCLES=true`, `pruneOldCycles()` retains the current cycle plus the 2 previous ones (without touching `lastSeq`), and both REST (`staleCursor: true`, `replayComplete: false`, `earliestAvailableSeq`) and WS (`{ type: "replay_gap", ... }`) explicitly signal when a requested `since` predates retained history.

---

## 4. WebSocket Replay & Reconnect Handoff (`/ws?matchId=<id>&since=<seq>`)

- **`since` omitted:** Sends the **most recent 20 balls** ascending (via `getRecentBalls()`), flushes any buffered live messages skipping `seq <= lastSentSeq`, and switches to live mode.
- **`since=0`:** Replays all retained balls (`seq > 0`) ascending in batches of `500` (~315 KB without commentary / ~383 KB with English commentary for 800 retained balls), then live.
- **`since=n`:** Replays every ball with `seq > n` ascending, then live.
- **Live `scorecard` & `leaderboard` WS events:** After broadcasting each slim `ball` frame, the hub emits a separate `{ type: "scorecard", matchId, cycle, cycleId, scorecard }` event so clients update the live hero scoreboard without polling `GET /api/matches/:id`. `type: "leaderboard"` events also carry `cycleId` so clients safely ignore stale rollover updates.
- **Handoff algorithm:**
  1. Parse `matchId` (close `4000` if missing) and `since` (non-integers/negatives normalized to `0`; REST `GET /api/matches/:id/balls` applies the same coercion).
  2. **Register immediately in `mode: "buffering"`** with `buffer: []` and `lastSentSeq: since` *before* any async DB read, so zero live deliveries emitted during validation or replay can be missed.
  3. Verify the match exists in MongoDB (remove and close `4004` if unknown).
  4. **Replay:** latest 20 balls when `since` is omitted, or batched cursor replay (`{ matchId, seq: { $gt: cursor } }`, `.limit(500)`) when `since` is explicitly provided.
     - Send each ball with `seq > lastSentSeq` (`{ type: "ball", ...ball, seq, serverTs }`), advancing `lastSentSeq` and `cursor`.
     - **Replay backpressure (drain-wait):** When `ws.bufferedAmount >= 256 KiB`, replay **pauses and waits for socket `drain`** instead of terminating healthy `since=0` clients, bounded by a **single overall 30s replay deadline** shared across the entire replay and buffer flush (closing stalled clients with `4008` so trickling sockets cannot hold resources indefinitely). Live broadcasts keep synchronous termination above `1 MiB` so a frozen live fan cannot stall the shared event loop.
     - Yield between full batches (`setImmediate`) so live broadcasts and 20s heartbeats are never starved.
  5. **Drain buffer:** loop while `client.buffer.length > 0` (handling any live events arriving during async drain), skipping any ball whose `seq <= lastSentSeq` (eliminating overlap duplicates). Non-ball messages (`scorecard`, `commentary`, `leaderboard`, `chat`, `summary`) pass through in order.
  6. Switch `mode` to `"live"`.
- **Slimmed ball payload (REST & WS):** `serializeBall()` omits nullable fields (`nonStriker`, `extraType`, `wicketKind`, `dismissed`) when `null`/absent and omits `commentary` when all languages are `null` (otherwise keeps only non-null languages). All required contract fields plus `runs` and `isWicket` aliases are always included when carrying values; clients treat missing fields as `null`.
- **Heartbeat:** every 20s, sockets that did not respond to the previous `ping` with `pong` are terminated and removed.
- **REST cap:** `GET /api/matches/:id/balls?since=<seq>` returns at most **5,000** balls per call ordered ascending (optional `?limit=1..5000`); clients page forward using the last returned `seq`.

**Client side (`useMatchSocket`):** keeps a single active socket per `matchId`, tracks `lastSeq`, de-dupes by `seq`, and reconnects with exponential backoff (`500ms` base, `15s` cap) + random jitter (`0–400ms`).

---

## 5. Non-Blocking AI Commentary, Budget & Global 429 Backoff

- `CommentaryQueue` subscribes asynchronously to `matchEvents.on('ball')` *after* persistence and broadcast.
- **Every ball gets commentary (batched in the background to respect quota):** `COMMENTARY_KEY_MOMENTS_ONLY` defaults to `false` (can be set `true` to restrict LLM calls to `4`/`6`/`wicket`). `CommentaryBudget` enforces a per-minute token bucket (`COMMENTARY_AI_PER_MINUTE`, default `12`) that reserves up to `3` tokens for wickets, sixes, and fours; routine balls exceeding the non-reserved budget emit deterministic templates so every ball has a line and `source` (`"ai"` or `"template"`). `startCommentaryWorker()` groups queued balls into batches (`COMMENTARY_BATCH_SIZE=3`, `COMMENTARY_BATCH_WAIT_MS=6500`) using `generateBatchedCommentary()`, sending **1 strict JSON LLM call per batch** (`{"<seq>":"<line>"}`) and validating **each line independently** against that delivery's own numbers and entities — invalid siblings fall back to their own templates without discarding valid lines. (Direct single-ball `provider` overrides run immediately with `batchSize=1`.)
- **Hourly telemetry:** `CommentaryQueue` logs an hourly `"Commentary hourly stats"` summary comparing `ai` vs `template` counts.
- **Global `429` circuit breaker with backoff (`server/src/ai/llm.js`):** shared across commentary, summaries, Ask Match, and chat moderation. On HTTP `429`, logs **once** per window and backs off **`60s → 5m → 15m`** (`consecutive429s`), resetting to `0` on the next successful `2xx` response. If `GROQ_API_KEY` is configured, Groq (`llama-3.1-8b-instant`) serves as an automatic secondary provider while Gemini is in cooldown using the exact same prompt and `validateNumericalClaims()` post-check.
- Bounded **concurrency = 2** and **queue cap = 50**. If the queue is full (e.g. during a fast-forward burst or provider outage), overflow jobs emit immediate deterministic template commentary so memory never grows unboundedly and later balls aren't delayed.
- Hard timeout: `3000ms` (`LLM_TIMEOUT_COMMENTARY_MS`).
- Prompt forbids inventing names, stats, or numbers. `validateNumericalClaims()` rejects any output containing numbers absent from the delivery/score facts and falls back to the template.
- English (`en`) generates asynchronously per ball; `hinglish`, `hi`, and `ta` generate lazily on demand via `GET /api/matches/:id/balls/:seq/commentary?lang=...` and are cached on `balls.commentary.<lang>`.

---

## 6. Ask the Match — Preventing Hallucinated Stats

1. **Prompt-injection, out-of-domain & roster guard:** regex guards catch instruction-override/secret-extraction attempts, other sports/general-knowledge topics (`FIFA`, `NBA`, `IPL`, `tennis`, etc.), future predictions/opinions, and unrecorded stats (speed, wagon wheel, pitch report, umpires, career stats). A roster check also refuses questions referencing named people outside the match's teams/rosters (`"I can only answer from this match's recorded data."`).
2. **Rules-first intent classifier:** maps supported questions (`current_score`, `over_by_over`, `overs_and_run_rate` — explicitly noting RRR does not apply until innings 2 — `wickets`, `top_scorer`, `most_economical`, `top_wicket_taker`, `boundaries`, `extras`, `last_balls`, `current_players`, `innings_info`) deterministically. Tightened `current_score` matching avoids swallowing unrelated questions containing bare `"runs"` or `"who won"`.
3. **Deterministic facts:** all numbers are computed strictly from MongoDB `balls` and `computeScorecard()` — **never** by the LLM.
4. **LLM phrasing only:** passes verified JSON `facts` plus the user question wrapped in `<<<QUESTION>>>...<<<END_QUESTION>>>` untrusted delimiters (`6000ms` timeout).
5. **Post-check validator:** `validateNumericalClaims()` verifies every integer/decimal in the LLM answer exists in `facts` (allowing over components like `12.3` → `12`, `3`). Any mismatch, timeout, or error falls back to the deterministic template built directly from `facts`.
6. **Public access & rate limiting:** Per the original competition API contract, `POST /api/matches/:id/ask` is **public** (does not require login, unlike predictions, chat, and admin simulate). To protect Gemini API usage while allowing single-IP automated graders, it enforces a per-IP sliding-window rate limit (`60 req / 60s / IP`, returning `429` + `Retry-After`), Zod length/type validation (`1–300` chars), prompt-injection guards, and strict numerical fact validation. In production behind Fly.io's proxy, `TRUST_PROXY="1"` ensures `req.ip` resolves to the rightmost proxy-appended client IP rather than a spoofed header.
   - *Backing store:* All rate limiters (`signup`: `60/min/IP`, `login`: `30 failed/min per IP+email` & `200 failed/min per IP`, `chat`: `5/10s/user`, `ask`: `60/min/IP`) use in-memory sliding windows in single-instance mode and shared Redis sorted-set Lua windows when `REDIS_URL` is configured (failing closed with `503 REDIS_UNAVAILABLE` when `MULTI_INSTANCE=true` in production).

---

## 7. Moderation Pipeline & Failure Policy

Three stages run on `POST /api/matches/:id/chat`:
1. **Stage 1 — Zod validation:** string type (blocks NoSQL operator objects), non-empty, `<= 500` chars.
2. **Stage 2 — Deterministic local filter (`server/src/config/moderation.js`):** English + tasteful Hindi/Hinglish abuse terms, spam/scam phrases, link flood (`> 1` URL), repeated-character spam. Always active.
3. **Stage 3 — LLM moderation (`3000ms` timeout):** strict JSON `{ allowed, reason }`.

Blocked messages return **HTTP 422 `{ error, reason, code }`** and are **never saved or broadcast**.

**Configurable failure policy (`MODERATION_AI_FAIL_MODE`):**
- **`closed` (default in `NODE_ENV=production`):** If AI moderation is unavailable, fails, times out, or returns malformed JSON, the message is rejected with HTTP `422` (`ai_fail_closed`).
- **`local_fallback` (default in dev/test, explicit opt-in in prod):** If AI moderation is unavailable, allows messages that pass the deterministic Stage 2 local filter. *Cannot detect novel, obfuscated, or context-dependent abuse outside the local regex list.*

---

## 8. Multi-Instance Redis Scaling (G1 — Implemented)

Implemented via `server/src/redis/client.js`, `server/src/middleware/rateLimit.js`, and `server/src/simulator/leader.js`:
- **Optional in local dev, mandatory in multi-instance production:** Setting `MULTI_INSTANCE=true` with `NODE_ENV=production` fails fast at startup unless `REDIS_URL` is configured.
- **Redis Pub/Sub bridge (`krikbuzz:match-events`, non-durable):** Publishes and subscribes all 6 event types (`ball`, `scorecard`, `commentary`, `chat`, `leaderboard`, `summary`), tagging messages with `originInstanceId` so instances never echo-loop their own events. Because Redis Pub/Sub is fire-and-forget (non-durable), any missed deliveries during a subscriber disconnect are recovered deterministically from persisted MongoDB `balls` via `since=<lastSeq>` replay.
- **No sticky sessions required:** Reconnecting clients pass `since=<lastSeq>` and recover deterministically from MongoDB regardless of which node handles the socket.
- **Single-document `OverLock` prediction serialization (`server/src/models/OverLock.js`, `server/src/services/predictions.js`):** Each `(matchId, cycleId, innings, over)` transitions monotonically `open → locked → completed`. Predictions acquire a unique lease token in `activeTokens` (incrementing `inFlightPredictions`) and verify the token is still present immediately before `Prediction.create()`. `lockOverForBall()` never bypasses a live non-stale reservation on timeout (throws retryable `409 OVER_LOCK_CONTENTION`); stale crashed reservations past `DEFAULT_STALE_LOCK_MS` (`10s`) are recovered atomically by clearing `activeTokens` and setting `status: 'locked'`, blocking late evicted writers with `409 OVER_LOCKED`.
- **Shared Redis rate limiters & outage policy:** `createRateLimiter()` and `createFailureLimiter()` use Redis sorted-set Lua sliding windows across instances. When `MULTI_INSTANCE=true` in production and Redis is unavailable, protected rate-limited routes **fail closed with HTTP `503 REDIS_UNAVAILABLE`** (`Retry-After: 5`) rather than falling back to inconsistent per-process counters.
- **Single simulator leader:** `SimulatorLeaderElector` coordinates `demo` simulation via a Redis `SET key id NX PX leaseMs` lock renewed every `leaseMs / 3` with Lua compare-and-renew/release, and defensively steps down locally if renewal lags past `0.65 * leaseMs` (well before Redis TTL expiry) to avoid split-brain dual leaders.
- **CI Integration:** `.github/workflows/ci.yml` provisions a real `redis:7-alpine` service container and runs `server/tests/redis.integration.test.js` across two separate server processes.

---

## 8b. Web Push Wicket Notifications (Bonus — Hardened)
- `PushSubscription` Mongoose model (unique `endpoint`, owner-scoped `userId`, `matchId`).
- `/api/push/subscribe` and `/api/push/unsubscribe` require Bearer auth (`requireAuth`), verify ownership before update/delete (`403` cross-user), validate match existence (`404`), rate-limit `10/min/user` (`429`), and never return raw endpoints or keys.
- `isAllowedPushEndpoint()` enforces an HTTPS-only SSRF allowlist (Mozilla, FCM, Apple, Windows push services + optional `PUSH_ALLOWED_HOSTS`), rejecting HTTP, IP literals, localhost, private hosts, userinfo, and non-443 ports both on save **and** immediately before outbound sending.
- `startWicketPushWorker()` dispatches asynchronously only on wickets and deletes stale `404`/`410` subscriptions automatically.
- Service worker (`client/public/sw.js`) handles `push` and `notificationclick`; `PushToggle.jsx` sends Bearer auth and exposes accessible status messages.

---

## 9. What Breaks First at 100,000 Fans & How to Fix It

| Bottleneck at 100k Concurrent Fans | Why It Breaks First | Fix |
| --- | --- | --- |
| **Single-node sockets & memory** | One 512MB Fly machine hits file-descriptor, heap, and event-loop limits well before 100k live TCP/TLS WebSocket connections. | Horizontally scale stateless WS gateway pods behind an L4/L7 LB using **Redis Pub/Sub or NATS** for cross-node fan-out. |
| **Single-threaded fan-out loop** | Sending to 100k sockets synchronously in one JS loop blocks the event loop for tens/hundreds of ms, delaying heartbeats and API requests. | Shard matches/subscribers across multiple WS gateway processes (~5–10k sockets each), use binary/compressed frames (`perMessageDeflate` off for small JSON or batched deltas), and emit via async chunked fan-out. |
| **Reconnect storms hitting MongoDB** | After a deploy or mobile cell tower blip, 50k clients reconnecting simultaneously with `since=<lastSeq>` hammer MongoDB Atlas M0 with 50k range queries. | Keep a **per-match in-memory ring buffer** (e.g., last 500 balls, ~250 KB/match) in each gateway (or Redis Stream) so >99% of reconnect replays never touch MongoDB; fall back to DB read replicas only for very stale `since` cursors. |
| **Static asset & REST API traffic** | Serving JS/CSS and polling `/api/matches` from the same origin competes with WS frames. | Put `client/dist` and public cached `GET /api/matches` snapshots (1–2s `s-maxage` / stale-while-revalidate) behind a **CDN**. |
| **LLM rate limits & cost** | Calling Gemini per delivery/chat message under viral spikes triggers `429` throttling. | Decouple via bounded queues (already done for commentary), cache commentary per `(matchId, seq, lang)` (already done), coalesce bursts, and reserve LLM moderation for borderline messages. |
| **In-memory rate limiter** | Only guards a single Node process and resets on restart. | Move per-user/IP rate limits to Redis. |
| **Per-match DB contention** | One hot match (`demo`) doing `$inc` + queries on every ball against a shared Atlas M0 cluster. | Shard/partition collections by `matchId`, route read-only Ask/replay queries to **read replicas**, and separate simulator writer from API/WS readers. |

---

## 10. In Plain Words (Interview Cheat Sheet)

- **How gap-free replay works:** Think of it like saving your page in a book with a numbered sticker (`seq`). Every ball is saved in MongoDB *before* it goes out live. When your phone reconnects and says "last sticker I saw was 42," the server first puts new live balls into a waiting basket, reads balls 43+ from MongoDB in chunks of 500, sends them in order, then empties the basket while skipping any number it already sent. So you never miss a ball and never see the same ball twice.
- **How invented stats are prevented:** The AI never does math or looks up cricket facts. For "Ask the Match," our JavaScript code reads MongoDB and calculates the exact answer first (runs, wickets, economy). We hand those exact numbers to the AI only to write a friendly sentence. Then a checker scans every number *and* every person/place name in the AI's reply — if the AI sneaks in even one number or name that wasn't in our facts, we throw away its sentence and reply with our safe template instead.
- **How commentary respects free-tier limits without slowing the feed:** Every live ball goes to fans immediately over WebSockets. Commentary runs separately in the background, waits briefly to bundle 3 balls into **one** Gemini request, checks each line on its own, and pauses Gemini (`1m → 5m → 15m` backoff) if it hits HTTP 429 — falling back to instant templates so fans never wait.
- **What breaks first at 100,000 fans:** First, one small server runs out of open connections and memory (fix: run many WebSocket servers behind a load balancer connected with Redis Pub/Sub). Second, sending JSON to 100k sockets inside one loop blocks Node's event loop (fix: split fans across workers). Third, if everyone reconnects after a blip, 100k database queries hit MongoDB at once (fix: serve recent missed balls from a small in-memory ring buffer or Redis Stream instead of hitting the database).
