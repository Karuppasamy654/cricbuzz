import { useAuth } from '../context/AuthContext.jsx';

function getInitials(name) {
  if (!name) return 'F';
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return String(name).slice(0, 2).toUpperCase();
}

export default function LeaderboardTab({ leaderboard, loading, error, onRetry }) {
  const { user } = useAuth();

  if (loading) {
    return (
      <div className="panel" aria-busy="true">
        <div className="skeleton-line lg w-60" />
        <div className="skeleton-line w-80" />
        <div className="skeleton-line w-80" />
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

  const rows = leaderboard || [];
  const first = rows.find((r) => r.rank === 1) || rows[0];
  const second = rows.find((r) => r.rank === 2);
  const third = rows.find((r) => r.rank === 3);
  const rest = rows.filter((r) => r !== first && r !== second && r !== third);
  const podium = [second, first, third].filter(Boolean);

  return (
    <div className="panel fanzone-panel">
      <div className="panel-header">
        <h2 className="stadium-heading">Leaderboard</h2>
        <span className="pill-subtle">Updates after every over</span>
      </div>

      {rows.length === 0 ? (
        <div className="empty-state">
          <p>No predictions scored yet. Place a prediction to appear on the podium.</p>
        </div>
      ) : (
        <>
          {/* Top-3 Podium */}
          <ol className="podium-grid" aria-label="Top 3 players">
            {podium.map((row) => {
              const isMe = user && row.userId === user.id;
              const tier = row.rank === 1 ? 'gold' : row.rank === 2 ? 'silver' : 'bronze';
              return (
                <li
                  key={row.userId}
                  className={`podium-slot tier-${tier} ${isMe ? 'is-me' : ''}`}
                >
                  <span className={`podium-medal medal-${tier}`}>{row.rank}</span>
                  <span className="podium-avatar" aria-hidden="true">
                    {getInitials(row.name)}
                  </span>
                  <span className="podium-name">
                    {row.name}
                    {isMe && <span className="you-chip">You</span>}
                  </span>
                  <strong className="podium-pts">{row.points} pts</strong>
                  <span className="podium-meta">
                    {row.correct} exact · {row.total} picks
                  </span>
                </li>
              );
            })}
          </ol>

          {/* Ranked rows for #4+ */}
          {rest.length > 0 && (
            <ol className="rank-list" aria-label="Remaining leaderboard rankings">
              {rest.map((row) => {
                const isMe = user && row.userId === user.id;
                return (
                  <li key={row.userId} className={`rank-row ${isMe ? 'is-me' : ''}`}>
                    <span className="rank-num">{row.rank}</span>
                    <span className="row-avatar" aria-hidden="true">
                      {getInitials(row.name)}
                    </span>
                    <span className="rank-player-info">
                      <span className="lb-name">{row.name}</span>
                      {isMe && <span className="you-chip">You</span>}
                    </span>
                    <span className="rank-detail">
                      {row.correct} exact · {row.partial ?? 0} close
                    </span>
                    <strong className="rank-pts">{row.points} pts</strong>
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}
    </div>
  );
}
