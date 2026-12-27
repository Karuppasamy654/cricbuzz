import crypto from 'node:crypto';
import { matchEvents } from '../events.js';
import { logger } from '../logger.js';
import { Ball, Match } from '../models/index.js';
import { appendBallAtomic, DEMO_MATCH_ID, pruneOldCycles } from '../services/matches.js';
import { lockOverForBall, markOverCompleted } from '../services/predictions.js';
import { DEMO_TEAMS } from '../services/rosters.js';
import { computeScorecard } from '../services/scorecard.js';

const MAX_WICKETS = 10;

// Weighted delivery outcomes approximating lively T20 cricket.
const OUTCOMES = [
  { weight: 30, runsBat: 0, extras: 0, extraType: null, legal: true, wicket: false },
  { weight: 32, runsBat: 1, extras: 0, extraType: null, legal: true, wicket: false },
  { weight: 9, runsBat: 2, extras: 0, extraType: null, legal: true, wicket: false },
  { weight: 2, runsBat: 3, extras: 0, extraType: null, legal: true, wicket: false },
  { weight: 10, runsBat: 4, extras: 0, extraType: null, legal: true, wicket: false },
  { weight: 5, runsBat: 6, extras: 0, extraType: null, legal: true, wicket: false },
  { weight: 4, runsBat: 0, extras: 1, extraType: 'wide', legal: false, wicket: false },
  { weight: 2, runsBat: 0, extras: 1, extraType: 'noball', legal: false, wicket: false },
  { weight: 1, runsBat: 0, extras: 1, extraType: 'legbye', legal: true, wicket: false },
  { weight: 5, runsBat: 0, extras: 0, extraType: null, legal: true, wicket: true }
];

const TOTAL_WEIGHT = OUTCOMES.reduce((sum, o) => sum + o.weight, 0);
const WICKET_KINDS = ['caught', 'bowled', 'lbw', 'runout', 'stumped'];

function pickOutcome(rng = Math.random) {
  let roll = rng() * TOTAL_WEIGHT;
  for (const item of OUTCOMES) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return OUTCOMES[0];
}

function pickWicketKind(rng = Math.random) {
  return WICKET_KINDS[Math.floor(rng() * WICKET_KINDS.length)];
}

/**
 * Reconstructs the striker, non-striker, next batter index, over, legalBalls,
 * and innings totals from existing balls in the current match cycle so the
 * simulator resumes seamlessly after a server restart.
 */
