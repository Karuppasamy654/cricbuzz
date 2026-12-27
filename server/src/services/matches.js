import crypto from 'node:crypto';
import { AppError, isDuplicateKeyError } from '../errors.js';
import { logger } from '../logger.js';
import { Ball, Match, OverResult } from '../models/index.js';
import { CLASSIC_TEAMS, DEMO_TEAMS } from './rosters.js';
import { computeScorecard } from './scorecard.js';

export const DEMO_MATCH_ID = 'demo';
export const CLASSIC_MATCH_ID = 'classic-1';
export const REPLAY_BATCH_SIZE = 500;
export const MAX_BALLS_LIMIT = 5000;
// Retain current cycle + 2 previous cycles (~800 balls total for T20 demo).
export const DEMO_RETENTION_CYCLES = 3;

// Tiny per-match cache keyed by lastSeq + commentary timestamp (<= 5s TTL) so
// repeated GET /balls?since=0 calls avoid re-transferring ~640 KB from Atlas M0
// on every request while remaining strictly fresh to the latest committed ball.
const BALLS_CACHE_TTL_MS = 5_000;
const ballsReplayCache = new Map(); // matchId -> { lastSeq, earliestSeq, balls, cachedAt, jsonStr, gzipBuf }

export function invalidateBallsCache(matchId) {
  if (matchId) ballsReplayCache.delete(matchId);
  else ballsReplayCache.clear();
}

export function getCachedBallsEntry(matchId, lastSeq) {
  const entry = ballsReplayCache.get(matchId);
  if (!entry) return null;
  if (entry.lastSeq !== lastSeq) return null;
  if (Date.now() - entry.cachedAt > BALLS_CACHE_TTL_MS) {
    ballsReplayCache.delete(matchId);
    return null;
  }
  return entry;
}

export function setCachedBallsEntry(matchId, entry) {
  if (ballsReplayCache.size >= 8 && !ballsReplayCache.has(matchId)) {
    const oldestKey = ballsReplayCache.keys().next().value;
    if (oldestKey !== undefined) ballsReplayCache.delete(oldestKey);
  }
  ballsReplayCache.set(matchId, { ...entry, cachedAt: Date.now() });
}

/**
 * Formats a persisted Ball lean document into a slim API / WS payload.
 * Omits nullable fields (`nonStriker`, `extraType`, `wicketKind`, `dismissed`)
 * when null/undefined and omits `commentary` when all languages are null.
 * Always keeps contract fields and aliases (`runs`, `isWicket`) when present.
 */
export function serializeBall(doc) {
  const runsBat = Number(doc.runsBat || 0);
  const extras = Number(doc.extras || 0);
  const wicket = Boolean(doc.wicket);

  const out = {
    ...(doc._id ? { id: String(doc._id) } : {}),
    matchId: doc.matchId,
    seq: doc.seq,
    cycle: doc.cycle ?? 1,
    cycleId: doc.cycleId ?? 'legacy',
    innings: doc.innings,
    over: doc.over,
    ballInOver: doc.ballInOver,
    legal: Boolean(doc.legal),
    batter: doc.batter,
    bowler: doc.bowler,
    runsBat,
    extras,
    runs: runsBat + extras,
    wicket,
    isWicket: wicket,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt
  };

  if (doc.nonStriker != null) out.nonStriker = doc.nonStriker;
  if (doc.extraType != null) out.extraType = doc.extraType;
  if (doc.wicketKind != null) out.wicketKind = doc.wicketKind;
  if (doc.dismissed != null) out.dismissed = doc.dismissed;

  if (doc.commentary && typeof doc.commentary === 'object') {
    const slimCommentary = {};
    for (const [lang, text] of Object.entries(doc.commentary)) {
      if (text != null) slimCommentary[lang] = text;
    }
    if (Object.keys(slimCommentary).length > 0) {
      out.commentary = slimCommentary;
    }
  }

  return out;
}

/**
 * Startup crash-gap reconciliation: resets each match's `lastSeq` to the
 * actual max(seq) stored in `balls` (0 if the match has no balls yet).
 * Protects against crashes that occurred after `$inc: { lastSeq: 1 }` and
 * before the ball insert completed.
 */
