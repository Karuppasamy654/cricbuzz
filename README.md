# Krikbuzz Live

> Real-time cricket match centre with gap-free WebSocket replay, race-safe over predictions, moderated fan chat, and fact-grounded AI match Q&A.

- **Live Production URL (Render Free):** https://krikbuzz-live-h10t.onrender.com
- **GitHub Repository:** https://github.com/Karuppasamy654/cricbuzz
- **Secondary Deployment (Fly.io trial, 5m limit):** https://krikbuzz-live-karuppasamy.fly.dev
- **Documentation:** [Technical Architecture](docs/ARCHITECTURE.md) · [Architecture (Root)](ARCHITECTURE.md) · [Load Tests](docs/LOADTEST.md) · [Security Review](docs/SECURITY.md) · [Presentation](docs/PRESENTATION.md) · [Demo Script](docs/DEMO_SCRIPT.md) · [Judge Q&A](docs/JUDGE_QA.md) · [Submission Copy](docs/SUBMISSION.md) · [Evidence Checklist](docs/SUBMISSION_EVIDENCE.md)

---

## 1. Problem Statement
Cricket fans following live matches on mobile networks face unreliable connections, stale polled scoreboards, noisy unmoderated chat, and generic AI chatbots that hallucinate scores or player statistics. Meanwhile, building interactive games like over-by-over predictions requires strict locking and idempotency so concurrent requests never double-submit or double-score.

## 2. Proposed Solution
**Krikbuzz Live** is a single-process **MERN** web application (MongoDB/Mongoose, Express.js, React 18 + Vite, Node.js + native `ws`) designed for dependable real-time match engagement on unstable mobile networks. Every delivery is persisted with an atomically allocated monotonic sequence number (`seq`) **before** broadcasting over WebSockets, allowing reconnecting clients to recover every missed ball with zero gaps and zero duplicates. AI features never block the live feed and validate every numeric claim against MongoDB-computed facts.

## 3. Project Objectives
1. Deliver live ball-by-ball updates over WebSockets without polling or blocking on slow tasks.
2. Guarantee gap-free, duplicate-free reconnection recovery using monotonic sequence numbers.
3. Enforce server-side RBAC, race-safe prediction locking/uniqueness, and idempotent over scoring.
4. Provide moderated fan chat with deterministic safety checks even when AI providers fail.
5. Offer fact-grounded Match Q&A and commentary that never invent scores or stats.
6. Run reliably as a single deployable container with honest ₹0 free-tier documentation.

---

## 4. Key Features (Honest Status)

