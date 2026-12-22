# Krikbuzz Live

Real-time cricket match centre built with the **MERN** stack (MongoDB/Mongoose, Express, React 18/Vite, Node.js + `ws`), developed in phases.

## Status (Through Phase 3 + Deploy Config)
- Server + React 18 (Vite) scaffold
- `docker-compose.yml` for local MongoDB 7
- Mongoose schemas and indexes for all 7 collections (`users`, `matches`, `balls`, `predictions`, `overResults`, `chatMessages`, `summaries`)
- `GET /api/health`
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` with `bcryptjs`, HS256 JWT, role middleware, login rate limit, and idempotent seeded admin from env
- Pure `computeScorecard(balls)`, atomic `seq` allocation (`$inc` + startup `reconcileLastSeq`), auto-looping `demo` T20 simulator with 20-cycle retention, completed `classic-1` match, `GET /api/matches`, `GET /api/matches/:id/balls?since=` (5,000 cap), `POST /api/matches/:id/simulate` (admin only)
- WebSocket hub at `/ws` with batched cursor replay (`500`/batch), backpressure protection, 20s heartbeat, `scripts/loadtest.js`, and results in `docs/LOADTEST.md`
- Multi-stage `Dockerfile`, `.dockerignore`, and always-on `fly.toml` serving `client/dist` from Express in production (SPA fallback skips `/api` and `/ws`)
- Vitest + Supertest + `mongodb-memory-server` unit, contract, and integration tests

## Quick Start (Local)
1. Copy `.env.example` to `.env` and set `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.
2. Start MongoDB: `docker compose up -d mongo` (or point `MONGODB_URI` to MongoDB Atlas M0).
3. Install dependencies: `npm --prefix server install` and `npm --prefix client install`.
4. Run tests: `npm --prefix server run test` (uses in-memory MongoDB).
5. Run server: `npm --prefix server run dev`.
6. Run client: `npm --prefix client run dev`.

## Deployment (Fly.io + MongoDB Atlas M0)

### 1. MongoDB Atlas M0 setup
1. Create a free **M0** cluster in MongoDB Atlas (pick the region closest to your Fly region, e.g. Mumbai `ap-south-1` for `bom`).
2. Under **Database Access**, create a database user with read/write privileges (use a strong password).
3. Under **Network Access**, add **`0.0.0.0/0`** (Allow Access from Anywhere) so Fly.io machines with dynamic outbound IPs can connect.
   > **Note:** Allowing `0.0.0.0/0` is required for Fly.io unless you configure dedicated egress IPs. Protect the cluster with a strong DB user password and keep `MONGODB_URI` strictly inside `fly secrets` (never in git, `Dockerfile`, or `fly.toml`).
4. Copy the Node.js connection string (`mongodb+srv://<user>:<password>@<cluster>.mongodb.net/krikbuzz?retryWrites=true&w=majority`).

### 2. Environment variables to set (`fly secrets set`)
| Variable | Secret? | Example / Notes |
| --- | --- | --- |
| `MONGODB_URI` | **Yes** | Atlas M0 `mongodb+srv://...` URI |
| `JWT_SECRET` | **Yes** | Random 32+ char string |
| `ADMIN_EMAIL` | **Yes** | e.g. `admin@yourdomain.com` |
| `ADMIN_PASSWORD` | **Yes** | Strong unique password (8+ chars) |
| `ADMIN_NAME` | No (optional) | Defaults to `Match Admin` |
| `CORS_ORIGIN` | No (optional) | `https://<your-app>.fly.dev` |
| `GEMINI_API_KEY` | **Yes** (Phase 6) | Leave blank until Phase 6 or set your Gemini key |
| `NODE_ENV` | Set in `fly.toml` | `production` |
| `PORT` | Set in `fly.toml` | `8080` |
| `SIMULATOR_INTERVAL_MS` | Set in `fly.toml` | `3000` |
| `SIMULATOR_AUTOSTART` | Set in `fly.toml` | `true` |

### 3. Deploy commands (Windows PowerShell)
```powershell
# Install flyctl (if not already installed)
pwsh -Command "iwr https://fly.io/install.ps1 -useb | iex"

# Sign in to Fly.io
fly auth login

# Create the app (if "krikbuzz-live" is taken, pick a unique name and update fly.toml)
fly apps create krikbuzz-live

# Generate a strong JWT secret and set all secrets (replace placeholders!)
$jwtSecret = [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
fly secrets set `
  MONGODB_URI="mongodb+srv://<user>:<password>@<cluster>.mongodb.net/krikbuzz?retryWrites=true&w=majority" `
  JWT_SECRET="$jwtSecret" `
  ADMIN_EMAIL="admin@krikbuzz.local" `
  ADMIN_PASSWORD="<YourStrongAdminPassword>" `
  CORS_ORIGIN="https://krikbuzz-live.fly.dev"

# Deploy (builds client/dist and server runtime image via multi-stage Dockerfile)
fly deploy

# Verify health and always-on machine status
fly status
Invoke-RestMethod https://krikbuzz-live.fly.dev/api/health
Invoke-RestMethod https://krikbuzz-live.fly.dev/api/matches
```

WebSockets (`wss://krikbuzz-live.fly.dev/ws?matchId=demo&since=0`) work automatically through Fly Proxy's `[http_service]` with `auto_stop_machines = "off"` and `min_machines_running = 1`.
