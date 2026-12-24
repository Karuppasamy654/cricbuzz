import http from 'node:http';
import express from 'express';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db/connect.js';
import { AppError } from '../src/errors.js';
import { matchEvents } from '../src/events.js';
import { createRateLimiter } from '../src/middleware/rateLimit.js';
import { ChatMessage, ensureAllIndexes } from '../src/models/index.js';
import { createChatRouter } from '../src/routes/chat.js';
import { seedAdminUser } from '../src/services/auth.js';
import { DEMO_MATCH_ID, seedMatches } from '../src/services/matches.js';
import { escapeHtml, runModerationPipeline } from '../src/services/moderation.js';
import { attachWebSocketHub } from '../src/ws/hub.js';

function listenRandomPort(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

describe('Rate limiter middleware (unit)', () => {
  it('enforces sliding window, Retry-After, independent keys, and expires entries', () => {
    vi.useFakeTimers();
    try {
      const limiter = createRateLimiter({
        windowMs: 10_000,
        max: 5,
        keyFn: (req) => req.userId
      });

      const call = (userId) => {
        const res = {
          statusCode: 200,
          headers: {},
          body: null,
          set(k, v) {
            this.headers[k] = v;
          },
          status(code) {
            this.statusCode = code;
            return this;
          },
          json(data) {
            this.body = data;
            return this;
          }
        };
        let nextCalled = false;
        limiter({ userId }, res, () => {
          nextCalled = true;
        });
        return { nextCalled, res };
      };

      for (let i = 0; i < 5; i++) {
        expect(call('u1').nextCalled).toBe(true);
      }
      const blocked = call('u1');
      expect(blocked.nextCalled).toBe(false);
      expect(blocked.res.statusCode).toBe(429);
      expect(Number(blocked.res.headers['Retry-After'])).toBeGreaterThanOrEqual(1);

      // Independent user is unaffected.
      expect(call('u2').nextCalled).toBe(true);

      // After 10s window elapses + cleanup interval ticks, u1 can send again.
      vi.advanceTimersByTime(10_500);
      expect(call('u1').nextCalled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Moderation pipeline & XSS escape helper (unit)', () => {
  it('blocks invalid, English abuse, Hinglish abuse, link floods, and spam locally', async () => {
    expect((await runModerationPipeline('')).allowed).toBe(false);
    expect((await runModerationPipeline('   ')).allowed).toBe(false);
    expect((await runModerationPipeline(123)).allowed).toBe(false);
    expect((await runModerationPipeline('a'.repeat(501))).allowed).toBe(false);

    expect((await runModerationPipeline('you are an idiot')).allowed).toBe(false);
    expect((await runModerationPipeline('chutiya player')).allowed).toBe(false);
    expect((await runModerationPipeline('free money click here now')).allowed).toBe(false);
    expect(
      (await runModerationPipeline('check https://a.com and https://b.com now')).allowed
    ).toBe(false);
    expect((await runModerationPipeline('gooooooooooooooal')).allowed).toBe(false);
  });

  it('uses AI moderation result when local checks pass', async () => {
    const blocked = await runModerationPipeline('subtle hostile comment', {
      aiModerator: async () => ({ allowed: false, reason: 'Harassment detected' }),
      timeoutMs: 500
    });
    expect(blocked).toEqual({
      allowed: false,
      reason: 'Harassment detected',
      stage: 'ai',
      fallback: false
    });

    const allowed = await runModerationPipeline('What a cover drive!', {
      aiModerator: async () => ({ allowed: true, reason: '' }),
      timeoutMs: 500
    });
    expect(allowed).toEqual({
      allowed: true,
      reason: null,
      stage: 'ai',
      fallback: false
    });
  });

  it('fails open on AI timeout/error/malformed JSON while keeping local blocks active', async () => {
    const timedOut = await runModerationPipeline('Nice yorker!', {
      aiModerator: () => new Promise((r) => setTimeout(() => r({ allowed: false, reason: 'late' }), 500)),
      timeoutMs: 40
    });
    expect(timedOut.allowed).toBe(true);
    expect(timedOut.fallback).toBe(true);

    const errored = await runModerationPipeline('Great six!', {
      aiModerator: async () => {
        throw new Error('upstream 503');
      },
      timeoutMs: 200
    });
    expect(errored.allowed).toBe(true);
    expect(errored.fallback).toBe(true);

    const malformed = await runModerationPipeline('Superb fielding!', {
      aiModerator: async () => ({ unexpected: 'shape' }),
      timeoutMs: 200
    });
    expect(malformed.allowed).toBe(true);
    expect(malformed.fallback).toBe(true);

    // Local deterministic filter STILL blocks even if AI throws!
    const localStillBlocks = await runModerationPipeline('you total moron', {
      aiModerator: async () => {
        throw new Error('AI is down');
      },
      timeoutMs: 200
    });
    expect(localStillBlocks.allowed).toBe(false);
    expect(localStillBlocks.stage).toBe('local');
  });

  it('escapeHtml neutralizes HTML and JS injection strings', () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
    );
    expect(escapeHtml(`<img src=x onerror='alert(1)'> & more`)).toBe(
      '&lt;img src=x onerror=&#39;alert(1)&#39;&gt; &amp; more'
    );
  });
});

describe('Fan Chat contract, rate limit, moderation, XSS & WS tests (Phase 5)', () => {
  let mongod;
  let app;
  let server;
  let hub;
  let port;
  let fan1;
  let fan2;
  let fan3;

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

    app = createApp();
    server = http.createServer(app);
    hub = attachWebSocketHub(server, { heartbeatIntervalMs: 60_000 });
    port = await listenRandomPort(server);

    const signup = async (email, name) => {
      const res = await request(app).post('/api/auth/signup').send({
        email,
        password: 'Password123!',
        name
      });
      return res.body;
    };

    fan1 = await signup('chat1@example.com', 'Chat Fan One');
    fan2 = await signup('chat2@example.com', 'Chat Fan Two');
    fan3 = await signup('chat3@example.com', 'Chat Fan Three');
  });

  afterAll(async () => {
    if (hub) await hub.close();
    if (server) await new Promise((r) => server.close(r));
    await disconnectDb();
    if (mongod) await mongod.stop();
  });

  it('enforces 401 auth, 404 unknown match, and 400 Zod validation', async () => {
    expect((await request(app).post('/api/matches/demo/chat').send({ text: 'Hi' })).status).toBe(401);
    expect((await request(app).get('/api/matches/nope/chat')).status).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/matches/nope/chat')
          .set('Authorization', `Bearer ${fan1.token}`)
          .send({ text: 'Hi' })
      ).status
    ).toBe(404);

    // Validation cases
    for (const badBody of [
      {},
      { text: '' },
      { text: '    ' },
      { text: 'x'.repeat(501) },
      { text: { $ne: null } }
    ]) {
      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan1.token}`)
        .send(badBody);
      expect(res.status).toBe(400);
    }

    expect((await request(app).get('/api/matches/demo/chat?limit=0')).status).toBe(400);
    expect((await request(app).get('/api/matches/demo/chat?limit=abc')).status).toBe(400);
  });

  it('blocks abusive messages with 422 without saving or broadcasting (local & AI)', async () => {
    const broadcasts = [];
    const onChat = (evt) => broadcasts.push(evt);
    matchEvents.on('chat', onChat);

    try {
      const countBefore = await ChatMessage.countDocuments({ matchId: DEMO_MATCH_ID });
      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan2.token}`)
        .send({ text: 'you are an idiot' });

      expect(res.status).toBe(422);
      expect(res.body.error).toBeTruthy();
      expect(res.body.reason).toBeTruthy();
      expect(await ChatMessage.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(countBefore);
      expect(broadcasts.length).toBe(0);

      // AI moderation block test via isolated router with custom aiModerator.
      const aiApp = express();
      aiApp.use(express.json());
      aiApp.use(
        '/api/matches/:id',
        createChatRouter({
          moderationOptions: {
            aiModerator: async () => ({ allowed: false, reason: 'AI flagged toxicity' }),
            timeoutMs: 200
          }
        })
      );
      aiApp.use((err, _req, res, _next) => {
        if (err instanceof AppError) {
          res.status(err.statusCode).json({ error: err.message, reason: err.reason });
          return;
        }
        res.status(500).json({ error: 'internal' });
      });

      const aiRes = await request(aiApp)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan2.token}`)
        .send({ text: 'sneaky toxic text' });
      expect(aiRes.status).toBe(422);
      expect(aiRes.body.reason).toBe('AI flagged toxicity');
      expect(await ChatMessage.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(countBefore);
      expect(broadcasts.length).toBe(0);
    } finally {
      matchEvents.off('chat', onChat);
    }
  });

  it('persists before broadcasting {type:"chat"}, returns safe user fields, handles XSS safely, and orders history', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${DEMO_MATCH_ID}&since=0`);
    const received = [];
    let persistedBeforeWs = false;

    const wsReady = new Promise((resolve) => ws.once('open', resolve));
    ws.on('message', async (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'chat') {
        const dbDoc = await ChatMessage.findById(msg.message.id).lean();
        persistedBeforeWs = Boolean(dbDoc);
        received.push(msg);
      }
    });

    await wsReady;
    await new Promise((r) => setTimeout(r, 30));

    try {
      const m1 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan2.token}`)
        .send({ text: 'First legal shot!' });
      expect(m1.status).toBe(201);
      expect(m1.body.message).toMatchObject({
        matchId: DEMO_MATCH_ID,
        userId: fan2.user.id,
        userName: fan2.user.name,
        text: 'First legal shot!'
      });
      expect(m1.body.message.id).toBeTruthy();
      expect(m1.body.message.createdAt).toBeTruthy();
      expect(m1.body.message.email).toBeUndefined();
      expect(m1.body.message.passwordHash).toBeUndefined();

      // XSS payload stored inertly as plain text and returned as JSON with nosniff.
      const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
      const m2 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan2.token}`)
        .send({ text: xssPayload });
      expect(m2.status).toBe(201);
      expect(m2.headers['x-content-type-options']).toBe('nosniff');
      expect(m2.headers['content-type']).toMatch(/application\/json/);
      expect(m2.body.message.text).toBe(xssPayload);

      const m3 = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan2.token}`)
        .send({ text: 'Third message!' });
      expect(m3.status).toBe(201);

      await new Promise((r) => setTimeout(r, 80));
      expect(received.length).toBe(3);
      expect(persistedBeforeWs).toBe(true);
      expect(received[0].type).toBe('chat');
      expect(received[0].message.text).toBe('First legal shot!');
      expect(received[0].message.userEmail).toBeUndefined();

      // GET /chat?limit=2 returns the 2 most recent messages oldest -> newest.
      const hist = await request(app).get('/api/matches/demo/chat?limit=2');
      expect(hist.status).toBe(200);
      expect(hist.body.messages.map((m) => m.text)).toEqual([xssPayload, 'Third message!']);
      for (const msg of hist.body.messages) {
        expect(msg.email).toBeUndefined();
        expect(msg.passwordHash).toBeUndefined();
      }
    } finally {
      ws.close();
    }
  });

  it('enforces concurrent per-user rate limit (5/10s -> 429 + Retry-After) independently per user', async () => {
    const burst = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan3.token}`)
          .send({ text: `Burst message ${idx + 1}` })
      )
    );

    const ok = burst.filter((r) => r.status === 201);
    const limited = burst.filter((r) => r.status === 429);
    expect(ok.length).toBe(5);
    expect(limited.length).toBe(5);
    for (const r of limited) {
      expect(Number(r.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    }

    // fan1 still has full independent quota.
    const otherUserRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({ text: 'Independent user passes!' });
    expect(otherUserRes.status).toBe(201);
  });
});
