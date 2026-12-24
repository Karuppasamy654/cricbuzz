export default function SummaryCards({ summaries }) {
  if (!summaries || summaries.length === 0) return null;

  return (
    <section className="summary-section" aria-label="Innings summaries">
      {summaries.map((s) => (
        <article key={`${s.matchId}-${s.innings}`} className="summary-card">
          <div className="summary-head">
            <h3>Innings {s.innings} Summary</h3>
            {s.source && (
              <span className={`source-tag source-${s.source}`}>
                {s.source === 'ai' ? 'AI' : 'Template'}
              </span>
            )}
          </div>
          <p className="summary-text">{s.text}</p>
          <ul className="highlight-list">
            {(s.highlights || []).map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}
