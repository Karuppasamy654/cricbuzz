# Krikbuzz Live — Hackathon Presentation (10 Slides)

Concise slide structure for a 5–7 minute technical pitch. Every metric matches verified repository and Stage 4 production evidence.

---

## Slide 1 — Krikbuzz Live
- **Tagline:** Real-time cricket match centre with gap-free WebSocket replay, race-safe predictions, and fact-grounded AI.
- **Links:** Live Demo `https://krikbuzz-live-h10t.onrender.com` · GitHub `https://github.com/Karuppasamy654/cricbuzz`
- **Suggested visual:** Clean title card showing the live mobile scoreboard screenshot alongside the "Live" connection badge.
- **Speaker notes:** Introduce yourself and the problem in one sentence: watching cricket on mobile networks shouldn't mean missed balls, stale scores, or hallucinated AI answers.

---

## Slide 2 — Problem Statement
- Polling wastes bandwidth and lags behind live deliveries.
- Mobile network blips silently drop or duplicate balls during reconnects.
- Fan games break under race conditions (double predictions, double scoring).
- Unmoderated chat fills with spam/abuse; generic chatbots invent cricket stats.
- **Suggested visual:** 4-quadrant split graphic showing "Dropped Ball", "Duplicate Entry", "Hallucinated Stat", and "Toxic Chat".
- **Speaker notes:** Frame this as a real-time systems reliability problem, not just a UI clone.

---

## Slide 3 — Existing Challenges & Motivation
- Live sports traffic is bursty and mobile-heavy (flaky 4G/5G transitions).
- AI APIs introduce latency, timeouts, hallucinations, and free-tier `429` rate limits.
- Most student/hackathon demos hide reconnect bugs or let slow AI block the live feed.
- **Suggested visual:** Timeline contrasting a blocking feed (`Ball -> AI -> Broadcast`) vs. a decoupled feed (`DB -> Broadcast` + async AI).
- **Speaker notes:** Emphasize our design priority: correctness on real-time delivery and data integrity always beats flashy extras.

---

## Slide 4 — Proposed Solution
- Single-process MERN platform serving REST API, WebSocket hub (`/ws`), live T20 simulator, background workers, and React 18 PWA.
- **Persist-before-broadcast** with atomic monotonic `seq` numbers.
- **Decoupled AI:** bounded async commentary queue, rule-first grounded Q&A, deterministic fallbacks.
- **Zero-cost deploy:** Dockerized on Render Free (Singapore) with MongoDB Atlas M0.
- **Suggested visual:** Simple 3-layer box diagram (`React PWA` ⇄ `Node/Express/WS` ⇄ `MongoDB Atlas + Gemini`).
- **Speaker notes:** One container, clean modular code, easy to reason about and deploy at ₹0 cost.

---

## Slide 5 — Main Features
- Live sticky scoreboard, ball-by-ball feed, over timeline chips, win-probability / pressure meter.
- Over-by-over predictions (`0-5` / `6-10` / `11+`), lock enforcement, live leaderboard.
- Moderated fan chat (`5 msg / 10s` rate limit + 3-stage moderation).
- **Ask the Match** with expandable *"Show facts used"* evidence + Voice Ask.
- Multilingual commentary toggle (`en` / `hinglish` / `hi` / `ta`) + innings summaries.
- **Reconnect Lab:** real 10s socket disconnect proving gap-free sequence recovery.
- **Suggested visual:** 3 side-by-side mobile (`360px`) screenshots: Scoreboard/Feed, Predict/Leaderboard, Ask Match facts panel.
- **Speaker notes:** Mention the Reconnect Lab lets judges trigger a real disconnect live — no fake animations.

---

## Slide 6 — System Architecture
- Simulator allocates `seq` via atomic `$inc`, inserts ball, then emits `'ball'` on `matchEvents`.
- `MatchWebSocketHub` serializes each ball once and broadcasts immediately.
- Reconnect handoff: `mode="buffering"` → `500`/batch cursor replay (drain-wait backpressure) → de-duped buffer flush → `mode="live"`.
- Background workers (scoring, commentary, summaries) listen asynchronously after broadcast.
- **Suggested visual:** Render the Mermaid component diagram from `docs/ARCHITECTURE.md` Section 1.
- **Speaker notes:** Highlight that nothing slow — not MongoDB scoring, not Gemini — ever sits before WebSocket broadcast.

