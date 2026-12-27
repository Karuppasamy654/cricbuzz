# WebSocket Load Test Results

## Production WAN Results — `--since latest` (default)
<!-- PROD_LATEST_START -->
### Environment
- **Label:** Render production - 50 clients
- **Initial `since` mode:** `--since latest` (each client fetched latest seq via REST and connected with `since = max(0, latest - 5)`; reconnects always use `since=<lastSeq>`)
- **Date (UTC):** 2026-12-27T06:36:01.171Z
- **Target:** `wss://cricbuzz-hvgu.onrender.com/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 60s
- **Authoritative Max Seq:** 6468
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `35.5 ms`, min RTT `277 ms`, uncertainty `±138.5 ms`)
- **Fly machine config (`fly.toml`):** region=`sin`, size=`shared-cpu-1x`, memory=`512mb`, min_machines_running=`1`
- **Server runtime notes:** Render deployment, commit 18d6266

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 3701 |
| Total unique ball messages received | 1390 |
| Total reconnects performed | 15 |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1130 | 133.5 | 429.6 | 196.5 | 2281.5 | 2976.5 | 4407.5 | ±138.5 ms |

### Clock-Independent Fan-Out Spread (`max(receiveTs) - min(receiveTs)` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 23 | 49.1 | 20 | 644.5 | 251 | 2602 | 2807 | 2807 |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 250 | 10 | 10 | 1688 | 1725 | 1866 | 1866 |

<!-- PROD_LATEST_END -->

## Production WAN Results — `--since 0` (full retained replay)
<!-- PROD_ZERO_START -->
_Pending production WAN run with `--since 0` against `wss://krikbuzz-live-karuppasamy.fly.dev` after deploying latest `main`._
<!-- PROD_ZERO_END -->

---

## Local Loopback Results — `--since latest` (NOT Production WAN Evidence)
<!-- LOCAL_LATEST_START -->
_No local loopback `--since latest` run recorded yet._
<!-- LOCAL_LATEST_END -->

## Local Loopback Results — `--since 0` (NOT Production WAN Evidence)
<!-- LOCAL_ZERO_START -->
_No local loopback `--since 0` run recorded yet._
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
