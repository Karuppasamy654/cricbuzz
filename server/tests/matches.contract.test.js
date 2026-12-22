import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { getConfig, resetConfigCache } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db/connect.js';
import { matchEvents } from '../src/events.js';
import { Ball, ensureAllIndexes, Match, OverResult } from '../src/models/index.js';
import { seedAdminUser } from '../src/services/auth.js';
import {
  appendBallAtomic,
  CLASSIC_MATCH_ID,
  DEMO_MATCH_ID,
  MAX_BALLS_LIMIT,
  pruneOldCycles,
  reconcileLastSeq,
  seedMatches
} from '../src/services/matches.js';
import { MatchSimulator } from '../src/simulator/index.js';

let mongod;
let app;
let fanToken;
let adminToken;

describe('Matches, balls, simulator & atomic seq contract (Phase 2)', () => {
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create({
      instance: { launchTimeout: 60000 }
    });
    process.env.NODE_ENV = 'test';
    process.env.MONGODB_URI = mongod.getUri();
    process.env.JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-chars';
    process.env.ADMIN_EMAIL = 'admin@krikbuzz.local';
    process.env.ADMIN_PASSWORD = 'ChangeMeAdmin123!';
    process.env.ADMIN_NAME = 'Match Admin';
    resetConfigCache();

    await connectDb(process.env.MONGODB_URI);
    await ensureAllIndexes();
    await seedAdminUser();
    await seedMatches();
    app = createApp();

    const fanRes = await request(app).post('/api/auth/signup').send({
      email: 'phase2fan@example.com',
      password: 'FanPassword123!',
      name: 'Phase2 Fan'
    });
    fanToken = fanRes.body.token;

    const cfg = getConfig();
    const adminRes = await request(app).post('/api/auth/login').send({
      email: cfg.ADMIN_EMAIL,
      password: cfg.ADMIN_PASSWORD
    });
    adminToken = adminRes.body.token;
  });

  afterAll(async () => {
    await disconnectDb();
    if (mongod) await mongod.stop();
  });

  it('GET /api/matches returns demo (live) and a second completed match', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.matches)).toBe(true);
    expect(res.body.matches.length).toBeGreaterThanOrEqual(2);

    const demo = res.body.matches.find((m) => m.id === DEMO_MATCH_ID);
    const classic = res.body.matches.find((m) => m.id === CLASSIC_MATCH_ID);
    expect(demo).toBeTruthy();
    expect(demo.id).toBe(DEMO_MATCH_ID);
    expect(demo.status).toBe('live');
    expect(demo.teams.teamA).toBeTruthy();
    expect(demo.score).toMatchObject({ innings: 1, runs: 0, wickets: 0, overs: '0.0' });

    expect(classic).toBeTruthy();
    expect(classic.id).toBe(CLASSIC_MATCH_ID);
    expect(classic.status).toBe('completed');
    expect(classic.resultText).toBeTruthy();
    expect(classic.score).toBeTruthy();

    for (const m of res.body.matches) {
      expect(typeof m.id).toBe('string');
      expect(m.status).toBeTruthy();
      expect(m.teams).toBeTruthy();
      expect(m.score).toBeTruthy();
    }
  });

  it('GET /api/matches/:id/balls enforces 404 unknown match and 400 invalid since', async () => {
    expect((await request(app).get('/api/matches/does-not-exist/balls')).status).toBe(404);
    expect((await request(app).get('/api/matches/demo/balls?since=-1')).status).toBe(400);
    expect((await request(app).get('/api/matches/demo/balls?since=abc')).status).toBe(400);
    expect((await request(app).get('/api/matches/classic-1/balls?since=0')).body.balls.length).toBe(13);
  });

  it('POST /api/matches/:id/simulate enforces auth (401), role (403), 404, 400', async () => {
    expect((await request(app).post('/api/matches/demo/simulate')).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${fanToken}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/matches/unknown-match/simulate')
          .set('Authorization', `Bearer ${adminToken}`)
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/matches/classic-1/simulate')
          .set('Authorization', `Bearer ${adminToken}`)
      ).status
    ).toBe(400);
  });

  it('admin simulate emits balls persisted before EventEmitter broadcast, with strictly increasing seq', async () => {
    const eventsSeen = [];
    const onBall = async (evt) => {
      // Verify persistence happened BEFORE broadcast.
      const found = await Ball.findOne({ matchId: evt.matchId, seq: evt.ball.seq }).lean();
      eventsSeen.push({ seq: evt.ball.seq, persistedBeforeBroadcast: Boolean(found) });
    };
    matchEvents.on('ball', onBall);

    try {
      const step1 = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step' });
      expect(step1.status).toBe(200);
      expect(step1.body.emittedCount).toBe(1);
      expect(step1.body.balls[0].seq).toBe(1);

      const ff = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'fast_forward', count: 6 });
      expect(ff.status).toBe(200);
      expect(ff.body.emittedCount).toBe(6);
      expect(ff.body.balls.map((b) => b.seq)).toEqual([2, 3, 4, 5, 6, 7]);

      // Wait briefly for async DB checks inside listener.
      await new Promise((r) => setTimeout(r, 50));
      expect(eventsSeen.every((e) => e.persistedBeforeBroadcast)).toBe(true);
      expect(eventsSeen.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);

      // Check GET /balls?since=3
      const sinceRes = await request(app).get('/api/matches/demo/balls?since=3');
      expect(sinceRes.status).toBe(200);
      expect(sinceRes.body.balls.map((b) => b.seq)).toEqual([4, 5, 6, 7]);

      // Restart cycle keeps seq strictly increasing!
      const restartRes = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'restart' });
      expect(restartRes.status).toBe(200);
      expect(restartRes.body.cycle).toBe(2);
      expect(restartRes.body.lastSeq).toBe(7);
      expect(restartRes.body.match.scorecard.runs).toBe(0);

      // Next emitted ball gets seq 8 in cycle 2.
      const afterRestart = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step' });
      expect(afterRestart.status).toBe(200);
      expect(afterRestart.body.balls[0].seq).toBe(8);
      expect(afterRestart.body.balls[0].cycle).toBe(2);

      // GET /balls?since=0 still returns all 8 balls gap-free in order with aliases!
      const allBalls = await request(app).get('/api/matches/demo/balls');
      expect(allBalls.body.balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      for (const b of allBalls.body.balls) {
        expect(typeof b.id).toBe('string');
        expect(b.runs).toBe(b.runsBat + b.extras);
        expect(b.isWicket).toBe(b.wicket);
        expect(b).toHaveProperty('innings');
        expect(b).toHaveProperty('over');
        expect(b).toHaveProperty('ballInOver');
        expect(b).toHaveProperty('legal');
        expect(b).toHaveProperty('batter');
        expect(b).toHaveProperty('bowler');
        expect(b).toHaveProperty('runsBat');
        expect(b).toHaveProperty('extras');
        expect(b).toHaveProperty('extraType');
        expect(b).toHaveProperty('wicket');
        expect(b).toHaveProperty('wicketKind');
      }
    } finally {
      matchEvents.off('ball', onBall);
    }
  });

  it('simulator resumes seamlessly from DB state across instances', async () => {
    const freshSim = new MatchSimulator({ matchId: DEMO_MATCH_ID, intervalMs: 5000 });
    const ball = await freshSim.step();
    expect(ball.seq).toBe(9);
    expect(ball.cycle).toBe(2);
    expect(ball.innings).toBe(1);
  });

  it('concurrent appendBallAtomic calls allocate unique gap-free seqs', async () => {
    const testMatchId = 'race-seq-test';
    await Match.create({
      _id: testMatchId,
      title: 'Race Seq Test',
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
      lastSeq: 0,
      cycle: 1,
      currentInnings: 1
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        appendBallAtomic(testMatchId, {
          cycle: 1,
          innings: 1,
          over: 0,
          ballInOver: 1,
          legal: true,
          batter: 'Batter',
          bowler: 'Bowler',
          runsBat: 1,
          extras: 0,
          extraType: null,
          wicket: false
        })
      )
    );

    const seqs = results.map((b) => b.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('reconcileLastSeq resets drifted lastSeq to max(seq) and prevents seq gaps', async () => {
    const emptyMatchId = 'empty-reconcile-test';
    await Match.create({
      _id: emptyMatchId,
      title: 'Empty Reconcile Test',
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
      lastSeq: 5,
      cycle: 1,
      currentInnings: 1
    });

    const before = await Ball.find({ matchId: DEMO_MATCH_ID }).sort({ seq: -1 }).limit(1).lean();
    const actualMax = before[0].seq;

    // Simulate crash after $inc left lastSeq drifted ahead by 5 with no ball inserted.
    await Match.updateOne({ _id: DEMO_MATCH_ID }, { $inc: { lastSeq: 5 } });
    const drifted = await Match.findById(DEMO_MATCH_ID).lean();
    expect(drifted.lastSeq).toBe(actualMax + 5);

    const updates = await reconcileLastSeq();
    expect(updates).toEqual(
      expect.arrayContaining([
        { matchId: DEMO_MATCH_ID, previousLastSeq: actualMax + 5, reconciledLastSeq: actualMax },
        { matchId: emptyMatchId, previousLastSeq: 5, reconciledLastSeq: 0 }
      ])
    );

    const reconciledEmpty = await Match.findById(emptyMatchId).lean();
    expect(reconciledEmpty.lastSeq).toBe(0);

    const nextBall = await appendBallAtomic(DEMO_MATCH_ID, {
      cycle: 2,
      innings: 1,
      over: 0,
      ballInOver: 1,
      legal: true,
      batter: 'Aarav Kulkarni',
      bowler: 'Sandeep Murthy',
      runsBat: 1,
      extras: 0,
      extraType: null,
      wicket: false
    });
    expect(nextBall.seq).toBe(actualMax + 1);
  });

  it('pruneOldCycles keeps only the most recent 20 cycles without touching lastSeq', async () => {
    const retentionMatchId = 'retention-test';
    await Match.create({
      _id: retentionMatchId,
      title: 'Retention Test',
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
      lastSeq: 25,
      cycle: 25,
      currentInnings: 1
    });

    const ballDocs = [];
    const overDocs = [];
    for (let cycle = 1; cycle <= 25; cycle++) {
      ballDocs.push({
        matchId: retentionMatchId,
        seq: cycle,
        cycle,
        innings: 1,
        over: 0,
        ballInOver: 1,
        legal: true,
        batter: 'Aarav',
        bowler: 'Sandeep',
        runsBat: 1,
        extras: 0,
        extraType: null,
        wicket: false
      });
      overDocs.push({
        matchId: retentionMatchId,
        cycle,
        innings: 1,
        over: cycle - 1,
        runs: 6,
        bucket: '6-10'
      });
    }
    await Ball.insertMany(ballDocs);
    await OverResult.insertMany(overDocs);

    const pruned = await pruneOldCycles(retentionMatchId, 25, 20);
    expect(pruned).toEqual({ deletedBalls: 5, deletedOverResults: 5, minCycleToKeep: 6 });

    const remainingBalls = await Ball.find({ matchId: retentionMatchId }).sort({ seq: 1 }).lean();
    const remainingOvers = await OverResult.find({ matchId: retentionMatchId })
      .sort({ cycle: 1 })
      .lean();
    expect(remainingBalls.map((b) => b.cycle)).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
    expect(remainingOvers.map((o) => o.cycle)).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));

    const matchAfter = await Match.findById(retentionMatchId).lean();
    expect(matchAfter.lastSeq).toBe(25);

    const next = await appendBallAtomic(retentionMatchId, {
      cycle: 25,
      innings: 1,
      over: 0,
      ballInOver: 2,
      legal: true,
      batter: 'Aarav',
      bowler: 'Sandeep',
      runsBat: 4,
      extras: 0,
      extraType: null,
      wicket: false
    });
    expect(next.seq).toBe(26);
  });

  it('GET /api/matches/:id/balls caps response at 5000 balls and supports paging by since', async () => {
    const capMatchId = 'cap-test';
    const total = MAX_BALLS_LIMIT + 5;
    await Match.create({
      _id: capMatchId,
      title: 'Cap Test',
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
      lastSeq: total,
      cycle: 1,
      currentInnings: 1
    });

    const bulk = Array.from({ length: total }, (_, i) => ({
      matchId: capMatchId,
      seq: i + 1,
      cycle: 1,
      innings: 1,
      over: Math.floor(i / 6),
      ballInOver: (i % 6) + 1,
      legal: true,
      batter: 'Aarav',
      bowler: 'Sandeep',
      runsBat: 0,
      extras: 0,
      extraType: null,
      wicket: false
    }));
    await Ball.insertMany(bulk, { ordered: true });

    const page1 = await request(app).get(`/api/matches/${capMatchId}/balls?since=0`);
    expect(page1.status).toBe(200);
    expect(page1.body.balls.length).toBe(MAX_BALLS_LIMIT);
    expect(page1.body.balls[0].seq).toBe(1);
    expect(page1.body.balls[MAX_BALLS_LIMIT - 1].seq).toBe(MAX_BALLS_LIMIT);

    const page2 = await request(app).get(`/api/matches/${capMatchId}/balls?since=${MAX_BALLS_LIMIT}`);
    expect(page2.status).toBe(200);
    expect(page2.body.balls.map((b) => b.seq)).toEqual([5001, 5002, 5003, 5004, 5005]);

    // Optional limit parameter is also validated and capped.
    expect((await request(app).get(`/api/matches/${capMatchId}/balls?limit=0`)).status).toBe(400);
    const limited = await request(app).get(`/api/matches/${capMatchId}/balls?since=0&limit=3`);
    expect(limited.status).toBe(200);
    expect(limited.body.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
  });
});
