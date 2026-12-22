# Krikbuzz Live — Architecture

*(This document is expanded in Phase 8 with the full component diagram, AI safety design, moderation policy, and 100,000-fan scaling analysis.)*

## Bounded Replay & Retention

### 1. Streaming WebSocket Replay (`/ws?matchId=<id>&since=<seq>`)
To prevent unbounded memory usage during reconnects or catch-up:
1. On connect, the socket is registered immediately in `mode: "buffering"` with `lastSentSeq = since` (non-integers normalized to `0`).
2. After verifying the match exists (closing with `4004` if unknown), the hub streams missed deliveries from MongoDB in **batches of 500** (`REPLAY_BATCH_SIZE = 500`), cursor-paginating via `{ matchId, seq: { $gt: cursor } }` sorted by `seq` ascending with `.limit(500).lean()`.
3. Each send checks `ws.bufferedAmount` against `maxBufferedAmount` (default `1 MiB`); slow sockets that exceed the threshold are closed with `4008` and terminated.
4. Between full batches, the hub yields to the event loop (`setImmediate`) so live broadcasts and 20s heartbeats are never starved.
5. After the final batch, buffered live messages are flushed while skipping any ball with `seq <= lastSentSeq` (preventing gaps and duplicates), and the socket switches to `mode: "live"`.

### 2. REST Balls Hard Cap (`GET /api/matches/:id/balls?since=<seq>`)
- Returns at most **5,000 balls per call** (`MAX_BALLS_LIMIT = 5000`), ordered by `seq` ascending starting strictly after `since`.
- Clients can pass an optional `?limit=<1..5000>` query parameter and page forward by passing the last returned ball's `seq` as the next `since`.

### 3. Demo Match Retention Policy
- Because the `demo` simulator loops forever, `pruneOldCycles` retains only the **most recent 20 cycles** of `balls` and matching `overResults` whenever a new cycle starts (auto-loop after innings 2 or admin `restart`).
- `matches.lastSeq` is **never reset or decremented** during retention, so `seq` stays strictly monotonically increasing forever.