export async function reconcileLastSeq() {
  const [matches, maxRows] = await Promise.all([
    Match.find({}).select('_id lastSeq').lean(),
    Ball.aggregate([{ $group: { _id: '$matchId', maxSeq: { $max: '$seq' } } }])
  ]);

  const maxByMatch = new Map(maxRows.map((row) => [row._id, row.maxSeq || 0]));
  const updates = [];

  for (const m of matches) {
    const actualMax = maxByMatch.get(m._id) ?? 0;
    if (m.lastSeq !== actualMax) {
      await Match.updateOne({ _id: m._id }, { $set: { lastSeq: actualMax } });
      logger.warn('Reconciled match lastSeq after gap detected', {
        matchId: m._id,
        previousLastSeq: m.lastSeq,
        reconciledLastSeq: actualMax
      });
      updates.push({ matchId: m._id, previousLastSeq: m.lastSeq, reconciledLastSeq: actualMax });
    }
  }

  return updates;
}

/**
 * Allocates the next strictly increasing seq for `matchId` atomically via $inc,
 * then inserts the ball document. If the insert fails transiently AFTER the
 * $inc, we retry inserting with the SAME seq so no gap is ever exposed.
 * If a retry hits E11000 because an earlier attempt actually committed, we
 * read and return the existing ball document.
 */
