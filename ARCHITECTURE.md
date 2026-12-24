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
4. **Demo cycle rollover & retention:** Starting a new `demo` cycle (auto-loop or admin `restart`) increments `cycle`, generates a fresh UUID `cycleId`, and **leaves `lastSeq` untouched**. `predictions`, `overResults`, and `summaries` stay isolated per `cycleId` with full history preserved. `pruneOldCycles()` keeps the **current cycle plus the 2 previous ones (3 cycles total, ~800 retained balls)** of `balls` and `overResults`, and prunes legacy-cycle rows (`cycleId: 'legacy'` or missing/null) **only when `activeCycleId` is a non-empty, non-legacy cycle ID** (preventing accidental deletion on upgrading DBs whose `demo` document lacks `cycleId`).

---

## 4. WebSocket Replay & Reconnect Handoff (`/ws?matchId=<id>&since=<seq>`)

- **`since` omitted = live only:** If a client connects to `/ws?matchId=demo` with no `since` query parameter, the hub skips DB history replay completely and streams only live balls/events emitted after connection (still buffering during the `matchExists` check so no live ball is lost).
- **Explicit `since=<n>` (including `0`):** Replays all `seq > n` ascending using the handoff algorithm below:
  1. Parse `matchId` (close `4000` if missing) and `since` (non-integers/negatives normalized to `0`).
  2. **Register immediately in `mode: "buffering"`** with `buffer: []` and `lastSentSeq: since` *before* any async DB read, so zero live deliveries emitted during validation or replay can be missed.
  3. Verify the match exists in MongoDB (remove and close `4004` if unknown).
  4. **Batched cursor replay:** query `{ matchId, seq: { $gt: cursor } }` sorted ascending with `.limit(500).lean()`.
     - Send each ball with `seq > lastSentSeq` (`{ type: "ball", ...ball, seq, serverTs }`), advancing `lastSentSeq` and `cursor`.
     - **Replay backpressure (drain-wait):** When `ws.bufferedAmount >= 256 KiB`, replay **pauses and waits for socket `drain`** instead of terminating healthy `since=0` clients, bounded by a **single overall 30s replay deadline** shared across the entire replay and buffer flush (closing stalled clients with `4008` so trickling sockets cannot hold resources indefinitely). Live broadcasts keep synchronous termination above `1 MiB` so a frozen live fan cannot stall the shared event loop.
     - Yield between full batches (`setImmediate`) so live broadcasts and 20s heartbeats are never starved.
  5. **Drain buffer:** loop while `client.buffer.length > 0` (handling any live events arriving during async drain), skipping any ball whose `seq <= lastSentSeq` (eliminating overlap duplicates). Non-ball messages (`commentary`, `leaderboard`, `chat`, `summary`) pass through in order.
  6. Switch `mode` to `"live"`.
- **Slimmed ball payload (REST & WS):** `serializeBall()` omits nullable fields (`nonStriker`, `extraType`, `wicketKind`, `dismissed`) when `null`/absent and omits `commentary` when all languages are `null` (otherwise keeps only non-null languages). All required contract fields plus `runs` and `isWicket` aliases are always included when carrying values; clients treat missing fields as `null`.
- **Heartbeat:** every 20s, sockets that did not respond to the previous `ping` with `pong` are terminated and removed.
- **REST cap:** `GET /api/matches/:id/balls?since=<seq>` returns at most **5,000** balls per call ordered ascending (optional `?limit=1..5000`); clients page forward using the last returned `seq`.

**Client side (`useMatchSocket`):** keeps a single active socket per `matchId`, tracks `lastSeq`, de-dupes by `seq`, and reconnects with exponential backoff (`500ms` base, `15s` cap) + random jitter (`0–400ms`).

---

## 5. Non-Blocking AI Commentary

- `CommentaryQueue` subscribes asynchronously to `matchEvents.on('ball')` *after* persistence and broadcast.
- Bounded **concurrency = 2** and **queue cap = 50**. If the queue is full (e.g. during a fast-forward burst or Gemini outage), overflow jobs emit immediate deterministic template commentary so memory never grows unboundedly and later balls aren't delayed.
- Hard timeout: `3000ms` (`LLM_TIMEOUT_COMMENTARY_MS`).
- Prompt forbids inventing names, stats, or numbers. `validateNumericalClaims()` rejects any output containing numbers absent from the delivery/score facts and falls back to the template.
- English (`en`) generates asynchronously per ball; `hinglish`, `hi`, and `ta` generate lazily on demand via `GET /api/matches/:id/balls/:seq/commentary?lang=...` and are cached on `balls.commentary.<lang>`.

