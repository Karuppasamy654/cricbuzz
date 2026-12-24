/**
 * Transparent, deterministic estimated win probability / pressure indicator
 * computed purely from backend scorecard fields (NEVER invented by an LLM).
 * Clearly labeled in the UI as an estimate, not an official probability.
 */
export function estimateWinProbability(scorecard, formatOvers = 20) {
  if (!scorecard) return null;

  const innings = scorecard.innings === 2 ? 2 : 1;
  const runs = Number(scorecard.runs ?? 0);
  const wickets = Number(scorecard.wickets ?? 0);
  const legalBalls = Number(scorecard.legalBalls ?? 0);
  const totalBalls = Math.max(6, Number(formatOvers || 20) * 6);
  const ballsLeft = Math.max(0, totalBalls - legalBalls);
  const wicketsLeft = Math.max(0, 10 - wickets);

  // Innings 2 chase mode: transparent logistic model over RRR-vs-par gap and wickets in hand.
  if (innings === 2 && scorecard.target !== null && scorecard.target !== undefined) {
    const target = Number(scorecard.target);
    const runsNeeded = Math.max(0, target - runs);

    if (runsNeeded === 0) {
      return {
        mode: 'chase',
        battingTeamPct: 100,
        pressureLabel: 'Won',
        factors: [
          { label: 'Target reached', value: `${target}` },
          { label: 'Wickets left', value: `${wicketsLeft}` }
        ]
      };
    }
    if (ballsLeft === 0 || wicketsLeft === 0) {
      return {
        mode: 'chase',
        battingTeamPct: 0,
        pressureLabel: 'Complete',
        factors: [
          { label: 'Runs short', value: `${runsNeeded}` },
          { label: 'Wickets left', value: `${wicketsLeft}` },
          { label: 'Balls left', value: `${ballsLeft}` }
        ]
      };
    }

    const reqRate = runsNeeded / (ballsLeft / 6);
    const currRate = legalBalls > 0 ? runs / (legalBalls / 6) : reqRate;
    const rateGap = currRate - reqRate; // positive = ahead of chase
    const wicketFactor = (wicketsLeft - 5) * 0.28;
    const z = Math.max(-6, Math.min(6, rateGap * 0.42 + wicketFactor));
    const pct = Math.round((1 / (1 + Math.exp(-z))) * 100);
    const clamped = Math.max(3, Math.min(97, pct));

    const pressureLabel =
      reqRate >= 12 || wicketsLeft <= 3 ? 'High pressure' : reqRate >= 9 ? 'Moderate' : 'In control';

    return {
      mode: 'chase',
      battingTeamPct: clamped,
      requiredRunRate: Number(reqRate.toFixed(2)),
      pressureLabel,
      factors: [
        { label: 'Runs needed', value: `${runsNeeded}` },
        { label: 'Balls left', value: `${ballsLeft}` },
        { label: 'Required RR', value: reqRate.toFixed(2) },
        { label: 'Wickets left', value: `${wicketsLeft}` }
      ]
    };
  }

  // Innings 1 momentum / batting advantage index (estimate based on run rate & wickets in hand).
  const currRate = legalBalls > 0 ? runs / (legalBalls / 6) : 0;
  const parRate = 8.0;
  const rateDelta = legalBalls > 0 ? currRate - parRate : 0;
  const wicketDelta = (wicketsLeft - 7) * 0.25;
  const z = Math.max(-5, Math.min(5, rateDelta * 0.35 + wicketDelta));
  const pct = legalBalls === 0 ? 50 : Math.max(10, Math.min(90, Math.round((1 / (1 + Math.exp(-z))) * 100)));
  const pressureLabel =
    legalBalls === 0 ? 'Even start' : pct >= 60 ? 'Batting momentum' : pct <= 40 ? 'Bowling pressure' : 'Balanced';

  return {
    mode: 'first-innings',
    battingTeamPct: pct,
    pressureLabel,
    factors: [
      { label: 'Current RR', value: currRate.toFixed(2) },
      { label: 'Par benchmark', value: parRate.toFixed(1) },
      { label: 'Wickets left', value: `${wicketsLeft}` },
      { label: 'Balls left', value: `${ballsLeft}` }
    ]
  };
}
