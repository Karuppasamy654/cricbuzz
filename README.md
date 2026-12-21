# Krikbuzz Live

Real-time cricket match centre built with the **MERN** stack (MongoDB/Mongoose, Express, React 18/Vite, Node.js + `ws`), developed in phases.

## Phase 1 & 2 (Current)
- Server + React 18 (Vite) scaffold
- `docker-compose.yml` for local MongoDB 7
- Mongoose schemas and indexes for all 7 collections (`users`, `matches`, `balls`, `predictions`, `overResults`, `chatMessages`, `summaries`)
- `GET /api/health`
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` with `bcryptjs`, HS256 JWT, role middleware, lightweight login rate limit, and idempotent seeded admin from env
- Pure `computeScorecard(balls)`, atomic `seq` allocation (`$inc` + startup `reconcileLastSeq`), auto-looping `demo` T20 simulator, completed `classic-1` match, `GET /api/matches`, `GET /api/matches/:id/balls?since=`, `POST /api/matches/:id/simulate` (admin only)
- Vitest + Supertest + `mongodb-memory-server` unit and contract tests (no external DB needed for tests)

## Quick Start
1. Copy `.env.example` to `.env` and set `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.
2. Start MongoDB: `docker compose up -d mongo` (or point `MONGODB_URI` to MongoDB Atlas M0).
3. Install dependencies: `npm --prefix server install` and `npm --prefix client install`.
4. Run tests: `npm --prefix server run test` (uses in-memory MongoDB).
5. Run server: `npm --prefix server run dev`.
6. Run client: `npm --prefix client run dev`.
