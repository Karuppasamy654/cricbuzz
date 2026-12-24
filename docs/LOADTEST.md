# WebSocket Load Test Results

## Production WAN Results
<!-- PROD_RESULTS_START -->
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

<!-- PROD_RESULTS_END -->

---

## Local Loopback Results (NOT Production WAN Evidence)
<!-- LOCAL_RESULTS_START -->
### Environment
- **Label:** local loopback, RTT 2 ms
- **Date (UTC):** 2026-12-24T13:15:47.175Z
- **Target:** `ws://127.0.0.1:4095/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 10s
- **Authoritative Max Seq:** 53
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `0 ms`, min RTT `2 ms`, uncertainty `±1 ms`)
- **Fly machine config (`fly.toml`):** region=`sin`, size=`shared-cpu-1x`, memory=`512mb`, min_machines_running=`1`

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 5071 |
| Total unique ball messages received | 2650 |
| Total reconnects performed | 15 |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- |
| 2137 | 0 | 9.8 | 3 | 11 | 305 | ±1 ms |

### Clock-Independent Fan-Out Spread (`max(receiveTs) - min(receiveTs)` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 45 | 47.5 | 1 | 9.4 | 6 | 15 | 100 |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 400 | 113 | 15 | 6 | 17 | 62 | 62 |
<!-- LOCAL_RESULTS_END -->

---

## How to Reproduce

```powershell
# Production WAN (real 3000ms interval, 50 clients, 60s, 15 disconnects):
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15

# Local loopback:
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
```
