import { WebSocket, WebSocketServer } from 'ws';
import { matchEvents } from '../events.js';
import { logger } from '../logger.js';
import { Match } from '../models/index.js';
import { getBallsBatchSince, REPLAY_BATCH_SIZE } from '../services/matches.js';

export const WS_CLOSE_BAD_REQUEST = 4000;
export const WS_CLOSE_UNKNOWN_MATCH = 4004;
export const WS_CLOSE_BACKPRESSURE = 4008;

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MiB
const DEFAULT_MAX_BUFFER_ITEMS = 1000;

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
 * 1. Parse `matchId` and `since` (non-integer -> 0). Close 4000 if no matchId.
 * 2. Register socket in the match room IMMEDIATELY in `mode: "buffering"` with
 *    `buffer: []` and `lastSentSeq: since` so NO live event emitted while we
 *    query MongoDB can be lost.
 * 3. Verify match exists (close 4004 if unknown) and fetch all DB balls with
 *    `seq > since` ordered ascending.
 * 4. Send each replayed ball whose `seq > lastSentSeq`, advancing `lastSentSeq`.
 * 5. Flush `buffer`: for ball messages, skip any `seq <= lastSentSeq` (de-dupe
 *    overlap between DB replay and live buffer), send the rest in order, and
 *    advance `lastSentSeq`. Non-ball messages are forwarded in order.
 * 6. Clear `buffer` and switch `mode` to `"live"`.
 */
export class MatchWebSocketHub {
  /**
   * @param {import('node:http').Server} server
   * @param {{
   *   path?: string,
   *   heartbeatIntervalMs?: number,
   *   maxBufferedAmount?: number,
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
    this.maxBufferItems = options.maxBufferItems ?? DEFAULT_MAX_BUFFER_ITEMS;
    this.replayBatchSize = options.replayBatchSize ?? REPLAY_BATCH_SIZE;
    this.matchExists = options.matchExists || defaultMatchExists;
    this.fetchBallsBatchSince =
      options.fetchBallsBatchSince ||
      (options.fetchBallsSince
        ? async (matchId, since) => options.fetchBallsSince(matchId, since)
        : defaultFetchBallsBatchSince);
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
    this._onBall = ({ matchId, ball, serverTs }) => {
      this.broadcastBall(matchId, ball, serverTs);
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
    this._onLeaderboard = ({ matchId, leaderboard }) => {
      this.broadcastEvent(matchId, { type: 'leaderboard', leaderboard });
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

  async #handleConnection(ws, req) {
    let matchId = '';
    let since = 0;

    try {
      const url = new URL(req.url || '/', 'http://localhost');
      matchId = (url.searchParams.get('matchId') || '').trim();
      since = parseSinceParam(url.searchParams.get('since'));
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

      // Step 3 & 4: Stream missed balls in bounded cursor batches of 500,
      // respecting backpressure and yielding between batches so live traffic
      // and heartbeats are never starved.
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
        for (const ball of batch) {
          if (client.closed || ws.readyState !== WebSocket.OPEN) {
            this.#removeClient(client);
            return;
          }
          if (typeof ball.seq !== 'number' || ball.seq <= client.lastSentSeq) continue;

          const ballTs = ball.createdAt ? new Date(ball.createdAt).getTime() : Date.now();
          const payload = serializeBallMessage(ball, Number.isFinite(ballTs) ? ballTs : Date.now());
          if (!this.#sendWithBackpressure(client, payload)) return;
          client.lastSentSeq = ball.seq;
          cursor = ball.seq;
          advanced = true;
        }

        // Stop if legacy single-shot fetcher was used, final partial batch reached,
        // or cursor made no forward progress.
        if (this.usingSingleShotReplay || batch.length < this.replayBatchSize || !advanced) {
          break;
        }

        // Yield to the event loop between batches so heartbeats/live broadcasts proceed.
        await new Promise((resolve) => setImmediate(resolve));
      }

      // Step 5: Flush live events buffered during replay, de-duping balls by seq.
      // Loop until buffer is empty (send is synchronous, so a single drain suffices).
      const pending = client.buffer;
      client.buffer = [];
      for (const item of pending) {
        if (client.closed || ws.readyState !== WebSocket.OPEN) {
          this.#removeClient(client);
          return;
        }
        if (item.kind === 'ball') {
          if (item.seq <= client.lastSentSeq) continue;
          if (!this.#sendWithBackpressure(client, item.payload)) return;
          client.lastSentSeq = item.seq;
        } else {
          if (!this.#sendWithBackpressure(client, item.payload)) return;
        }
      }

      // Step 6: Switch cleanly to live streaming mode.
      client.mode = 'live';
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
      if (this.#sendWithBackpressure(client, payload)) {
        client.lastSentSeq = ball.seq;
        sentCount += 1;
      }
    }

    const fanOutMs = Number(process.hrtime.bigint() - fanOutStartNs) / 1e6;
    this.lastFanOutStats = { matchId, seq: ball.seq, sentCount, fanOutMs };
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
