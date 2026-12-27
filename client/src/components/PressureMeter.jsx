import { useState } from 'react';
import { estimateWinProbability } from '../utils/winProb.js';

export default function PressureMeter({
  scorecard,
  formatOvers,
  battingTeamName,
  bowlingTeamName,
  battingColor = '#1df28f',
  bowlingColor = '#ff3d9a'
}) {
  const [expanded, setExpanded] = useState(false);
  const estimate = estimateWinProbability(scorecard, formatOvers);

  if (!estimate) return null;

  const bowlingPct = 100 - estimate.battingTeamPct;

  return (
    <section className="pressure-card" aria-label="Model win estimate indicator">
      <div className="pressure-top">
        <span className="pressure-title">
          Win estimate <span className="pill-subtle">Model estimate</span>
          <span className="pill-pressure">{estimate.pressureLabel}</span>
        </span>
        <button
          type="button"
          className="link-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Hide factors' : 'Factors'}
        </button>
      </div>

      <div className="pressure-labels">
        <span className="pressure-team">
          <span className="legend-swatch" style={{ background: battingColor }} aria-hidden="true" />
          <span>{battingTeamName}:</span> <strong>{estimate.battingTeamPct}%</strong>
        </span>
        <span className="pressure-team">
          <span>{bowlingTeamName}:</span> <strong>{bowlingPct}%</strong>
          <span className="legend-swatch" style={{ background: bowlingColor }} aria-hidden="true" />
        </span>
      </div>

      <div
        className="pressure-bar two-tone"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={estimate.battingTeamPct}
        aria-label={`${battingTeamName} model win estimate ${estimate.battingTeamPct}%`}
        style={{ background: bowlingColor }}
      >
        <div
          className="pressure-bar-fill"
          style={{
            width: `${estimate.battingTeamPct}%`,
            background: battingColor
          }}
        />
      </div>

      <p className="pressure-disclaimer">
        Model estimate derived from live scorecard figures only — not an official win probability.
      </p>

      {expanded && (
        <ul className="factor-list">
          {estimate.factors.map((f) => (
            <li key={f.label}>
              <span>{f.label}</span>
              <strong>{f.value}</strong>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
