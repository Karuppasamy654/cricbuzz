# WebSocket Load Test Results

## Production WAN Results — `--since latest` (default)
<!-- PROD_LATEST_START -->
_Pending production WAN run with `--since latest` against `wss://krikbuzz-live-karuppasamy.fly.dev` after deploying latest `main`._
<!-- PROD_LATEST_END -->

## Production WAN Results — `--since 0` (full retained replay)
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
