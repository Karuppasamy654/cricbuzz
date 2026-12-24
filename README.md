# Krikbuzz Live

A mobile-first, real-time cricket match centre built with the **MERN** stack (MongoDB/Mongoose, Express.js, React 18 + Vite, Node.js + native `ws`). Single-process deployment serving the REST API, WebSocket hub, always-live `demo` T20 simulator, background workers, and built React PWA.

- **Deployed app:** `https://krikbuzz-live-karuppasamy.fly.dev` *(Fly.io trial machine stops after 5m without billing; Render Free Blueprint added in [render.yaml](render.yaml) for ₹0 hosting)*
- **Architecture & scaling deep dive:** [ARCHITECTURE.md](ARCHITECTURE.md)
- **Security review & accepted risks:** [docs/SECURITY.md](docs/SECURITY.md)
- **WebSocket load test results:** [docs/LOADTEST.md](docs/LOADTEST.md)

---

## Feature Status (Honest Summary)

| Feature | Status | Notes |
| --- | --- | --- |
| **M1** Auth, roles (`fan`/`admin`), seeded admin, login rate limit | **Done** | `bcryptjs`, HS256 JWT, `requireAuth` + `requireRole`, Zod blocks NoSQL operator objects. |
| **M2** Ball model, pure `computeScorecard`, atomic `seq`, simulator, `reconcileLastSeq` | **Done** | `demo` T20 loops forever with unique `cycleId` per run; `classic-1` completed match seeded. |
| **M3** WebSocket hub (`/ws`), batched replay (`500`/batch), heartbeat, backpressure, load test | **Done** | Production WAN 50/50 passed in both `--since latest` and `--since 0` modes (0 gaps/duplicates/out-of-order/errors). See [docs/LOADTEST.md](docs/LOADTEST.md). |
| **M4** Predictions (lock, unique `cycleId` index, scoring) & leaderboard aggregation | **Done** | 10-way parallel duplicate race test passes; historical cycles preserved. |
| **M5** Fan chat (`5 / 10s` rate limit, 3-stage moderation, `422`, XSS-safe) | **Done** | Fail-open after local deterministic filter on AI timeout/error (documented in `ARCHITECTURE.md`). |
| **M6** Async AI commentary queue, multilingual (`en`/`hinglish`/`hi`/`ta`), Ask the Match | **Done** | Public `/ask` (`60/min/IP` grader-safe limit), 15+ golden tests + numerical claim validator + template fallbacks. Live Gemini API tested via mock providers in CI. **Note:** Commentary automatically falls back to deterministic templates when Gemini is unconfigured, rate-limited, or times out (3s hard timeout). |
| **G2** Idempotent innings summaries (3 highlights + WS push) | **Done** | Scoped by `(matchId, cycleId, innings)`. |
| **M7** React 18 mobile-first UI (360px+), dark/light, a11y, PWA | **Done (local)** | Automated jsdom + Vite build verified; service worker caches app shell + public `GET /api/matches` only. Live browser PWA install/offline verification pending post-deploy. |
| **Unique Features** Pressure/win-prob estimate, Reconnect Lab, Voice Ask, Language toggle | **Done** | Voice Ask uses Web Speech API (feature-detected). |
| **Unique Feature #5** Wicket Web Push notifications (VAPID) | **Not done** | Intentionally skipped to keep focus on graded contracts and avoid VAPID setup overhead. |
| **G1** Multi-instance Redis pub/sub hub | **Not done** | Design documented in `ARCHITECTURE.md` per scope. |
| **Production WAN calibrated load test** | **Done** | Stage 4 (`2026-12-24`, Fly.io `sin`, `512 MB`): `--since latest` `50/50` (`250` replay balls, LIVE p95 `771 ms`, max `1,463 ms`); `--since 0` `50/50` (`16,135` replay balls, LIVE p95 `5,682 ms`, max `9,695 ms`). See [docs/LOADTEST.md](docs/LOADTEST.md). |
| **Browser E2E / Lighthouse audit** | **Not done** | Automated tests cover Vitest + jsdom + Supertest + WS integration. |

