import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getBallChip } from '../utils/ballFormat.js';
import { getTeamInitials } from '../utils/teamTheme.js';
import CricketGround from './CricketGround.jsx';
import PressureMeter from './PressureMeter.jsx';
import PushToggle from './PushToggle.jsx';
import RollingScore from './RollingScore.jsx';

const STATUS_LABEL = {
  connected: 'LIVE',
  reconnecting: 'RECONNECTING',
  offline: 'OFFLINE'
};

/**
 * Top bar matching the mockup ("KRIKBUZZ LIVE" + pill LIVE badge + controls).
 */
export function StadiumTopbar({
  matches,
  activeMatchId,
  onSelectMatch,
  wsStatus,
  online,
  replayGap = null,
  recoveredNotice = null,
  theme,
  onToggleTheme,
  user,
  onLogout
}) {
  const badgeKey = !online ? 'offline' : wsStatus;

  return (
    <div className={`stadium-topbar-wrap ${badgeKey !== 'connected' ? 'lights-dimmed' : ''}`}>
      <div className="topbar">
        <div className="brand-group">
          <Link to="/" className="brand-wordmark">
            <span className="brand-white">KRIKBUZZ</span>{' '}
            <span className="brand-green">LIVE</span>
          </Link>
        </div>

        <div className="topbar-actions">
          <span
            className={`live-pill pill-${badgeKey}`}
            role="status"
            aria-label={`Connection status: ${STATUS_LABEL[badgeKey] || 'OFFLINE'}`}
          >
            {STATUS_LABEL[badgeKey] || 'OFFLINE'}
          </span>
          <PushToggle matchId={activeMatchId} />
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
              <span className="user-avatar" aria-hidden="true">
                {getTeamInitials(user.name, 'U')}
              </span>
              <span className="user-name">{user.name}</span>
              <button type="button" className="btn-ghost btn-sm" onClick={onLogout}>
                Logout
              </button>
            </div>
          ) : (
            <Link to="/login" className="btn-login-pill">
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
              <span>
                {m.teams?.teamAShort} vs {m.teams?.teamBShort}
              </span>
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

      {online && wsStatus === 'reconnecting' && (
        <div className="reconnect-banner" role="status" aria-live="polite">
          Reconnecting to live stadium feed...
        </div>
      )}

      {recoveredNotice && recoveredNotice.count > 0 && (
        <div className="recovered-banner" role="status" aria-live="polite">
          Recovered {recoveredNotice.count} {recoveredNotice.count === 1 ? 'ball' : 'balls'}
        </div>
      )}

      {replayGap && (
        <div className="replay-gap-banner" role="alert">
          {replayGap.message ||
            `Complete replay is unavailable. Earliest retained sequence: #${replayGap.earliestAvailableSeq}.`}
        </div>
      )}
    </div>
  );
}

/**
 * Full Live Hero Scoreboard column matching "Live match.png":
 * gradient score banner, animated oval ground, colourful ball chips,
 * #171a4a batter/bowler card, and two-tone win estimate bar.
 */