---

## 6. Ask the Match — Preventing Hallucinated Stats

1. **Prompt-injection & scope guard:** regex guard catches instruction-override/secret-extraction attempts, future predictions/opinions, and unrecorded stats (speed, wagon wheel, pitch report, umpires, career stats) and replies `"I can only answer from this match's recorded data."`
2. **Rules-first intent classifier:** maps supported questions (`current_score`, `overs_and_run_rate`, `wickets`, `top_scorer`, `most_economical`, `top_wicket_taker`, `boundaries`, `extras`, `last_balls`, `current_players`, `innings_info`) deterministically.
3. **Deterministic facts:** all numbers are computed strictly from MongoDB `balls` and `computeScorecard()` — **never** by the LLM.
4. **LLM phrasing only:** passes verified JSON `facts` plus the user question wrapped in `<<<QUESTION>>>...<<<END_QUESTION>>>` untrusted delimiters (`6000ms` timeout).
5. **Post-check validator:** `validateNumericalClaims()` verifies every integer/decimal in the LLM answer exists in `facts` (allowing over components like `12.3` → `12`, `3`). Any mismatch, timeout, or error falls back to the deterministic template built directly from `facts`.
6. **Public access & rate limiting:** Per the original competition API contract, `POST /api/matches/:id/ask` is **public** (does not require login, unlike predictions, chat, and admin simulate). To protect Gemini API usage while allowing single-IP automated graders, it enforces a per-IP sliding-window rate limit (`60 req / 60s / IP`, returning `429` + `Retry-After`), Zod length/type validation (`1–300` chars), prompt-injection guards, and strict numerical fact validation. In production behind Fly.io's proxy, `TRUST_PROXY="1"` ensures `req.ip` resolves to the rightmost proxy-appended client IP rather than a spoofed header.
   - *Process-local caveat:* All rate limiters (`signup`: `60/min/IP`, `login`: `30 failed/min per IP+email` & `200 failed/min per IP`, `chat`: `5/10s/user`, `ask`: `60/min/IP`) are stored in process memory. On a single always-on Fly machine this is exact; across multiple instances each machine would hold its own quota unless backed by shared Redis storage.

---

## 7. Moderation Pipeline & Failure Policy

Three stages run on `POST /api/matches/:id/chat`:
1. **Stage 1 — Zod validation:** string type (blocks NoSQL operator objects), non-empty, `<= 500` chars.
2. **Stage 2 — Deterministic local filter (`server/src/config/moderation.js`):** English + tasteful Hindi/Hinglish abuse terms, spam/scam phrases, link flood (`> 1` URL), repeated-character spam. Always active.
3. **Stage 3 — LLM moderation (`3000ms` timeout):** strict JSON `{ allowed, reason }`.

Blocked messages return **HTTP 422 `{ error, reason, code }`** and are **never saved or broadcast**.

**Failure policy (fail-open after Stage 2):** If Gemini is unconfigured, times out, errors, or returns malformed JSON, the server logs a warning and **allows** the message, relying on the deterministic Stage 2 local filter.
- **Trade-off:** Keeps live fan chat responsive during AI outages instead of taking chat down, at the cost of potentially missing subtle novel abuse that bypasses local rules until the provider recovers.

---

## 8. Multi-Instance Design (G1 — Documented Design)

To run 2+ Node instances behind a load balancer without changing the client protocol:
- Publish `matchEvents` (`ball`, `commentary`, `leaderboard`, `chat`, `summary`) to a **Redis Pub/Sub** channel keyed by `matchId` (`match:<id>`).
- Each instance subscribes only to channels for matches with at least one connected local socket and broadcasts locally (same single-serialize fan-out).
- **Sticky sessions are not required** because reconnect replay is strictly `seq`-based (`?matchId=<id>&since=<lastSeq>`).
- Replace the in-memory sliding-window chat rate limiter (`5 / 10s / user`) with a Redis sorted-set or Lua sliding-window counter so limits are shared across instances.
- Run the `demo` simulator on a single leader instance (elected via a MongoDB lease document or separate worker process) so two instances don't double-emit balls.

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
