import { useState } from 'react';
import { estimateWinProbability } from '../utils/winProb.js';

export default function PressureMeter({ scorecard, formatOvers, battingTeamName, bowlingTeamName }) {
  const [expanded, setExpanded] = useState(false);
  const estimate = estimateWinProbability(scorecard, formatOvers);

  if (!estimate) return null;

  const bowlingPct = 100 - estimate.battingTeamPct;

  return (
    <section className="pressure-card" aria-label="Estimated match pressure indicator">
      <div className="pressure-top">
        <span className="pressure-title">
          Pressure estimate <span className="pill-subtle">{estimate.pressureLabel}</span>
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
        <span>
          {battingTeamName}: <strong>{estimate.battingTeamPct}%</strong>
        </span>
        <span>
          {bowlingTeamName}: <strong>{bowlingPct}%</strong>
        </span>
      </div>

      <div
        className="pressure-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={estimate.battingTeamPct}
        aria-label={`${battingTeamName} estimated advantage ${estimate.battingTeamPct}%`}
      >
        <div
          className="pressure-bar-fill"
          style={{ width: `${estimate.battingTeamPct}%` }}
        />
      </div>

      <p className="pressure-disclaimer">
        Model estimate from live scorecard figures only — not an official win probability.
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