---

## Local Setup

### Prerequisites
- Node.js 20+
- MongoDB 7 (local via Docker Compose, or a MongoDB Atlas M0 URI)

### Steps
```powershell
# 1. Configure environment (never commit .env!)
Copy-Item .env.example .env
# Edit .env with a strong JWT_SECRET (32+ chars), ADMIN_EMAIL, ADMIN_PASSWORD, and MONGODB_URI.

# 2. Start local MongoDB (optional if using Atlas)
docker compose up -d mongo

# 3. Install dependencies
npm --prefix server install
npm --prefix client install

# 4. Run tests (uses mongodb-memory-server — no external DB needed!)
npm --prefix server run test
npm --prefix client run test

# 5. Start backend (http://localhost:4000) and frontend dev server (http://localhost:5173)
npm --prefix server run dev
# In a second terminal:
npm --prefix client run dev
```

---

## Environment Variables

| Variable | Required? | Secret? | Default | Purpose |
| --- | --- | --- | --- | --- |
| `NODE_ENV` | No | No | `development` | `development` \| `test` \| `production` (serves `client/dist` in `production`) |
| `PORT` | No | No | `4000` (`8080` in Docker/Fly) | HTTP + WebSocket port |
| `CORS_ORIGIN` | No | No | `http://localhost:5173` | Comma-separated allowed browser origins (`credentials: false`; Bearer auth only) |
| `TRUST_PROXY` | No | No | `0` | Trusted reverse-proxy hop count for `req.ip` IP-based rate limiting (`0` local/direct, ignores `X-Forwarded-For`; `1` in `fly.toml` for Fly Proxy) |
| `MONGODB_URI` | **Yes** | **Yes** | — | MongoDB connection string (Atlas M0 in production) |
| `JWT_SECRET` | **Yes** | **Yes** | — | HS256 signing secret (min 16 chars; use 32+ random bytes in prod) |
| `JWT_EXPIRES_IN` | No | No | `24h` | JWT expiration |
| `ADMIN_EMAIL` | No | **Yes** | `admin@krikbuzz.local` | Seeded admin account email (upserted idempotently on boot) |
| `ADMIN_PASSWORD` | No | **Yes** | `ChangeMeAdmin123!` | Seeded admin password (always override in prod!) |
| `ADMIN_NAME` | No | No | `Match Admin` | Seeded admin display name |
| `SIMULATOR_INTERVAL_MS` | No | No | `3000` | Interval between simulated `demo` balls (ms) |
| `SIMULATOR_AUTOSTART` | No | No | `true` | Auto-start `demo` simulator on boot (`false` disables) |
| `GEMINI_API_KEY` | No | **Yes** | `""` | Optional Gemini API key; falls back to deterministic templates if unset |
| `GEMINI_MODEL` | No | No | `gemini-3.8-flash` | Gemini model ID (updated from discontinued `gemini-2.0-flash`) |
| `LLM_TIMEOUT_COMMENTARY_MS` | No | No | `3000` | Hard timeout for commentary LLM calls |
| `LLM_TIMEOUT_ASK_MS` | No | No | `6000` | Hard timeout for Ask & summary LLM calls |
| `LLM_TIMEOUT_MODERATION_MS` | No | No | `3000` | Hard timeout for chat moderation LLM calls |

---

## Test Logins

No real production passwords are stored in this repository.
- **Fan account (local or deployed):** register any account via `/signup` (or `POST /api/auth/signup`), which always assigns `role: "fan"`.
- **Admin account:** seeded automatically at startup from your environment's `ADMIN_EMAIL` and `ADMIN_PASSWORD` (local `.env.example` defaults to `admin@krikbuzz.local` / `ChangeMeAdmin123!`; production uses the values configured via `fly secrets set`).

---

## Running Tests & Load Test

