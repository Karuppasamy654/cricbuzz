# WebSocket Load Test Results

- **Date (UTC):** 2026-12-22T15:21:24.768Z
- **Target:** `ws://127.0.0.1:4096/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 10s
- **Clock calibration:** RTT-calibrated via `GET /api/time` (offset `0.5 ms`, min RTT `1 ms`)
- **Authoritative Max Seq:** 49

## Reliability Summary

| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total WebSocket messages received (all types) | 5017 |
| Total unique ball messages received | 2450 |
| Total reconnects performed | 15 |
| Balls recovered post-reconnect | 483 |
| Missing sequences (gaps) | 0 |
| Duplicate sequences | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

## Calibrated Live Ball Receive Latency

| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- |
| 1767 | 0 | 2.9 | 2.5 | 7.5 | 12.5 |

> **Note:** Previous uncalibrated Fly.io production test (2026-12-22T14:21Z) confirmed **50/50 reliability** (0 gaps, 0 duplicates, 0 out-of-order, 15 reconnects), but its raw `8573–9609 ms` timestamps reflected local-vs-server clock skew and are intentionally **not** reported as delivery latency. Re-run this script against Fly.io after deploying `GET /api/time` for calibrated WAN latency numbers.

## How to Reproduce

```powershell
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
# Or against deployed production once GET /api/time is deployed:
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 30 --disconnects 15
```