| Feature | Status | Implementation Notes |
| --- | --- | --- |
| **M1** Auth & RBAC (`fan` / `admin`) | **Done** | `bcryptjs` hashing, HS256 JWT with DB re-lookup, hardcoded `'fan'` on signup, idempotent env-seeded admin, failure-only login limiter (`30/min` IP+email, `200/min` IP), signup limiter (`60/min/IP`). |
| **M2** Ball Model, Scorecard & Simulator | **Done** | Pure `computeScorecard(balls)`, atomic `$inc` `seq` + startup `reconcileLastSeq()`, always-live T20 `demo` simulator (3s interval, UUID `cycleId` per run), seeded completed `classic-1` match, admin `POST /simulate`. |
| **M3** Realtime WebSocket Hub (`/ws`) | **Done** | `since` omitted = most recent **20** balls ascending then live; `since=0` = full retained replay; `since=n` = `seq > n` ascending; buffering-first handoff + `500`/batch cursor replay + loop-drained buffer flush + `seq` de-dupe; drain-wait replay backpressure (`256 KiB` mark, single `30s` deadline); `20s` heartbeat; separate `scorecard` WS event; `cycleId` on `leaderboard` WS push; 3-cycle `demo` retention. |
| **M4** Over Predictions & Leaderboard | **Done** | Buckets `0-5` / `6-10` / `11+`, locked once over starts (`409`), race-safe `cycleId`-scoped unique index (`E11000` → `409`), idempotent insert-first `overResults` scoring (10 exact / 3 adjacent / 0 miss), live `leaderboard` WS push. |
| **M5** Moderated Fan Chat | **Done** | Sliding-window `5 msg / 10s / user` (`429` + `Retry-After`), 3-stage moderation (Zod + local English/Hinglish/spam filter + AI fail-open `3s` timeout), `422` never stored or broadcast, JSX-only rendering (XSS-safe). |
| **M6** AI Commentary & Ask the Match | **Done (with template fallback)** | `CommentaryQueue` (`concurrency=2`, `cap=50`, `3s` timeout) + token-bucket budget (`COMMENTARY_KEY_MOMENTS_ONLY=false`, `COMMENTARY_AI_PER_MINUTE=12`, reserves tokens for `4`/`6`/`wicket`) + hourly AI-vs-template stats + global `1m→5m→15m` HTTP `429` backoff + optional `GROQ_API_KEY` secondary provider. Public `POST /ask` (`60/min/IP`): rules-first classifier (incl. `over_by_over`, inn-1 RRR note), foreign-sport/player roster guard, prompt-injection guard, `validateNumericalClaims()`. |
| **G2** Innings Summaries | **Done** | 3 deterministic highlights per innings, LLM phrasing with numerical validator + template fallback, idempotent `(matchId, cycleId, innings)` unique index, `summary` WS push. |
| **M7** React 18 Mobile-First PWA | **Done** | Responsive from `360px`, dark/light themes, keyboard-accessible tabs, throttled `aria-live` announcements, `useMatchSocket` (exp backoff + jitter), service worker caching app shell + public `GET /api/matches` only. |
| **Unique Features** | **Done** | Code-computed Win Probability / Pressure Meter, real 10s **Reconnect Lab**, Voice Ask (Web Speech API, feature-detected), Commentary Language Toggle (`en`/`hinglish`/`hi`/`ta`). |
| **G1** Multi-instance Redis Pub/Sub | **Done** | Optional in local dev; mandatory when `MULTI_INSTANCE=true` in production. Bridges all 6 events (`ball`, `scorecard`, `commentary`, `chat`, `leaderboard`, `summary`), backs rate limiters (`ZSET` sliding window), and runs `SimulatorLeaderElector` (`SET NX PX` lease). No sticky sessions required. |
| **Wicket Web Push (VAPID)** | **Done** | `PushSubscription` model, `/api/push/*` routes, async wicket worker with `404`/`410` auto-cleanup, SW `push`/`notificationclick` handlers, and feature-detected `PushToggle` UI. Requires `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`. |
| **Browser E2E / Lighthouse Audit** | **Not done** | Automated tests use Vitest + Supertest + Testing Library + jsdom. |

---

## 5. Technical Architecture

```mermaid
flowchart LR
  subgraph Client["React 18 + Vite PWA"]
    UI["Scoreboard / Feed / Predict / Leaderboard / Chat / Ask"]
    Hook["useMatchSocket (since=lastSeq, backoff+jitter)"]
    SW["Service Worker (app shell + public /api/matches)"]
  end

  subgraph Server["Single Node.js Process (Express + ws)"]
    API["REST API (/api/*) + Helmet + Zod + JWT"]
    Sim["MatchSimulator (demo, 3s interval, cycleId)"]
    Bus["matchEvents (EventEmitter)"]
    Hub["WebSocket Hub (/ws, buffering + batched replay)"]
    Scorer["Prediction Scorer (insert-first)"]
    CommQ["CommentaryQueue (concurrency=2, cap=50)"]
    Summ["SummaryWorker (3 highlights, idempotent)"]
    Ask["Ask the Match (rules-first + fact validator)"]
    Mod["Moderation (Zod + local + AI fail-open)"]
  end

  subgraph External["External Services"]
    DB[("MongoDB Atlas M0")]
    LLM["Gemini API (gemini-3.8-flash)"]
  end

  UI -->|REST fetch| API
  UI --- Hook
  Hook <-->|wss:// /ws?matchId&since| Hub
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

For full sequence diagrams and internal flows, see **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

### Why WebSockets Instead of Polling?
Polling introduces redundant HTTP overhead, higher battery/bandwidth use on mobile, and unpredictable latency between balls. A single persistent WebSocket per viewer delivers each serialized ball frame immediately after DB persistence alongside `commentary`, `chat`, `leaderboard`, and `summary` events on one multiplexed connection.

### How Live Updates & Sequence-Number Replay Work
- Every ball gets a globally increasing integer `seq` allocated atomically via `Match.findOneAndUpdate({ _id }, { $inc: { lastSeq: 1 } }, { new: true })`.
- Connecting **without** `since` (`/ws?matchId=demo`) is **live-only** — zero historical replay.
- Connecting **with** `since=<n>` (`/ws?matchId=demo&since=460`, including `0`) registers the socket in `mode: "buffering"` *before* querying MongoDB, streams missed balls (`seq > n`) in cursor batches of `500` with drain-wait backpressure, drains buffered live events while skipping `seq <= lastSentSeq`, and switches to `mode: "live"`.

```mermaid
sequenceDiagram
  participant C as Client (useMatchSocket)
  participant H as WS Hub (/ws)
  participant DB as MongoDB

  C->>H: Connect /ws?matchId=demo&since=460
  H->>H: Register socket in mode="buffering" (lastSentSeq=460)
  Note over H: Any live ball (e.g. 462) emitted now goes to client.buffer
  H->>DB: Query balls seq > 460 (batch size 500, asc)
  DB-->>H: [461, 462]
  H-->>C: Send ball 461, 462 (lastSentSeq=462)
  H->>H: Flush buffer (skip ball 462 <= 462, send 463+)
  H->>H: Switch mode="live"
