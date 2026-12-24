import { EventEmitter } from 'node:events';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db/connect.js';
import { Ball, ensureAllIndexes, Match } from '../src/models/index.js';
import { seedAdminUser } from '../src/services/auth.js';
import {
  DEMO_MATCH_ID,
  getBallsBatchSince,
  REPLAY_BATCH_SIZE,
  seedMatches
} from '../src/services/matches.js';
import { MatchSimulator } from '../src/simulator/index.js';
import {
  attachWebSocketHub,
  parseSinceParam,
  WS_CLOSE_BAD_REQUEST,
  WS_CLOSE_UNKNOWN_MATCH
} from '../src/ws/hub.js';

function makeBall(seq) {
  return {
    id: `ball-${seq}`,
    matchId: 'demo',
    seq,
    innings: 1,
    over: Math.floor((seq - 1) / 6),
    ballInOver: ((seq - 1) % 6) + 1,
    legal: true,
    batter: 'Aarav Kulkarni',
    bowler: 'Sandeep Murthy',
    runsBat: 1,
    extras: 0,
    runs: 1,
    extraType: null,
    wicket: false,
    isWicket: false,
    wicketKind: null,
    createdAt: new Date().toISOString()
  };
}

function listenRandomPort(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr.port);
    });
  });
}

function waitForClose(ws) {
  return new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

function collectMessages(ws, predicate) {
  const received = [];
  return {
    received,
    done: new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`Timed out waiting for WS messages. Got ${received.length}: ${JSON.stringify(received.map((m) => m.seq ?? m.type))}`));
      }, 5000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        received.push(msg);
        if (predicate(received, msg)) {
          clearTimeout(timeout);
          resolve(received);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    })
  };
}