function reconstructInningsState(balls, innings, battingTeam, bowlingTeam) {
  const battingOrder = DEMO_TEAMS.battingOrder[battingTeam] || DEMO_TEAMS.battingOrder['Western Mavericks'];
  const bowlers = DEMO_TEAMS.bowlers[bowlingTeam] || DEMO_TEAMS.bowlers['Southern Strikers'];

  const innBalls = balls.filter((b) => b.innings === innings);
  let striker = battingOrder[0];
  let nonStriker = battingOrder[1];
  let nextBatterIdx = 2;
  let legalBalls = 0;
  let runs = 0;
  let wickets = 0;

  for (const b of innBalls) {
    runs += Number(b.runsBat || 0) + Number(b.extras || 0);
    if (b.wicket) {
      wickets += 1;
      const incoming = battingOrder[nextBatterIdx] || `Batter ${nextBatterIdx + 1}`;
      nextBatterIdx += 1;
      if (b.dismissed === nonStriker) {
        nonStriker = incoming;
      } else {
        striker = incoming;
      }
    }

    const totalForStrike =
      b.extraType === 'wide' || b.extraType === 'noball'
        ? Number(b.runsBat || 0)
        : Number(b.runsBat || 0) + Number(b.extras || 0);

    if (totalForStrike % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    if (b.legal) {
      legalBalls += 1;
      if (legalBalls % 6 === 0) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }
  }

  const over = Math.floor(legalBalls / 6);
  const ballInOver = (legalBalls % 6) + 1;
  const bowler = bowlers[over % bowlers.length];

  return {
    battingOrder,
    bowlers,
    striker,
    nonStriker,
    nextBatterIdx,
    legalBalls,
    over,
    ballInOver,
    bowler,
    runs,
    wickets
  };
}

export class MatchSimulator {
  /**
   * @param {{ matchId?: string, intervalMs?: number, rng?: () => number }} [options]
   */
  constructor(options = {}) {
    this.matchId = options.matchId || DEMO_MATCH_ID;
    this.intervalMs = options.intervalMs ?? 3000;
    this.rng = options.rng || Math.random;
    this.timer = null;
    this.inFlight = false;
    // In-memory state cache enabled ONLY on the elected simulator leader.
    // Reloaded on startup, leadership change, new cycle, external seq jump, or any write error.
    this.isLeader = false;
    this.cachedState = null; // { match, cycle, cycleId, cycleBalls, lockedOvers: Set<string> }
    // Serializes concurrent step/fastForward/restart calls cleanly.
    this.queue = Promise.resolve();
  }

  /**
   * Called by the leader elector on leadership acquire/release.
   * Always clears cached state so the new leader reloads authoritative MongoDB state.
   */
  setLeader(active) {
    this.isLeader = Boolean(active);
    this.invalidateState();
  }

  invalidateState() {
    this.cachedState = null;
  }

  #buildLockedOvers(cycleId, balls) {
    const locked = new Set();
    for (const b of balls) {
      locked.add(`${cycleId}:${b.innings}:${b.over}`);
    }
    return locked;
  }

  async #loadStateFromDb() {
    const match = await Match.findById(this.matchId).lean();
    if (!match) {
      throw new Error(`Match "${this.matchId}" does not exist`);
    }
    const cycle = match.cycle || 1;
    const cycleId = match.cycleId || 'legacy';
    const cycleBalls = await Ball.find({ matchId: this.matchId, cycle }).sort({ seq: 1 }).lean();
    return {
      match,
      cycle,
      cycleId,
      cycleBalls,
      lockedOvers: this.#buildLockedOvers(cycleId, cycleBalls)
    };
  }

  async start() {
    if (this.timer) return;
    this.invalidateState();
    this.timer = setInterval(() => {
      if (this.inFlight) return;
      this.step().catch((err) => {
        logger.error('Simulator tick failed', {
          matchId: this.matchId,
          error: err instanceof Error ? err.message : String(err)
        });
      });
    }, this.intervalMs);
    this.timer.unref();
    logger.info('Match simulator started', {
      matchId: this.matchId,
      intervalMs: this.intervalMs
    });
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Match simulator stopped', { matchId: this.matchId });
    }
    this.invalidateState();
  }

  enqueue(fn) {
    const run = this.queue.then(async () => {
      this.inFlight = true;
      try {
        return await fn();
      } finally {
        this.inFlight = false;
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async restartCycle() {
    return this.enqueue(async () => {
      // Keeps `lastSeq` untouched so `seq` keeps strictly increasing forever!
      // Assigns a fresh `cycleId` so predictions, overResults, and summaries are
      // isolated per simulator run while preserving historical records.
      const newCycleId = crypto.randomUUID();
      const updated = await Match.findOneAndUpdate(
        { _id: this.matchId },
        {
          $inc: { cycle: 1 },
          $set: {
            cycleId: newCycleId,
            status: 'live',
            currentInnings: 1,
            target: null,
            resultText: null
          }
        },
        { new: true }
      ).lean();

      if (!updated) {
        this.invalidateState();
        throw new Error(`Match "${this.matchId}" not found for simulator restart`);
      }

      if (this.isLeader) {
        this.cachedState = {
          match: updated,
          cycle: updated.cycle || 1,
          cycleId: updated.cycleId || 'legacy',
          cycleBalls: [],
          lockedOvers: new Set()
        };
      } else {
        this.invalidateState();
      }

      logger.info('Started new simulated match cycle', {
        matchId: this.matchId,
        cycle: updated.cycle,
        cycleId: updated.cycleId,
        lastSeq: updated.lastSeq
      });

      // Durable replay default: only prune historical cycles when explicitly enabled.
      if (process.env.DEMO_PRUNE_OLD_CYCLES === 'true') {
        await pruneOldCycles(this.matchId, updated.cycle, undefined, {
          activeCycleId: updated.cycleId
        }).catch((err) => {
          logger.warn('Failed to prune old cycles after restart', {
            matchId: this.matchId,
            error: err instanceof Error ? err.message : String(err)
          });
        });
      }

      return updated;
    });
  }

  async step() {
    return this.enqueue(() => this.#emitSingleBall());
  }

  async fastForward(count = 6) {
    const safeCount = Math.max(1, Math.min(60, Math.floor(count)));
    return this.enqueue(async () => {
      const emitted = [];
      for (let i = 0; i < safeCount; i++) {
        emitted.push(await this.#emitSingleBall());
      }
      return emitted;
    });
  }

  async #emitSingleBall() {
    const hrMs = (startNs) => Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(1));
    const totalStartNs = process.hrtime.bigint();
    let dbRoundTrips = 0;

    try {
      const dbReadStartNs = process.hrtime.bigint();
      let cacheHit = false;
      let state;

      if (this.isLeader && this.cachedState) {
        state = this.cachedState;
        cacheHit = true;
      } else {
        state = await this.#loadStateFromDb();
        dbRoundTrips += 2; // Match.findById + Ball.find
        if (this.isLeader) {
          this.cachedState = state;
        }
      }

      let match = state.match;

      // Auto-loop: if the previous cycle finished, start a fresh cycle with a new cycleId
      // while keeping seq strictly increasing forever.
      if (match.status === 'completed') {
        match = await Match.findOneAndUpdate(
          { _id: this.matchId },
          {
            $inc: { cycle: 1 },
            $set: {
              cycleId: crypto.randomUUID(),
              status: 'live',
              currentInnings: 1,
              target: null,
              resultText: null
            }
          },
          { new: true }
        ).lean();
        dbRoundTrips += 1;

        state = {
          match,
          cycle: match.cycle || 1,
          cycleId: match.cycleId || 'legacy',
          cycleBalls: [],
          lockedOvers: new Set()
        };
        if (this.isLeader) {
          this.cachedState = state;
        }
        cacheHit = false;

        // Durable replay default: only prune historical cycles when explicitly enabled.
        if (process.env.DEMO_PRUNE_OLD_CYCLES === 'true') {
          await pruneOldCycles(this.matchId, match.cycle, undefined, {
            activeCycleId: match.cycleId
          }).catch((err) => {
            logger.warn('Failed to prune old cycles on auto-loop', {
              matchId: this.matchId,
              error: err instanceof Error ? err.message : String(err)
            });
          });
        }
      }

      const dbReadMs = hrMs(dbReadStartNs);

      const cycle = state.cycle;
      const cycleId = state.cycleId;
      const cycleBalls = state.cycleBalls;
      const oversLimit = match.format || 20;
      const maxLegalBalls = oversLimit * 6;
      const innings = match.currentInnings === 2 ? 2 : 1;

      const battingTeam = innings === 1 ? match.teams.innings1Team : match.teams.innings2Team;
      const bowlingTeam = innings === 1 ? match.teams.innings2Team : match.teams.innings1Team;

      const st = reconstructInningsState(cycleBalls, innings, battingTeam, bowlingTeam);
      const outcome = pickOutcome(this.rng);
      const wicketKind = outcome.wicket ? pickWicketKind(this.rng) : null;
      const dismissed = outcome.wicket ? st.striker : null;

      // 0. Atomically lock the target over across all instances BEFORE inserting its first ball
      //    so concurrent prediction submissions serialize cleanly against ball delivery.
      //    Fast path: once the leader has locked this cycleId+innings+over, skip the DB round trip
      //    for balls 2..6 (OverLock is monotonic and never reopens).
      const overKey = `${cycleId}:${innings}:${st.over}`;
      const lockStartNs = process.hrtime.bigint();
      if (!cacheHit || !state.lockedOvers.has(overKey)) {
        await lockOverForBall({
          matchId: this.matchId,
          cycleId,
          innings,
          over: st.over
        });
        dbRoundTrips += 1;
        state.lockedOvers.add(overKey);
      }
      const lockMs = hrMs(lockStartNs);

      // 1. Persist BEFORE broadcasting (atomic seq via $inc + guarded insert retry).
      const prevLastSeq = Number.isInteger(match.lastSeq) ? match.lastSeq : null;
      const dbWriteStartNs = process.hrtime.bigint();
      const ball = await appendBallAtomic(this.matchId, {
        cycle,
        cycleId,
        innings,
        over: st.over,
        ballInOver: st.ballInOver,
        legal: outcome.legal,
        batter: st.striker,
        nonStriker: st.nonStriker,
        bowler: st.bowler,
        runsBat: outcome.runsBat,
        extras: outcome.extras,
        extraType: outcome.extraType,
        wicket: outcome.wicket,
        wicketKind,
        dismissed
      });
      dbRoundTrips += 2; // Match.$inc + Ball.create
      const dbWriteMs = hrMs(dbWriteStartNs);

      // Guard against an external writer advancing lastSeq behind our cached state.
      let allCycleBalls;
      if (cacheHit && prevLastSeq !== null && ball.seq !== prevLastSeq + 1) {
        logger.warn('Simulator detected external seq jump; reloading cycle state from MongoDB', {
          matchId: this.matchId,
          expectedSeq: prevLastSeq + 1,
          actualSeq: ball.seq
        });
        const reloaded = await this.#loadStateFromDb();
        dbRoundTrips += 2;
        state = reloaded;
        if (this.isLeader) this.cachedState = reloaded;
        match = reloaded.match;
        allCycleBalls = reloaded.cycleBalls;
      } else {
        state.cycleBalls.push(ball);
        match.lastSeq = ball.seq;
        allCycleBalls = state.cycleBalls;
      }

      const scorecardStartNs = process.hrtime.bigint();
      const scorecard = computeScorecard(allCycleBalls, {
        target: match.target,
        oversLimit
      });
      const scorecardMs = hrMs(scorecardStartNs);

      // 2. Broadcast immediately via EventEmitter (nothing slow sits before broadcast!).
      const broadcastStartNs = process.hrtime.bigint();
      const serverTs = Date.now();
      matchEvents.emit('ball', {
        matchId: this.matchId,
        ball,
        scorecard,
        serverTs
      });
      const broadcastMs = hrMs(broadcastStartNs);

      // 3. Advance innings / match lifecycle after broadcast.
      const postEmitStartNs = process.hrtime.bigint();
      if (outcome.legal && st.ballInOver === 6) {
        await markOverCompleted({
          matchId: this.matchId,
          cycleId,
          innings,
          over: st.over
        }).catch(() => {});
        dbRoundTrips += 1;
      }
      const innLegal = st.legalBalls + (outcome.legal ? 1 : 0);
      const innWickets = st.wickets + (outcome.wicket ? 1 : 0);
      const innRuns = st.runs + outcome.runsBat + outcome.extras;

      if (innings === 1 && (innLegal >= maxLegalBalls || innWickets >= MAX_WICKETS)) {
        const target = innRuns + 1;
        await Match.updateOne(
          { _id: this.matchId },
          { $set: { currentInnings: 2, target } }
        );
        dbRoundTrips += 1;
        match.currentInnings = 2;
        match.target = target;
        matchEvents.emit('inningsEnd', {
          matchId: this.matchId,
          innings: 1,
          cycle,
          cycleId,
          target,
          balls: [...allCycleBalls]
        });
      } else if (
        innings === 2 &&
        ((match.target !== null && innRuns >= match.target) ||
          innLegal >= maxLegalBalls ||
          innWickets >= MAX_WICKETS)
      ) {
        let resultText = 'Match tied';
        if (match.target !== null && innRuns >= match.target) {
          resultText = `${battingTeam} won by ${MAX_WICKETS - innWickets} wicket(s)`;
        } else if (match.target !== null && innRuns < match.target - 1) {
          resultText = `${bowlingTeam} won by ${match.target - 1 - innRuns} run(s)`;
        }

        await Match.updateOne(
          { _id: this.matchId },
          { $set: { status: 'completed', resultText } }
        );
        dbRoundTrips += 1;
        match.status = 'completed';
        match.resultText = resultText;
        matchEvents.emit('inningsEnd', {
          matchId: this.matchId,
          innings: 2,
          cycle,
          cycleId,
          resultText,
          balls: [...allCycleBalls]
        });
      }

      const postEmitMs = hrMs(postEmitStartNs);
      const totalMs = hrMs(totalStartNs);
      if (process.env.NODE_ENV !== 'test' && (totalMs >= 500 || broadcastMs >= 50 || ball.seq % 10 === 0)) {
        const level = totalMs >= 1000 || broadcastMs >= 100 ? 'warn' : 'info';
        logger[level]('ball_timing', {
          matchId: this.matchId,
          seq: ball.seq,
          cycleBalls: allCycleBalls.length,
          cacheHit,
          dbRoundTrips,
          dbReadMs,
          lockMs,
          dbWriteMs,
          scorecardMs,
          broadcastMs,
          postEmitMs,
          totalMs
        });
      }

      return ball;
    } catch (err) {
      // Any read/lock/write failure invalidates the cache so the next tick reloads from MongoDB.
      this.invalidateState();
      throw err;
    }
  }
}

let demoSimulator = null;

export function getDemoSimulator(intervalMs = 3000) {
  if (!demoSimulator) {
    demoSimulator = new MatchSimulator({ matchId: DEMO_MATCH_ID, intervalMs });
  }
  return demoSimulator;
}
