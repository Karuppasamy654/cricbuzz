import { useState } from 'react';

export default function SummaryCards({ summaries, currentInnings = 1 }) {
  const [overrides, setOverrides] = useState({});

  if (!summaries || summaries.length === 0) return null;

  return (
    <section className="summary-section" aria-label="Innings summaries">
      {summaries.map((s) => {
        const key = `${s.matchId}-${s.cycleId || 'c'}-${s.innings}`;
        const defaultCollapsed = currentInnings === 2 && s.innings === 1;
        const isCollapsed = overrides[key] ?? defaultCollapsed;

        return (
          <article key={key} className={`summary-card ${isCollapsed ? 'is-collapsed' : ''}`}>
            <button
              type="button"
              className="summary-toggle"
              aria-expanded={!isCollapsed}
              onClick={() =>
                setOverrides((prev) => ({
                  ...prev,
                  [key]: !isCollapsed
                }))
              }
            >
              <span className="summary-toggle-title">
                <span className="summary-heading">Innings {s.innings} Summary</span>
                {s.source && (
                  <span className={`source-tag source-${s.source}`}>
                    {s.source === 'ai' ? 'AI' : 'Template'}
                  </span>
                )}
              </span>
              <span className="summary-toggle-hint">
                {isCollapsed ? 'Show summary ▾' : 'Hide ▴'}
              </span>
            </button>

            {!isCollapsed && (
              <div className="summary-body">
                <p className="summary-text">{s.text}</p>
                <ul className="highlight-list">
                  {(s.highlights || []).map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