```

### How Predictions Are Locked & Scored
- A prediction targets `(matchId, cycleId, innings, over)` with bucket `"0-5"`, `"6-10"`, or `"11+"`.
- Once the first ball of that over exists in MongoDB, new predictions are rejected with **HTTP `409`** (`OVER_LOCKED`).
- A **unique compound index** `{ userId, matchId, cycleId, innings, over }` makes duplicate submissions race-safe (`E11000` → HTTP `409`).
- When the 6th legal ball lands, `scoreCompletedOver()` performs an **insert-first** `OverResult.create()` (unique per `{ matchId, cycleId, innings, over }`) and updates only `{ scored: false }` predictions: **10** pts exact, **3** pts adjacent, **0** pts otherwise.

### How Ask the Match & AI Fallback Work
1. **Ask the Match (`POST /api/matches/:id/ask`):** Rejects prompt injections, future predictions, and unrecorded stats deterministically (`"I can only answer from this match's recorded data."`). Maps valid questions via rules-first intent classification, computes facts strictly from MongoDB + `computeScorecard()`, sends only those JSON facts to Gemini with untrusted-data delimiters, and validates every number in the reply via `validateNumericalClaims()`. Any ungrounded number, timeout (`6s`), or HTTP error falls back to a safe templated answer built directly from the verified facts.
2. **AI Commentary:** Runs asynchronously via a bounded queue (`concurrency=2`, `cap=50`, `3s` timeout) *after* ball broadcast. Never blocks or delays the live feed. If Gemini is unconfigured, times out, returns HTTP `429`, or invents numbers, deterministic templates fill `commentary.en` (and on-demand `hinglish`/`hi`/`ta`) reliably.

---

## 6. Technology Stack
- **Backend:** Node.js 20, Express.js (ES Modules, plain JavaScript), `ws` (native WebSocket), Zod, Helmet, CORS, `bcryptjs`, `jsonwebtoken` (HS256).
- **Database:** MongoDB 7 / MongoDB Atlas M0 via Mongoose (no transactions or change streams required).
- **Frontend:** React 18, React Router v6, Vite 6, plain CSS (dark/light mode, mobile-first), Service Worker PWA.
- **AI Provider:** Google Gemini Developer API (`gemini-3.8-flash` via native `fetch`) behind `server/src/ai/llm.js` with strict timeouts and deterministic fallbacks.
- **Testing:** Vitest, Supertest, `mongodb-memory-server`, React Testing Library, jsdom, custom `scripts/smoke.mjs` & `scripts/loadtest.js`.
- **Deployment & CI:** Multi-stage Docker (`node:20-alpine`), Render Free Blueprint (`render.yaml`), Fly.io config (`fly.toml`), GitHub Actions (`.github/workflows/ci.yml`).

---

## 7. System Workflow & Code Layout

```text
/
├── server/src/
│   ├── index.js              # Boot sequence: DB -> indexes -> seed -> reconcile -> prune -> workers -> sim -> WS
│   ├── app.js                # Express app, Helmet, CORS, TRUST_PROXY, routes, SPA fallback
│   ├── config.js             # Zod-validated env config
│   ├── models/               # 7 Mongoose models (User, Match, Ball, Prediction, OverResult, ChatMessage, Summary)
│   ├── routes/               # health, auth, matches, predictions, chat, ai
│   ├── services/             # scorecard, matches (atomic seq, retention), auth, predictions, chat, moderation, commentary, ask, summaries
│   ├── simulator/            # Always-live T20 demo simulator with UUID cycleId rollover
│   ├── ws/hub.js             # Buffering-first WS hub, 500/batch replay, drain-wait backpressure, 20s heartbeat
│   └── ai/                   # Swappable llm.js (redacted error parsing) & facts.js (number validator)
├── client/src/
│   ├── pages/MatchCentrePage.jsx  # Cursor-paged initial load + cycleId rollover state guard
│   ├── hooks/useMatchSocket.js    # Reconnect backoff+jitter, seq de-dupe, Reconnect Lab
│   ├── components/                # Scoreboard, Feed, Predict, Leaderboard, Chat, Ask, PressureMeter, ReconnectLab, Summaries
│   └── utils/                     # ballFormat.js, winProb.js
├── scripts/
│   ├── smoke.mjs             # 13-check end-to-end API + WS smoke test
│   └── loadtest.js           # 50-client calibrated WS load test (--since latest | 0)
├── docs/                     # ARCHITECTURE, LOADTEST, SECURITY, WALKTHROUGH, PRESENTATION, DEMO_SCRIPT, JUDGE_QA, SUBMISSION, SUBMISSION_EVIDENCE
├── Dockerfile                # Multi-stage single-process production image
├── render.yaml               # Render Free Blueprint (manual deploy, Singapore, Docker)
├── fly.toml                  # Fly.io config (trial 5m uptime limit)
└── .github/workflows/ci.yml  # Syntax check + server/client tests + Vite build
```

**Startup order (`server/src/index.js`):**
1. Connect to MongoDB → 2. Ensure indexes (dropping legacy pre-`cycleId` unique indexes safely) → 3. Seed admin user → 4. Seed `demo` & `classic-1` → 5. Run `reconcileLastSeq()` → 6. Guarded `pruneOldCycles()` on `demo` only → 7. Start prediction scorer, commentary queue, summary worker, and simulator → 8. Attach WS hub & listen on `0.0.0.0:$PORT`.

---

## 8. Database Design

| Collection | Key Fields & Constraints |
| --- | --- |
| `users` | `email` (unique, lowercase), `name`, `passwordHash` (`select: false`), `role` (`fan` \| `admin`). |
| `matches` | `_id` (string: `"demo"`, `"classic-1"`), `teams`, `status`, `format`, `lastSeq` (global monotonic), `cycle`, `cycleId` (UUID), `currentInnings`, `target`, `resultText`. |
| `balls` | `matchId`, `seq`, `cycle`, `cycleId`, `innings`, `over`, `ballInOver`, `legal`, `batter`, `bowler`, `runsBat`, `extras`, `extraType`, `wicket`, `wicketKind`, `dismissed`, `commentary.{en,hinglish,hi,ta}`. **Unique:** `{ matchId, seq }`. |
| `predictions` | `userId`, `matchId`, `cycleId`, `innings`, `over`, `bucket`, `points`, `scored`. **Unique:** `{ userId, matchId, cycleId, innings, over }`. |
| `overResults` | `matchId`, `cycle`, `cycleId`, `innings`, `over`, `runs`, `bucket`. **Unique:** `{ matchId, cycleId, innings, over }`. |
| `chatMessages` | `matchId`, `userId`, `userName`, `text` (plain text), `createdAt`. Index `{ matchId, createdAt: -1 }`. |
| `summaries` | `matchId`, `cycleId`, `innings`, `highlights` (3), `text`, `facts`. **Unique:** `{ matchId, cycleId, innings }`. |

**Retention policy:** `pruneOldCycles()` keeps the current `demo` cycle plus 2 previous cycles (3 total, ~800 balls) and prunes legacy rows only when `activeCycleId` is a non-empty, non-legacy UUID. `matches.lastSeq` is **never** reduced.

---

## 9. API & WebSocket Overview

| Method & Path | Auth | Status Codes | Summary |
| --- | --- | --- | --- |
| `GET /api/health` | Public | `200`, `503` | `{ status: "ok" }` (pings MongoDB) |
| `GET /api/time` | Public | `200` | `{ serverTs }` (RTT clock calibration) |
| `POST /api/auth/signup` | Public | `201`, `400`, `409`, `429` | Always assigns `role: "fan"` (`60/min/IP`) |
| `POST /api/auth/login` | Public | `200`, `400`, `401`, `429` | Counts failed attempts only (`30/min` IP+email, `200/min` IP) |
| `GET /api/auth/me` | Bearer | `200`, `401` | `{ user }` |
| `GET /api/matches` | Public | `200` | `{ matches: [...] }` (`demo` first + `classic-1`) |
| `GET /api/matches/:id` | Public | `200`, `404` | `{ match: { ..., scorecard } }` |
| `GET /api/matches/:id/balls?since=0&limit=5000` | Public | `200`, `400`, `404` | `{ balls: [...] }` strictly `seq > since` asc (non-int/negative `since` coerced to `0`, cap `5000`) |
| `GET /api/matches/:id/balls/:seq/commentary?lang=en` | Public | `200`, `400`, `404` | Lazy cached `en` \| `hinglish` \| `hi` \| `ta` commentary |
| `POST /api/matches/:id/simulate` | Admin | `200`, `400`, `401`, `403`, `404` | `{ action: "step"\|"fast_forward"\|"restart", count?: 1..60 }` |
| `POST /api/matches/:id/predictions` | Bearer | `201`, `400`, `401`, `404`, `409` | `{ innings, over, bucket }`; rejects past/future innings (`400`), started overs (`409`), duplicates (`409`) |
| `GET /api/matches/:id/predictions/me` | Bearer | `200`, `401`, `404` | Active-cycle predictions for current user |
| `GET /api/matches/:id/leaderboard` | Public | `200`, `404` | Ranked users (`rank, userId, name, points, correct, partial, total`) |
| `GET /api/matches/:id/chat?limit=50` | Public | `200`, `400`, `404` | Oldest → newest chat history (max `100`) |
| `POST /api/matches/:id/chat` | Bearer | `201`, `400`, `401`, `404`, `422`, `429` | `422` moderation block; `429` (`5/10s/user` + `Retry-After`) |
| `POST /api/matches/:id/ask` | Public | `200`, `400`, `404`, `429` | `{ question }` → `{ answer, facts, intent, source }` (`60/min/IP`) |
| `GET /api/matches/:id/summaries` | Public | `200`, `404` | `{ summaries: [...] }` (3 highlights/innings, active `cycleId`) |
| `GET /api/push/vapid-public-key` | Public | `200` | `{ enabled, publicKey }` for opt-in wicket alerts |
| `POST /api/push/subscribe` | Bearer | `201`, `400`, `401`, `403`, `404`, `429` | Owner-scoped, SSRF-allowlisted Web Push subscription (`10/min/user`, never returns endpoint/keys) |
| `POST /api/push/unsubscribe` | Bearer | `200`, `400`, `401`, `403`, `429` | Owner-verified removal of Web Push subscription |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Close `4000`/`4004`/`4008` | `since` omitted = latest **20** balls then live; `since=0` = full retained replay; `since=n` = `seq > n` asc |

---

## 10. Security Features
- `bcryptjs` password hashing (`select: false` on `passwordHash`); HS256 JWT verified against live DB user record.
- Role enforcement strictly server-side (`signup` ignores client `role`).
- Zod validation on all inputs (rejects MongoDB operator objects like `{"$ne": null}`).
- `helmet` CSP headers, `express.json({ limit: '1mb' })`, explicit `CORS_ORIGIN` allowlist with `credentials: false`.
- Explicit `TRUST_PROXY` hop count (`0` local, `1` behind Render/Fly proxy) to prevent `X-Forwarded-For` spoofing on IP rate limits.
- Chat XSS protection (JSX text rendering only; no `dangerouslySetInnerHTML`).
- Gemini error parser redacts API keys and `?key=` query strings.
- See [docs/SECURITY.md](docs/SECURITY.md) for the full dependency advisory reachability assessment.

---

## 11. Deployment Architecture: Render Free vs. Fly.io

| Aspect | Render Free *(Primary Submission Host)* | Fly.io *(Secondary / Load-Test Host)* |
| --- | --- | --- |
| **URL** | https://krikbuzz-live-h10t.onrender.com | https://krikbuzz-live-karuppasamy.fly.dev |
| **Cost** | **₹0 / No credit card required** | Trial requires billing after 5m uptime |
| **Compute** | `0.1 CPU`, `512 MB RAM`, Singapore | `shared-cpu-1x`, `512 MB RAM`, `sin` |
| **Idle / Uptime** | Sleeps after **15 min** inactivity (~1 min cold start) | Stops every **5 min** continuous uptime on trial |
| **Database** | Isolated Atlas DB name (confirmed separate from Fly) | Separate Atlas DB name |
| **Config** | [render.yaml](render.yaml) (`autoDeploy: false`, Docker) | [fly.toml](fly.toml) (Docker) |
| **Deployment Note** | Live Render deployment confirmed at `https://krikbuzz-live-h10t.onrender.com` (deploy latest `main` manually via dashboard) | Secondary trial host (redeploy manually if used) |

