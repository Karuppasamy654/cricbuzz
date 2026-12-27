import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getBallChip } from '../utils/ballFormat.js';
import { getTeamInitials, getTeamPair } from '../utils/teamTheme.js';
import CricketGround from './CricketGround.jsx';
import PressureMeter from './PressureMeter.jsx';
import PushToggle from './PushToggle.jsx';
import RollingScore from './RollingScore.jsx';
import TeamCrest from './TeamCrest.jsx';

const STATUS_LABEL = {
  connected: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline'
};

export default function ScoreboardHeader({
  headerRef = null,
  matches,
  activeMatchId,
  onSelectMatch,
  match,
  recentBalls,
  wsStatus,
  online,
  replayGap = null,
  recoveredNotice = null,
  lastLiveBallSeq = null,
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

  const teamColors = getTeamPair(teams?.teamA, teams?.teamB);
  const battingPalette = battingTeam === teams?.teamB ? teamColors.teamB : teamColors.teamA;
  const bowlingPalette = battingTeam === teams?.teamB ? teamColors.teamA : teamColors.teamB;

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
  const eventLabel =
    eventKind === 'wicket' ? 'WICKET!' : eventKind === 'six' ? 'SIX!' : eventKind === 'four' ? 'FOUR!' : null;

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

  // Compute chase line strictly from authoritative backend scorecard figures.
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

  const isDark = theme !== 'light';
  const batBarColor = isDark ? battingPalette.primary : battingPalette.primaryLight;
  const bowlBarColor = isDark ? bowlingPalette.primary : bowlingPalette.primaryLight;

  return (
    <header
      ref={headerRef}
      className={`scoreboard-header ${lightsDimmed ? 'lights-dimmed' : ''}`}
      style={{
        '--team-a-primary': isDark ? teamColors.teamA.primary : teamColors.teamA.primaryLight,
        '--team-a-secondary': isDark ? teamColors.teamA.secondary : teamColors.teamA.secondaryLight,
        '--team-b-primary': isDark ? teamColors.teamB.primary : teamColors.teamB.primaryLight,
        '--team-b-secondary': isDark ? teamColors.teamB.secondary : teamColors.teamB.secondaryLight,
        '--batting-accent': batBarColor,
        '--bowling-accent': bowlBarColor
      }}
    >
      <div className="topbar">
        <div className="brand-group">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden="true">
              <span className="brand-dot" />
            </span>
            <span>
              Krikbuzz <span className="brand-accent">Live</span>
            </span>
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
          Reconnecting to stadium feed — floodlights dimmed until synced.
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

      {match && scorecard ? (
        <div className={`score-card ${isNewHeroEvent ? `hero-flash-${eventKind}` : ''}`}>
          {/* Split team-colour banner */}
          <div className="team-split-banner">
            <div className="team-side side-a">
              <TeamCrest
                name={teams?.teamA}
                shortCode={teams?.teamAShort}
                palette={teamColors.teamA}
                size={32}
                side="a"
              />
              <div className="team-side-text">
                <span className="team-side-code">{teams?.teamAShort || getTeamInitials(teams?.teamA)}</span>
                <span className="team-side-name">{teams?.teamA}</span>
              </div>
            </div>

            <div className="banner-center-meta">
              <span className={`status-text ${match.status === 'live' ? 'is-live' : ''}`}>
                {match.status?.toUpperCase()}
              </span>
              <span className="format-pill">
                T{match.format} · INN {activeInnings}
              </span>
            </div>

            <div className="team-side side-b">
              <div className="team-side-text align-right">
                <span className="team-side-code">{teams?.teamBShort || getTeamInitials(teams?.teamB)}</span>
                <span className="team-side-name">{teams?.teamB}</span>
              </div>
              <TeamCrest
                name={teams?.teamB}
                shortCode={teams?.teamBShort}
                palette={teamColors.teamB}
                size={32}
                side="b"
              />
            </div>
          </div>

          {/* Responsive hero grid: scoreboard info + signature top-down cricket ground */}
          <div className="hero-grid">
            <div className="hero-scoreboard-col">
              <div className="score-main-row">
                <div className="score-hero-left">
                  <div className="score-line">
                    <span className="batting-team">{battingTeam}</span>
                    <RollingScore
                      value={`${scorecard.runs}/${scorecard.wickets}`}
                      animate={hasHydratedBall}
                      matchId={activeMatchId}
                      className="score-big"
                    />
                    <span className="score-overs">({scorecard.overs})</span>
                    {eventLabel && (
                      <span
                        key={`evt-${lastBall.seq}`}
                        className={`hero-event-pill evt-${eventKind}`}
                      >
                        {eventLabel}
                      </span>
                    )}
                  </div>

                  {showChaseLine && (
                    <p className="chase-line" role="status" aria-live="polite">
                      Need <strong>{runsNeeded}</strong> {runsNeeded === 1 ? 'run' : 'runs'} from{' '}
                      <strong>{ballsLeft}</strong> {ballsLeft === 1 ? 'ball' : 'balls'}
                    </p>
                  )}

                  <p className="score-sub">
                    CRR <strong>{scorecard.runRate}</strong>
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

              {/* Dedicated batter & bowler cards */}
              <div className="players-grid">
                <div className="player-card batting-card">
                  <span className="mini-label">At the crease</span>
                  {scorecard.currentBatters && scorecard.currentBatters.length > 0 ? (
                    <div className="player-list">
                      {scorecard.currentBatters.map((b, idx) => (
                        <span key={b.name} className="player-row">
                          <span className="player-name">
                            {idx === 0 && <span className="striker-dot" aria-hidden="true" />}
                            {b.name}
                          </span>
                          <span className="player-stat">
                            <strong>{b.runs}</strong>
                            <span className="player-muted">({b.balls})</span>
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="mini-muted">Waiting for first ball</span>
                  )}
                </div>

                <div className="player-card bowling-card">
                  <span className="mini-label">Bowling</span>
                  {scorecard.currentBowler ? (
                    <div className="player-list">
                      <span className="player-row">
                        <span className="player-name">{scorecard.currentBowler}</span>
                        {activeBowlerStats ? (
                          <span className="player-stat">
                            <strong>
                              {activeBowlerStats.wickets}/{activeBowlerStats.runs}
                            </strong>
                            <span className="player-muted">({activeBowlerStats.overs})</span>
                          </span>
                        ) : null}
                      </span>
                    </div>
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
            </div>

            <div className="hero-ground-col">
              <CricketGround
                ball={lastBall}
                matchId={activeMatchId}
                liveEventSeq={lastLiveBallSeq}
                isDimmed={lightsDimmed}
                battingPalette={battingPalette}
                bowlingPalette={bowlingPalette}
              />
            </div>
          </div>

          <PressureMeter
            scorecard={scorecard}
            formatOvers={match.format}
            battingTeamName={battingTeam}
            bowlingTeamName={bowlingTeam}
            battingColor={batBarColor}
            bowlingColor={bowlBarColor}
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
