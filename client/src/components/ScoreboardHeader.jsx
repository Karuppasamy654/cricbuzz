import { Link } from 'react-router-dom';
import { getBallChip } from '../utils/ballFormat.js';
import PressureMeter from './PressureMeter.jsx';

const STATUS_LABEL = {
  connected: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline'
};

export default function ScoreboardHeader({
  matches,
  activeMatchId,
  onSelectMatch,
  match,
  recentBalls,
  wsStatus,
  online,
  theme,
  onToggleTheme,
  user,
  onLogout
}) {
  const scorecard = match?.scorecard;
  const teams = match?.teams;
  const activeInnings = scorecard?.innings ?? match?.currentInnings ?? 1;
  const battingTeam =
    activeInnings === 2 ? teams?.innings2Team || teams?.teamB : teams?.innings1Team || teams?.teamA;
  const bowlingTeam =
    activeInnings === 2 ? teams?.innings1Team || teams?.teamA : teams?.innings2Team || teams?.teamB;

  const badgeKey = !online ? 'offline' : wsStatus;

  return (
    <header className="scoreboard-header">
      <div className="topbar">
        <div className="brand-group">
          <Link to="/" className="brand">
            <span className="brand-dot" aria-hidden="true" />
            Krikbuzz Live
          </Link>
          <span
            className={`conn-badge conn-${badgeKey}`}
            role="status"
            aria-label={`Connection status: ${STATUS_LABEL[badgeKey] || 'Offline'}`}
          >
            <span className="conn-dot" aria-hidden="true" />
            {STATUS_LABEL[badgeKey] || 'Offline'}
          </span>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>

          {user ? (
            <div className="user-pill">
              <span className="user-name">{user.name}</span>
              <button type="button" className="btn-ghost btn-sm" onClick={onLogout}>
                Logout
              </button>
            </div>
          ) : (
            <Link to="/login" className="btn-primary btn-sm">
              Login
            </Link>
          )}
        </div>
      </div>

      {matches.length > 1 && (
        <div className="match-switcher" role="group" aria-label="Select match">
          {matches.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`match-pill ${m.id === activeMatchId ? 'active' : ''}`}
              onClick={() => onSelectMatch(m.id)}
              aria-pressed={m.id === activeMatchId}
            >
              <span>{m.teams?.teamAShort} vs {m.teams?.teamBShort}</span>
              <span className={`pill-status ${m.status}`}>{m.status}</span>
            </button>
          ))}
        </div>
      )}

      {!online && (
        <div className="offline-banner" role="alert">
          You are offline — showing the last cached scorecard.
        </div>
      )}

      {match && scorecard ? (
        <div className="score-card">
          <div className="score-main-row">
            <div>
              <p className="match-meta">
                {match.teams?.teamA} vs {match.teams?.teamB} · T{match.format} ·{' '}
                <span className="status-text">{match.status?.toUpperCase()}</span>
                {match.cycle > 1 ? ` · Cycle ${match.cycle}` : ''}
              </p>
              <div className="score-line">
                <span className="batting-team">{battingTeam}</span>
                <span className="score-big">
                  {scorecard.runs}/{scorecard.wickets}
                </span>
                <span className="score-overs">({scorecard.overs})</span>
              </div>
              <p className="score-sub">
                Innings {activeInnings} · CRR <strong>{scorecard.runRate}</strong>
                {scorecard.target !== null && scorecard.target !== undefined && (
                  <>
                    {' '}· Target <strong>{scorecard.target}</strong>
                  </>
                )}
                {scorecard.requiredRunRate !== null && scorecard.requiredRunRate !== undefined && (
                  <>
                    {' '}· RRR <strong>{scorecard.requiredRunRate}</strong>
                  </>
                )}
              </p>
              {match.resultText && <p className="result-banner">{match.resultText}</p>}
            </div>

            {scorecard.innings1 && activeInnings === 2 && (
              <div className="inn1-chip">
                <span>1st Inn</span>
                <strong>
                  {scorecard.innings1.runs}/{scorecard.innings1.wickets}
                </strong>
                <span>({scorecard.innings1.overs})</span>
              </div>
            )}
          </div>

          <div className="mini-figures">
            <div className="mini-col">
              <span className="mini-label">Batting</span>
              {scorecard.currentBatters && scorecard.currentBatters.length > 0 ? (
                scorecard.currentBatters.map((b) => (
                  <span key={b.name} className="mini-item">
                    {b.name} <strong>{b.runs}</strong>({b.balls})
                  </span>
                ))
              ) : (
                <span className="mini-muted">Waiting for first ball</span>
              )}
            </div>

            <div className="mini-col">
              <span className="mini-label">Bowling</span>
              {scorecard.currentBowler ? (
                (() => {
                  const bw = scorecard.bowlers?.find((x) => x.name === scorecard.currentBowler);
                  return (
                    <span className="mini-item">
                      {scorecard.currentBowler}{' '}
                      {bw ? (
                        <strong>
                          {bw.wickets}/{bw.runs} ({bw.overs})
                        </strong>
                      ) : null}
                    </span>
                  );
                })()
              ) : (
                <span className="mini-muted">—</span>
              )}
            </div>
          </div>

          {recentBalls.length > 0 && (
            <div className="over-strip" aria-label="Recent deliveries">
              <span className="strip-label">Recent</span>
              <div className="chip-row">
                {recentBalls.slice(-10).map((b) => {
                  const chip = getBallChip(b);
                  return (
                    <span
                      key={b.seq}
                      className={`ball-chip chip-${chip.kind}`}
                      title={`Seq ${b.seq}: ${b.over}.${b.ballInOver}`}
                    >
                      {chip.label}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <PressureMeter
            scorecard={scorecard}
            formatOvers={match.format}
            battingTeamName={battingTeam}
            bowlingTeamName={bowlingTeam}
          />
        </div>
      ) : (
        <div className="score-card skeleton-block" aria-busy="true">
          <div className="skeleton-line w-60" />
          <div className="skeleton-line lg w-40" />
          <div className="skeleton-line w-80" />
        </div>
      )}
    </header>
  );
}