Both deployments use the same multi-stage [Dockerfile](Dockerfile) serving `client/dist`, `/api/*`, `/ws`, and the `demo` simulator from a single Node.js process.

---

## 12. Local Setup Instructions

```powershell
# 1. Copy env template and fill in your local values (never commit .env!)
Copy-Item .env.example .env

# 2. Start local MongoDB (optional if using Atlas)
docker compose up -d mongo

# 3. Install dependencies
npm --prefix server install
npm --prefix client install

# 4. Run tests (uses mongodb-memory-server — no external DB needed)
npm --prefix server run test
npm --prefix client run test

# 5. Start backend (http://localhost:4000) and frontend dev server (http://localhost:5173)
npm --prefix server run dev
# Second terminal:
npm --prefix client run dev
```

### Test Logins
| Role | Email | Password | Notes |
| --- | --- | --- | --- |
| **Admin** | `ADMIN_EMAIL` (default `admin@krikbuzz.local`) | `ChooseA-Throwaway-Pass1` *(set via `ADMIN_PASSWORD` env var on deploy)* | Re-synced on every startup via `seedAdminUser()` (`$set` updates `passwordHash` and `role`). Required only for `POST /api/matches/:id/simulate`. |
| **Fan** | Sign up with any email at `/signup` | Your chosen password (≥ 6 chars) | Public signup always assigns `role: "fan"` (ignores client `role`). |

