import crypto from 'node:crypto';
import { AppError, isDuplicateKeyError } from '../errors.js';
import { matchEvents } from '../events.js';
import { logger } from '../logger.js';
import { Ball, OverLock, OverResult, Prediction } from '../models/index.js';
import { getMatchOrThrow } from './matches.js';

export const VALID_BUCKETS = ['0-5', '6-10', '11+'];
export const DEFAULT_STALE_LOCK_MS = 10_000;

/**
 * Atomically transitions an over's `OverLock` to `'locked'` before its first
 * ball is persisted, waiting briefly if an in-flight prediction currently holds
 * an active reservation token (`inFlightPredictions > 0`).
 *
 * Safety guarantees:
 * - Never bypasses a live, non-stale reservation on timeout: throws a retryable
 *   `AppError(409, ..., { code: 'OVER_LOCK_CONTENTION' })` instead so the ball
 *   cannot insert while an active prediction is mid-flight.
 * - Recovers crashed/abandoned reservations only after `staleLockMs` without
 *   allowing the evicted reservation token to insert afterward (prediction checks
 *   that its token is still present in `activeTokens` right before `Prediction.create`).
 * - Monotonic state machine: `'locked'` and `'completed'` never revert to `'open'`.
 */
export async function lockOverForBall({
  matchId,
  cycleId,
  innings,
  over,
  maxWaitMs = 1500,
  staleLockMs = DEFAULT_STALE_LOCK_MS
}) {
  const key = { matchId, cycleId, innings, over };
  const deadline = Date.now() + maxWaitMs;

  for (let attempt = 0; ; attempt++) {
    // On attempt > 0 (or after E11000), check whether the over is already locked/completed.
    if (attempt > 0) {
      const existing = await OverLock.findOne(key)
        .select('status inFlightPredictions updatedAt')
        .lean();
      if (existing && (existing.status === 'locked' || existing.status === 'completed')) {
        return existing;
      }
    }

    // Attempt atomic transition first: open + 0 in-flight + no active tokens -> locked
    // (or upsert a brand-new locked doc in a single DB round trip).
    try {
      const locked = await OverLock.findOneAndUpdate(
        { ...key, status: 'open', inFlightPredictions: 0, 'activeTokens.0': { $exists: false } },
        { $set: { status: 'locked', lockedAt: new Date(), activeTokens: [] } },
        { upsert: true, new: true }
      ).lean();
      return locked;
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }

    // Check monotonic fast path right after duplicate key before stale recovery.
    const existing = await OverLock.findOne(key)
      .select('status inFlightPredictions updatedAt')
      .lean();
    if (existing && (existing.status === 'locked' || existing.status === 'completed')) {
      return existing;
    }

    // Recover from a crashed writer whose in-flight reservation exceeded staleLockMs.
    const staleCutoff = new Date(Date.now() - staleLockMs);
    const recovered = await OverLock.findOneAndUpdate(
      { ...key, status: 'open', updatedAt: { $lt: staleCutoff } },
      { $set: { status: 'locked', inFlightPredictions: 0, activeTokens: [], lockedAt: new Date() } },
      { new: true }
    ).lean();
    if (recovered) return recovered;

    // Never forcibly lock while a live non-stale reservation is still active!
    if (Date.now() >= deadline) {
      throw new AppError(409, `Over ${over} has an active prediction reservation; retry shortly`, {
        code: 'OVER_LOCK_CONTENTION'
      });
    }

    await new Promise((r) => setTimeout(r, 8));
  }
}

export async function markOverCompleted({ matchId, cycleId, innings, over }) {
  await OverLock.findOneAndUpdate(
    { matchId, cycleId, innings, over },
    { $set: { status: 'completed', inFlightPredictions: 0, activeTokens: [] } },
    { upsert: true }
  );
}

