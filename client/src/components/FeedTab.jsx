import { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';
import { formatBallDescription, getBallChip } from '../utils/ballFormat.js';
import SummaryCards from './SummaryCards.jsx';

const LANG_OPTIONS = [
  { code: 'en', label: 'English' },
  { code: 'hinglish', label: 'Hinglish' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ta', label: 'Tamil' }
];

export default function FeedTab({
  matchId,
  balls,
  summaries,
  currentInnings = 1,
  loading,
  error,
  onRetry,
  lang,
  onChangeLang
}) {
  const [localized, setLocalized] = useState({}); // `${seq}:${lang}` -> { text, source }
  const [loadingSeq, setLoadingSeq] = useState({});

  const visibleBalls = [...balls].sort((a, b) => b.seq - a.seq).slice(0, 60);

  // Lazy-fetch commentary for the latest deliveries whenever user picks non-English language.
  useEffect(() => {
    if (!matchId || lang === 'en' || visibleBalls.length === 0) return;

    const toFetch = visibleBalls
      .slice(0, 12)
      .filter((b) => !b.commentary?.[lang] && !localized[`${b.seq}:${lang}`] && !loadingSeq[`${b.seq}:${lang}`]);

    if (toFetch.length === 0) return;

    let cancelled = false;
    toFetch.forEach((b) => {
      const key = `${b.seq}:${lang}`;
      setLoadingSeq((prev) => ({ ...prev, [key]: true }));
      apiRequest(`/api/matches/${encodeURIComponent(matchId)}/balls/${b.seq}/commentary?lang=${lang}`)
        .then((data) => {
          if (cancelled || !data.commentary) return;
          setLocalized((prev) => ({
            ...prev,
            [key]: { text: data.commentary.text, source: data.commentary.source }
          }));
        })
        .catch(() => {
          // Non-blocking: feed remains usable even if translation fetch fails.
        })
        .finally(() => {
          if (!cancelled) {
            setLoadingSeq((prev) => {
              const next = { ...prev };
              delete next[key];
              return next;
            });
          }
        });
    });

    return () => {
      cancelled = true;
    };
  }, [matchId, lang, visibleBalls.length]);

  if (loading) {
    return (
      <div className="panel" aria-busy="true">
        <div className="skeleton-line lg w-60" />
        <div className="skeleton-line w-80" />
        <div className="skeleton-line w-80" />
        <div className="skeleton-line w-60" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="panel error-panel" role="alert">
        <p>{error}</p>
        <button type="button" className="btn-secondary btn-sm" onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Ball-by-ball feed</h2>
        <label className="lang-select">
          <span className="sr-only">Commentary language</span>
          <select value={lang} onChange={(e) => onChangeLang(e.target.value)} aria-label="Commentary language">
            {LANG_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <SummaryCards summaries={summaries} currentInnings={currentInnings} />

      {visibleBalls.length === 0 ? (
        <div className="empty-state">
          <p>No deliveries bowled yet. Waiting for the live match to start...</p>
        </div>
      ) : (
        <ol className="ball-list">
          {visibleBalls.map((ball) => {
            const chip = getBallChip(ball);
            const locKey = `${ball.seq}:${lang}`;
            const cachedLang = localized[locKey];
            const commText =
              cachedLang?.text ||
              ball.commentary?.[lang] ||
              (lang === 'en' ? ball.commentary?.en : null);
            const commSource = cachedLang?.source || ball.commentarySource?.[lang] || (commText ? 'template' : null);

            return (
              <li key={ball.seq} className={`ball-row ${ball.wicket || ball.isWicket ? 'is-wicket' : ''}`}>
                <div className="ball-left">
                  <span className="ball-over">
                    {ball.over}.{ball.ballInOver}
                  </span>
                  <span className={`ball-chip chip-${chip.kind}`}>{chip.label}</span>
                </div>

                <div className="ball-content">
                  <div className="ball-headline">
                    <strong>
                      {ball.bowler} to {ball.batter}
                    </strong>
                    <span className="ball-desc">{formatBallDescription(ball)}</span>
                  </div>

                  <p className="ball-commentary">
                    {commText ? (
                      <>
                        {commText}{' '}
                        {commSource && (
                          <span className={`source-tag source-${commSource === 'ai' ? 'ai' : 'template'}`}>
                            {commSource === 'ai' ? 'AI' : commSource === 'cache' ? 'Cached' : 'Template'}
                          </span>
                        )}
                      </>
                    ) : loadingSeq[locKey] ? (
                      <span className="mini-muted">Loading {lang} commentary...</span>
                    ) : (
                      <span className="mini-muted">Commentary queued...</span>
                    )}
                  </p>
                </div>

                <span className="seq-tag">#{ball.seq}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