### Environment Variables (Placeholders Only)

| Variable | Required? | Secret? | Default | Purpose |
| --- | --- | --- | --- | --- |
| `NODE_ENV` | No | No | `development` | `production` serves `client/dist` |
| `PORT` | No | No | `4000` (`8080`/`10000` in prod) | HTTP + WS listening port |
| `CORS_ORIGIN` | No | No | `http://localhost:5173` | Comma-separated allowed origins (`credentials: false`) |
| `TRUST_PROXY` | No | No | `0` | Trusted proxy hop count (`1` on Render/Fly) |
| `MONGODB_URI` | **Yes** | **Yes** | — | MongoDB URI (`mongodb+srv://<user>:<pass>@<cluster>/<db>`) |
| `JWT_SECRET` | **Yes** | **Yes** | — | HS256 secret (≥ 32 random chars in prod) |
| `JWT_EXPIRES_IN` | No | No | `24h` | JWT expiry |
| `ADMIN_EMAIL` | No | **Yes** | `admin@krikbuzz.local` | Seeded admin email (override in prod) |
| `ADMIN_PASSWORD` | No | **Yes** | `ChangeMeAdmin123!` | Seeded admin password (override in prod) |
| `ADMIN_NAME` | No | No | `Match Admin` | Seeded admin display name |
| `SIMULATOR_INTERVAL_MS` | No | No | `3000` | Simulated ball interval (ms) |
| `SIMULATOR_AUTOSTART` | No | No | `true` | Auto-start `demo` simulator on boot |
| `SIMULATOR_LEADER` | No | No | `auto` | `auto` (Redis lease), `true`, or `false` |
| `REDIS_URL` | If `MULTI_INSTANCE=true` | **Yes** | `""` | Enables Redis Pub/Sub bridge, shared rate limits, and simulator leader election |
| `MULTI_INSTANCE` | No | No | `false` | Set `true` in production multi-node deploys (requires `REDIS_URL`) |
| `DEMO_PRUNE_OLD_CYCLES` | No | No | `false` | `false` keeps every ball durably for `seq` replay; `true` enables 3-cycle pruning (emits `replay_gap`/`staleCursor` when cursors predate retained history) |
| `MODERATION_AI_FAIL_MODE` | No | No | `closed` (prod) / `local_fallback` (dev) | `closed` returns `422` when AI moderation is unavailable; `local_fallback` keeps deterministic local rules active only (explicit opt-in) |
| `PUSH_ALLOWED_HOSTS` | No | No | `""` | Optional extra HTTPS push service hostnames beyond Mozilla/FCM/Apple/Windows |
| `VAPID_PUBLIC_KEY` | No | No | `""` | Web Push VAPID public key (enables wicket alerts UI) |
| `VAPID_PRIVATE_KEY` | No | **Yes** | `""` | Web Push VAPID private key |
| `VAPID_SUBJECT` | No | No | `mailto:admin@krikbuzz.local` | VAPID contact URI |
| `GEMINI_API_KEY` | No | **Yes** | `""` | Optional Google AI Studio key |
| `GEMINI_MODEL` | No | No | `gemini-3.8-flash` | Gemini model ID |
| `GROQ_API_KEY` | No | **Yes** | `""` | Optional secondary Groq key used automatically while Gemini is in `429` cooldown |
| `GROQ_MODEL` | No | No | `llama-3.1-8b-instant` | Groq OpenAI-compatible model ID |
| `COMMENTARY_KEY_MOMENTS_ONLY` | No | No | `false` | Set `true` to invoke LLM only on `4`/`6`/`wicket` deliveries |
| `COMMENTARY_AI_PER_MINUTE` | No | No | `12` | Token-bucket AI commentary budget per minute (reserves up to 3 tokens for `4`/`6`/`wicket`) |
| `LLM_TIMEOUT_COMMENTARY_MS` | No | No | `3000` | Hard timeout for commentary calls |
| `LLM_TIMEOUT_ASK_MS` | No | No | `6000` | Hard timeout for Ask & summary calls |
| `LLM_TIMEOUT_MODERATION_MS` | No | No | `3000` | Hard timeout for chat moderation calls |

