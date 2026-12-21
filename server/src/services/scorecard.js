/**
 * Pure scorecard calculation derived strictly from persisted ball documents.
 * Cricket rules enforced:
 * - Wides & no-balls add runs (extras + runsBat) and are NOT legal balls.
 * - Overs count legal balls only (6 legal balls = 1 completed over, shown as "O.B").
 * - Run rate = runs / (legalBalls / 6); returns 0 when legalBalls === 0.
 * - Wides do not count as balls faced by the batter; no-balls, byes, leg-byes do.
 * - Byes & leg-byes are NOT charged to the bowler's runs conceded.
 * - Run-outs / retired wickets do NOT credit the bowler with a wicket.
 */

const NON_BOWLER_WICKETS = new Set([
  'runout',
  'run out',
  'retired',
  'retired out',
  'retired hurt',
  'obstructing the field',
  'timed out',
  'hit the ball twice'
]);

/**
 * Formats legal balls into cricket over notation "O.B" (e.g. 75 -> "12.3").
 * @param {number} legalBalls
 * @returns {string}
 */
export function formatOvers(legalBalls) {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const rem = safeBalls % 6;
  return `${completedOvers}.${rem}`;
}

/**
 * Computes run rate rounded to 2 decimal places. Returns 0 for 0 legal balls.
 * @param {number} runs
 * @param {number} legalBalls
 * @returns {number}
 */
export function calcRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return 0;
  return Number((runs / (legalBalls / 6)).toFixed(2));
}

function createEmptyInnings(inningsNumber) {
  return {
    innings: inningsNumber,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    extras: {
      total: 0,
      wide: 0,
      noball: 0,
      bye: 0,
      legbye: 0
    },
    fours: 0,
    sixes: 0,
    batters: [],
    bowlers: [],
    currentBatters: [],
    currentBowler: null,
    lastBall: null,
    overRuns: []
  };
}

function ensureBatter(map, name) {
  if (!map.has(name)) {
    map.set(name, {
      name,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      out: false,
      dismissal: null
    });
  }
  return map.get(name);
}

function ensureBowler(map, name) {
  if (!map.has(name)) {
    map.set(name, {
      name,
      legalBalls: 0,
      overs: '0.0',
      runs: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0,
      economy: 0
    });
  }
  return map.get(name);
}

/**
 * Computes full per-innings and active match scorecard from an array of balls.
 * Safe on empty input and unsorted input (sorts by seq ascending without mutating).
 *
 * @param {Array<object>} balls
 * @param {{ target?: number | null, oversLimit?: number }} [options]
 */
