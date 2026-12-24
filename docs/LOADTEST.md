# WebSocket Load Test Results

## Production WAN Load Test — 24 December 2026

> **Evidence status:** Actual Stage 4 production WAN runs against Fly.io (commit `fabf70f3c688de51a3734069bfec1b3f8fdd523c`). Existing historical and local loopback sections below are preserved unchanged.

### Environment
- **Production WSS endpoint:** `wss://krikbuzz-live-karuppasamy.fly.dev`
- **Machine:** `2871400f9239d8`
- **Region:** `sin`
- **Machine size:** `shared-cpu-1x`, 512 MB RAM
- **Commit:** `fabf70f3c688de51a3734069bfec1b3f8fdd523c`
- **Network:** Home internet connection
- **Fly runtime note:** Trial machine (5-minute continuous uptime limit)

### Exact Test Configuration
- **Clients:** 50
- **Duration:** 60 seconds
- **Disconnects:** 15 (reconnecting clients always sent `since=<lastSeq>`)
- **Match:** `demo`

### Mode 1: `--since latest` (default)
- **Date (UTC):** `2026-12-24T15:27:34.602Z`
- **Authoritative max seq:** `805`
- **Clock calibration:** offset `-1806 ms`, min RTT `302 ms`, uncertainty `±151 ms`
- **Clients passed:** `50/50`
- **Total WS messages:** `2,605`
- **Unique ball messages:** `1,349`
- **Initial replay balls:** `250` (`50 × 5`)
- **Reconnects / recovered balls:** `15 / 13` (`13` catch-up events; min `819 ms`, p50 `1,206 ms`, p95 `1,443 ms`, max `1,443 ms`)
- **Missing / duplicates / out-of-order / behind:** `0 / 0 / 0 / 0`
- **Socket / parse errors:** `0`
- **LIVE latency** (`1,086` samples; min / avg / p50 / p95 / max): `150 / 328.2 / 295 / 771 / 1,463 ms` (`±151 ms`)
- **Fan-out spread** (`22` live balls, `49.4` avg clients/ball; min / avg / p50 / p95 / max): `61 / 241.6 / 127 / 1,129 / 1,136 ms`

### Mode 2: `--since 0` (full retained replay)
- **Date (UTC):** `2026-12-24T15:29:18.335Z`
- **Authoritative max seq:** `839`
- **Clock calibration:** offset `-1795 ms`, min RTT `314 ms`, uncertainty `±157 ms`
- **Clients passed:** `50/50`
- **Total WS messages:** `18,683`
- **Unique ball messages:** `17,450`
- **Initial replay balls:** `16,135`
- **Reconnects / recovered balls:** `15 / 180` (`13` catch-up events; min `1,038 ms`, p50 `1,352 ms`, p95 `1,960 ms`, max `1,960 ms`)
- **Missing / duplicates / out-of-order / behind:** `0 / 0 / 0 / 0`
- **Socket / parse errors:** `0`
- **LIVE latency** (`1,135` samples; min / avg / p50 / p95 / max): `153 / 863.7 / 302 / 5,682 / 9,695 ms` (`±157 ms`)
- **Fan-out spread** (`23` live balls, `49.3` avg clients/ball; min / avg / p50 / p95 / max): `61 / 766.8 / 180 / 5,175 / 5,176 ms`

> **Metric note:** `p99` is **not** computed by the existing `scripts/loadtest.js` script (only min, avg, p50, p95, and max are reported).

### Health Verification
- **Before, between, and after tests:** Machine `2871400f9239d8` stayed `started`, `1/1` health check `passing`, and public `GET /api/health` returned `ok`.
- **OOM killed:** `false`
- **CPU / RAM utilization:** Percentages were **unavailable** from `fly status` and logs (not estimated or invented).

### Operational Warnings (Distinct from Load-Test Failures)
These warnings were observed operationally during Stage 4 and are **not** load-test delivery/correctness failures:
1. **Fly.io trial auto-stop (interrupted 1st `--since latest` attempt):** The initial `--since latest` attempt aborted after approximately 16 seconds (`TypeError: fetch failed` / `ECONNRESET`) when the Fly.io trial machine hit its 5-minute continuous uptime limit (`Trial machine stopping. To run for longer than 5m0s...`; `exit_code=0`, `oom_killed=false`, `requested_stop=true`). A retry inside the fresh trial window passed `50/50`.
2. **Gemini API HTTP 400:** Commentary and summary LLM calls returned HTTP `400` in production logs; deterministic/template fallback handled them cleanly with zero crashes or feed stalls.
3. **Graceful shutdown WS 404s:** Incoming WebSocket upgrade requests briefly returned HTTP `404` during the `~1s` graceful shutdown window after the WS listener closed and while Express drained.