---

## 13. Testing Instructions & Verified Results

```powershell
# Automated tests & build
npm --prefix server run test
npm --prefix client run test
npm --prefix client run build

# End-to-end smoke check against any deployed URL
node scripts/smoke.mjs https://krikbuzz-live-h10t.onrender.com

# 50-client calibrated WS load test
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15 --since latest
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15 --since 0
```

| Verification Suite | Verified Result | Notes |
| --- | --- | --- |
| **Backend tests (Vitest + Supertest)** | **117 / 117 passed, 1 skipped** (12 files) | Local run: `117` passed, `1` skipped (`redis.integration.test.js` needs a live Redis daemon; runs in GitHub Actions CI with `redis:7-alpine`, verified green on `b662fd0`). Includes new background commentary batching + per-ball validation + `429` cooldown tests (`ai.test.js`: `34/34`), SPA fallback, fail-closed `503` rate limiters, `OverLock` lease tokens, durable replay + `replay_gap`, predictions race, chat/moderation, Push SSRF/auth/ownership, outage tests. |
| **Frontend tests (Vitest + RTL)** | **22 / 22 passed** (2 files) | Includes new stadium Live screen, `MASSIVE SIX!` animation guard, chase line, `Model estimate`, `Illustrative`, slim sticky score bar, collapsed Innings 1 summary in innings 2, and `LeaderboardTab` top-3 podium + `You` highlight. |
| **Production Vite build** | **Passed** (`1.64s`) | `dist/assets/index-DXsXm9et.js` (`227.38 kB`, gzip `72.74 kB`), `index-tyANis29.css` (`42.94 kB`, gzip `9.36 kB`). |
| **Local 50-client WS load test (`--since latest`, Gemini off)** | **50 / 50 passed** | Local loopback (`127.0.0.1:4000`, RTT `2 ms`): `10` reconnects recovering `9` balls, `0` missed / `0` dupes / `0` out-of-order, LIVE `p50=3 ms` / `p95=10 ms` / `p99=39 ms` / `max=66 ms` (`±1 ms`), fan-out spread `p50=5 ms` / `max=50 ms`. |
| **Local ephemeral smoke test** | **13 / 13 passed** | Verified against local `server/src/index.js` + `mongodb-memory-server` (`8.2.6`). |
| **Render production health ping (latest check)** | **Timeout / closed** | `https://krikbuzz-live-h10t.onrender.com/api/health` returned `connection closed unexpectedly` (likely Render Free sleeping/cold-starting; last live Render smoke `13/13` was on prior deploy). |
| **Fly.io WAN load test (`--since latest`)** | **50 / 50 passed** | Prior deploy (`fabf70f`): `250` initial replay balls, `0` gaps/dupes/OOO/errors, LIVE p50 `295 ms` / p95 `771 ms` / max `1,463 ms`. |
| **Fly.io WAN load test (`--since 0`)** | **50 / 50 passed** | Prior deploy (`fabf70f`): `16,135` initial replay balls, `0` gaps/dupes/OOO/errors, LIVE p50 `302 ms` / p95 `5,682 ms` / max `9,695 ms`. |
| **Secret scan** | **0 real secrets** | Full git history scanned; only `.env.example` placeholder matched. |

