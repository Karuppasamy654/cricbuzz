import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import { connectDb, disconnectDb } from '../src/db/connect.js';
import { matchEvents } from '../src/events.js';
import { Ball, ensureAllIndexes, Match, OverResult, Prediction, Summary } from '../src/models/index.js';
import { seedAdminUser } from '../src/services/auth.js';
import { appendBallAtomic, DEMO_MATCH_ID, seedMatches } from '../src/services/matches.js';
import {
  runsToBucket,
  scoreCompletedOver,
  scorePrediction
} from '../src/services/predictions.js';
import { generateInningsSummary } from '../src/services/summaries.js';
import { MatchSimulator } from '../src/simulator/index.js';

describe('Prediction bucket & scoring helpers (unit)', () => {
  it('maps runs to buckets accurately', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');
    expect(runsToBucket(24)).toBe('11+');
  });

  it('scores exact = 10, adjacent = 3, non-adjacent = 0', () => {
    expect(scorePrediction('0-5', '0-5')).toBe(10);
    expect(scorePrediction('6-10', '6-10')).toBe(10);
    expect(scorePrediction('11+', '11+')).toBe(10);

    expect(scorePrediction('0-5', '6-10')).toBe(3);
    expect(scorePrediction('6-10', '0-5')).toBe(3);
    expect(scorePrediction('6-10', '11+')).toBe(3);
    expect(scorePrediction('11+', '6-10')).toBe(3);

    expect(scorePrediction('0-5', '11+')).toBe(0);
    expect(scorePrediction('11+', '0-5')).toBe(0);
    expect(scorePrediction('invalid', '0-5')).toBe(0);
  });
});

