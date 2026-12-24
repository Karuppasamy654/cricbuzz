# Security Review & Accepted Risks

Last reviewed: **2026-12-23**

## 1. Production Dependency Advisories (`npm audit --omit=dev`)

We do **not** run `npm audit fix --force` blindly because all 5 reported production advisories require breaking major-version bumps (`mongoose@9`, `zod@4`, `react-router-dom@7`). Below is the exact reachability assessment from the installed versions and codebase scan.

### Server (`server/package-lock.json`)

Installed versions: `mongoose@8.24.15`, `mongodb@6.20.0`, `zod@3.25.76`.

| Advisory | Package / Range | Severity | Vulnerable Path Reachable? | Mitigation & Decision |
| --- | --- | --- | --- | --- |
| `GHSA-qmhq-mh7j-xr7c` | `mongodb` (`3.3.3 - 7.9.0-dev`) | Critical | **No** (no untrusted URI) | SRV validation redirect issue. `MONGODB_URI` is strictly operator-controlled via `fly secrets` / `.env` (never user input). **Accepted risk** until planned `mongoose@9` upgrade. |
| `GHSA-77w5-j825-v4qm` | `mongodb` (`3.3.3 - 7.9.0-dev`) | Critical | **Low / Not exercised** | Driver timeout/socket reuse issue under aggressive command timeouts. We use default Atlas pool behavior without per-operation `timeoutMS` client overrides. Plan upgrade to `mongoose@9` / `mongodb@7+` post-hackathon. |
| `GHSA-c5cf-gf4q-92vj` | `mongodb` (`3.3.3 - 7.9.0-dev`) | Critical | **No** | OIDC `ENVIRONMENT` confusion (`MONGODB-OIDC`). Codebase scan confirms **0** references to `MONGODB-OIDC` or `authMechanism`. We authenticate strictly with standard Atlas SCRAM credentials. **Accepted risk.** |
| `GHSA-mrhx-c7xc-m3w5` | `zod` (`<4.6.6`) | High | **No** | Memory exhaustion validating oversized constrained collections (`z.array`/`z.record`/`z.set`/`z.map`). Codebase scan confirms **0** usages of collection schemas — all routes validate flat scalars (`.string()`, `.number()`, `.enum()`) behind `express.json({ limit: '1mb' })`. **Accepted risk** until planned `zod@4` migration. |

*(The `mongoose` advisory entry is transitive from `mongodb` above.)*

### Client (`client/package-lock.json`)

Installed versions: `react-router@6.30.6`, `react-router-dom@6.30.6`.

| Advisory | Package / Range | Severity | Vulnerable Path Reachable? | Mitigation & Decision |
| --- | --- | --- | --- | --- |
| `GHSA-wrjc-x8rr-h8h6` | `react-router` (`6.0.0 - 7.18.2`) | High | **No** | Open redirect via backslash in `<Link>` / `useNavigate`. Codebase uses **only** hardcoded internal string literals (`/`, `/login`, `/signup`, `/match/${id}`) — never user-controlled redirect URLs. **Accepted risk.** |
| `GHSA-337j-9hxr-rhxg` | `react-router` (`6.0.0 - 7.18.2`) | High | **No** | Constructor injection in SSR `deserializeErrors()`. App is a pure client-side SPA (`BrowserRouter`, no SSR, no `createBrowserRouter`, 0 `deserializeErrors` calls). **Accepted risk.** |
| `GHSA-7m2v-44vx-v55w` | `react-router` (`6.0.0 - 7.18.2`) | Moderate/High | **No** | Tab-char open redirect in `redirect()`. App has **0** `redirect()` calls. **Accepted risk.** |
| `GHSA-x8j4-g9rr-8j87` | `react-router` (`6.0.0 - 7.18.2`) | Moderate/High | **Low** | ReDoS on trailing slashes in `matchPath`/`matchRoutes`. Client has only 4 simple static/single-param routes (`/`, `/match/:matchId`, `/login`, `/signup`) executed in the user's own browser. **Accepted risk** until planned `react-router-dom@7` upgrade. |

*(The `react-router-dom` advisory entry is transitive from `react-router` above.)*

---

## 2. `TRUST_PROXY` & IP Spoofing Analysis

Rate limiting on `POST /api/auth/signup` (`60 req / 60s / IP`), `POST /api/auth/login` (failed attempts only: `30 / 60s` per IP+email, `200 / 60s` per IP), and public `POST /api/matches/:id/ask` (`60 req / 60s / IP`) keys on `req.ip`.

- Express **`TRUST_PROXY`** is explicitly configurable via env (`0` / disabled by default when unset):
  - **Local dev / direct Docker access:** `TRUST_PROXY=0` — Express ignores `X-Forwarded-For` completely so direct callers cannot spoof their IP.
  - **Fly.io (`fly.toml`):** sets `TRUST_PROXY="1"` because Fly Proxy sits directly in front of container port `8080` (no unproxied public ingress) and appends the observed connecting client IP as the **rightmost** hop in `X-Forwarded-For`. With `trust proxy = 1`, Express reads only that rightmost proxy-appended IP, ignoring any spoofed leftmost `X-Forwarded-For` values injected by a caller.
- **If adding Cloudflare or another CDN in front of Fly.io:** update `TRUST_PROXY` to match the exact trusted hop count (e.g. `2`), or read the edge provider's overwritten single-value client IP header — never use `trust proxy = true`.

---

## 3. Process-Local Rate Limiters & Multi-Instance Scaling

All three rate limiters currently use an in-memory `Map` inside [server/src/middleware/rateLimit.js](file:///d:/cricbuzz/server/src/middleware/rateLimit.js):
- `POST /api/auth/signup`: `60 req / 60s / IP`
- `POST /api/auth/login`: `30 failed / 60s` per IP+email, `200 failed / 60s` per IP (successful logins never count)
- `POST /api/matches/:id/chat`: `5 msg / 10s / user`
- `POST /api/matches/:id/ask`: `60 req / 60s / IP`

**Current deployment (`fly.toml`):** `min_machines_running = 1` (single always-on machine), so quotas are exact and consistent across all requests.

**Future multi-instance caveat:** If scaled to `N` Fly machines, each process holds its own independent `Map`, effectively multiplying per-IP / per-user quotas up to `N×` and resetting on machine restart. Before scaling past 1 machine, replace the in-memory store with a shared **Redis** sliding-window counter (Lua script or sorted set) alongside Redis Pub/Sub for the WebSocket hub.