async function acquirePredictionReservation(key, cycle) {
  const token = crypto.randomUUID();
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await OverLock.findOneAndUpdate(
        { ...key, status: 'open' },
        {
          $inc: { inFlightPredictions: 1 },
          $push: { activeTokens: token },
          $setOnInsert: { status: 'open', lockedAt: null }
        },
        { upsert: true, new: true }
      ).lean();
      return token;
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      const doc = await OverLock.findOne(key).select('status').lean();
      if (doc?.status === 'completed') {
        throw new AppError(400, `Over ${key.over} is already completed`, { code: 'PAST_OVER' });
      }
      if (doc?.status === 'locked') {
        const legalCount = await Ball.countDocuments({
          matchId: key.matchId,
          cycle,
          innings: key.innings,
          over: key.over,
          legal: true
        });
        if (legalCount >= 6) {
          await markOverCompleted(key).catch(() => {});
          throw new AppError(400, `Over ${key.over} is already completed`, { code: 'PAST_OVER' });
        }
        throw new AppError(409, `Over ${key.over} has already started; predictions are locked`, {
          code: 'OVER_LOCKED'
        });
      }
      // Concurrent first-time upsert while status is still 'open' — retry cleanly!
      if (attempt === 5) {
        throw new AppError(409, `Over ${key.over} is busy; please retry`, {
          code: 'OVER_LOCKED'
        });
      }
    }
  }
  throw new AppError(409, `Over ${key.over} is busy; please retry`, { code: 'OVER_LOCKED' });
}

async function releasePredictionReservation(key, token) {
  if (!token) return;
  await OverLock.updateOne(
    { ...key, activeTokens: token },
    { $pull: { activeTokens: token }, $inc: { inFlightPredictions: -1 } }
  ).catch(() => {});
}

/**
 * Maps total runs scored in an over (bat runs + all extras) to a prediction bucket.
 * @param {number} runs
 * @returns {'0-5' | '6-10' | '11+'}
 */
export function runsToBucket(runs) {
  const safeRuns = Math.max(0, Number(runs || 0));
  if (safeRuns <= 5) return '0-5';
  if (safeRuns <= 10) return '6-10';
  return '11+';
}

/**
 * Scores a predicted bucket against the actual bucket:
 * - 10 points: exact bucket
 * - 3 points: adjacent bucket ('0-5'<->'6-10', '6-10'<->'11+')
 * - 0 points: otherwise
 * @param {'0-5' | '6-10' | '11+'} predicted
 * @param {'0-5' | '6-10' | '11+'} actual
 * @returns {number}
 */