---

## Slide 7 — Technology Stack
- **Backend:** Node.js 20, Express.js (ESM), native `ws`, Zod, Helmet, `bcryptjs`, HS256 JWT.
- **Database:** MongoDB Atlas M0 via Mongoose (atomic single-doc ops + unique indexes; no transactions/change streams needed).
- **Frontend:** React 18, React Router v6, Vite 6, plain CSS (dark/light, a11y), Service Worker PWA.
- **AI:** Google Gemini (`gemini-3.8-flash`) behind swappable `llm.js` with strict timeouts & fallbacks.
- **QA & Ops:** Vitest, Supertest, `mongodb-memory-server`, RTL, `smoke.mjs`, `loadtest.js`, Docker, Render Free, GitHub Actions CI.
- **Suggested visual:** Clean horizontal tech-badge row grouped by layer (UI / Server / DB / AI / Test & Deploy).
- **Speaker notes:** Explain why plain JS ESM + native `ws` + plain CSS kept complexity low and performance predictable.

---

## Slide 8 — Innovation & Technical Differentiation
- **Live-only default vs. explicit `since=<n>` replay** — reduces connect-time replay traffic **64.5×** (`16,135` → `250` balls in 50-client WAN test).
- **Numerical claim validator (`validateNumericalClaims`)** — rejects LLM output containing any digit absent from verified facts.
- **`cycleId` isolation + 3-cycle retention** — forever-looping demo preserves historical predictions while keeping retained balls bounded (~800) and `seq` monotonic.
- **Drain-wait replay backpressure** — pauses on socket `drain` with a single 30s deadline instead of killing healthy slow reconnectors.
- **Fail-open moderation** — deterministic local blocklist always protects chat even during LLM outages.
- **Suggested visual:** Side-by-side bar chart comparing `--since latest` vs. `--since 0` (`250` vs. `16,135` replay balls; `771 ms` vs. `5,682 ms` p95 live latency).
- **Speaker notes:** Avoid overclaiming — frame these as pragmatic, measurable distributed-systems and AI-safety engineering.

---

## Slide 9 — Testing, Deployment & Verified Results
- **Automated suite:** **102 / 102 tests passing** (88 backend + 14 frontend), Vite build passed (`3.83s`), secret scan `0` hits (95 files).
- **Render Free production:** `https://krikbuzz-live-h10t.onrender.com` — **13 / 13 smoke checks passed** (incl. WS replay `since=460 -> [461..464]`).
- **Fly.io 50-client WAN load tests (60s, 15 disconnects, 512 MB machine):**
  - `--since latest`: **50/50**, `250` replay balls, **0** gaps/dupes/OOO/errors, LIVE p50 `295 ms` / p95 `771 ms` / max `1,463 ms`.
  - `--since 0`: **50/50**, `16,135` replay balls, **0** gaps/dupes/OOO/errors, LIVE p50 `302 ms` / p95 `5,682 ms` / max `9,695 ms`.
- **Suggested visual:** Compact results table + screenshot of green test/smoke terminal output.
- **Speaker notes:** Be transparent: production Gemini currently hits free-tier `HTTP 429`, proving our deterministic fallback keeps the live feed healthy.

---

## Slide 10 — Future Scope & Conclusion
- **Current honest limits:** Single 512 MB instance, process-local rate limiters, Render Free 15m idle sleep (`0.1 CPU`), Gemini free-tier quota (`429`).
- **Next steps:**
  1. Selective Gemini calls (`4`, `6`, `wicket`, Ask, Summaries) + cooldown circuit breaker.
  2. Redis Pub/Sub + shared Redis rate limiters (G1 horizontal scaling).
  3. Per-match in-memory ring buffer to absorb reconnect storms off MongoDB.
  4. Wicket Web Push notifications (VAPID) + Playwright E2E / Lighthouse audit.
- **Conclusion:** Reliable real-time delivery, strict DB integrity, honest AI grounding, and measurable production validation.
- **Suggested visual:** Simple 3-step roadmap arrow (`Selective AI Quota` → `Redis G1 Scaling` → `Ring Buffer + Push`).
- **Speaker notes:** Thank judges and invite them to test the live URL or run the Reconnect Lab on their own phone.