```powershell
# Backend unit, contract, race, WS, and AI golden tests
npm --prefix server run test

# Frontend unit & React component tests
npm --prefix client run test

# Production frontend build
npm --prefix client run build

# 50-client calibrated WebSocket load test (against running server)
# Default --since latest (reads latest seq via REST, connects with since=latest-5):
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15 --since latest
# Full retained replay mode (--since 0):
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15 --since 0
# Against production Fly.io (after deploying latest main):
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15 --since latest
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15 --since 0
```

---

## API Reference Summary

| Method & Path | Auth | Status Codes | Shape / Notes |
| --- | --- | --- | --- |
| `GET /api/health` | Public | `200`, `503` | `{ status: "ok" }` (pings MongoDB) |
| `GET /api/time` | Public | `200` | `{ serverTs }` (for RTT clock-skew calibration) |
| `POST /api/auth/signup` | Public | `201`, `400`, `409`, `429` | `{ email, password, name }` → `{ token, user: { id, email, name, role: "fan" } }` (`60 req/min/IP`) |
| `POST /api/auth/login` | Public | `200`, `400`, `401`, `429` | `{ email, password }` → `{ token, user }` (counts **failed** attempts only: `30/min` per IP+email, `200/min` per IP) |
| `GET /api/auth/me` | Bearer | `200`, `401` | `{ user }` |
| `GET /api/matches` | Public | `200` | `{ matches: [...] }` (`demo` first + `classic-1`, with `id`, `status`, `teams`, `score`) |
| `GET /api/matches/:id` | Public | `200`, `404` | `{ match: { ..., scorecard } }` |
| `GET /api/matches/:id/balls?since=0&limit=5000` | Public | `200`, `400`, `404` | `{ balls: [...] }` strictly `seq > since` ascending (hard cap `5000`) |
| `GET /api/matches/:id/balls/:seq/commentary?lang=en` | Public | `200`, `400`, `404` | `{ commentary: { seq, lang, text, source, cached } }` (`en`\|`hinglish`\|`hi`\|`ta`) |
| `POST /api/matches/:id/simulate` | Admin | `200`, `400`, `401`, `403`, `404` | Optional `{ action: "step"\|"fast_forward"\|"restart", count?: 1..60 }` |
| `POST /api/matches/:id/predictions` | Bearer | `201`, `400`, `401`, `404`, `409` | `{ innings, over, bucket: "0-5"\|"6-10"\|"11+" }`; `innings`/`over` must be JSON numbers (strings like `"3"` → `400`); `409` if started or duplicate |
| `GET /api/matches/:id/predictions/me` | Bearer | `200`, `401`, `404` | `{ predictions: [...] }` (scoped to active `cycleId`) |
| `GET /api/matches/:id/leaderboard` | Public | `200`, `404` | `{ leaderboard: [{ rank, userId, name, points, correct, partial, total }] }` |
| `GET /api/matches/:id/chat?limit=50` | Public | `200`, `400`, `404` | `{ messages: [...] }` (ordered oldest → newest, max `100`) |
| `POST /api/matches/:id/chat` | Bearer | `201`, `400`, `401`, `404`, `422`, `429` | `{ text }`; `422` moderation block (`{ error, reason }`), `429` (`5/10s/user` + `Retry-After`) |
| `POST /api/matches/:id/ask` | Public | `200`, `400`, `404`, `429` | `{ question }` (1–300 chars) → `{ answer, facts, intent, source }`. Rate-limited **60 req / 60s / IP** (`Retry-After` on `429`) to protect Gemini quota without blocking single-IP graders; prompt-injection & number-grounding checks enabled. |
| `GET /api/matches/:id/summaries` | Public | `200`, `404` | `{ summaries: [...] }` (3 highlights per innings, scoped to active `cycleId`) |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Close `4000`/`4004`/`4008` | `since` omitted = **live only** (no history). Explicit `since=<n>` (including `0`) replays `seq > n` ascending with drain-wait backpressure. Streams `ball`, `commentary`, `chat`, `leaderboard`, `summary`. |