describe('Predictions & Leaderboard contract + race tests (Phase 4)', () => {
  let mongod;
  let app;
  let fanA;
  let fanB;
  let fanC;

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

    const signup = async (email, name) => {
      const res = await request(app).post('/api/auth/signup').send({
        email,
        password: 'Password123!',
        name
      });
      return res.body;
    };

    fanA = await signup('fana@example.com', 'Fan Alpha');
    fanB = await signup('fanb@example.com', 'Fan Beta');
    fanC = await signup('fanc@example.com', 'Fan Gamma');
  });

  afterAll(async () => {
    await disconnectDb();
    if (mongod) await mongod.stop();
  });

  it('enforces 401, 404, 400 validation, and 409 completed match', async () => {
    expect(
      (await request(app).post('/api/matches/demo/predictions').send({ innings: 1, over: 0, bucket: '6-10' }))
        .status
    ).toBe(401);

    expect(
      (
        await request(app)
          .post('/api/matches/nope/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 0, bucket: '6-10' })
      ).status
    ).toBe(404);

    expect((await request(app).get('/api/matches/nope/leaderboard')).status).toBe(404);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 0, bucket: '99+' })
      ).status
    ).toBe(400);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: -1, bucket: '0-5' })
      ).status
    ).toBe(400);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 0, bucket: { $ne: null } })
      ).status
    ).toBe(400);

    // Verify strict JSON numbers: string numbers like "1" or "3" are rejected with 400.
    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: '1', over: '3', bucket: '6-10' })
      ).status
    ).toBe(400);

    expect(
      (
        await request(app)
          .post('/api/matches/classic-1/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 0, bucket: '6-10' })
      ).status
    ).toBe(409);
  });

  it('handles parallel duplicate prediction race: exactly 1 succeeds (201), rest get 409', async () => {
    const attempts = Array.from({ length: 10 }, () =>
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fanA.token}`)
        .send({ innings: 1, over: 0, bucket: '6-10' })
    );

    const results = await Promise.all(attempts);
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201).length).toBe(1);
    expect(statuses.filter((s) => s === 409).length).toBe(9);

    const countInDb = await Prediction.countDocuments({
      userId: fanA.user.id,
      matchId: DEMO_MATCH_ID,
      innings: 1,
      over: 0
    });
    expect(countInDb).toBe(1);
  });

  it('locks predictions once over starts (409), rejects past overs (400), and scores idempotently', async () => {
    // Fan B predicts '0-5' (adjacent to 6-10 -> 3 pts), Fan C predicts '11+' (adjacent -> 3 pts).
    // Wait: let's make actual over runs = 12 ('11+'): Fan C gets 10, Fan B gets 0, Fan A gets 3!
    const bPred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(bPred.status).toBe(201);

    const cPred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanC.token}`)
      .send({ innings: 1, over: 0, bucket: '11+' });
    expect(cPred.status).toBe(201);

    // Emit first ball of over 0 (a wide + 1 = 1 extra, illegal).
    await appendBallAtomic(DEMO_MATCH_ID, {
      cycle: 1,
      innings: 1,
      over: 0,
      ballInOver: 1,
      legal: false,
      batter: 'Aarav',
      bowler: 'Sandeep',
      runsBat: 0,
      extras: 1,
      extraType: 'wide',
      wicket: false
    });

    // Predicting over 0 after first ball exists -> 409 locked!
    const lateUser = await request(app).post('/api/auth/signup').send({
      email: 'late@example.com',
      password: 'Password123!',
      name: 'Late Fan'
    });
    const lockedRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${lateUser.body.token}`)
      .send({ innings: 1, over: 0, bucket: '6-10' });
    expect(lockedRes.status).toBe(409);

    // Predicting next over (over 1) is still allowed!
    const over1Res = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(over1Res.status).toBe(201);

    // Complete over 0 with 6 legal balls: 4 + 1 + 0 + 2 + 4 + 0 = 11 + wide(1) = 12 runs ('11+').
    const legalRuns = [4, 1, 0, 2, 4, 0];
    for (let i = 0; i < legalRuns.length; i++) {
      await appendBallAtomic(DEMO_MATCH_ID, {
        cycle: 1,
        innings: 1,
        over: 0,
        ballInOver: i + 1,
        legal: true,
        batter: 'Aarav',
        bowler: 'Sandeep',
        runsBat: legalRuns[i],
        extras: 0,
        extraType: null,
        wicket: false
      });
    }

    // Over 0 is now completed -> 400 past over!
    const pastRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${lateUser.body.token}`)
      .send({ innings: 1, over: 0, bucket: '11+' });
    expect(pastRes.status).toBe(400);

    // Listen for leaderboard broadcast events.
    const broadcasts = [];
    const onLb = (evt) => broadcasts.push(evt);
    matchEvents.on('leaderboard', onLb);

    try {
      // Score concurrently twice + once sequentially -> idempotent!
      const [s1, s2] = await Promise.all([
        scoreCompletedOver({ matchId: DEMO_MATCH_ID, cycle: 1, innings: 1, over: 0 }),
        scoreCompletedOver({ matchId: DEMO_MATCH_ID, cycle: 1, innings: 1, over: 0 })
      ]);
      const s3 = await scoreCompletedOver({ matchId: DEMO_MATCH_ID, cycle: 1, innings: 1, over: 0 });

      const scoredFlags = [s1.scored, s2.scored, s3.scored];
      expect(scoredFlags.filter(Boolean).length).toBe(1);
      expect(await OverResult.countDocuments({ matchId: DEMO_MATCH_ID, innings: 1, over: 0 })).toBe(1);
      expect(broadcasts.length).toBe(1);
    } finally {
      matchEvents.off('leaderboard', onLb);
    }

    // Verify GET /api/matches/:id/leaderboard aggregation results & privacy.
    const lbRes = await request(app).get(`/api/matches/${DEMO_MATCH_ID}/leaderboard`);
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toEqual([
      {
        rank: 1,
        userId: fanC.user.id,
        name: 'Fan Gamma',
        points: 10,
        correct: 1,
        partial: 0,
        total: 1
      },
      {
        rank: 2,
        userId: fanA.user.id,
        name: 'Fan Alpha',
        points: 3,
        correct: 0,
        partial: 1,
        total: 2 // over 0 (scored 3) + over 1 (unscored 0)
      },
      {
        rank: 3,
        userId: fanB.user.id,
        name: 'Fan Beta',
        points: 0,
        correct: 0,
        partial: 0,
        total: 1
      }
    ]);

    for (const row of lbRes.body.leaderboard) {
      expect(row.email).toBeUndefined();
      expect(row.passwordHash).toBeUndefined();
    }

    // Confirm GET /predictions/me returns Fan A's own predictions.
    const myPreds = await request(app)
      .get(`/api/matches/${DEMO_MATCH_ID}/predictions/me`)
      .set('Authorization', `Bearer ${fanA.token}`);
    expect(myPreds.status).toBe(200);
    expect(myPreds.body.predictions.length).toBe(2);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID, over: 0 })).toBe(7);
  });

  it('isolates predictions, overResults, leaderboard, and summaries across demo cycleId rollovers while preserving history and seq', async () => {
    const matchBefore = await Match.findById(DEMO_MATCH_ID).lean();
    const cycle1Id = matchBefore.cycleId;
    const seqBefore = matchBefore.lastSeq;

    // Generate cycle 1 innings 1 summary.
    const sum1 = await generateInningsSummary({
      matchId: DEMO_MATCH_ID,
      innings: 1,
      cycle: matchBefore.cycle,
      cycleId: cycle1Id
    });
    expect(sum1.created).toBe(true);

    // Restart demo -> new cycleId, seq untouched!
    const sim = new MatchSimulator({ matchId: DEMO_MATCH_ID, intervalMs: 5000 });
    const restarted = await sim.restartCycle();
    expect(restarted.cycle).toBe(matchBefore.cycle + 1);
    expect(restarted.cycleId).not.toBe(cycle1Id);
    expect(restarted.lastSeq).toBe(seqBefore);

    const cycle2Id = restarted.cycleId;

    // Leaderboard for cycle 2 starts EMPTY (cycle 1 preserved in DB!).
    const lb2Empty = await request(app).get(`/api/matches/${DEMO_MATCH_ID}/leaderboard`);
    expect(lb2Empty.status).toBe(200);
    expect(lb2Empty.body.leaderboard).toEqual([]);

    // Fan A can predict (innings: 1, over: 0) again in cycle 2 (201, NOT 409!).
    const c2Pred = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/predictions`)
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(c2Pred.status).toBe(201);
    expect(c2Pred.body.prediction.cycleId).toBe(cycle2Id);

    // Play 6 legal dot balls in cycle 2 over 0 (total = 0 runs -> '0-5' exact 10 pts for Fan A!).
    for (let i = 0; i < 6; i++) {
      const ball = await appendBallAtomic(DEMO_MATCH_ID, {
        cycle: restarted.cycle,
        cycleId: cycle2Id,
        innings: 1,
        over: 0,
        ballInOver: i + 1,
        legal: true,
        batter: 'Aarav',
        bowler: 'Sandeep',
        runsBat: 0,
        extras: 0,
        extraType: null,
        wicket: false
      });
      expect(ball.seq).toBe(seqBefore + i + 1);
    }

    const score2 = await scoreCompletedOver({
      matchId: DEMO_MATCH_ID,
      cycle: restarted.cycle,
      cycleId: cycle2Id,
      innings: 1,
      over: 0
    });
    expect(score2.scored).toBe(true);

    // Cycle 2 leaderboard shows ONLY Fan A with 10 points.
    const lb2 = await request(app).get(`/api/matches/${DEMO_MATCH_ID}/leaderboard`);
    expect(lb2.body.leaderboard).toEqual([
      {
        rank: 1,
        userId: fanA.user.id,
        name: 'Fan Alpha',
        points: 10,
        correct: 1,
        partial: 0,
        total: 1
      }
    ]);

    // Generate cycle 2 innings 1 summary independently.
    const sum2 = await generateInningsSummary({
      matchId: DEMO_MATCH_ID,
      innings: 1,
      cycle: restarted.cycle,
      cycleId: cycle2Id
    });
    expect(sum2.created).toBe(true);

    // Verify historical records from cycle 1 are ALL preserved in MongoDB!
    expect(await Prediction.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: cycle1Id })).toBe(4);
    expect(await Prediction.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: cycle2Id })).toBe(1);
    expect(await OverResult.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: cycle1Id, innings: 1, over: 0 })).toBe(1);
    expect(await OverResult.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: cycle2Id, innings: 1, over: 0 })).toBe(1);
    expect(await Summary.countDocuments({ matchId: DEMO_MATCH_ID, innings: 1 })).toBe(2);
  });
});