export default function ScoreboardHeader({
  headerRef = null,
  matches = [],
  activeMatchId,
  onSelectMatch = () => {},
  match,
  recentBalls = [],
  wsStatus = 'connected',
  online = true,
  replayGap = null,
  recoveredNotice = null,
  lastLiveBallSeq = null,
  theme = 'dark',
  onToggleTheme = () => {},
  user = null,
  onLogout = () => {},
  includeTopbar = true
}) {
  const scorecard = match?.scorecard;
  const teams = match?.teams;
  const activeInnings = scorecard?.innings ?? match?.currentInnings ?? 1;
  const battingTeam =
    activeInnings === 2 ? teams?.innings2Team || teams?.teamB : teams?.innings1Team || teams?.teamA;
  const bowlingTeam =
    activeInnings === 2 ? teams?.innings1Team || teams?.teamA : teams?.innings2Team || teams?.teamB;

  const badgeKey = !online ? 'offline' : wsStatus;
  const lightsDimmed = badgeKey !== 'connected';

  const lastBall = recentBalls.length > 0 ? recentBalls[recentBalls.length - 1] : null;
  const eventKind = lastBall
    ? lastBall.wicket || lastBall.isWicket
      ? 'wicket'
      : lastBall.runsBat === 6
        ? 'six'
        : lastBall.runsBat === 4
          ? 'four'
          : null
    : null;

  const prevMatchIdRef = useRef(activeMatchId);
  const prevLastSeqRef = useRef(lastBall?.seq ?? null);
  const [flashSeq, setFlashSeq] = useState(null);
  const [hasHydratedBall, setHasHydratedBall] = useState(false);

  useEffect(() => {
    const nextSeq = lastBall?.seq ?? null;

    if (prevMatchIdRef.current !== activeMatchId) {
      prevMatchIdRef.current = activeMatchId;
      prevLastSeqRef.current = nextSeq;
      setFlashSeq(null);
      setHasHydratedBall(false);
      return;
    }

    if (nextSeq === null) {
      prevLastSeqRef.current = null;
      return;
    }

    // Absorb initial hydration without triggering shake/flash/roll animations.
    if (prevLastSeqRef.current === null) {
      prevLastSeqRef.current = nextSeq;
      setHasHydratedBall(false);
      return;
    }

    if (nextSeq > prevLastSeqRef.current) {
      prevLastSeqRef.current = nextSeq;
      const isReplaySuppressed = lastLiveBallSeq !== null && nextSeq !== lastLiveBallSeq;
      if (!isReplaySuppressed) {
        setHasHydratedBall(true);
        if (eventKind) {
          setFlashSeq(nextSeq);
        } else {
          setFlashSeq(null);
        }
      } else {
        setFlashSeq(null);
      }
    }
  }, [activeMatchId, lastBall?.seq, eventKind, lastLiveBallSeq]);

  const isNewHeroEvent = Boolean(eventKind && lastBall && flashSeq === lastBall.seq);

  const totalBalls = Math.max(6, Number(match?.format || 20) * 6);
  const legalBalls = Number(scorecard?.legalBalls ?? 0);
  const ballsLeft = Math.max(0, totalBalls - legalBalls);
  const hasChaseTarget =
    activeInnings === 2 && scorecard?.target !== null && scorecard?.target !== undefined;
  const runsNeeded = hasChaseTarget ? Math.max(0, Number(scorecard.target) - Number(scorecard.runs ?? 0)) : 0;
  const showChaseLine =
    hasChaseTarget &&
    runsNeeded > 0 &&
    ballsLeft > 0 &&
    Number(scorecard?.wickets ?? 0) < 10 &&
    match?.status !== 'completed';

  const activeBowlerStats = scorecard?.currentBowler
    ? scorecard.bowlers?.find((x) => x.name === scorecard.currentBowler)
    : null;

  return (
    <header
      ref={headerRef}
      className={`scoreboard-header ${lightsDimmed ? 'lights-dimmed' : ''}`}
    >
      {includeTopbar && (
        <StadiumTopbar
          matches={matches}
          activeMatchId={activeMatchId}
          onSelectMatch={onSelectMatch}
          wsStatus={wsStatus}
          online={online}
          replayGap={replayGap}
          recoveredNotice={recoveredNotice}
          theme={theme}
          onToggleTheme={onToggleTheme}
          user={user}
          onLogout={onLogout}
        />
      )}

      {match && scorecard ? (
        <div className="live-hero-stack">
          {/* Gradient Score Banner Card matching mockup */}
          <div className={`score-card ${isNewHeroEvent ? `hero-flash-${eventKind}` : ''}`}>
            <div className="score-banner-teams">
              <span className="batting-team-lg">{battingTeam}</span>
              <span className="bowling-team-vs">vs {bowlingTeam}</span>
            </div>

            <div className="score-banner-main">
              <RollingScore
                value={`${scorecard.runs}/${scorecard.wickets}`}
                animate={hasHydratedBall}
                matchId={activeMatchId}
                className="score-giant"
              />
              <span className="score-ov-inline">{scorecard.overs} ov</span>
            </div>

            {showChaseLine ? (
              <p className="chase-headline" role="status" aria-live="polite">
                NEED {runsNeeded} FROM {ballsLeft} BALLS
              </p>
            ) : match.resultText ? (
              <p className="chase-headline is-result">{match.resultText.toUpperCase()}</p>
            ) : (
              <p className="score-meta-row">
                CRR <strong>{scorecard.runRate}</strong>
                {scorecard.target !== null && scorecard.target !== undefined && (
                  <>
                    {' '}· TARGET <strong>{scorecard.target}</strong>
                  </>
                )}
                {scorecard.requiredRunRate !== null && scorecard.requiredRunRate !== undefined && (
                  <>
                    {' '}· RRR <strong>{scorecard.requiredRunRate}</strong>
                  </>
                )}
                <span className="inn-badge">
                  T{match.format} · INN {activeInnings}
                </span>
              </p>
            )}
          </div>

          {/* Signature Bold Oval Cricket Ground */}
          <CricketGround
            ball={lastBall}
            matchId={activeMatchId}
            liveEventSeq={lastLiveBallSeq}
            isDimmed={lightsDimmed}
            scorecard={scorecard}
            formatOvers={match.format}
          />

          {/* Colourful Ball Chips Row */}
          {recentBalls.length > 0 && (
            <div className="over-strip" aria-label="Recent deliveries">
              <div className="chip-row">
                {recentBalls.slice(-9).map((b) => {
                  const chip = getBallChip(b);
                  return (
                    <span
                      key={b.seq}
                      className={`ball-chip chip-${chip.kind} ${hasHydratedBall && b.seq === lastBall?.seq ? 'chip-slide-in' : ''}`}
                      title={`Seq ${b.seq}: ${b.over}.${b.ballInOver} (${chip.label})`}
                    >
                      {chip.label}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Sleek #171a4a Batter & Bowler Card matching mockup */}
          <div className="creases-card">
            <div className="batters-pair">
              {scorecard.currentBatters && scorecard.currentBatters.length > 0 ? (
                scorecard.currentBatters.map((b, idx) => (
                  <span key={b.name} className="batter-inline">
                    {idx === 0 && <span className="striker-dot" aria-hidden="true" />}
                    <span className="batter-nm">{b.name}</span>{' '}
                    <strong>{b.runs}</strong>{' '}
                    <span className="batter-balls">({b.balls})</span>
                  </span>
                ))
              ) : (
                <span className="mini-muted">Waiting for first ball</span>
              )}
            </div>

            {scorecard.currentBowler && (
              <div className="bowler-inline">
                <span className="bowler-tag">Bowling</span>
                <span className="bowler-nm">{scorecard.currentBowler}</span>
                {activeBowlerStats && (
                  <span className="bowler-fig">
                    <strong>
                      {activeBowlerStats.wickets}/{activeBowlerStats.runs}
                    </strong>{' '}
                    ({activeBowlerStats.overs})
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Two-tone Model Win Estimate Bar */}
          <PressureMeter
            scorecard={scorecard}
            formatOvers={match.format}
            battingTeamName={battingTeam}
            bowlingTeamName={bowlingTeam}
            battingColor="#3dff9a"
            bowlingColor="#ff6fb5"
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