> **Connect-time replay cost reductions:**
> - **Live-only default:** Connecting to `/ws?matchId=demo` with no `since` parameter streams live balls only.
> - **3-cycle `demo` retention:** Keeps the current cycle plus the 2 previous ones (~800 balls) and prunes legacy-cycle rows on startup and cycle rollover while keeping `lastSeq` strictly monotonic.
> - **Slimmed ball payload:** REST and WS balls omit null nullable fields (`nonStriker`, `extraType`, `wicketKind`, `dismissed`) and omit `commentary` when all languages are null; required contract fields plus `runs` and `isWicket` aliases are always included when carrying values.
> - **Replay drain-wait backpressure:** Large replays (`since=0` with 800–2,000+ balls) wait for the socket buffer to drain (`256 KiB` high-water mark) instead of terminating healthy clients.

> **Ambiguities & contract decisions noted honestly:**
> - `GET /api/matches` returns `{ matches: [...] }` (consistent with `{ balls: [...] }` and `{ status: "ok" }`).
> - Each ball includes both canonical fields (`runsBat`, `extras`, `wicket`) and aliases (`id`, `runs`, `isWicket`).
> - `POST /api/matches/:id/ask` is **public** to match the original competition API contract (which requires auth only on predictions, chat, and admin simulate). Abuse/Gemini quota is protected by a per-IP sliding-window rate limit (`60 req / 60s / IP`, returning `429` + `Retry-After`), Zod validation (`1–300` chars), prompt-injection guards, and strict numerical fact validation.
> - Ball commentary falls back cleanly to deterministic templates whenever Gemini is unconfigured, returns an error/rate limit, times out (`3s`), or outputs ungrounded numbers.
> - Prediction `innings` and `over` must be JSON numbers; string values such as `"3"` are rejected with `400`.

---

## Deployment (Fly.io + MongoDB Atlas M0)

1. **MongoDB Atlas M0:** create a free M0 cluster near `sin` (Singapore), add a DB user with a strong password, and add **`0.0.0.0/0`** in **Network Access** so Fly.io dynamic egress IPs can connect. *(Note: `0.0.0.0/0` is required for Fly.io unless using dedicated egress IPs — protect the cluster with a strong password and keep `MONGODB_URI` strictly in `fly secrets`.)*
2. **Always-on Fly config:** [fly.toml](fly.toml) keeps `min_machines_running = 1` with `auto_stop_machines = "off"` and checks `GET /api/health` every `15s`.
3. **PowerShell deploy commands:**
```powershell
fly auth login
# First-time only:
fly apps create krikbuzz-live-karuppasamy
$jwtSecret = [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
fly secrets set `
  MONGODB_URI="mongodb+srv://<user>:<password>@<cluster>.mongodb.net/krikbuzz?retryWrites=true&w=majority" `
  JWT_SECRET="$jwtSecret" `
  ADMIN_EMAIL="admin@yourdomain.com" `
  ADMIN_PASSWORD="<YourStrongAdminPassword>" `
  CORS_ORIGIN="https://krikbuzz-live-karuppasamy.fly.dev"
fly deploy
fly status
Invoke-RestMethod https://krikbuzz-live-karuppasamy.fly.dev/api/health
```

---

## AI Usage Log

### Where AI Assisted During Development
- Scaffolding MERN project layout, Mongoose schemas/indexes, Express middleware, and Docker/Fly.io configs.
- Implementing the pure `computeScorecard(balls)` engine, `MatchSimulator`, batched WS replay handoff, `cycleId` isolation, rate-limiting/moderation pipeline, grounded Ask-the-Match validator, commentary queue, and React 18 PWA components.
- Writing Vitest/Supertest/Testing-Library test suites (88 backend + 14 frontend = 102 total) and `scripts/loadtest.js` with RTT clock-skew calibration.
- Drafting documentation (`README.md`, `ARCHITECTURE.md`, GitHub Actions CI workflow).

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