*(Full metrics and caveats: [docs/LOADTEST.md](docs/LOADTEST.md). `scripts/loadtest.js` reports min, avg, p50, p95, p99, and max; live server CPU/RAM % were unavailable from `fly status`.)*

---

## 14. Known Limitations & Future Improvements
- **Gemini free-tier quota (`HTTP 429 RESOURCE_EXHAUSTED`):** Calling Gemini every 3s (`20 RPM`) exceeds free-tier limits on Render; deterministic templates keep every ball instant and crash-free, with global `1m → 5m → 15m` backoff, a `COMMENTARY_AI_PER_MINUTE` token bucket prioritizing `4`/`6`/wicket moments, and optional `GROQ_API_KEY` secondary failover. Live LLM provider responses remain unverified on this working tree without an active funded API key.
- **Production dependency advisories (no forced major upgrades applied):** `npm audit --omit=dev` reports 3 server advisories (`mongodb`/`mongoose` critical, `zod` high — fixed only in breaking majors Mongoose 9 / Zod 4) and 2 client advisories (`react-router`/`react-router-dom` moderate/high — fixed only in breaking major v7).
- **Free-tier hosting sleep & compute:** Render Free sleeps after 15 min idle (~1 min cold start) with `0.1 CPU / 512 MB RAM`; Fly.io trial stops every 5 min without billing.
- **Single-node deployment default:** When `REDIS_URL` is unset, rate limiters and event broadcasting stay in-process for easy single-machine dev/hosting. Set `MULTI_INSTANCE=true` + `REDIS_URL` when running 2+ instances (both `createRateLimiter` and `createFailureLimiter` fail closed with `503 REDIS_UNAVAILABLE` if Redis drops).
- **VAPID keys required for live Web Push:** The push endpoints, worker, SW handlers, and opt-in UI are implemented and tested; generate and set `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` in production to activate browser alerts.
- **Deferred items:** Playwright browser E2E / Lighthouse audit, and major-version upgrades for upstream `npm audit --omit=dev` advisories documented in [docs/SECURITY.md](docs/SECURITY.md).

