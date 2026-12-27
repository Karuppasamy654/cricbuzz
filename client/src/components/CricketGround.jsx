import { useEffect, useMemo, useRef, useState } from 'react';

const CX = 180;
const CY = 108;
const RX = 158;
const RY = 88;
const PITCH_BOWL_Y = CY - 26;
const PITCH_BAT_Y = CY + 26;

// 24 radiant starburst rays matching the "MASSIVE SIX!" mockup.
const SIX_RAY_COLORS = ['#ffd23f', '#3dff9a', '#7df9ff', '#ff6fb5'];
const SIX_RAYS = Array.from({ length: 24 }, (_, idx) => ({
  angle: idx * 15,
  color: SIX_RAY_COLORS[idx % SIX_RAY_COLORS.length]
}));

/**
 * Computes a deterministic illustrative curved shot path from ball seq
 * when backend delivery data does not contain real shot tracking coordinates.
 */
function computeShotPath(ball) {
  if (!ball) return null;
  const seq = Number(ball.seq || 1);
  const runsBat = Number(ball.runsBat || 0);
  const isWicket = Boolean(ball.wicket || ball.isWicket);
  const isFour = runsBat === 4;
  const isSix = runsBat === 6;

  const hasRealAngle = typeof ball.shotAngle === 'number' && Number.isFinite(ball.shotAngle);
  // Default illustrative angle favors clean wide angles on the oval like the mockup.
  const seeded = hasRealAngle ? ball.shotAngle : (((seq * 137.5) % 300) - 150);
  const rad = (seeded * Math.PI) / 180;

  let dist = 0.28;
  if (isWicket) dist = 0.05;
  else if (ball.extraType === 'wide') dist = 0.16;
  else if (isSix) dist = 1.07;
  else if (isFour) dist = 0.99;
  else if (runsBat === 3) dist = 0.8;
  else if (runsBat === 2) dist = 0.64;
  else if (runsBat === 1) dist = 0.48;
  else dist = 0.2;

  const endX = Math.max(18, Math.min(342, CX + Math.cos(rad) * RX * dist));
  const endY = Math.max(16, Math.min(198, CY + Math.sin(rad) * RY * dist * 0.9));

  // Smooth quadratic arc curve like the Live match mockup.
  const midX = (CX + endX) / 2;
  const midY = (PITCH_BAT_Y + endY) / 2 + (endX >= CX ? 12 : -12);
  const curveD = `M ${CX} ${PITCH_BAT_Y - 4} Q ${midX.toFixed(1)} ${midY.toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}`;

  const tx = Math.round(endX - CX);
  const ty = Math.round(endY - (PITCH_BAT_Y - 4));

  return {
    hasRealAngle,
    isWicket,
    isFour,
    isSix,
    endX,
    endY,
    tx,
    ty,
    curveD,
    kind: isWicket ? 'wicket' : isSix ? 'six' : isFour ? 'four' : runsBat > 0 ? 'run' : 'dot'
  };
}

/**
 * Bold vibrant top-down oval cricket ground matching the Live match mockup.
 * Animates delivery + shot streak ONLY for genuinely new live balls
 * (never on initial page load, match switch, or reconnect replay).
 */
