import { describe, expect, it } from 'vitest';
import { calcRunRate, computeScorecard, formatOvers } from '../src/services/scorecard.js';

function makeBall(overrides) {
  return {
    matchId: 'demo',
    seq: 1,
    innings: 1,
    over: 0,
    ballInOver: 1,
    legal: true,
    batter: 'Aarav',
    nonStriker: 'Rohan',
    bowler: 'Sandeep',
    runsBat: 0,
    extras: 0,
    extraType: null,
    wicket: false,
    wicketKind: null,
    dismissed: null,
    ...overrides
  };
}

describe('computeScorecard (unit)', () => {
  it('handles zero balls safely with runRate = 0 and overs = "0.0"', () => {
    const sc = computeScorecard([]);
    expect(sc.innings).toBe(1);
    expect(sc.runs).toBe(0);
    expect(sc.wickets).toBe(0);
    expect(sc.legalBalls).toBe(0);
    expect(sc.overs).toBe('0.0');
    expect(sc.runRate).toBe(0);
    expect(sc.batters).toEqual([]);
    expect(sc.bowlers).toEqual([]);
    expect(calcRunRate(10, 0)).toBe(0);
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(75)).toBe('12.3');
  });

  it('handles wides, no-balls, byes, leg-byes accurately', () => {
    const balls = [
      // Wide: +1 extra, NOT legal, bowler charged 1, batter ball faced NOT incremented
      makeBall({ seq: 1, legal: false, runsBat: 0, extras: 1, extraType: 'wide' }),
      // No-ball + 4 off bat: +5 total, NOT legal, bowler charged 5, batter +4 runs & +1 ball
      makeBall({ seq: 2, legal: false, runsBat: 4, extras: 1, extraType: 'noball' }),
      // Bye: +2 extras, legal, NOT charged to bowler, batter +1 ball & 0 runs
      makeBall({ seq: 3, legal: true, runsBat: 0, extras: 2, extraType: 'bye' }),
      // Leg-bye: +1 extra, legal, NOT charged to bowler, batter +1 ball & 0 runs
      makeBall({ seq: 4, legal: true, runsBat: 0, extras: 1, extraType: 'legbye' }),
      // Regular 6 off bat
      makeBall({ seq: 5, legal: true, runsBat: 6, extras: 0, extraType: null })
    ];

    const sc = computeScorecard(balls);
    expect(sc.runs).toBe(1 + 5 + 2 + 1 + 6); // 15
    expect(sc.legalBalls).toBe(3);
    expect(sc.overs).toBe('0.3');
    expect(sc.runRate).toBe(30); // 15 / (3/6)
    expect(sc.extras).toEqual({ total: 5, wide: 1, noball: 1, bye: 2, legbye: 1 });
    expect(sc.fours).toBe(1);
    expect(sc.sixes).toBe(1);

    const aarav = sc.batters.find((b) => b.name === 'Aarav');
    expect(aarav.runs).toBe(10); // 4 + 6
    expect(aarav.balls).toBe(4); // noball + bye + legbye + 6 (excludes wide)
    expect(aarav.fours).toBe(1);
    expect(aarav.sixes).toBe(1);

    const sandeep = sc.bowlers.find((b) => b.name === 'Sandeep');
    expect(sandeep.legalBalls).toBe(3);
    expect(sandeep.overs).toBe('0.3');
    expect(sandeep.runs).toBe(12); // wide(1) + noball(5) + 6, excludes bye(2) & legbye(1)
    expect(sandeep.wides).toBe(1);
    expect(sandeep.noBalls).toBe(1);
    expect(sandeep.economy).toBe(24);
  });

  it('handles over rollover only on legal balls', () => {
    const balls = [
      makeBall({ seq: 1, legal: true, runsBat: 1 }),
      makeBall({ seq: 2, legal: false, extras: 1, extraType: 'wide' }),
      makeBall({ seq: 3, legal: true, runsBat: 0 }),
      makeBall({ seq: 4, legal: true, runsBat: 2 }),
      makeBall({ seq: 5, legal: false, extras: 1, extraType: 'noball' }),
      makeBall({ seq: 6, legal: true, runsBat: 4 }),
      makeBall({ seq: 7, legal: true, runsBat: 0 }),
      makeBall({ seq: 8, legal: true, runsBat: 1 })
    ];
    const afterOneOver = computeScorecard(balls);
    expect(afterOneOver.legalBalls).toBe(6);
    expect(afterOneOver.overs).toBe('1.0');
    expect(afterOneOver.runs).toBe(10);

    balls.push(makeBall({ seq: 9, over: 1, ballInOver: 1, legal: true, runsBat: 4, bowler: 'Deepak' }));
    const nextOver = computeScorecard(balls);
    expect(nextOver.legalBalls).toBe(7);
    expect(nextOver.overs).toBe('1.1');
    expect(nextOver.overRuns).toEqual([
      { over: 0, runs: 10 },
      { over: 1, runs: 4 }
    ]);
  });

  it('credits wickets to bowler for bowled/caught but not for runout', () => {
    const balls = [
      makeBall({ seq: 1, batter: 'Aarav', wicket: true, wicketKind: 'bowled', dismissed: 'Aarav' }),
      makeBall({ seq: 2, batter: 'Rohan', wicket: true, wicketKind: 'runout', dismissed: 'Rohan' }),
      makeBall({ seq: 3, batter: 'Kabir', wicket: true, wicketKind: 'caught', dismissed: 'Kabir' })
    ];

    const sc = computeScorecard(balls);
    expect(sc.wickets).toBe(3);
    const sandeep = sc.bowlers.find((b) => b.name === 'Sandeep');
    expect(sandeep.wickets).toBe(2); // bowled + caught only
    expect(sc.batters.find((b) => b.name === 'Aarav').out).toBe(true);
    expect(sc.batters.find((b) => b.name === 'Rohan').dismissal).toBe('runout');
  });

  it('handles innings change, target, required runs, and required run rate', () => {
    const balls = [
      makeBall({ seq: 1, innings: 1, over: 0, runsBat: 6 }),
      makeBall({ seq: 2, innings: 1, over: 0, runsBat: 4 }),
      makeBall({ seq: 3, innings: 1, over: 0, runsBat: 2 }),
      // Unsorted delivery order check
      makeBall({ seq: 5, innings: 2, over: 0, runsBat: 4, batter: 'Karthik', bowler: 'Kunal' }),
      makeBall({ seq: 4, innings: 2, over: 0, runsBat: 1, batter: 'Karthik', bowler: 'Kunal' })
    ];
    const snapshot = [...balls];
    const sc = computeScorecard(balls, { oversLimit: 2 });

    // Input array was not mutated.
    expect(balls.map((b) => b.seq)).toEqual(snapshot.map((b) => b.seq));

    expect(sc.innings).toBe(2);
    expect(sc.innings1.runs).toBe(12);
    expect(sc.innings2.runs).toBe(5);
    expect(sc.target).toBe(13);
    expect(sc.requiredRuns).toBe(8);
    expect(sc.ballsRemaining).toBe(10); // 12 total - 2 played
    expect(sc.requiredRunRate).toBe(4.8); // 8 / (10/6)
  });
});
