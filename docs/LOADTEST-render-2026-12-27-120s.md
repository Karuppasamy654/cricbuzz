# WebSocket Load Test Results — Render Production (2-Minute Run)

## Production WAN Results — `--since latest` (120s)
<!-- PROD_LATEST_START -->
### Environment
- **Label:** Render production - 50 clients (2 minutes), run from a home connection, RTT 298 ms
- **Initial `since` mode:** `--since latest` (each client fetched latest seq via REST and connected with `since = max(0, latest - 5)`; reconnects always use `since=<lastSeq>`)
- **Date (UTC):** 2026-12-27T07:06:30.462Z
- **Target:** `wss://cricbuzz-hvgu.onrender.com/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 120s
- **Authoritative Max Seq:** 7073
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `67 ms`, min RTT `298 ms`, uncertainty `±149 ms`)
- **Server runtime notes:** Render Free deployment (pre-`/balls` gzip & cache commit `7f7de63`)

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 7130 |
| Total unique ball messages received | 2400 |
| Total reconnects performed | 15 |
| Reconnect recovered balls | 10 (5 reconnects occurred between deliveries) |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2140 | 137 | 398.5 | 179 | 543 | 7300 | 8662 | ±149 ms |

### Clock-Independent Fan-Out Spread (`max(receiveTs) - min(receiveTs)` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 43 | 49.8 | 25 | 390.4 | 216 | 1217 | 2904 | 2904 |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 250 | 10 | 10 | 1689 | 1850 | 2991 | 2991 |

<!-- PROD_LATEST_END -->

### Notes & Baseline `/balls` Timing (Before Gzip/Cache Fix)
- `GET /api/health`: `HTTP 200`, `TTFB 0.758s`, `total 0.763s`
- `GET /api/matches` (`1,263 B`): `HTTP 200`, `TTFB 2.095s`, `total 2.095s`
- `GET /api/matches/demo/balls?since=0` (`638,544–638,982 B` uncompressed, no `Content-Encoding: gzip`): `TTFB 3.282–3.428s`, `total 3.710–5.419s`
- `GET /api/matches/demo/balls?since=100` (`639,932 B` uncompressed): `TTFB 3.848s`, `total 4.313s`
- Historical Stage 4 Fly.io WAN results remain preserved in [`docs/LOADTEST.md`](LOADTEST.md).
- Earlier Render 60s run remains preserved in [`docs/LOADTEST-render-2026-12-27.md`](LOADTEST-render-2026-12-27.md).

## How to Reproduce

```powershell
node scripts/loadtest.js --url wss://cricbuzz-hvgu.onrender.com --matchId demo --clients 50 --duration 120 --disconnects 15 --since latest
```
