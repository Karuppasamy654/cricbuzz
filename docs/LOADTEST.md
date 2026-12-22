# WebSocket Load Test Results

- **Date (UTC):** 2026-12-22T14:21:03.050Z
- **Target:** `wss://krikbuzz-live-karuppasamy.fly.dev/ws?matchId=demo`
- **Clients:** 50 (15 randomly disconnected & reconnected with `since=<lastSeq>`)
- **Duration:** 60s
- **Authoritative Max Seq:** 54

## Summary

| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | 50 / 50 |
| Total reconnects performed | 15 |
| Gaps detected | 0 |
| Duplicates detected | 0 |
| Out-of-order deliveries | 0 |
| Clients behind authoritative max seq | 0 |
| Socket/parse errors | 0 |

## Live Ball Receive Latency (`receiveTs - serverTs`)

| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- |
| 904 | 8573 | 8752.1 | 8684 | 9406 | 9609 |

## How to Reproduce

```powershell
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
```


