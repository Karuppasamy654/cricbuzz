import { useEffect, useMemo, useRef, useState } from 'react';

const CX = 180;
const CY = 112;
const RX = 152;
const RY = 88;
const PITCH_BOWL_Y = CY + 24;
const PITCH_BAT_Y = CY - 24;

// 9 illustrative fielding positions around the oval (excluding bowler/keeper).
const FIELDERS = [
  { x: CX - 56, y: CY - 34, label: 'Slip' },
  { x: CX - 78, y: CY - 6, label: 'Point' },
  { x: CX - 70, y: CY + 36, label: 'Cover' },
  { x: CX - 26, y: CY + 62, label: 'Mid-off' },
  { x: CX + 28, y: CY + 62, label: 'Mid-on' },
  { x: CX + 72, y: CY + 34, label: 'Mid-wicket' },
  { x: CX + 82, y: CY - 8, label: 'Square leg' },
  { x: CX + 54, y: CY - 44, label: 'Fine leg' },
  { x: CX, y: CY - 66, label: 'Keeper' }
];

const FIREWORK_RAYS = Array.from({ length: 10 }, (_, idx) => {
  const angle = (idx / 10) * Math.PI * 2;
  return {
    dx: Math.round(Math.cos(angle) * 26),
    dy: Math.round(Math.sin(angle) * 26),
    color: idx % 2 === 0 ? '#f7c948' : '#ff3d9a'
  };
});

/**
 * Computes a deterministic illustrative shot vector from ball seq when the
 * backend does not supply real shot coordinates.
 */
function computeShotVector(ball) {
  if (!ball) return null;
  const seq = Number(ball.seq || 1);
  const runsBat = Number(ball.runsBat || 0);
  const isWicket = Boolean(ball.wicket || ball.isWicket);
  const isFour = runsBat === 4;
  const isSix = runsBat === 6;

  // Deterministic angle seeded from seq so replays/renders stay consistent.
  const hasRealAngle = typeof ball.shotAngle === 'number' && Number.isFinite(ball.shotAngle);
  const rawAngleDeg = hasRealAngle ? ball.shotAngle : ((seq * 137.5) % 360);
  const rad = (rawAngleDeg * Math.PI) / 180;

  let distanceFactor = 0.25;
  if (isWicket) distanceFactor = 0.04;
  else if (ball.extraType === 'wide') distanceFactor = 0.14;
  else if (isSix) distanceFactor = 1.12;
  else if (isFour) distanceFactor = 0.99;
  else if (runsBat === 3) distanceFactor = 0.78;
  else if (runsBat === 2) distanceFactor = 0.62;
  else if (runsBat === 1) distanceFactor = 0.44;
  else distanceFactor = 0.18;

  const endX = CX + Math.cos(rad) * RX * distanceFactor;
  const endY = PITCH_BAT_Y + Math.sin(rad) * (RY - 12) * distanceFactor * 0.9;
  const clampedX = Math.max(12, Math.min(348, endX));
  const clampedY = Math.max(10, Math.min(212, endY));

  const tx = Math.round(clampedX - CX);
  const ty = Math.round(clampedY - PITCH_BAT_Y);

  return {
    hasRealAngle,
    isWicket,
    isFour,
    isSix,
    endX: clampedX,
    endY: clampedY,
    tx,
    ty,
    pathD: `M ${CX} ${PITCH_BAT_Y} L ${clampedX.toFixed(1)} ${clampedY.toFixed(1)}`,
    kind: isWicket ? 'wicket' : isSix ? 'six' : isFour ? 'four' : runsBat > 0 ? 'run' : 'dot'
  };
}

/**
 * Signature top-down floodlit SVG cricket ground.
 * Animates delivery + shot path ONLY on genuinely new live balls (`isNewLive`),
 * never on initial load, match switch, or reconnect replay.
 */