describe('WebSocket hub unit tests (Phase 3)', () => {
  it('parseSinceParam treats non-integers and negatives as 0', () => {
    expect(parseSinceParam(null)).toBe(0);
    expect(parseSinceParam('')).toBe(0);
    expect(parseSinceParam('abc')).toBe(0);
    expect(parseSinceParam('-5')).toBe(0);
    expect(parseSinceParam('1.5')).toBe(0);
    expect(parseSinceParam('0')).toBe(0);
    expect(parseSinceParam('42')).toBe(42);
  });

  it('mid-replay injection produces strictly ordered seqs with zero gaps and zero duplicates', async () => {
    let resolveReplay;
    const replayGate = new Promise((resolve) => {
      resolveReplay = resolve;
    });
    let replayStartedResolve;
    const replayStarted = new Promise((resolve) => {
      replayStartedResolve = resolve;
    });

    const events = new EventEmitter();
    const server = http.createServer();
    const hub = attachWebSocketHub(server, {
      events,
      matchExists: async (id) => id === 'demo',
      fetchBallsSince: async (_id, since) => {
        replayStartedResolve(since);
        await replayGate;
        return [makeBall(1), makeBall(2), makeBall(3)].filter((b) => b.seq > since);
      },
      heartbeatIntervalMs: 60_000
    });

    const port = await listenRandomPort(server);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const collector = collectMessages(ws, (msgs) => msgs.length >= 6);

    try {
      // Wait until the hub has entered fetchBallsSince (socket is in buffering mode).
      const passedSince = await replayStarted;
      expect(passedSince).toBe(0);

      // Inject live balls (including overlapping seq 3!) and a non-ball event WHILE replay is paused.
      events.emit('ball', { matchId: 'demo', ball: makeBall(3), serverTs: Date.now() });
      events.emit('ball', { matchId: 'demo', ball: makeBall(4), serverTs: Date.now() });
      events.emit('commentary', { matchId: 'demo', seq: 4, lang: 'en', text: 'Single taken.' });
      events.emit('ball', { matchId: 'demo', ball: makeBall(5), serverTs: Date.now() });

      // Now let the DB replay finish.
      resolveReplay();

      const msgs = await collector.done;
      const ballMsgs = msgs.filter((m) => m.type === 'ball');
      const commentaryMsgs = msgs.filter((m) => m.type === 'commentary');

      expect(ballMsgs.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
      for (const bm of ballMsgs) {
        expect(bm.type).toBe('ball');
        expect(typeof bm.serverTs).toBe('number');
        expect(bm.runs).toBe(bm.runsBat + bm.extras);
        expect(bm.isWicket).toBe(bm.wicket);
      }
      expect(commentaryMsgs).toEqual([
        { type: 'commentary', seq: 4, lang: 'en', text: 'Single taken.' }
      ]);
    } finally {
      ws.close();
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('omitting since sends NO history and streams only live balls (since omitted = live only)', async () => {
    const events = new EventEmitter();
    let replayCalls = 0;
    let existsResolve;
    const existsGate = new Promise((resolve) => {
      existsResolve = resolve;
    });
    let existsStartedResolve;
    const existsStarted = new Promise((resolve) => {
      existsStartedResolve = resolve;
    });

    const server = http.createServer();
    const hub = attachWebSocketHub(server, {
      events,
      matchExists: async (id) => {
        existsStartedResolve(id);
        await existsGate;
        return id === 'demo';
      },
      fetchBallsSince: async () => {
        replayCalls += 1;
        return [makeBall(1), makeBall(2), makeBall(3)];
      },
      heartbeatIntervalMs: 60_000
    });

    const port = await listenRandomPort(server);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`);
    const collector = collectMessages(ws, (msgs) => msgs.length >= 2);

    try {
      await existsStarted;
      // Live ball emitted during matchExists check is buffered and delivered in order.
      events.emit('ball', { matchId: 'demo', ball: makeBall(4), serverTs: Date.now() });
      existsResolve();
      await new Promise((r) => setTimeout(r, 30));
      events.emit('ball', { matchId: 'demo', ball: makeBall(5), serverTs: Date.now() });

      const msgs = await collector.done;
      expect(replayCalls).toBe(0);
      expect(msgs.map((m) => m.seq)).toEqual([4, 5]);
    } finally {
      ws.close();
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('replay waits for socket drain instead of terminating a healthy client (2,000 balls)', async () => {
    const totalBalls = 2000;
    const server = http.createServer();
    const allBalls = Array.from({ length: totalBalls }, (_, i) => makeBall(i + 1));
    let simulatedBuffered = 0;
    let drainWaits = 0;

    const hub = attachWebSocketHub(server, {
      matchExists: async () => true,
      replayBatchSize: 500,
      replayHighWaterMark: 1024,
      maxBufferedAmount: 512, // lower than simulated spike to prove replay waits instead of killing!
      replayDrainTimeoutMs: 10_000,
      fetchBallsBatchSince: async (_id, since, batchSize) => {
        return allBalls.filter((b) => b.seq > since).slice(0, batchSize);
      },
      heartbeatIntervalMs: 60_000
    });

    // Simulate periodic buffer spikes above maxBufferedAmount that drain after 15ms.
    const origAttach = hub.wss.listeners('connection')[0];
    hub.wss.removeAllListeners('connection');
    hub.wss.on('connection', (ws, req) => {
      Object.defineProperty(ws, 'bufferedAmount', {
        get: () => simulatedBuffered,
        configurable: true
      });
      const origSend = ws.send.bind(ws);
      let sent = 0;
      ws.send = (data, ...rest) => {
        sent += 1;
        if (sent === 300 || sent === 1100 || sent === 1700) {
          simulatedBuffered = 2 * 1024 * 1024;
          drainWaits += 1;
          setTimeout(() => {
            simulatedBuffered = 0;
            ws._socket?.emit('drain');
          }, 15);
        }
        return origSend(data, ...rest);
      };
      origAttach(ws, req);
    });

    const port = await listenRandomPort(server);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

    try {
      const received = [];
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out after ${received.length}/${totalBalls} balls`));
        }, 10_000);
        ws.on('message', (raw) => {
          received.push(JSON.parse(raw.toString()));
          if (received.length >= totalBalls) {
            clearTimeout(timeout);
            resolve();
          }
        });
        ws.on('close', (code) => {
          if (received.length < totalBalls) {
            clearTimeout(timeout);
            reject(new Error(`Closed early with code=${code} after ${received.length}/${totalBalls} balls`));
          }
        });
        ws.on('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });

      expect(drainWaits).toBeGreaterThanOrEqual(3);
      expect(received.length).toBe(totalBalls);
      for (let i = 0; i < totalBalls; i++) {
        expect(received[i].type).toBe('ball');
        expect(received[i].seq).toBe(i + 1);
      }
    } finally {
      ws.close();
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  }, 15_000);

  it('replay enforces a single overall deadline and closes stalled clients with 4008', async () => {
    const server = http.createServer();
    const hub = attachWebSocketHub(server, {
      matchExists: async () => true,
      replayHighWaterMark: 100,
      replayDrainTimeoutMs: 120,
      fetchBallsBatchSince: async () => [makeBall(1), makeBall(2), makeBall(3)],
      heartbeatIntervalMs: 60_000
    });

    const origAttach = hub.wss.listeners('connection')[0];
    hub.wss.removeAllListeners('connection');
    hub.wss.on('connection', (ws, req) => {
      // Permanently stuck buffer above replayHighWaterMark (never drains).
      Object.defineProperty(ws, 'bufferedAmount', {
        get: () => 512 * 1024,
        configurable: true
      });
      origAttach(ws, req);
    });

    const port = await listenRandomPort(server);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

    try {
      const started = Date.now();
      const closeInfo = await waitForClose(ws);
      const elapsed = Date.now() - started;
      expect(closeInfo.code).toBe(4008);
      expect(elapsed).toBeGreaterThanOrEqual(100);
      expect(elapsed).toBeLessThan(2000);
      expect(hub.getClientCount('demo')).toBe(0);
    } finally {
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('closes with clear codes for missing (4000) and unknown (4004) matchId', async () => {
    const server = http.createServer();
    const hub = attachWebSocketHub(server, {
      matchExists: async (id) => id === 'demo',
      fetchBallsSince: async () => [],
      heartbeatIntervalMs: 60_000
    });
    const port = await listenRandomPort(server);

    try {
      const missingWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const missingClose = await waitForClose(missingWs);
      expect(missingClose.code).toBe(WS_CLOSE_BAD_REQUEST);

      const unknownWs = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=nope&since=0`);
      const unknownClose = await waitForClose(unknownWs);
      expect(unknownClose.code).toBe(WS_CLOSE_UNKNOWN_MATCH);
    } finally {
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('treats non-integer since as 0 and replays from ball 1', async () => {
    const server = http.createServer();
    const hub = attachWebSocketHub(server, {
      matchExists: async () => true,
      fetchBallsSince: async (_id, since) => [makeBall(1), makeBall(2)].filter((b) => b.seq > since),
      heartbeatIntervalMs: 60_000
    });
    const port = await listenRandomPort(server);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=not-a-number`);

    try {
      const msgs = await collectMessages(ws, (arr) => arr.length >= 2).done;
      expect(msgs.map((m) => m.seq)).toEqual([1, 2]);
    } finally {
      ws.close();
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('terminates clients exceeding maxBufferedAmount backpressure limit', async () => {
    const server = http.createServer();
    const events = new EventEmitter();
    const hub = attachWebSocketHub(server, {
      events,
      matchExists: async () => true,
      fetchBallsSince: async () => [],
      maxBufferedAmount: 0,
      heartbeatIntervalMs: 60_000
    });
    const port = await listenRandomPort(server);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

    try {
      await new Promise((r) => ws.once('open', r));
      await new Promise((r) => setTimeout(r, 30));

      // Force bufferedAmount above threshold on the server-side socket.
      const room = hub.rooms.get('demo');
      const [serverClient] = room;
      Object.defineProperty(serverClient.ws, 'bufferedAmount', {
        get: () => 2 * 1024 * 1024,
        configurable: true
      });

      const closePromise = waitForClose(ws);
      events.emit('ball', { matchId: 'demo', ball: makeBall(1), serverTs: Date.now() });
      await closePromise;
      expect(hub.getClientCount('demo')).toBe(0);
    } finally {
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  });

  it('terminates unresponsive clients on heartbeat timeout', async () => {
    const server = http.createServer();
    const hub = attachWebSocketHub(server, {
      matchExists: async () => true,
      fetchBallsSince: async () => [],
      heartbeatIntervalMs: 80
    });
    const port = await listenRandomPort(server);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);

    try {
      await new Promise((r) => ws.once('open', r));
      await new Promise((r) => setTimeout(r, 20));
      const [serverClient] = hub.rooms.get('demo');
      // Suppress automatic pong response on the server client's ping handler.
      ws.pong = () => {};
      serverClient.ws.removeAllListeners('pong');
      serverClient.isAlive = false;

      await waitForClose(ws);
      expect(hub.getClientCount('demo')).toBe(0);
    } finally {
      await hub.close();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('WebSocket hub integration with Express + MongoDB + Simulator (Phase 3)', () => {
  let mongod;
  let server;
  let hub;
  let port;
  let sim;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-chars';
    resetConfigCache();

    await connectDb(process.env.MONGODB_URI);
    await ensureAllIndexes();
    await seedAdminUser();
    await seedMatches();

    const app = createApp();
    server = http.createServer(app);
    hub = attachWebSocketHub(server, { heartbeatIntervalMs: 20_000 });
    port = await listenRandomPort(server);
    sim = new MatchSimulator({ matchId: DEMO_MATCH_ID, intervalMs: 5000 });
  });

  afterAll(async () => {
    sim?.stop();
    if (hub) await hub.close();
    if (server) await new Promise((r) => server.close(r));
    await disconnectDb();
    if (mongod) await mongod.stop();
  });

  it('replays stored balls first, streams live balls, and handles reconnect catch-up', async () => {
    // Emit 2 historical balls before anyone connects.
    await sim.step();
    await sim.step();

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const replayAndLive = collectMessages(ws1, (msgs) => msgs.filter((m) => m.type === 'ball').length >= 4);

    await new Promise((r) => ws1.once('open', r));
    // Emit 2 live balls while ws1 is connected.
    await sim.step();
    await sim.step();

    const msgs1 = await replayAndLive.done;
    expect(msgs1.filter((m) => m.type === 'ball').map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    ws1.close();
    await waitForClose(ws1);

    // Emit 2 more while disconnected.
    await sim.step();
    await sim.step();

    // Reconnect with since=4 and verify catch-up of 5 and 6 with zero duplicates.
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=4`);
    const catchup = collectMessages(ws2, (msgs) => msgs.length >= 2);
    const msgs2 = await catchup.done;
    expect(msgs2.map((m) => m.seq)).toEqual([5, 6]);
    ws2.close();
  });

  it('streams replay in batches of 500 (>500 balls) with zero gaps and strict order', async () => {
    const batchMatchId = 'batched-replay';
    const totalBalls = 1250;
    await Match.create({
      _id: batchMatchId,
      title: 'Batched Replay Match',
      teams: {
        teamA: 'A',
        teamB: 'B',
        teamAShort: 'A',
        teamBShort: 'B',
        innings1Team: 'A',
        innings2Team: 'B'
      },
      status: 'live',
      format: 20,
      lastSeq: totalBalls,
      cycle: 1,
      currentInnings: 1
    });

    const bulk = Array.from({ length: totalBalls }, (_, i) => {
      const seq = i + 1;
      return {
        matchId: batchMatchId,
        seq,
        cycle: 1,
        innings: 1,
        over: Math.floor(i / 6),
        ballInOver: (i % 6) + 1,
        legal: true,
        batter: 'Aarav Kulkarni',
        bowler: 'Sandeep Murthy',
        runsBat: seq % 4,
        extras: 0,
        extraType: null,
        wicket: false
      };
    });
    await Ball.insertMany(bulk, { ordered: true });

    const batchCalls = [];
    const batchServer = http.createServer();
    const batchHub = attachWebSocketHub(batchServer, {
      heartbeatIntervalMs: 60_000,
      replayBatchSize: REPLAY_BATCH_SIZE,
      fetchBallsBatchSince: async (matchId, since, size) => {
        const res = await getBallsBatchSince(matchId, since, size);
        batchCalls.push({ since, size, returned: res.length });
        return res;
      }
    });
    const batchPort = await listenRandomPort(batchServer);
    const ws = new WebSocket(`ws://127.0.0.1:${batchPort}/ws?matchId=${batchMatchId}&since=0`);

    try {
      const msgs = await collectMessages(ws, (arr) => arr.length >= totalBalls).done;
      expect(msgs.length).toBe(totalBalls);
      for (let i = 0; i < totalBalls; i++) {
        expect(msgs[i].type).toBe('ball');
        expect(msgs[i].seq).toBe(i + 1);
      }
      expect(batchCalls).toEqual([
        { since: 0, size: 500, returned: 500 },
        { since: 500, size: 500, returned: 500 },
        { since: 1000, size: 500, returned: 250 }
      ]);
    } finally {
      ws.close();
      await batchHub.close();
      await new Promise((r) => batchServer.close(r));
    }
  });
});