export function scorePrediction(predicted, actual) {
  const pIdx = VALID_BUCKETS.indexOf(predicted);
  const aIdx = VALID_BUCKETS.indexOf(actual);
  if (pIdx === -1 || aIdx === -1) return 0;
  const diff = Math.abs(pIdx - aIdx);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

/**
 * Places a prediction for (userId, matchId, innings, over, bucket).
 * Rules:
 * - Rejects unknown match (404).
 * - Rejects completed match (409).
 * - Rejects past innings or completed/past over (400).
 * - Rejects over that has already started (>= 1 ball exists for that over) (409).
 * - Enforces one prediction per user per over via MongoDB unique index (E11000 -> 409).
 */
export async function placePrediction({ userId, matchId, innings, over, bucket }) {
  const match = await getMatchOrThrow(matchId);

  if (match.status === 'completed') {
    throw new AppError(409, 'Match is already completed; predictions are closed', {
      code: 'MATCH_COMPLETED'
    });
  }

  if (over < 0 || over >= (match.format || 20)) {
    throw new AppError(400, `Over must be between 0 and ${(match.format || 20) - 1}`, {
      code: 'INVALID_OVER'
    });
  }

  const currentInnings = match.currentInnings || 1;
  if (innings < currentInnings) {
    throw new AppError(400, 'Cannot predict a past innings', {
      code: 'PAST_INNINGS'
    });
  }
  if (innings > currentInnings) {
    throw new AppError(400, 'Cannot predict a future innings that has not started yet', {
      code: 'FUTURE_INNINGS'
    });
  }

  const cycle = match.cycle || 1;
  const cycleId = match.cycleId || 'legacy';
  const lockKey = { matchId, cycleId, innings, over };

  // Atomically reserve an open lock slot with a unique lease token so first-ball
  // insertion on ANY server instance cannot race between check and Prediction.create().
  let reservationToken = null;
  if (innings === currentInnings) {
    reservationToken = await acquirePredictionReservation(lockKey, cycle);
  }

  try {
    // Only inspect balls if predicting within the active innings.
    if (innings === currentInnings) {
      const overBalls = await Ball.find({ matchId, cycle, innings, over })
        .select('legal')
        .lean();

      const legalCount = overBalls.filter((b) => b.legal).length;
      if (legalCount >= 6) {
        await markOverCompleted(lockKey).catch(() => {});
        throw new AppError(400, `Over ${over} is already completed`, {
          code: 'PAST_OVER'
        });
      }

      if (overBalls.length > 0) {
        await OverLock.updateOne(lockKey, {
          $set: { status: 'locked', inFlightPredictions: 0, activeTokens: [], lockedAt: new Date() }
        }).catch(() => {});
        throw new AppError(409, `Over ${over} has already started; predictions are locked`, {
          code: 'OVER_LOCKED'
        });
      }

      // Check if a later over has already started (edge case if an innings ended early).
      const laterBall = await Ball.findOne({ matchId, cycle, innings, over: { $gt: over } })
        .select('_id')
        .lean();
      if (laterBall) {
        throw new AppError(400, `Over ${over} is in the past`, {
          code: 'PAST_OVER'
        });
      }

      // Confirm our reservation lease is still valid and refresh updatedAt before writing.
      // If a crashed-reservation recovery already transitioned this over to 'locked',
      // abort cleanly with 409 instead of inserting a late prediction.
      const stillHeld = await OverLock.findOneAndUpdate(
        { ...lockKey, status: 'open', activeTokens: reservationToken },
        { $set: { updatedAt: new Date() } },
        { new: true }
      ).lean();
      if (!stillHeld) {
        throw new AppError(409, `Over ${over} has already started; predictions are locked`, {
          code: 'OVER_LOCKED'
        });
      }
    }

    // Race-safe: rely on UNIQUE index { userId, matchId, cycleId, innings, over } instead of check-then-insert.
    const doc = await Prediction.create({
      userId,
      matchId,
      cycleId,
      innings,
      over,
      bucket,
      points: 0,
      scored: false
    });

    return {
      id: String(doc._id),
      userId: String(doc.userId),
      matchId: doc.matchId,
      cycleId: doc.cycleId,
      innings: doc.innings,
      over: doc.over,
      bucket: doc.bucket,
      points: doc.points,
      scored: doc.scored,
      createdAt: doc.createdAt.toISOString()
    };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(409, `You have already predicted over ${over} of innings ${innings}`, {
        code: 'DUPLICATE_PREDICTION'
      });
    }
    throw err;
  } finally {
    if (innings === currentInnings && reservationToken) {
      await releasePredictionReservation(lockKey, reservationToken);
    }
  }
}

/**
 * Returns ranked leaderboard using a MongoDB aggregation pipeline ($group + $lookup).
 * Never exposes email or passwordHash.
 */
export async function getLeaderboard(matchId, { cycleId } = {}) {
  const match = await getMatchOrThrow(matchId);
  const targetCycleId = cycleId || match.cycleId || 'legacy';

  const rows = await Prediction.aggregate([
    { $match: { matchId, cycleId: targetCycleId } },
    {
      $group: {
        _id: '$userId',
        points: { $sum: '$points' },
        correct: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } },
        partial: { $sum: { $cond: [{ $eq: ['$points', 3] }, 1, 0] } },
        total: { $sum: 1 }
      }
    },
    { $sort: { points: -1, correct: -1, total: 1 } },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user'
      }
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: 0,
        userId: { $toString: '$_id' },
        name: { $ifNull: ['$user.name', 'Fan'] },
        points: 1,
        correct: 1,
        partial: 1,
        total: 1
      }
    }
  ]);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    ...row
  }));
}