export function computeScorecard(balls, options = {}) {
  const safeBalls = Array.isArray(balls) ? [...balls] : [];
  safeBalls.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  const inningsState = {
    1: {
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      extras: { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 },
      fours: 0,
      sixes: 0,
      batters: new Map(),
      bowlers: new Map(),
      overRuns: new Map(),
      lastBall: null,
      lastBowler: null
    },
    2: {
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      extras: { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 },
      fours: 0,
      sixes: 0,
      batters: new Map(),
      bowlers: new Map(),
      overRuns: new Map(),
      lastBall: null,
      lastBowler: null
    }
  };

  let activeInnings = 1;

  for (const ball of safeBalls) {
    const innNum = ball.innings === 2 ? 2 : 1;
    if (innNum > activeInnings) activeInnings = innNum;
    const st = inningsState[innNum];

    const runsBat = Number(ball.runsBat || 0);
    const extras = Number(ball.extras || 0);
    const extraType = ball.extraType || null;
    const isLegal = Boolean(ball.legal);
    const totalBallRuns = runsBat + extras;

    st.runs += totalBallRuns;
    if (isLegal) st.legalBalls += 1;
    st.lastBall = ball;
    st.lastBowler = ball.bowler;

    // Over-by-over totals
    const overIdx = Number(ball.over ?? 0);
    st.overRuns.set(overIdx, (st.overRuns.get(overIdx) || 0) + totalBallRuns);

    // Extras breakdown
    if (extras > 0) {
      st.extras.total += extras;
      if (extraType && extraType in st.extras) {
        st.extras[extraType] += extras;
      }
    }

    // Boundaries (bat runs only)
    if (runsBat === 4) st.fours += 1;
    if (runsBat === 6) st.sixes += 1;

    // Batter figures
    const batter = ensureBatter(st.batters, ball.batter);
    if (ball.nonStriker) ensureBatter(st.batters, ball.nonStriker);
    batter.runs += runsBat;
    if (extraType !== 'wide') {
      batter.balls += 1;
    }
    if (runsBat === 4) batter.fours += 1;
    if (runsBat === 6) batter.sixes += 1;

    // Bowler figures
    const bowler = ensureBowler(st.bowlers, ball.bowler);
    if (isLegal) bowler.legalBalls += 1;
    if (extraType === 'wide') {
      bowler.runs += totalBallRuns;
      bowler.wides += 1;
    } else if (extraType === 'noball') {
      bowler.runs += totalBallRuns;
      bowler.noBalls += 1;
    } else if (extraType === 'bye' || extraType === 'legbye') {
      // Byes and leg-byes are not charged against the bowler.
    } else {
      bowler.runs += runsBat;
    }

    // Wicket handling
    if (ball.wicket) {
      st.wickets += 1;
      const dismissedName = ball.dismissed || ball.batter;
      const dismissedBatter = ensureBatter(st.batters, dismissedName);
      dismissedBatter.out = true;
      dismissedBatter.dismissal = ball.wicketKind || 'out';

      const kindNorm = String(ball.wicketKind || '').trim().toLowerCase();
      if (!NON_BOWLER_WICKETS.has(kindNorm)) {
        bowler.wickets += 1;
      }
    }
  }

  function finalizeInnings(innNum) {
    const st = inningsState[innNum];
    if (!st.lastBall && innNum === 2) {
      return null;
    }
    if (!st.lastBall && innNum === 1 && safeBalls.length === 0) {
      return createEmptyInnings(1);
    }

    const batters = Array.from(st.batters.values()).map((b) => ({
      ...b,
      strikeRate: b.balls > 0 ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0
    }));

    const bowlers = Array.from(st.bowlers.values()).map((bw) => ({
      ...bw,
      overs: formatOvers(bw.legalBalls),
      economy: calcRunRate(bw.runs, bw.legalBalls)
    }));

    const overRuns = Array.from(st.overRuns.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([over, runs]) => ({ over, runs }));

    const currentBatters = batters.filter((b) => !b.out).slice(-2);

    return {
      innings: innNum,
      runs: st.runs,
      wickets: st.wickets,
      legalBalls: st.legalBalls,
      overs: formatOvers(st.legalBalls),
      runRate: calcRunRate(st.runs, st.legalBalls),
      extras: st.extras,
      fours: st.fours,
      sixes: st.sixes,
      batters,
      bowlers,
      currentBatters,
      currentBowler: st.lastBowler,
      lastBall: st.lastBall,
      overRuns
    };
  }

  const innings1 = finalizeInnings(1);
  const innings2 = finalizeInnings(2);
  const current = (activeInnings === 2 && innings2 ? innings2 : innings1) || createEmptyInnings(1);

  const oversLimit = Number(options.oversLimit || 20);
  const target =
    options.target !== undefined && options.target !== null
      ? Number(options.target)
      : activeInnings === 2 && innings1
        ? innings1.runs + 1
        : null;

  let requiredRuns = null;
  let ballsRemaining = Math.max(0, oversLimit * 6 - current.legalBalls);
  let requiredRunRate = null;
  if (activeInnings === 2 && target !== null) {
    requiredRuns = Math.max(0, target - current.runs);
    requiredRunRate = ballsRemaining > 0 ? calcRunRate(requiredRuns, ballsRemaining) : null;
  }

  return {
    innings: activeInnings,
    runs: current.runs,
    wickets: current.wickets,
    legalBalls: current.legalBalls,
    overs: current.overs,
    runRate: current.runRate,
    extras: current.extras,
    fours: current.fours,
    sixes: current.sixes,
    target,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    batters: current.batters,
    bowlers: current.bowlers,
    currentBatters: current.currentBatters,
    currentBowler: current.currentBowler,
    overRuns: current.overRuns,
    innings1,
    innings2
  };
}
