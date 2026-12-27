import { WebSocket, WebSocketServer } from 'ws';
import { matchEvents } from '../events.js';
import { logger } from '../logger.js';
import { Match } from '../models/index.js';
import {
  getBallsBatchSince,
  getEarliestBallSeq,
  getRecentBalls,
  REPLAY_BATCH_SIZE
} from '../services/matches.js';

export const WS_CLOSE_BAD_REQUEST = 4000;
export const WS_CLOSE_UNKNOWN_MATCH = 4004;
export const WS_CLOSE_BACKPRESSURE = 4008;

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MiB (live broadcast limit)
const DEFAULT_REPLAY_HIGH_WATER_MARK = 256 * 1024; // 256 KiB (replay drain pause threshold)
const DEFAULT_REPLAY_DRAIN_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER_ITEMS = 1000;
const DEFAULT_RECENT_COUNT = 20;
const REPLAY_YIELD_EVERY = 50;

/**
 * Parses `since` query parameter: non-integers, negative values, or missing
 * values are safely normalized to 0.
 * @param {string | null} raw
 * @returns {number}
 */
export function parseSinceParam(raw) {
  if (typeof raw !== 'string') return 0;
  if (!/^\d+$/.test(raw.trim())) return 0;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Serializes a ball into the exact wire format required by contract:
 * includes `type: "ball"`, strictly increasing integer `seq`, `serverTs`,
 * and all ball fields/aliases.
 */
export function serializeBallMessage(ball, serverTs = Date.now()) {
  return JSON.stringify({
    type: 'ball',
    ...ball,
    seq: ball.seq,
    serverTs
  });
}

async function defaultMatchExists(matchId) {
  const doc = await Match.findById(matchId).select('_id').lean();
  return Boolean(doc);
}

async function defaultFetchBallsBatchSince(matchId, since, batchSize) {
  return getBallsBatchSince(matchId, since, batchSize);
}

/**
 * WebSocket hub attached to the HTTP server at `/ws`.
 *
 * Replay handoff algorithm (gap-free, duplicate-free):
 * - **since omitted = live only:** if the `since` query parameter is absent, skip
 *   DB history replay completely and stream only live balls/events emitted after
 *   connection.
 * - **explicit `since=<n>` (including `0`):** replay all `seq > n` ascending,
 *   using the full handoff below:
 *   1. Parse `matchId` (close 4000 if missing) and `since` (non-integer -> 0).
 *   2. Register socket in the match room IMMEDIATELY in `mode: "buffering"` with
 *      `buffer: []` and `lastSentSeq: since` so NO live event emitted while we
 *      query MongoDB can be lost.
 *   3. Verify match exists (close 4004 if unknown). Unless `since` was omitted,
 *      stream DB balls with `seq > since` in cursor batches of 500, pausing to
 *      let the socket buffer drain instead of terminating healthy replaying clients.
 *   4. Flush `buffer` (looping while new items arrive during async drain): for
 *      ball messages, skip any `seq <= lastSentSeq` (de-dupe overlap), send the
 *      rest in order, and advance `lastSentSeq`.
 *   5. Switch `mode` to `"live"`.
 */
export class MatchWebSocketHub {
  /**
   * @param {import('node:http').Server} server
   * @param {{
   *   path?: string,
   *   heartbeatIntervalMs?: number,
   *   maxBufferedAmount?: number,
   *   replayHighWaterMark?: number,
   *   replayDrainTimeoutMs?: number,
   *   maxBufferItems?: number,
   *   matchExists?: (matchId: string) => Promise<boolean>,
   *   fetchBallsSince?: (matchId: string, since: number) => Promise<Array<object>>,
   *   events?: import('node:events').EventEmitter
   * }} [options]
   */
  constructor(server, options = {}) {
    this.path = options.path || '/ws';
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
    this.maxBufferedAmount = options.maxBufferedAmount ?? DEFAULT_MAX_BUFFERED_AMOUNT;
    this.replayHighWaterMark = options.replayHighWaterMark ?? DEFAULT_REPLAY_HIGH_WATER_MARK;
    this.replayDrainTimeoutMs = options.replayDrainTimeoutMs ?? DEFAULT_REPLAY_DRAIN_TIMEOUT_MS;
    this.maxBufferItems = options.maxBufferItems ?? DEFAULT_MAX_BUFFER_ITEMS;
    this.replayBatchSize = options.replayBatchSize ?? REPLAY_BATCH_SIZE;
    this.defaultRecentCount = options.defaultRecentCount ?? DEFAULT_RECENT_COUNT;
    this.matchExists = options.matchExists || defaultMatchExists;
    this.fetchBallsBatchSince =
      options.fetchBallsBatchSince ||
      (options.fetchBallsSince
        ? async (matchId, since) => options.fetchBallsSince(matchId, since)
        : defaultFetchBallsBatchSince);
    this.fetchRecentBalls =
      options.fetchRecentBalls ||
      (options.fetchBallsSince
        ? async (matchId, count) => (await options.fetchBallsSince(matchId, 0)).slice(-count)
        : getRecentBalls);
    this.fetchEarliestSeq =
      options.fetchEarliestSeq ||
      (options.fetchBallsSince || options.fetchBallsBatchSince ? null : getEarliestBallSeq);
    this.usingSingleShotReplay = Boolean(options.fetchBallsSince && !options.fetchBallsBatchSince);
    this.events = options.events || matchEvents;

    /** @type {Map<string, Set<object>>} matchId -> Set<ClientState> */
    this.rooms = new Map();

    this.wss = new WebSocketServer({ server, path: this.path });
    this.wss.on('connection', (ws, req) => {
      void this.#handleConnection(ws, req);
    });

    this.#bindEvents();
    this.#startHeartbeat();

    logger.info('WebSocket hub attached', {
      path: this.path,
      heartbeatIntervalMs: this.heartbeatIntervalMs
    });
  }

  #bindEvents() {
    this._onBall = ({ matchId, ball, scorecard, serverTs }) => {
      this.broadcastBall(matchId, ball, serverTs);
      if (scorecard) {
        this.broadcastEvent(matchId, {
          type: 'scorecard',
          matchId,
          cycle: ball.cycle,
          ...(ball.cycleId ? { cycleId: ball.cycleId } : {}),
          scorecard
        });
      }
    };
    this._onCommentary = ({ matchId, seq, lang, text, source }) => {
      this.broadcastEvent(matchId, {
        type: 'commentary',
        seq,
        lang,
        text,
        ...(source ? { source } : {})
      });
    };
    this._onLeaderboard = ({ matchId, cycleId, leaderboard }) => {
      this.broadcastEvent(matchId, {
        type: 'leaderboard',
        ...(cycleId ? { cycleId } : {}),
        leaderboard
      });
    };
    this._onChat = ({ matchId, message }) => {
      this.broadcastEvent(matchId, { type: 'chat', message });
    };
    this._onSummary = ({ matchId, summary }) => {
      this.broadcastEvent(matchId, { type: 'summary', summary });
    };

    this.events.on('ball', this._onBall);
    this.events.on('commentary', this._onCommentary);
    this.events.on('leaderboard', this._onLeaderboard);
    this.events.on('chat', this._onChat);
    this.events.on('summary', this._onSummary);
  }

  #startHeartbeat() {
    this.heartbeatTimer = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (client.ws.readyState !== WebSocket.OPEN) {
            this.#removeClient(client);
            continue;
          }
          if (!client.isAlive) {
            logger.warn('Terminating unresponsive WebSocket client', {
              matchId: client.matchId
            });
            this.#removeClient(client);
            client.ws.terminate();
            continue;
          }
          client.isAlive = false;
          try {
            client.ws.ping();
          } catch {
            this.#removeClient(client);
            client.ws.terminate();
          }
        }
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();
  }

  #addClient(client) {
    let room = this.rooms.get(client.matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(client.matchId, room);
    }
    room.add(client);
  }

  #removeClient(client) {
    client.closed = true;
    client.buffer.length = 0;
    const room = this.rooms.get(client.matchId);
    if (room) {
      room.delete(client);
      if (room.size === 0) {
        this.rooms.delete(client.matchId);
      }
    }
  }

  #sendWithBackpressure(client, payload) {
    const ws = client.ws;
    if (ws.readyState !== WebSocket.OPEN) {
      this.#removeClient(client);
      return false;
    }

    if (ws.bufferedAmount > this.maxBufferedAmount) {
      logger.warn('Terminating slow WebSocket client due to backpressure', {
        matchId: client.matchId,
        bufferedAmount: ws.bufferedAmount
      });
      this.#removeClient(client);
      try {
        ws.close(WS_CLOSE_BACKPRESSURE, 'Client backpressure limit exceeded');
      } catch {
        // Ignore close errors before terminate.
      }
      ws.terminate();
      return false;
    }

    try {
      ws.send(payload);
      return true;
    } catch {
      this.#removeClient(client);
      return false;
    }
  }

  #waitForReplayDrain(client, deadline) {
    const ws = client.ws;

    return new Promise((resolve) => {
      let finished = false;
      let pollTimer = null;
      const rawSocket = ws._socket;

      const cleanup = () => {
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        rawSocket?.removeListener?.('drain', onDrain);
        ws.removeListener('close', onClose);
        ws.removeListener('error', onClose);
      };

      const done = (ok) => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(ok);
      };

      const check = () => {
        if (client.closed || ws.readyState !== WebSocket.OPEN) {
          done(false);
          return;
        }
        if (ws.bufferedAmount < this.replayHighWaterMark) {
          done(true);
          return;
        }
        if (Date.now() >= deadline) {
          logger.warn('Terminating stalled WebSocket replay after drain timeout', {
            matchId: client.matchId,
            bufferedAmount: ws.bufferedAmount
          });
          this.#removeClient(client);
          try {
            ws.close(WS_CLOSE_BACKPRESSURE, 'Client replay drain timeout');
          } catch {
            // Ignore close errors before terminate.
          }
          ws.terminate();
          done(false);
          return;
        }
        pollTimer = setTimeout(check, 10);
        pollTimer.unref?.();
      };

      const onDrain = () => check();
      const onClose = () => done(false);

      rawSocket?.on?.('drain', onDrain);
      ws.once('close', onClose);
      ws.once('error', onClose);
      check();
    });
  }

  /**
   * Replay-mode send: waits for the socket buffer to drain instead of killing
   * healthy clients reconnecting with `since=0` (~800-2000+ balls), bounded by
   * a single overall `replayDeadline` shared across the entire replay.
   */
  async #sendReplayWithBackpressure(client, payload, replayDeadline) {
    const ws = client.ws;
    if (ws.readyState !== WebSocket.OPEN) {
      this.#removeClient(client);
      return false;
    }

    if (ws.bufferedAmount >= this.replayHighWaterMark) {
      const drained = await this.#waitForReplayDrain(client, replayDeadline);
      if (!drained || client.closed || ws.readyState !== WebSocket.OPEN) {
        return false;
      }
    }

    try {
      ws.send(payload);
      return true;
    } catch {
      this.#removeClient(client);
      return false;
    }
  }

  async #handleConnection(ws, req) {
    let matchId = '';
    let since = 0;
    let sinceOmitted = false;

    try {
      const url = new URL(req.url || '/', 'http://localhost');
      matchId = (url.searchParams.get('matchId') || '').trim();
      // since omitted = send most recent 20 balls ascending, then go live.
      sinceOmitted = !url.searchParams.has('since');
      since = sinceOmitted ? 0 : parseSinceParam(url.searchParams.get('since'));
    } catch {
      ws.close(WS_CLOSE_BAD_REQUEST, 'Invalid WebSocket URL');
      return;
    }

    if (!matchId) {
      ws.close(WS_CLOSE_BAD_REQUEST, 'matchId query parameter is required');
      return;
    }

    // Step 1: Register in buffering mode BEFORE any async DB call so no live
    // balls emitted during match validation or replay query are missed.
    const client = {
      ws,
      matchId,
      mode: 'buffering',
      lastSentSeq: since,
      buffer: [],
      isAlive: true,
      closed: false
    };

    this.#addClient(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });
    ws.on('close', () => {
      this.#removeClient(client);
    });
    ws.on('error', () => {
      this.#removeClient(client);
    });

    try {
      // Step 2: Validate match exists.
      const exists = await this.matchExists(matchId);
      if (client.closed || ws.readyState !== WebSocket.OPEN) {
        this.#removeClient(client);
        return;
      }
      if (!exists) {
        this.#removeClient(client);
        ws.close(WS_CLOSE_UNKNOWN_MATCH, `Unknown match "${matchId}"`);
        return;
      }

      // Single overall deadline shared across the entire replay & buffer drain
      // so a trickling slow consumer cannot reset the timeout indefinitely.
      const replayDeadline = Date.now() + this.replayDrainTimeoutMs;
      const replayStartedNs = process.hrtime.bigint();
      let replayedCount = 0;

      // Step 3 & 4: If `since` was omitted, send the most recent 20 balls ascending;
      // otherwise stream all balls with seq > since in bounded cursor batches of 500.
      if (sinceOmitted) {
        const recent = await this.fetchRecentBalls(matchId, this.defaultRecentCount);
        if (client.closed || ws.readyState !== WebSocket.OPEN) {
          this.#removeClient(client);
          return;
        }
        for (const ball of recent || []) {
          if (client.closed || ws.readyState !== WebSocket.OPEN) {
            this.#removeClient(client);
            return;
          }
          if (typeof ball.seq !== 'number' || ball.seq <= client.lastSentSeq) continue;
          const ballTs = ball.createdAt ? new Date(ball.createdAt).getTime() : Date.now();
          const payload = serializeBallMessage(ball, Number.isFinite(ballTs) ? ballTs : Date.now());
          if (!(await this.#sendReplayWithBackpressure(client, payload, replayDeadline))) return;
          client.lastSentSeq = ball.seq;
        }
      } else {
        // Explicit stale-cursor signaling: never silently pretend a pruned/archived replay is complete.
        if (this.fetchEarliestSeq && since >= 0) {
          const earliestSeq = await this.fetchEarliestSeq(matchId);
          if (client.closed || ws.readyState !== WebSocket.OPEN) {
            this.#removeClient(client);
            return;
          }
          if (earliestSeq !== null && earliestSeq > since + 1) {
            const gapPayload = JSON.stringify({
              type: 'replay_gap',
              matchId,
              requestedSince: since,
              earliestAvailableSeq: earliestSeq,
              replayComplete: false,
              message: `History before seq ${earliestSeq} is unavailable; replaying from seq ${earliestSeq}.`
            });
            if (!(await this.#sendReplayWithBackpressure(client, gapPayload, replayDeadline))) return;
          }
        }

        let cursor = since;
        while (true) {
          if (client.closed || ws.readyState !== WebSocket.OPEN) {
            this.#removeClient(client);
            return;
          }

          const batch = await this.fetchBallsBatchSince(matchId, cursor, this.replayBatchSize);
          if (client.closed || ws.readyState !== WebSocket.OPEN) {
            this.#removeClient(client);
            return;
          }

          if (!batch || batch.length === 0) break;

          let advanced = false;
          let sinceLastYield = 0;
          for (const ball of batch) {
            if (client.closed || ws.readyState !== WebSocket.OPEN) {
              this.#removeClient(client);
              return;
            }
            if (typeof ball.seq !== 'number' || ball.seq <= client.lastSentSeq) continue;

            const ballTs = ball.createdAt ? new Date(ball.createdAt).getTime() : Date.now();
            const payload = serializeBallMessage(ball, Number.isFinite(ballTs) ? ballTs : Date.now());
            if (!(await this.#sendReplayWithBackpressure(client, payload, replayDeadline))) return;
            client.lastSentSeq = ball.seq;
            cursor = ball.seq;
            replayedCount += 1;
            sinceLastYield += 1;
            advanced = true;

            // Yield periodically inside large batches so heartbeats/live broadcasts
            // are never starved even when bufferedAmount stays below the drain mark.
            if (sinceLastYield >= REPLAY_YIELD_EVERY) {
              sinceLastYield = 0;
              await new Promise((resolve) => setImmediate(resolve));
            }
          }

          // Stop if legacy single-shot fetcher was used, final partial batch reached,
          // or cursor made no forward progress.
          if (this.usingSingleShotReplay || batch.length < this.replayBatchSize || !advanced) {
            break;
          }

          // Yield to the event loop between batches so heartbeats/live broadcasts proceed.
          await new Promise((resolve) => setImmediate(resolve));
        }
      }

      // Step 5: Flush live events buffered during validation/replay (looping in
      // case more live events arrive while awaiting socket drain), de-duping by seq.
      while (client.buffer.length > 0) {
        const pending = client.buffer;
        client.buffer = [];
        for (const item of pending) {
          if (client.closed || ws.readyState !== WebSocket.OPEN) {
            this.#removeClient(client);
            return;
          }
          if (item.kind === 'ball') {
            if (item.seq <= client.lastSentSeq) continue;
            if (!(await this.#sendReplayWithBackpressure(client, item.payload, replayDeadline))) return;
            client.lastSentSeq = item.seq;
          } else {
            if (!(await this.#sendReplayWithBackpressure(client, item.payload, replayDeadline))) return;
          }
        }
      }

      // Step 6: Switch cleanly to live streaming mode.
      client.mode = 'live';
      const replayMs = Number((Number(process.hrtime.bigint() - replayStartedNs) / 1e6).toFixed(1));
      if (process.env.NODE_ENV !== 'test' && replayMs >= 1000) {
        logger.warn('ws_replay_slow', {
          matchId,
          since,
          sinceOmitted,
          replayedCount,
          replayMs,
          bufferedAmount: ws.bufferedAmount
        });
      }
    } catch (err) {
      logger.error('WebSocket replay handoff failed', {
        matchId,
        since,
        error: err instanceof Error ? err.message : String(err)
      });
      this.#removeClient(client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Replay failed');
      }
    }
  }

  /**
   * Synchronously serializes the ball ONCE and fans out the same string to
   * every socket in the match room. Never awaits anything slow.
   */
  broadcastBall(matchId, ball, serverTs = Date.now()) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const payload = serializeBallMessage(ball, serverTs);
    const fanOutStartNs = process.hrtime.bigint();
    let sentCount = 0;
    let maxBufferedAmount = 0;

    for (const client of Array.from(room)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        this.#removeClient(client);
        continue;
      }

      if (client.mode === 'buffering') {
        if (client.buffer.length >= this.maxBufferItems) {
          logger.warn('Terminating client: replay buffer overflow', { matchId });
          this.#removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.buffer.push({ kind: 'ball', seq: ball.seq, payload });
        continue;
      }

      if (ball.seq <= client.lastSentSeq) continue;
      if (client.ws.bufferedAmount > maxBufferedAmount) {
        maxBufferedAmount = client.ws.bufferedAmount;
      }
      if (this.#sendWithBackpressure(client, payload)) {
        client.lastSentSeq = ball.seq;
        sentCount += 1;
      }
    }

    const fanOutMs = Number((Number(process.hrtime.bigint() - fanOutStartNs) / 1e6).toFixed(1));
    this.lastFanOutStats = { matchId, seq: ball.seq, sentCount, fanOutMs, maxBufferedAmount };
    if (process.env.NODE_ENV !== 'test' && fanOutMs >= 50) {
      logger.warn('ws_fanout_slow', {
        matchId,
        seq: ball.seq,
        roomSize: room.size,
        sentCount,
        fanOutMs,
        maxBufferedAmount
      });
    }
  }

  /**
   * Broadcasts non-ball messages ("commentary", "leaderboard", "chat", "summary")
   * serialized once per message so ball-only clients can safely ignore them.
   */
  broadcastEvent(matchId, eventObj) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const payload = JSON.stringify(eventObj);

    for (const client of Array.from(room)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        this.#removeClient(client);
        continue;
      }

      if (client.mode === 'buffering') {
        if (client.buffer.length >= this.maxBufferItems) {
          this.#removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.buffer.push({ kind: 'event', payload });
        continue;
      }

      this.#sendWithBackpressure(client, payload);
    }
  }

  getClientCount(matchId) {
    if (matchId) return this.rooms.get(matchId)?.size ?? 0;
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  close() {
    clearInterval(this.heartbeatTimer);
    this.events.off('ball', this._onBall);
    this.events.off('commentary', this._onCommentary);
    this.events.off('leaderboard', this._onLeaderboard);
    this.events.off('chat', this._onChat);
    this.events.off('summary', this._onSummary);

    for (const room of this.rooms.values()) {
      for (const client of room) {
        client.closed = true;
        try {
          client.ws.close(1001, 'Server shutting down');
        } catch {
          // Ignore close error on shutdown.
        }
      }
    }
    this.rooms.clear();

    return new Promise((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}

export function attachWebSocketHub(server, options) {
  return new MatchWebSocketHub(server, options);
}