export default function CricketGround({
  ball,
  matchId,
  liveEventSeq = null,
  isDimmed = false,
  battingPalette,
  bowlingPalette
}) {
  const prevMatchIdRef = useRef(matchId);
  const prevBallSeqRef = useRef(ball?.seq ?? null);
  const clearTimerRef = useRef(null);
  const [activeFx, setActiveFx] = useState(null); // { seq, kind, ball }

  const shot = useMemo(() => computeShotVector(ball), [ball]);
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

    // Absorb initial hydration without triggering delivery/event animations.
    if (prevBallSeqRef.current === null) {
      prevBallSeqRef.current = nextSeq;
      return;
    }

    if (nextSeq > prevBallSeqRef.current) {
      prevBallSeqRef.current = nextSeq;

      // Guard: skip animations if this ball came from a reconnect replay burst.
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
      }, 1750);
    }
  }, [matchId, ball, liveEventSeq]);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    };
  }, []);

  const showFx = activeFx && ball && activeFx.seq === ball.seq;
  const fxKind = showFx ? activeFx.kind : null;
  const batDotColor = battingPalette?.primary || '#1df28f';
  const bowlDotColor = bowlingPalette?.primary || '#ff3d9a';

  return (
    <section
      className={`ground-panel ${isDimmed ? 'is-dimmed' : ''} ${fxKind ? `ground-fx-${fxKind}` : ''}`}
      aria-label="Top-down cricket ground visualization"
    >
      <div className="ground-header">
        <span className="ground-title">Stadium View</span>
        {isIllustrative && (
          <span className="illustrative-badge" title="Shot direction is illustrative because delivery data does not include tracking coordinates">
            Illustrative
          </span>
        )}
      </div>

      <div className="ground-stage">
        <svg
          className="ground-svg"
          viewBox="0 0 360 224"
          role="img"
          aria-label={
            ball
              ? `Ball ${ball.over}.${ball.ballInOver} illustrative ground view`
              : 'Cricket ground waiting for live delivery'
          }
        >
          <defs>
            <radialGradient id="stadiumTurf" cx="50%" cy="50%" r="55%">
              <stop offset="0%" stopColor="#12553a" />
              <stop offset="58%" stopColor="#0c3d2a" />
              <stop offset="100%" stopColor="#07281c" />
            </radialGradient>
            <radialGradient id="floodGlowLeft" cx="12%" cy="14%" r="55%">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#22d3ee" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="floodGlowRight" cx="88%" cy="14%" r="55%">
              <stop offset="0%" stopColor="#f7c948" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#f7c948" stopOpacity="0" />
            </radialGradient>
            <pattern id="mowStripes" width="18" height="224" patternUnits="userSpaceOnUse">
              <rect width="9" height="224" fill="rgba(255,255,255,0.035)" />
            </pattern>
            <clipPath id="ovalClip">
              <ellipse cx={CX} cy={CY} rx={RX} ry={RY} />
            </clipPath>
          </defs>

          {/* Outer stadium bowl & stands */}
          <ellipse cx={CX} cy={CY} rx={RX + 18} ry={RY + 16} fill="#081224" stroke="rgba(148,163,184,0.18)" strokeWidth="1" />
          <ellipse cx={CX} cy={CY} rx={RX + 10} ry={RY + 9} fill="none" stroke="rgba(34,211,238,0.14)" strokeWidth="2" strokeDasharray="3 5" />

          {/* Floodlight washes */}
          <ellipse cx={CX} cy={CY} rx={RX + 16} ry={RY + 14} fill="url(#floodGlowLeft)" className="ground-flood-wash" />
          <ellipse cx={CX} cy={CY} rx={RX + 16} ry={RY + 14} fill="url(#floodGlowRight)" className="ground-flood-wash" />

          {/* Main turf oval + mowing stripes */}
          <ellipse cx={CX} cy={CY} rx={RX} ry={RY} fill="url(#stadiumTurf)" />
          <g clipPath="url(#ovalClip)">
            <rect x={CX - RX} y={CY - RY} width={RX * 2} height={RY * 2} fill="url(#mowStripes)" />
          </g>

          {/* Boundary rope */}
          <ellipse
            cx={CX}
            cy={CY}
            rx={RX}
            ry={RY}
            fill="none"
            stroke="rgba(248,250,252,0.72)"
            strokeWidth="2.4"
            className={fxKind === 'four' ? 'rope-pulse-four' : fxKind === 'six' ? 'rope-pulse-six' : ''}
          />

          {/* 30-yard inner circle */}
          <ellipse
            cx={CX}
            cy={CY}
            rx={76}
            ry={48}
            fill="none"
            stroke="rgba(248,250,252,0.34)"
            strokeWidth="1.2"
            strokeDasharray="4 4"
          />

          {/* Pitch strip & creases */}
          <rect
            x={CX - 9}
            y={CY - 30}
            width="18"
            height="60"
            rx="3"
            fill="#d4b483"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth="0.9"
          />
          <line x1={CX - 12} y1={PITCH_BAT_Y} x2={CX + 12} y2={PITCH_BAT_Y} stroke="#ffffff" strokeWidth="1.2" />
          <line x1={CX - 12} y1={PITCH_BOWL_Y} x2={CX + 12} y2={PITCH_BOWL_Y} stroke="#ffffff" strokeWidth="1.2" />

          {/* Fielders */}
          {FIELDERS.map((f) => (
            <circle
              key={f.label}
              cx={f.x}
              cy={f.y}
              r="3.2"
              fill={bowlDotColor}
              fillOpacity="0.92"
              stroke="#050914"
              strokeWidth="0.8"
            />
          ))}

          {/* Batter & Bowler markers */}
          <circle cx={CX} cy={PITCH_BAT_Y - 2} r="3.8" fill={batDotColor} stroke="#050914" strokeWidth="0.9" />
          <circle cx={CX} cy={PITCH_BOWL_Y + 4} r="3.6" fill={bowlDotColor} stroke="#050914" strokeWidth="0.9" />

          {/* Stumps at striker's end (shatter on live wicket!) */}
          <g
            className={`stumps-group ${fxKind === 'wicket' ? 'is-shattered' : ''}`}
            transform={`translate(${CX}, ${PITCH_BAT_Y - 6})`}
          >
            <line x1="-3.5" y1="0" x2="-3.5" y2="-6" stroke="#f8fafc" strokeWidth="1.5" strokeLinecap="round" className="stump-l" />
            <line x1="0" y1="0" x2="0" y2="-6.5" stroke="#f8fafc" strokeWidth="1.5" strokeLinecap="round" className="stump-m" />
            <line x1="3.5" y1="0" x2="3.5" y2="-6" stroke="#f8fafc" strokeWidth="1.5" strokeLinecap="round" className="stump-r" />
            <line x1="-4" y1="-6.8" x2="4" y2="-6.8" stroke="#f7c948" strokeWidth="1.2" strokeLinecap="round" className="stump-bail" />
          </g>

          {/* Animated delivery + shot overlays (pointer-events: none) */}
          {showFx && shot && (
            <g className="ground-fx-layer" pointerEvents="none">
              {/* Delivery down the pitch */}
              <circle
                cx={CX}
                cy={PITCH_BOWL_Y}
                r="3.2"
                fill="#f8fafc"
                className="fx-delivery-ball"
              />

              {/* Shot streak line */}
              {!shot.isWicket && (
                <path
                  d={shot.pathD}
                  fill="none"
                  stroke={shot.isFour ? '#22d3ee' : shot.isSix ? '#f7c948' : '#1df28f'}
                  strokeWidth={shot.isFour ? '3.5' : shot.isSix ? '3' : '2'}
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
              )}

              {/* Moving shot ball */}
              {!shot.isWicket && (
                <circle
                  cx={CX}
                  cy={PITCH_BAT_Y}
                  r={shot.isSix ? '4.8' : '3.6'}
                  fill={shot.isFour ? '#22d3ee' : shot.isSix ? '#f7c948' : '#ffffff'}
                  className={shot.isSix ? 'fx-shot-ball is-six' : 'fx-shot-ball'}
                  style={{ '--shot-tx': `${shot.tx}px`, '--shot-ty': `${shot.ty}px` }}
                />
              )}

              {/* Gold firework burst on SIX */}
              {fxKind === 'six' && (
                <g transform={`translate(${shot.endX.toFixed(1)}, ${shot.endY.toFixed(1)})`}>
                  {FIREWORK_RAYS.map((ray, i) => (
                    <circle
                      key={i}
                      cx="0"
                      cy="0"
                      r="2.4"
                      fill={ray.color}
                      className="fx-firework-dot"
                      style={{ '--fw-x': `${ray.dx}px`, '--fw-y': `${ray.dy}px` }}
                    />
                  ))}
                </g>
              )}
            </g>
          )}
        </svg>

        {/* Wicket red flash + dismissed batter card (never blocks taps) */}
        {fxKind === 'wicket' && (
          <>
            <div className="ground-wicket-flash" aria-hidden="true" />
            <div className="dismissed-card" role="status" aria-live="polite">
              <span className="dismissed-tag">WICKET</span>
              <strong className="dismissed-name">{activeFx.ball?.dismissed || activeFx.ball?.batter || 'Batter'}</strong>
              <span className="dismissed-meta">
                {activeFx.ball?.wicketKind || 'out'} · b {activeFx.ball?.bowler || 'Bowler'}
              </span>
            </div>
          </>
        )}

        {fxKind === 'four' && (
          <div className="ground-event-toast toast-four" aria-hidden="true">
            FOUR
          </div>
        )}
        {fxKind === 'six' && (
          <div className="ground-event-toast toast-six" aria-hidden="true">
            SIX!
          </div>
        )}
      </div>
    </section>
  );
}