export default function CricketGround({
  ball,
  matchId,
  liveEventSeq = null,
  isDimmed = false,
  scorecard = null,
  formatOvers = 20
}) {
  const prevMatchIdRef = useRef(matchId);
  const prevBallSeqRef = useRef(ball?.seq ?? null);
  const clearTimerRef = useRef(null);
  const [activeFx, setActiveFx] = useState(null); // { seq, kind, ball }

  const shot = useMemo(() => computeShotPath(ball), [ball]);
  const isIllustrative = !shot || !shot.hasRealAngle;

  useEffect(() => {
    const nextSeq = ball?.seq ?? null;

    if (prevMatchIdRef.current !== matchId) {
      prevMatchIdRef.current = matchId;
      prevBallSeqRef.current = nextSeq;
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
      setActiveFx(null);
      return;
    }

    if (nextSeq === null) {
      prevBallSeqRef.current = null;
      return;
    }

    // Absorb initial hydration without triggering celebrations.
    if (prevBallSeqRef.current === null) {
      prevBallSeqRef.current = nextSeq;
      return;
    }

    if (nextSeq > prevBallSeqRef.current) {
      prevBallSeqRef.current = nextSeq;

      // Guard: suppress animations on reconnect replay bursts.
      if (liveEventSeq !== null && nextSeq !== liveEventSeq) {
        return;
      }

      const kind =
        ball.wicket || ball.isWicket
          ? 'wicket'
          : ball.runsBat === 6
            ? 'six'
            : ball.runsBat === 4
              ? 'four'
              : 'play';

      setActiveFx({ seq: nextSeq, kind, ball });

      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
      clearTimerRef.current = setTimeout(() => {
        setActiveFx(null);
      }, 1850);
    }
  }, [matchId, ball, liveEventSeq]);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    };
  }, []);

  const showFx = activeFx && ball && activeFx.seq === ball.seq;
  const fxKind = showFx ? activeFx.kind : null;

  // Compute chase line for the Six moment overlay.
  const totalBalls = Math.max(6, Number(formatOvers || 20) * 6);
  const ballsLeft = Math.max(0, totalBalls - Number(scorecard?.legalBalls ?? 0));
  const hasChase =
    scorecard?.innings === 2 && scorecard?.target !== null && scorecard?.target !== undefined;
  const runsNeeded = hasChase ? Math.max(0, Number(scorecard.target) - Number(scorecard.runs ?? 0)) : 0;

  return (
    <section
      className={`ground-panel ${isDimmed ? 'is-dimmed' : ''} ${fxKind ? `ground-fx-${fxKind}` : ''}`}
      aria-label="Animated top-down cricket ground"
    >
      <div className="ground-stage">
        <span
          className="illustrative-badge"
          title="Shot direction is illustrative because delivery data does not include tracking coordinates"
        >
          {isIllustrative ? 'Illustrative' : 'Live track'}
        </span>

        <svg
          className="ground-svg"
          viewBox="0 0 360 216"
          role="img"
          aria-label={
            ball
              ? `Ball ${ball.over}.${ball.ballInOver} illustrative ground view`
              : 'Cricket ground waiting for live delivery'
          }
        >
          {/* Thick crisp white boundary rope & lush emerald oval matching mockup */}
          <ellipse
            cx={CX}
            cy={CY}
            rx={RX}
            ry={RY}
            fill="#1b8a4e"
            stroke="#ffffff"
            strokeWidth="4"
            className={fxKind === 'four' ? 'rope-pulse-four' : fxKind === 'six' ? 'rope-pulse-six' : ''}
          />

          {/* Subtle mowing rings for stadium depth */}
          <ellipse cx={CX} cy={CY} rx={132} ry={73} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="14" />

          {/* Dashed white 30-yard inner circle */}
          <ellipse
            cx={CX}
            cy={CY}
            rx={108}
            ry={61}
            fill="none"
            stroke="rgba(255,255,255,0.72)"
            strokeWidth="1.4"
            strokeDasharray="5 5"
          />

          {/* Central rounded tan pitch strip */}
          <rect x={CX - 13} y={CY - 38} width="26" height="76" rx="5" fill="#e6c286" />

          {/* Stumps at striker's end (shatter on live wicket) */}
          <g
            className={`stumps-group ${fxKind === 'wicket' ? 'is-shattered' : ''}`}
            transform={`translate(${CX}, ${PITCH_BAT_Y + 4})`}
          >
            <line x1="-4.5" y1="0" x2="-4.5" y2="-7" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" className="stump-l" />
            <line x1="0" y1="0" x2="0" y2="-7.5" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" className="stump-m" />
            <line x1="4.5" y1="0" x2="4.5" y2="-7" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" className="stump-r" />
            <line x1="-5" y1="-8" x2="5" y2="-8" stroke="#ffd23f" strokeWidth="1.5" strokeLinecap="round" className="stump-bail" />
          </g>

          {/* Static illustrative shot trace on current ball */}
          {shot && !shot.isWicket && !showFx && (
            <g className="ground-static-shot" pointerEvents="none">
              <path
                d={shot.curveD}
                fill="none"
                stroke="#7df9ff"
                strokeWidth="3.8"
                strokeLinecap="round"
              />
              <circle
                cx={shot.endX.toFixed(1)}
                cy={shot.endY.toFixed(1)}
                r="6.5"
                fill="#ff3b6b"
                stroke="#ffffff"
                strokeWidth="2.2"
              />
            </g>
          )}

          {/* Animated delivery + shot streak for genuinely new live balls */}
          {showFx && shot && (
            <g className="ground-fx-layer" pointerEvents="none">
              {/* Bowled delivery down pitch */}
              <circle cx={CX} cy={PITCH_BOWL_Y} r="3.6" fill="#ffffff" className="fx-delivery-ball" />

              {!shot.isWicket && (
                <>
                  <path
                    d={shot.curveD}
                    fill="none"
                    stroke={shot.isSix ? '#ffd23f' : '#7df9ff'}
                    strokeWidth={shot.isFour || shot.isSix ? '4.8' : '3.8'}
                    strokeLinecap="round"
                    pathLength="1"
                    className={
                      shot.isFour
                        ? 'fx-shot-streak is-four'
                        : shot.isSix
                          ? 'fx-shot-streak is-six'
                          : 'fx-shot-streak'
                    }
                  />
                  <circle
                    cx={CX}
                    cy={PITCH_BAT_Y - 4}
                    r={shot.isSix ? '7' : '6.2'}
                    fill={shot.isSix ? '#ffd23f' : '#ff3b6b'}
                    stroke="#ffffff"
                    strokeWidth="2"
                    className={shot.isSix ? 'fx-shot-ball is-six' : 'fx-shot-ball'}
                    style={{ '--shot-tx': `${shot.tx}px`, '--shot-ty': `${shot.ty}px` }}
                  />
                </>
              )}

              {/* Gold firework dot ring on SIX */}
              {fxKind === 'six' && (
                <g transform={`translate(${shot.endX.toFixed(1)}, ${shot.endY.toFixed(1)})`}>
                  {SIX_RAYS.slice(0, 12).map((ray, i) => {
                    const rad = (i / 12) * Math.PI * 2;
                    return (
                      <circle
                        key={i}
                        cx="0"
                        cy="0"
                        r="2.6"
                        fill={ray.color}
                        className="fx-firework-dot"
                        style={{
                          '--fw-x': `${Math.round(Math.cos(rad) * 26)}px`,
                          '--fw-y': `${Math.round(Math.sin(rad) * 26)}px`
                        }}
                      />
                    );
                  })}
                </g>
              )}
            </g>
          )}
        </svg>

        {/* FOUR pill burst */}
        {fxKind === 'four' && (
          <div className="ground-event-toast toast-four" aria-hidden="true">
            FOUR!
          </div>
        )}

        {/* MASSIVE SIX! starburst celebration matching "Six moment" mockup (never blocks taps) */}
        {fxKind === 'six' && (
          <div className="six-moment-overlay" role="status" aria-live="polite">
            <div className="six-burst-wrap" aria-hidden="true">
              <svg viewBox="0 0 180 180" width="120" height="120" className="six-burst-svg">
                {SIX_RAYS.map((r, i) => (
                  <line
                    key={i}
                    x1="90"
                    y1="90"
                    x2="90"
                    y2="14"
                    stroke={r.color}
                    strokeWidth="5"
                    strokeLinecap="round"
                    transform={`rotate(${r.angle} 90 90)`}
                  />
                ))}
                <circle cx="90" cy="90" r="34" fill="#ffd23f" />
                <text
                  x="90"
                  y="108"
                  textAnchor="middle"
                  fill="#090b2a"
                  fontFamily="'Barlow Condensed', sans-serif"
                  fontWeight="800"
                  fontSize="52"
                >
                  6
                </text>
              </svg>
            </div>
            <strong className="six-headline">MASSIVE SIX!</strong>
            <span className="six-sub">
              {activeFx.ball?.batter || 'Batter'} sends it into the crowd
            </span>
            {scorecard && (
              <span className="six-score-pill">
                {scorecard.runs}/{scorecard.wickets}
                {hasChase && runsNeeded > 0 ? ` · ${runsNeeded} NEEDED FROM ${ballsLeft}` : ''}
              </span>
            )}
          </div>
        )}

        {/* WICKET red flash + dismissed batter card */}
        {fxKind === 'wicket' && (
          <>
            <div className="ground-wicket-flash" aria-hidden="true" />
            <div className="dismissed-card" role="status" aria-live="polite">
              <span className="dismissed-tag">WICKET!</span>
              <strong className="dismissed-name">
                {activeFx.ball?.dismissed || activeFx.ball?.batter || 'Batter'}
              </strong>
              <span className="dismissed-meta">
                {activeFx.ball?.wicketKind || 'out'} · b {activeFx.ball?.bowler || 'Bowler'}
              </span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