export async function getUserPredictions(matchId, userId, { cycleId } = {}) {
  const match = await getMatchOrThrow(matchId);
  const targetCycleId = cycleId || match.cycleId || 'legacy';
  const docs = await Prediction.find({ matchId, cycleId: targetCycleId, userId })
    .sort({ innings: -1, over: -1 })
    .lean();

  return docs.map((d) => ({
    id: String(d._id),
    matchId: d.matchId,
    cycleId: d.cycleId,
    innings: d.innings,
    over: d.over,
    bucket: d.bucket,
    points: d.points,
    scored: d.scored,
    createdAt: d.createdAt instanceof Date ? d.createdAt.toISOString() : d.createdAt
  }));
}

/**
 * Idempotently scores all predictions for a completed over (6 legal balls).
 * Uses an insert-first guard on `overResults` (UNIQUE { matchId, cycleId, innings, over })
 * AND filters `scored: false` on each prediction update so concurrent or repeated
 * calls can NEVER double-score.
 */
export async function scoreCompletedOver({ matchId, cycle = 1, cycleId, innings, over }) {
  let effectiveCycleId = cycleId;
  if (!effectiveCycleId) {
    const match = await getMatchOrThrow(matchId);
    effectiveCycleId = match.cycleId || 'legacy';
  }

  const overBalls = await Ball.find({ matchId, cycle, innings, over })
    .select('legal runsBat extras')
    .lean();

  const legalCount = overBalls.filter((b) => b.legal).length;
  if (legalCount < 6) {
    return { scored: false, reason: 'over_incomplete' };
  }

  await markOverCompleted({ matchId, cycleId: effectiveCycleId, innings, over }).catch(() => {});

  const totalRuns = overBalls.reduce(
    (sum, b) => sum + Number(b.runsBat || 0) + Number(b.extras || 0),
    0
  );
  const actualBucket = runsToBucket(totalRuns);

  // Insert-first guard: if another call already recorded this over in this cycle, skip immediately.
  try {
    await OverResult.create({
      matchId,
      cycle,
      cycleId: effectiveCycleId,
      innings,
      over,
      runs: totalRuns,
      bucket: actualBucket
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return { scored: false, reason: 'already_scored', runs: totalRuns, bucket: actualBucket };
    }
    throw err;
  }

  const pending = await Prediction.find({
    matchId,
    cycleId: effectiveCycleId,
    innings,
    over,
    scored: false
  }).lean();
  let updatedCount = 0;

  for (const pred of pending) {
    const pts = scorePrediction(pred.bucket, actualBucket);
    const res = await Prediction.updateOne(
      { _id: pred._id, scored: false },
      { $set: { points: pts, scored: true } }
    );
    if (res.modifiedCount === 1) updatedCount += 1;
  }

  const leaderboard = await getLeaderboard(matchId, { cycleId: effectiveCycleId });
  matchEvents.emit('leaderboard', { matchId, cycleId: effectiveCycleId, leaderboard });

  logger.info('Scored completed over predictions', {
    matchId,
    cycleId: effectiveCycleId,
    innings,
    over,
    runs: totalRuns,
    bucket: actualBucket,
    updatedCount
  });

  return {
    scored: true,
    cycleId: effectiveCycleId,
    runs: totalRuns,
    bucket: actualBucket,
    updatedCount,
    leaderboard
  };
}

/**
 * Listens for newly persisted/broadcast balls on `matchEvents` and scores an
 * over asynchronously whenever its 6th legal ball lands. Never blocks broadcast.
 */
export function startPredictionScorer(events = matchEvents) {
  const onBall = ({ matchId, ball }) => {
    if (!ball.legal || ball.ballInOver !== 6) return;
    void scoreCompletedOver({
      matchId,
      cycle: ball.cycle ?? 1,
      cycleId: ball.cycleId,
      innings: ball.innings,
      over: ball.over
    }).catch((err) => {
      logger.error('Failed to score completed over', {
        matchId,
        innings: ball.innings,
        over: ball.over,
        error: err instanceof Error ? err.message : String(err)
      });
    });
  };

  events.on('ball', onBall);
  return () => {
    events.off('ball', onBall);
  };
}
