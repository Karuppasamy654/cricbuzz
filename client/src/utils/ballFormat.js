export function getBallChip(ball) {
  if (!ball) return { label: '-', kind: 'dot' };
  if (ball.wicket || ball.isWicket) return { label: 'W', kind: 'wicket' };
  if (ball.extraType === 'wide') {
    return { label: ball.extras > 1 ? `${ball.extras}Wd` : 'Wd', kind: 'wide' };
  }
  if (ball.extraType === 'noball') {
    return { label: ball.runsBat > 0 ? `${ball.runsBat}+Nb` : 'Nb', kind: 'noball' };
  }
  if (ball.extraType === 'bye') return { label: `${ball.extras}B`, kind: 'run' };
  if (ball.extraType === 'legbye') return { label: `${ball.extras}Lb`, kind: 'run' };
  if (ball.runsBat === 6) return { label: '6', kind: 'six' };
  if (ball.runsBat === 4) return { label: '4', kind: 'four' };
  if ((ball.runs ?? ball.runsBat ?? 0) === 0) return { label: '0', kind: 'dot' };
  return { label: String(ball.runs ?? ball.runsBat ?? 0), kind: 'run' };
}

export function formatBallDescription(ball) {
  if (!ball) return '';
  if (ball.wicket || ball.isWicket) {
    return `Wicket (${ball.wicketKind || 'out'})`;
  }
  if (ball.extraType === 'wide') return `Wide (+${ball.extras})`;
  if (ball.extraType === 'noball') return `No-ball (+${ball.runs ?? ball.runsBat + ball.extras})`;
  if (ball.extraType === 'bye') return `Bye (+${ball.extras})`;
  if (ball.extraType === 'legbye') return `Leg-bye (+${ball.extras})`;
  const runs = ball.runs ?? ball.runsBat ?? 0;
  if (runs === 6) return 'SIX!';
  if (runs === 4) return 'FOUR!';
  if (runs === 0) return 'Dot ball';
  return `${runs} run${runs === 1 ? '' : 's'}`;
}

export function formatTimestamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function buildWsUrl(matchId, since = 0) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${Math.max(0, Math.floor(since))}`;
}
