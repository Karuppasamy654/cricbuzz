import http from 'node:http';
import zlib from 'node:zlib';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  DEMO_RETENTION_CYCLES,
  getBallsReplayInfo,
  invalidateBallsCache,
  MAX_BALLS_LIMIT,
  pruneOldCycles,
  reconcileLastSeq,
  seedMatches,
  serializeBall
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

  it('GET /api/matches/:id/balls enforces 404 unknown match and coerces invalid since to 0', async () => {
    expect((await request(app).get('/api/matches/does-not-exist/balls')).status).toBe(404);
    const negRes = await request(app).get('/api/matches/classic-1/balls?since=-1');
    expect(negRes.status).toBe(200);
    expect(negRes.body.balls.length).toBe(13);
    const nanRes = await request(app).get('/api/matches/classic-1/balls?since=abc');
    expect(nanRes.status).toBe(200);
    expect(nanRes.body.balls.length).toBe(13);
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

      // GET /balls?since=0 still returns all 8 balls gap-free in order with aliases & slim nulls!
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
        expect(b).toHaveProperty('wicket');
        // Nullable fields must be omitted when null/empty.
        if (b.extraType !== undefined) expect(b.extraType).not.toBeNull();
        if (b.wicketKind !== undefined) expect(b.wicketKind).not.toBeNull();
        if (b.dismissed !== undefined) expect(b.dismissed).not.toBeNull();
        if (b.commentary !== undefined) expect(Object.keys(b.commentary).length).toBeGreaterThan(0);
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

  it('serializeBall omits null fields and all-null commentary while preserving values and aliases', () => {
    const slim = serializeBall({
      _id: 'abc',
      matchId: 'demo',
      seq: 1,
      cycle: 1,
      cycleId: 'uuid-1',
      innings: 1,
      over: 0,
      ballInOver: 1,
      legal: true,
      batter: 'Aarav',
      nonStriker: null,
      bowler: 'Sandeep',
      runsBat: 1,
      extras: 0,
      extraType: null,
      wicket: false,
      wicketKind: null,
      dismissed: null,
      commentary: { en: null, hinglish: null, hi: null, ta: null },
      createdAt: new Date('2026-01-01T00:00:00.000Z')
    });
    expect(slim.runs).toBe(1);
    expect(slim.isWicket).toBe(false);
    expect('extraType' in slim).toBe(false);
    expect('wicketKind' in slim).toBe(false);
    expect('dismissed' in slim).toBe(false);
    expect('nonStriker' in slim).toBe(false);
    expect('commentary' in slim).toBe(false);

    const rich = serializeBall({
      _id: 'def',
      matchId: 'demo',
      seq: 2,
      cycle: 1,
      cycleId: 'uuid-1',
      innings: 1,
      over: 0,
      ballInOver: 2,
      legal: false,
      batter: 'Aarav',
      nonStriker: 'Rohan',
      bowler: 'Sandeep',
      runsBat: 0,
      extras: 1,
      extraType: 'wide',
      wicket: true,
      wicketKind: 'stumped',
      dismissed: 'Aarav',
      commentary: { en: 'Stumped off a wide!', hinglish: null, hi: null, ta: null },
      createdAt: new Date('2026-01-01T00:00:03.000Z')
    });
    expect(rich.extraType).toBe('wide');
    expect(rich.wicketKind).toBe('stumped');
    expect(rich.dismissed).toBe('Aarav');
    expect(rich.nonStriker).toBe('Rohan');
    expect(rich.commentary).toEqual({ en: 'Stumped off a wide!' });
    expect(rich.runs).toBe(1);
    expect(rich.isWicket).toBe(true);
  });

  it('pruneOldCycles keeps current + 2 previous cycles (3 total) and prunes legacy rows without touching lastSeq', async () => {
    expect(DEMO_RETENTION_CYCLES).toBe(3);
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
      lastSeq: 7,
      cycle: 6,
      cycleId: 'cycle-6',
      currentInnings: 1
    });

    const ballDocs = [];
    const overDocs = [];
    for (let cycle = 1; cycle <= 6; cycle++) {
      ballDocs.push({
        matchId: retentionMatchId,
        seq: cycle,
        cycle,
        cycleId: `cycle-${cycle}`,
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
        cycleId: `cycle-${cycle}`,
        innings: 1,
        over: cycle - 1,
        runs: 6,
        bucket: '6-10'
      });
    }
    // Add a legacy-cycle row inside the kept cycle window to prove legacy rows are pruned.
    ballDocs.push({
      matchId: retentionMatchId,
      seq: 7,
      cycle: 5,
      cycleId: 'legacy',
      innings: 1,
      over: 0,
      ballInOver: 2,
      legal: true,
      batter: 'Aarav',
      bowler: 'Sandeep',
      runsBat: 0,
      extras: 0,
      extraType: null,
      wicket: false
    });
    overDocs.push({
      matchId: retentionMatchId,
      cycle: 5,
      cycleId: 'legacy',
      innings: 1,
      over: 10,
      runs: 4,
      bucket: '0-5'
    });
    await Ball.insertMany(ballDocs);
    await OverResult.insertMany(overDocs);

    const pruned = await pruneOldCycles(retentionMatchId, 6, DEMO_RETENTION_CYCLES, {
      activeCycleId: 'cycle-6'
    });
    // Cycles 1, 2, 3 + 1 legacy row in cycle 5 = 4 deleted each.
    expect(pruned).toEqual({ deletedBalls: 4, deletedOverResults: 4, minCycleToKeep: 4 });

    const remainingBalls = await Ball.find({ matchId: retentionMatchId }).sort({ seq: 1 }).lean();
    const remainingOvers = await OverResult.find({ matchId: retentionMatchId })
      .sort({ cycle: 1 })
      .lean();
    expect(remainingBalls.map((b) => b.cycleId)).toEqual(['cycle-4', 'cycle-5', 'cycle-6']);
    expect(remainingOvers.map((o) => o.cycleId)).toEqual(['cycle-4', 'cycle-5', 'cycle-6']);

    const matchAfter = await Match.findById(retentionMatchId).lean();
    expect(matchAfter.lastSeq).toBe(7);

    const next = await appendBallAtomic(retentionMatchId, {
      cycle: 6,
      cycleId: 'cycle-6',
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
    expect(next.seq).toBe(8);
  });

  it('pruneOldCycles never deletes legacy active-cycle rows when activeCycleId is null, undefined, or "legacy"', async () => {
    const legacyMatchId = 'legacy-guard-test';
    await Match.collection.insertOne({
      _id: legacyMatchId,
      title: 'Legacy Guard Match',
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
      lastSeq: 3,
      cycle: 1,
      currentInnings: 1
      // cycleId intentionally omitted to mirror pre-cycleId MongoDB docs!
    });

    await Ball.collection.insertMany([
      { matchId: legacyMatchId, seq: 1, cycle: 1, cycleId: 'legacy', innings: 1, over: 0, ballInOver: 1, legal: true, batter: 'A', bowler: 'B', runsBat: 1, extras: 0, wicket: false },
      { matchId: legacyMatchId, seq: 2, cycle: 1, cycleId: null, innings: 1, over: 0, ballInOver: 2, legal: true, batter: 'A', bowler: 'B', runsBat: 2, extras: 0, wicket: false },
      { matchId: legacyMatchId, seq: 3, cycle: 1, innings: 1, over: 0, ballInOver: 3, legal: true, batter: 'A', bowler: 'B', runsBat: 4, extras: 0, wicket: false }
    ]);

    const rNull = await pruneOldCycles(legacyMatchId, 1, DEMO_RETENTION_CYCLES, { activeCycleId: null });
    const rUndef = await pruneOldCycles(legacyMatchId, 1, DEMO_RETENTION_CYCLES, { activeCycleId: undefined });
    const rLegacy = await pruneOldCycles(legacyMatchId, 1, DEMO_RETENTION_CYCLES, { activeCycleId: 'legacy' });
    expect(rNull.deletedBalls).toBe(0);
    expect(rUndef.deletedBalls).toBe(0);
    expect(rLegacy.deletedBalls).toBe(0);
    expect(await Ball.countDocuments({ matchId: legacyMatchId })).toBe(3);

    // Classic match remains untouched regardless.
    const classicBefore = await Ball.countDocuments({ matchId: CLASSIC_MATCH_ID });

    // Once activeCycleId is a real UUID, legacy/null/missing rows are safely pruned without touching lastSeq.
    const rUuid = await pruneOldCycles(legacyMatchId, 1, DEMO_RETENTION_CYCLES, {
      activeCycleId: '11111111-2222-3333-4444-555555555555'
    });
    expect(rUuid.deletedBalls).toBe(3);
    expect((await Match.findById(legacyMatchId).lean()).lastSeq).toBe(3);
    expect(await Ball.countDocuments({ matchId: CLASSIC_MATCH_ID })).toBe(classicBefore);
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

    // Non-integer or negative `since` coerces safely to 0 (matching WebSocket hub).
    const badSince = await request(app).get(`/api/matches/${capMatchId}/balls?since=abc&limit=3`);
    expect(badSince.status).toBe(200);
    expect(badSince.body.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
    const negSince = await request(app).get(`/api/matches/${capMatchId}/balls?since=-5&limit=3`);
    expect(negSince.status).toBe(200);
    expect(negSince.body.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
  });

  it('signals staleCursor explicitly when history before requested since is unavailable', async () => {
    const staleMatchId = 'stale-cursor-test';
    await Match.create({
      _id: staleMatchId,
      title: 'Stale Cursor Test',
      teams: {
        teamA: 'A', teamB: 'B', teamAShort: 'A', teamBShort: 'B', innings1Team: 'A', innings2Team: 'B'
      },
      status: 'live',
      format: 20,
      lastSeq: 12,
      cycle: 2,
      currentInnings: 1
    });
    await Ball.insertMany([
      { matchId: staleMatchId, seq: 10, cycle: 2, innings: 1, over: 0, ballInOver: 1, legal: true, batter: 'A', bowler: 'B', runsBat: 1, extras: 0, wicket: false },
      { matchId: staleMatchId, seq: 11, cycle: 2, innings: 1, over: 0, ballInOver: 2, legal: true, batter: 'A', bowler: 'B', runsBat: 2, extras: 0, wicket: false },
      { matchId: staleMatchId, seq: 12, cycle: 2, innings: 1, over: 0, ballInOver: 3, legal: true, batter: 'A', bowler: 'B', runsBat: 4, extras: 0, wicket: false }
    ]);

    const staleRes = await request(app).get(`/api/matches/${staleMatchId}/balls?since=5`);
    expect(staleRes.status).toBe(200);
    expect(staleRes.body.staleCursor).toBe(true);
    expect(staleRes.body.replayComplete).toBe(false);
    expect(staleRes.body.earliestAvailableSeq).toBe(10);
    expect(staleRes.body.balls.map((b) => b.seq)).toEqual([10, 11, 12]);

    const exactRes = await request(app).get(`/api/matches/${staleMatchId}/balls?since=9`);
    expect(exactRes.status).toBe(200);
    expect(exactRes.body.staleCursor).toBeUndefined();
    expect(exactRes.body.balls.map((b) => b.seq)).toEqual([10, 11, 12]);
  });

  it('gzips large /balls responses identically and invalidates cache on new ball or commentary', async () => {
    const gzMatchId = 'gzip-cache-test';
    const total = 800;
    await Match.create({
      _id: gzMatchId,
      title: 'Gzip Cache Test',
      teams: {
        teamA: 'A', teamB: 'B', teamAShort: 'A', teamBShort: 'B', innings1Team: 'A', innings2Team: 'B'
      },
      status: 'live',
      format: 20,
      lastSeq: total,
      cycle: 1,
      currentInnings: 1
    });
    await Ball.insertMany(
      Array.from({ length: total }, (_, i) => ({
        matchId: gzMatchId,
        seq: i + 1,
        cycle: 1,
        innings: 1,
        over: Math.floor(i / 6),
        ballInOver: (i % 6) + 1,
        legal: true,
        batter: 'Aarav Kulkarni',
        bowler: 'Sandeep Murthy',
        runsBat: i % 5,
        extras: 0,
        extraType: null,
        wicket: false,
        commentary: { en: `Ball ${i + 1} driven cleanly into the gap.` }
      })),
      { ordered: true }
    );

    invalidateBallsCache(gzMatchId);

    // Cold vs warm cache check via service metadata.
    const cold = await getBallsReplayInfo(gzMatchId, 0, MAX_BALLS_LIMIT);
    expect(cold.cacheHit).toBe(false);
    expect(cold.balls.length).toBe(total);

    const warm = await getBallsReplayInfo(gzMatchId, 0, MAX_BALLS_LIMIT);
    expect(warm.cacheHit).toBe(true);
    expect(warm.balls.length).toBe(total);

    const warmSlice = await getBallsReplayInfo(gzMatchId, 795, MAX_BALLS_LIMIT);
    expect(warmSlice.cacheHit).toBe(true);
    expect(warmSlice.balls.map((b) => b.seq)).toEqual([796, 797, 798, 799, 800]);

    // Real HTTP check to inspect raw compressed bytes without supertest auto-gunzipping.
    const server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    const rawGet = (headers = {}) =>
      new Promise((resolve, reject) => {
        const { port } = server.address();
        const req = http.get(
          { hostname: '127.0.0.1', port, path: `/api/matches/${gzMatchId}/balls?since=0`, headers },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
          }
        );
        req.on('error', reject);
      });

    try {
      const plain = await rawGet({ 'Accept-Encoding': 'identity' });
      const t0 = performance.now();
      const gz = await rawGet({ 'Accept-Encoding': 'gzip' });
      const gzColdMs = performance.now() - t0;
      const t1 = performance.now();
      const gzWarm = await rawGet({ 'Accept-Encoding': 'gzip' });
      const gzWarmMs = performance.now() - t1;

      expect(plain.status).toBe(200);
      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.headers.vary).toMatch(/Accept-Encoding/i);

      expect(gz.status).toBe(200);
      expect(gz.headers['content-encoding']).toBe('gzip');
      expect(gz.headers['content-type']).toMatch(/application\/json/i);
      expect(gz.headers.vary).toMatch(/Accept-Encoding/i);

      const decompressed = zlib.gunzipSync(gz.buf);
      expect(decompressed.toString('utf8')).toBe(plain.buf.toString('utf8'));
      expect(gzWarm.buf.equals(gz.buf)).toBe(true);
      expect(gz.buf.length).toBeLessThan(plain.buf.length / 5);

      console.log(
        `BENCHMARK /balls?since=0 (${total} balls): plain=${plain.buf.length}B gzip=${gz.buf.length}B (${(
          plain.buf.length / gz.buf.length
        ).toFixed(1)}x smaller) firstGzip=${gzColdMs.toFixed(1)}ms warmGzip=${gzWarmMs.toFixed(1)}ms`
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // Commentary event immediately invalidates cached entry.
    matchEvents.emit('commentary', { matchId: gzMatchId, seq: 1, lang: 'en', text: 'Updated', source: 'ai' });
    const afterCommentary = await getBallsReplayInfo(gzMatchId, 0, MAX_BALLS_LIMIT);
    expect(afterCommentary.cacheHit).toBe(false);

    // New persisted ball advances lastSeq and immediately bypasses old cache.
    await appendBallAtomic(gzMatchId, {
      cycle: 1,
      innings: 1,
      over: 133,
      ballInOver: 3,
      legal: true,
      batter: 'Aarav Kulkarni',
      bowler: 'Sandeep Murthy',
      runsBat: 6,
      extras: 0,
      extraType: null,
      wicket: false
    });
    const afterNewBall = await getBallsReplayInfo(gzMatchId, 0, MAX_BALLS_LIMIT);
    expect(afterNewBall.cacheHit).toBe(false);
    expect(afterNewBall.balls.length).toBe(total + 1);
    expect(afterNewBall.balls[total].seq).toBe(total + 1);
  });

  it('simulator leader caches match/balls/lockedOvers and reloads on leadership change, new cycle, seq jump, or write error', async () => {
    const simMatchId = 'sim-cache-test';
    await Match.create({
      _id: simMatchId,
      title: 'Sim Cache Test',
      teams: {
        teamA: 'Alpha', teamB: 'Beta', teamAShort: 'A', teamBShort: 'B', innings1Team: 'Alpha', innings2Team: 'Beta'
      },
      status: 'live',
      format: 20,
      lastSeq: 0,
      cycle: 1,
      cycleId: 'sim-cache-cycle-1',
      currentInnings: 1
    });

    const deterministicRng = () => 0.1; // always legal dot ball (runsBat=0, legal=true, wicket=false)
    const sim = new MatchSimulator({ matchId: simMatchId, intervalMs: 5000, rng: deterministicRng });
    sim.setLeader(true);

    const findByIdSpy = vi.spyOn(Match, 'findById');
    const ballFindSpy = vi.spyOn(Ball, 'find');
    const matchUpdateSpy = vi.spyOn(Match, 'findOneAndUpdate');
    const ballCreateSpy = vi.spyOn(Ball, 'create');

    try {
      // Ball 1 (cold startup): loads Match + Balls (2 reads), locks over, increments seq, inserts ball.
      const b1 = await sim.step();
      expect(b1.seq).toBe(1);
      expect(findByIdSpy).toHaveBeenCalledTimes(1);
      expect(ballFindSpy).toHaveBeenCalledTimes(1);
      expect(sim.cachedState.cycleBalls.length).toBe(1);

      findByIdSpy.mockClear();
      ballFindSpy.mockClear();
      matchUpdateSpy.mockClear();
      ballCreateSpy.mockClear();

      // Ball 2 (same over, warm leader cache): ZERO Match.findById, ZERO Ball.find! Only $inc + Ball.create.
      const b2 = await sim.step();
      expect(b2.seq).toBe(2);
      expect(findByIdSpy).toHaveBeenCalledTimes(0);
      expect(ballFindSpy).toHaveBeenCalledTimes(0);
      expect(matchUpdateSpy).toHaveBeenCalledTimes(1);
      expect(ballCreateSpy).toHaveBeenCalledTimes(1);
      expect(sim.cachedState.cycleBalls.map((b) => b.seq)).toEqual([1, 2]);

      // Leadership change invalidates cache so next step reloads from DB.
      sim.setLeader(false);
      expect(sim.cachedState).toBeNull();
      sim.setLeader(true);
      const b3 = await sim.step();
      expect(b3.seq).toBe(3);
      expect(findByIdSpy).toHaveBeenCalledTimes(1);
      expect(ballFindSpy).toHaveBeenCalledTimes(1);

      // Write error invalidates cache so next step reloads cleanly from DB.
      ballCreateSpy.mockRejectedValueOnce(new Error('Simulated transient write error'));
      ballCreateSpy.mockRejectedValueOnce(new Error('Simulated transient write error'));
      ballCreateSpy.mockRejectedValueOnce(new Error('Simulated transient write error'));
      await expect(sim.step()).rejects.toThrow('Simulated transient write error');
      expect(sim.cachedState).toBeNull();

      findByIdSpy.mockClear();
      ballFindSpy.mockClear();
      const bRecovered = await sim.step();
      expect(bRecovered.seq).toBeGreaterThan(3);
      expect(findByIdSpy).toHaveBeenCalledTimes(1);
      expect(ballFindSpy).toHaveBeenCalledTimes(1);

      // External seq jump triggers automatic reload without silent state drift.
      const external = await appendBallAtomic(simMatchId, {
        cycle: 1,
        cycleId: 'sim-cache-cycle-1',
        innings: 1,
        over: 0,
        ballInOver: 5,
        legal: true,
        batter: 'Aarav',
        bowler: 'Sandeep',
        runsBat: 4,
        extras: 0,
        extraType: null,
        wicket: false
      });
      findByIdSpy.mockClear();
      ballFindSpy.mockClear();
      const bAfterExternal = await sim.step();
      expect(bAfterExternal.seq).toBe(external.seq + 1);
      expect(findByIdSpy).toHaveBeenCalledTimes(1);
      expect(ballFindSpy).toHaveBeenCalledTimes(1);
      expect(sim.cachedState.cycleBalls.some((b) => b.seq === external.seq)).toBe(true);

      // New cycle resets cached cycleBalls and lockedOvers cleanly while keeping seq increasing.
      const restarted = await sim.restartCycle();
      expect(restarted.cycle).toBe(2);
      expect(sim.cachedState.cycle).toBe(2);
      expect(sim.cachedState.cycleBalls).toEqual([]);
      expect(sim.cachedState.lockedOvers.size).toBe(0);

      const bNextCycle = await sim.step();
      expect(bNextCycle.cycle).toBe(2);
      expect(bNextCycle.seq).toBe(bAfterExternal.seq + 1);
    } finally {
      findByIdSpy.mockRestore();
      ballFindSpy.mockRestore();
      matchUpdateSpy.mockRestore();
      ballCreateSpy.mockRestore();
    }
  });
});
