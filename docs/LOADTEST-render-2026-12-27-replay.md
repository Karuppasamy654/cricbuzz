# WebSocket Load Test Results

## Production WAN Results — `--since latest` (default)
<!-- PROD_LATEST_START -->
_Pending production WAN run with `--since latest` against `wss://krikbuzz-live-karuppasamy.fly.dev` after deploying latest `main`._
<!-- PROD_LATEST_END -->

## Production WAN Results — `--since 0` (full retained replay)
<!-- PROD_ZERO_START -->
### Environment
- **Label:** Render production - 50 clients - full replay
- **Initial `since` mode:** `--since 0` (each client connected with `since = 0` to replay all retained balls; reconnects always use `since=<lastSeq>`)
- **Date (UTC):** 2026-12-27T06:37:54.525Z
- **Target:** `wss://cricbuzz-hvgu.onrender.com/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 60s
- **Authoritative Max Seq:** 6486
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `50 ms`, min RTT `288 ms`, uncertainty `±144 ms`)
- **Fly machine config (`fly.toml`):** region=`sin`, size=`shared-cpu-1x`, memory=`512mb`, min_machines_running=`1`
- **Server runtime notes:** Render deployment, commit 18d6266

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 44639 |
| Total unique ball messages received | 44250 |
| Total reconnects performed | 19 |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 4 |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 238 | 151 | 20310.8 | 300 | 61280 | 65257 | 66244 | ±144 ms |

### Clock-Independent Fan-Out Spread (`max(receiveTs) - min(receiveTs)` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 5 | 47.6 | 2378 | 17055.6 | 13409 | 30775 | 30775 | 30775 |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 32805 | 11207 | 15 | 5217 | 34387 | 53128 | 53128 |

### Errors
- Client 4: Unexpected server response: 500
- Client 17: Unexpected server response: 500
- Client 2: Unexpected server response: 500
- Client 9: Unexpected server response: 500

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