### Conclusion & Limitation
Both modes passed **50/50** with zero missing sequences, duplicates, out-of-order deliveries, or socket errors. Using `--since latest` reduced initial connect-time replay volume from **16,135 to 250 balls** (**64.5× fewer**) and reduced **p95 live latency from 5,682 ms to 771 ms** (**approximately 7.4× lower**).

**Limitation:** This test demonstrates behavior at **50 concurrent clients for 60 seconds on one 512 MB machine**; it does **not** establish higher-scale capacity.

---

## Historical Production WAN Results (Earlier Runs — Preserved)

### Production WAN Results — `--since latest` (default)
<!-- PROD_LATEST_START -->
_See **Production WAN Load Test — 24 December 2026** above for the verified Stage 4 `--since latest` run (`50/50 passed`, `250` initial replay balls, LIVE p50 `295 ms` / p95 `771 ms` / max `1,463 ms`)._
<!-- PROD_LATEST_END -->

### Production WAN Results — `--since 0` (full retained replay)
<!-- PROD_ZERO_START -->
### Environment
- **Label:** production WAN, run from a home connection, RTT 306 ms
- **Date (UTC):** 2026-12-24T13:17:31.605Z
- **Target:** `wss://krikbuzz-live-karuppasamy.fly.dev/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 60s
- **Authoritative Max Seq:** 505
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `-1346 ms`, min RTT `306 ms`, uncertainty `±153 ms`)
- **Fly machine config (`fly.toml`):** region=`sin`, size=`shared-cpu-1x`, memory=`512mb`, min_machines_running=`1`
- **Server runtime notes:** shared-cpu-1x, 512mb, region sin

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 26431 |
| Total unique ball messages received | 25250 |
| Total reconnects performed | 15 |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- |
| 1040 | 147 | 747.2 | 294 | 2428 | 11217 | ±153 ms |

### Clock-Independent Fan-Out Spread (`max(receiveTs) - min(receiveTs)` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 21 | 49.5 | 42 | 668.5 | 154 | 1745 | 7620 |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 24200 | 10 | 10 | 871 | 1344 | 1786 | 1786 |
<!-- PROD_ZERO_END -->

---

## Local Loopback Results — `--since latest` (NOT Production WAN Evidence)
<!-- LOCAL_LATEST_START -->
### Environment
- **Label:** local loopback, RTT 2 ms
- **Initial `since` mode:** `--since latest` (each client fetched latest seq via REST and connected with `since = max(0, latest - 5)`; reconnects always use `since=<lastSeq>`)
- **Date (UTC):** 2026-12-24T13:36:19.526Z
- **Target:** `ws://127.0.0.1:4097/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 8s
- **Authoritative Max Seq:** 39
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `0 ms`, min RTT `2 ms`, uncertainty `±1 ms`)
- **Fly machine config (`fly.toml`):** region=`sin`, size=`shared-cpu-1x`, memory=`512mb`, min_machines_running=`1`

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 1216 |
| Total unique ball messages received | 700 |
| Total reconnects performed | 23 |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- |
| 419 | 0 | 2.4 | 2 | 6 | 49 | ±1 ms |

### Clock-Independent Fan-Out Spread (`max(receiveTs) - min(receiveTs)` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 9 | 46.6 | 1 | 6.3 | 2 | 35 | 35 |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 250 | 31 | 14 | 3 | 7 | 1222 | 1222 |
<!-- LOCAL_LATEST_END -->

## Local Loopback Results — `--since 0` (NOT Production WAN Evidence)
<!-- LOCAL_ZERO_START -->
### Environment
- **Label:** local loopback, RTT 5 ms
- **Initial `since` mode:** `--since 0` (each client connected with `since = 0` to replay all retained balls; reconnects always use `since=<lastSeq>`)
- **Date (UTC):** 2026-12-24T15:09:29.715Z
- **Target:** `ws://127.0.0.1:4098/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 8s
- **Authoritative Max Seq:** 57
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `-0.5 ms`, min RTT `5 ms`, uncertainty `±2.5 ms`)
- **Fly machine config (`fly.toml`):** region=`sin`, size=`shared-cpu-1x`, memory=`512mb`, min_machines_running=`1`

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 4925 |
| Total unique ball messages received | 2850 |
| Total reconnects performed | 15 |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- |
| 1841 | 0 | 9 | 3.5 | 8.5 | 282.5 | ±2.5 ms |

### Clock-Independent Fan-Out Spread (`max(receiveTs) - min(receiveTs)` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 39 | 47.2 | 1 | 9.5 | 6 | 16 | 141 |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 900 | 109 | 15 | 11 | 14 | 33 | 33 |

<!-- LOCAL_ZERO_END -->

---

## How to Reproduce

```powershell
# Production WAN — default (--since latest: connects with since=latest-5):
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15 --since latest

# Production WAN — full retained replay (--since 0):
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15 --since 0

# Local loopback (both modes):
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15 --since latest
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15 --since 0
```