---

## 15. AI Usage Log

### Where AI Assisted During Development
- Scaffolding MERN project layout, Mongoose schemas/indexes, Express middleware, and Docker/Fly/Render configs.
- Implementing the pure `computeScorecard(balls)` engine, `MatchSimulator`, batched WS replay handoff, `cycleId` isolation, rate-limiting/moderation pipeline, grounded Ask-the-Match validator, commentary queue, and React 18 PWA components.
- Writing Vitest/Supertest/Testing-Library test suites (**117 backend passed / 1 skipped local + 22 frontend passed**) and `scripts/loadtest.js` with RTT clock-skew calibration and `p50`/`p95`/`p99`/`max` reporting.
- Drafting documentation (`README.md`, `ARCHITECTURE.md`, `docs/*.md`, GitHub Actions CI workflow).

### Verified & Owned by Me
*(Check each box only after verifying it personally; add your own notes underneath.)*

- [ ] I explained the WebSocket buffering-first replay handoff out loud without notes.
  Notes: 

- [ ] I ran the duplicate-prediction race test and read the `cycleId` unique index definition.
  Notes: 

- [ ] I tried to sign up with `role: "admin"` and confirmed the server created a `"fan"` account.
  Notes: 

- [ ] I read how `validateNumericalClaims` in Ask the Match rejects invented numbers and falls back safely.
  Notes: 

- [ ] I tested the deployed app on my phone / incognito browser at `360px` width (all tabs, Reconnect Lab, PWA offline).
  Notes: 

- [ ] I configured MongoDB Atlas M0 and Fly.io secrets manually and confirmed no secrets exist in git history.
  Notes: 

- [ ] I ran `scripts/smoke.mjs` and the calibrated 50-client WAN load test against Fly.io and reviewed the results.
  Notes: 