export async function appendBallAtomic(matchId, ballData, { maxInsertRetries = 3 } = {}) {
  const updatedMatch = await Match.findOneAndUpdate(
    { _id: matchId },
    { $inc: { lastSeq: 1 } },
    { new: true }
  ).lean();

  if (!updatedMatch) {
    throw new AppError(404, `Match "${matchId}" not found`, { code: 'MATCH_NOT_FOUND' });
  }

  const seq = updatedMatch.lastSeq;
  const payload = {
    ...ballData,
    matchId,
    seq
  };

  let lastErr;
  for (let attempt = 1; attempt <= maxInsertRetries; attempt++) {
    try {
      const created = await Ball.create(payload);
      return serializeBall(created.toObject());
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const existing = await Ball.findOne({ matchId, seq }).lean();
        if (existing) {
          return serializeBall(existing);
        }
      }
      lastErr = err;
      logger.warn('Ball insert retry after seq allocation', {
        matchId,
        seq,
        attempt,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  throw lastErr || new Error(`Failed to persist ball seq=${seq} for match=${matchId}`);
}

/**
 * Seeds the always-live `demo` match and a completed `classic-1` match
 * idempotently at startup so /api/matches always has more than one entry.
 */
export async function seedMatches() {
  await Match.findOneAndUpdate(
    { _id: DEMO_MATCH_ID },
    {
      $setOnInsert: {
        _id: DEMO_MATCH_ID,
        title: `${DEMO_TEAMS.teamA} vs ${DEMO_TEAMS.teamB}`,
        teams: {
          teamA: DEMO_TEAMS.teamA,
          teamB: DEMO_TEAMS.teamB,
          teamAShort: DEMO_TEAMS.teamAShort,
          teamBShort: DEMO_TEAMS.teamBShort,
          innings1Team: DEMO_TEAMS.teamA,
          innings2Team: DEMO_TEAMS.teamB
        },
        status: 'live',
        format: 20,
        lastSeq: 0,
        cycle: 1,
        cycleId: crypto.randomUUID(),
        currentInnings: 1,
        target: null,
        resultText: null
      }
    },
    { upsert: true, new: true }
  );

  const classicExists = await Match.findById(CLASSIC_MATCH_ID).lean();
  if (!classicExists) {
    await seedCompletedClassicMatch();
  }
}

async function seedCompletedClassicMatch() {
  const inn1Bats = CLASSIC_TEAMS.battingOrder['Northern Knights'];
  const inn2Bats = CLASSIC_TEAMS.battingOrder['Coastal Kings'];
  const inn1Bowls = CLASSIC_TEAMS.bowlers['Coastal Kings'];
  const inn2Bowls = CLASSIC_TEAMS.bowlers['Northern Knights'];

  const sampleInn1 = [
    { runsBat: 4, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 1, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 6, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 0, extras: 1, extraType: 'wide', legal: false, wicket: false },
    { runsBat: 2, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 0, extras: 0, extraType: null, legal: true, wicket: true, wicketKind: 'caught' },
    { runsBat: 4, extras: 0, extraType: null, legal: true, wicket: false }
  ];

  const sampleInn2 = [
    { runsBat: 6, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 4, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 2, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 0, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 1, extras: 0, extraType: null, legal: true, wicket: false },
    { runsBat: 6, extras: 0, extraType: null, legal: true, wicket: false }
  ];

  const docs = [];
  let seq = 0;

  let legal = 0;
  for (const ev of sampleInn1) {
    seq += 1;
    const over = Math.floor(legal / 6);
    const ballInOver = (legal % 6) + 1;
    if (ev.legal) legal += 1;
    docs.push({
      matchId: CLASSIC_MATCH_ID,
      seq,
      cycle: 1,
      cycleId: 'classic-1-cycle-1',
      innings: 1,
      over,
      ballInOver,
      legal: ev.legal,
      batter: ev.wicket ? inn1Bats[0] : inn1Bats[1],
      nonStriker: inn1Bats[2],
      bowler: inn1Bowls[0],
      runsBat: ev.runsBat,
      extras: ev.extras,
      extraType: ev.extraType,
      wicket: ev.wicket,
      wicketKind: ev.wicketKind || null,
      dismissed: ev.wicket ? inn1Bats[0] : null,
      commentary: {
        en: ev.wicket
          ? `OUT! ${inn1Bats[0]} departs caught off ${inn1Bowls[0]}.`
          : `${ev.runsBat + ev.extras} run(s) off ${inn1Bowls[0]}.`,
        hinglish: null,
        hi: null,
        ta: null
      }
    });
  }

  legal = 0;
  for (const ev of sampleInn2) {
    seq += 1;
    const over = Math.floor(legal / 6);
    const ballInOver = (legal % 6) + 1;
    if (ev.legal) legal += 1;
    docs.push({
      matchId: CLASSIC_MATCH_ID,
      seq,
      cycle: 1,
      cycleId: 'classic-1-cycle-1',
      innings: 2,
      over,
      ballInOver,
      legal: ev.legal,
      batter: inn2Bats[0],
      nonStriker: inn2Bats[1],
      bowler: inn2Bowls[0],
      runsBat: ev.runsBat,
      extras: ev.extras,
      extraType: ev.extraType,
      wicket: ev.wicket,
      wicketKind: null,
      dismissed: null,
      commentary: {
        en: `${ev.runsBat} run(s) by ${inn2Bats[0]} off ${inn2Bowls[0]}.`,
        hinglish: null,
        hi: null,
        ta: null
      }
    });
  }

  await Match.create({
    _id: CLASSIC_MATCH_ID,
    title: `${CLASSIC_TEAMS.teamA} vs ${CLASSIC_TEAMS.teamB} (Super Over Classic)`,
    teams: {
      teamA: CLASSIC_TEAMS.teamA,
      teamB: CLASSIC_TEAMS.teamB,
      teamAShort: CLASSIC_TEAMS.teamAShort,
      teamBShort: CLASSIC_TEAMS.teamBShort,
      innings1Team: CLASSIC_TEAMS.teamA,
      innings2Team: CLASSIC_TEAMS.teamB
    },
    status: 'completed',
    format: 1,
    lastSeq: seq,
    cycle: 1,
    cycleId: 'classic-1-cycle-1',
    currentInnings: 2,
    target: 19,
    resultText: `${CLASSIC_TEAMS.teamB} won by 10 wickets`
  });

  await Ball.insertMany(docs, { ordered: true });
  logger.info('Seeded completed classic match', { matchId: CLASSIC_MATCH_ID, balls: docs.length });
}

function buildScoreSummary(scorecard, match) {
  return {
    innings: scorecard.innings,
    runs: scorecard.runs,
    wickets: scorecard.wickets,
    overs: scorecard.overs,
    runRate: scorecard.runRate,
    target: match.target ?? scorecard.target,
    requiredRuns: scorecard.requiredRuns,
    requiredRunRate: scorecard.requiredRunRate,
    innings1: scorecard.innings1
      ? {
          runs: scorecard.innings1.runs,
          wickets: scorecard.innings1.wickets,
          overs: scorecard.innings1.overs
        }
      : null,
    innings2: scorecard.innings2
      ? {
          runs: scorecard.innings2.runs,
          wickets: scorecard.innings2.wickets,
          overs: scorecard.innings2.overs
        }
      : null
  };
}

export async function getMatchOrThrow(matchId) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new AppError(404, `Match "${matchId}" not found`, { code: 'MATCH_NOT_FOUND' });
  }
  return match;
}

export async function getMatchList() {
  const matches = await Match.find({}).sort({ status: -1, createdAt: 1 }).lean();

  const items = await Promise.all(
    matches.map(async (m) => {
      const balls = await Ball.find({ matchId: m._id, cycle: m.cycle || 1 })
        .sort({ seq: 1 })
        .lean();
      const scorecard = computeScorecard(balls, {
        target: m.target,
        oversLimit: m.format
      });
      return {
        id: m._id,
        title: m.title,
        status: m.status,
        format: m.format,
        teams: m.teams,
        lastSeq: m.lastSeq,
        cycle: m.cycle || 1,
        cycleId: m.cycleId || 'legacy',
        currentInnings: m.currentInnings,
        target: m.target,
        resultText: m.resultText,
        score: buildScoreSummary(scorecard, m)
      };
    })
  );

  // Ensure `demo` appears first in the list for convenience.
  items.sort((a, b) => (a.id === DEMO_MATCH_ID ? -1 : b.id === DEMO_MATCH_ID ? 1 : 0));
  return items;
}

export async function getMatchDetails(matchId) {
  const match = await getMatchOrThrow(matchId);
  const balls = await Ball.find({ matchId, cycle: match.cycle || 1 }).sort({ seq: 1 }).lean();
  const scorecard = computeScorecard(balls, {
    target: match.target,
    oversLimit: match.format
  });

  return {
    id: match._id,
    title: match.title,
    status: match.status,
    format: match.format,
    teams: match.teams,
    lastSeq: match.lastSeq,
    cycle: match.cycle || 1,
    cycleId: match.cycleId || 'legacy',
    currentInnings: match.currentInnings,
    target: match.target,
    resultText: match.resultText,
    scorecard
  };
}

/**
 * Retention policy for the looping `demo` match: keeps only the most recent
 * `keepCycles` cycles (default 3: current + 2 previous, ~800 balls) of balls
 * and their overResults, and prunes legacy-cycle rows (`cycleId: 'legacy'` or
 * missing/null) ONLY when `activeCycleId` is a non-empty, non-legacy cycle ID.
 * NEVER modifies `matches.lastSeq` so `seq` remains strictly increasing forever.
 */
export async function pruneOldCycles(
  matchId,
  currentCycle,
  keepCycles = DEMO_RETENTION_CYCLES,
  { activeCycleId = null, pruneLegacy = true } = {}
) {
  const minCycleToKeep = Math.max(1, currentCycle - keepCycles + 1);
  const clauses = [];

  if (minCycleToKeep > 1) {
    clauses.push({ cycle: { $lt: minCycleToKeep } });
  }
  if (pruneLegacy && activeCycleId && activeCycleId !== 'legacy') {
    clauses.push({ cycleId: 'legacy' }, { cycleId: null }, { cycleId: { $exists: false } });
  }

  if (clauses.length === 0) {
    return { deletedBalls: 0, deletedOverResults: 0, minCycleToKeep };
  }

  const filter = { matchId, $or: clauses };
  const [ballRes, overRes] = await Promise.all([
    Ball.deleteMany(filter),
    OverResult.deleteMany(filter)
  ]);

  const deletedBalls = ballRes.deletedCount || 0;
  const deletedOverResults = overRes.deletedCount || 0;

  if (deletedBalls > 0 || deletedOverResults > 0) {
    invalidateBallsCache(matchId);
    logger.info('Pruned old demo match cycles', {
      matchId,
      minCycleToKeep,
      deletedBalls,
      deletedOverResults
    });
  }

  return { deletedBalls, deletedOverResults, minCycleToKeep };
}

/**
 * Fetches a single bounded replay batch ordered ascending by seq.
 * Used by the WebSocket hub cursor loop to stream replay without loading
 * an entire match history into memory.
 */
export async function getBallsBatchSince(matchId, since = 0, batchSize = REPLAY_BATCH_SIZE) {
  const safeLimit = Math.max(1, Math.min(MAX_BALLS_LIMIT, Math.floor(batchSize)));
  const docs = await Ball.find({ matchId, seq: { $gt: since } })
    .sort({ seq: 1 })
    .limit(safeLimit)
    .lean();
  return docs.map(serializeBall);
}

/**
 * Returns the earliest retained sequence number for `matchId` (null if no balls exist).
 */
export async function getEarliestBallSeq(matchId) {
  const doc = await Ball.findOne({ matchId }).sort({ seq: 1 }).select('seq').lean();
  return doc ? doc.seq : null;
}

export async function getBallsSince(matchId, since = 0, limit = MAX_BALLS_LIMIT) {
  await getMatchOrThrow(matchId);
  const safeLimit = Math.max(1, Math.min(MAX_BALLS_LIMIT, Math.floor(limit)));
  return getBallsBatchSince(matchId, since, safeLimit);
}

/**
 * Returns balls after `since` along with stale-cursor / truncation metadata so
 * clients never mistake a partial replay (after archival/pruning) for complete.
 *
 * Performance:
 * - Parallelizes match existence check (`_id` + `lastSeq`) with the ball query
 *   instead of running them sequentially.
 * - Skips the redundant `getEarliestBallSeq` round-trip when `since === 0` and
 *   at least one ball is returned (`balls[0].seq` is already the earliest).
 * - Serves hot `lastSeq`-matching requests from a bounded 5s per-match cache
 *   (invalidated immediately whenever `lastSeq` advances or cycles prune).
 */
export async function getBallsReplayInfo(matchId, since = 0, limit = MAX_BALLS_LIMIT) {
  const safeLimit = Math.max(1, Math.min(MAX_BALLS_LIMIT, Math.floor(limit)));

  // Fast path: validate match existence & exact latest seq with one tiny _id lookup,
  // then serve straight from the complete cached ball array when lastSeq matches.
  const matchMeta = await Match.findById(matchId).select('_id lastSeq').lean();
  if (!matchMeta) {
    throw new AppError(404, `Match "${matchId}" not found`, { code: 'MATCH_NOT_FOUND' });
  }

  const cached = getCachedBallsEntry(matchId, matchMeta.lastSeq);
  if (cached && cached.isComplete) {
    const balls =
      since === 0 && safeLimit >= cached.balls.length
        ? cached.balls
        : cached.balls.filter((b) => b.seq > since).slice(0, safeLimit);
    const earliestSeq = cached.earliestSeq;
    const staleCursor =
      earliestSeq !== null && since >= 0 && earliestSeq > since + 1;
    return {
      balls,
      earliestAvailableSeq: earliestSeq,
      staleCursor,
      replayComplete: !staleCursor,
      cacheHit: true,
      lastSeq: matchMeta.lastSeq,
      cacheEntry: since === 0 && safeLimit === MAX_BALLS_LIMIT ? cached : null
    };
  }

  // Cold path: avoid the extra getEarliestBallSeq DB query whenever since === 0.
  let earliestSeq;
  let balls;
  if (since === 0) {
    balls = await getBallsBatchSince(matchId, 0, safeLimit);
    earliestSeq = balls.length > 0 ? balls[0].seq : null;
    if (safeLimit === MAX_BALLS_LIMIT && balls.length < MAX_BALLS_LIMIT) {
      setCachedBallsEntry(matchId, {
        lastSeq: matchMeta.lastSeq,
        earliestSeq,
        balls,
        isComplete: true,
        jsonStr: null,
        gzipBuf: null
      });
    }
  } else {
    [earliestSeq, balls] = await Promise.all([
      getEarliestBallSeq(matchId),
      getBallsBatchSince(matchId, since, safeLimit)
    ]);
  }

  const staleCursor =
    earliestSeq !== null && since >= 0 && earliestSeq > since + 1;
  return {
    balls,
    earliestAvailableSeq: earliestSeq,
    staleCursor,
    replayComplete: !staleCursor,
    cacheHit: false,
    lastSeq: matchMeta.lastSeq,
    cacheEntry: since === 0 && safeLimit === MAX_BALLS_LIMIT ? ballsReplayCache.get(matchId) || null : null
  };
}

/**
 * Returns the most recent `count` deliveries ordered ascending by seq.
 * Used when a WebSocket client connects with `since` omitted.
 */
export async function getRecentBalls(matchId, count = 20) {
  const safeLimit = Math.max(1, Math.min(MAX_BALLS_LIMIT, Math.floor(count)));
  const docs = await Ball.find({ matchId }).sort({ seq: -1 }).limit(safeLimit).lean();
  docs.reverse();
  return docs.map(serializeBall);
}
