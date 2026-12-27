import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';

const BUCKETS = [
  { id: '0-5', label: '0–5 runs', hint: 'Tight over', tone: 'tone-cyan' },
  { id: '6-10', label: '6–10 runs', hint: 'Par over', tone: 'tone-green' },
  { id: '11+', label: '11+ runs', hint: 'Big over', tone: 'tone-gold' }
];

function getResultBadge(pred) {
  if (!pred.scored) return { label: 'Pending', cls: 'res-pending' };
  if (pred.points >= 10) return { label: `Exact +${pred.points} pts`, cls: 'res-exact' };
  if (pred.points > 0) return { label: `Close +${pred.points} pts`, cls: 'res-partial' };
  return { label: 'Missed · 0 pts', cls: 'res-miss' };
}

export default function PredictTab({ match, balls }) {
  const { user, token } = useAuth();
  const matchId = match?.id;
  const scorecard = match?.scorecard;
  const currentInnings = scorecard?.innings ?? match?.currentInnings ?? 1;
  const formatOvers = match?.format || 20;

  const inningsBalls = balls.filter((b) => b.innings === currentInnings);
  const currentOverStarted =
    inningsBalls.length > 0 ? Math.max(...inningsBalls.map((b) => b.over)) : -1;
  const legalInStarted =
    currentOverStarted >= 0
      ? inningsBalls.filter((b) => b.over === currentOverStarted && b.legal).length
      : 0;
  const defaultNextOver =
    currentOverStarted < 0 ? 0 : legalInStarted >= 6 ? currentOverStarted + 1 : currentOverStarted + 1;

  const [selectedOver, setSelectedOver] = useState(defaultNextOver);
  const [myPredictions, setMyPredictions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    setSelectedOver((prev) => (prev < defaultNextOver ? defaultNextOver : prev));
  }, [defaultNextOver]);

  const loadMine = useCallback(async () => {
    if (!matchId || !token) {
      setMyPredictions([]);
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions/me`, {
        token
      });
      setMyPredictions(data.predictions || []);
      setError('');
    } catch (err) {
      setError(err.message || 'Could not load your predictions.');
    } finally {
      setLoading(false);
    }
  }, [matchId, token]);

  useEffect(() => {
    loadMine();
  }, [loadMine, balls.length]);

  const existingForSelected = myPredictions.find(
    (p) => p.innings === currentInnings && p.over === selectedOver
  );

  const isMatchCompleted = match?.status === 'completed';
  const eligibleOvers = [];
  for (let o = defaultNextOver; o < Math.min(formatOvers, defaultNextOver + 4); o++) {
    eligibleOvers.push(o);
  }
  const hasStarted = inningsBalls.some((b) => b.over === selectedOver);
  const ballsLeftInCurrent =
    currentOverStarted >= 0 && legalInStarted < 6 ? 6 - legalInStarted : 0;

  async function submitBucket(bucket) {
    if (!matchId || !token || submitting || isMatchCompleted) return;
    setError('');
    setFeedback('');
    setSubmitting(true);
    try {
      await apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
        method: 'POST',
        token,
        body: {
          innings: currentInnings,
          over: selectedOver,
          bucket
        }
      });
      setFeedback(`Prediction saved: Over ${selectedOver + 1} → ${bucket} runs.`);
      await loadMine();
    } catch (err) {
      if (err.status === 409) {
        setError(err.message || 'This over is locked or you already predicted it.');
      } else {
        setError(err.message || 'Failed to save prediction.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="panel fanzone-panel">
      <div className="panel-header">
        <h2 className="stadium-heading">What happens next over?</h2>
        <span className="pill-subtle">10 pts exact · 3 pts close</span>
      </div>

      {isMatchCompleted ? (
        <div className="empty-state">
          <p>This match is completed. Predictions are closed.</p>
        </div>
      ) : !user ? (
        <div className="empty-state">
          <p>Sign in to predict runs for the next over and climb the leaderboard.</p>
          <Link to="/login" className="btn-primary">
            Login to predict
          </Link>
        </div>
      ) : eligibleOvers.length === 0 ? (
        <div className="empty-state">
          <p>No upcoming overs left to predict in innings {currentInnings}.</p>
        </div>
      ) : (
        <>
          <div className="over-picker">
            <span className="mini-label">Select upcoming over · Innings {currentInnings}</span>
            <div className="pill-row">
              {eligibleOvers.map((o) => {
                const picked = myPredictions.find(
                  (p) => p.innings === currentInnings && p.over === o
                );
                return (
                  <button
                    key={o}
                    type="button"
                    className={`match-pill ${selectedOver === o ? 'active' : ''}`}
                    aria-pressed={selectedOver === o}
                    onClick={() => {
                      setSelectedOver(o);
                      setError('');
                      setFeedback('');
                    }}
                  >
                    Over {o + 1} {picked ? `✓ ${picked.bucket}` : ''}
                  </button>
                );
              })}
            </div>
            {ballsLeftInCurrent > 0 && (
              <p className="muted-sm">
                Locks in <strong>{ballsLeftInCurrent}</strong> legal ball
                {ballsLeftInCurrent === 1 ? '' : 's'} when the next over begins.
              </p>
            )}
          </div>

          {error && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}
          {feedback && (
            <div className="success-box" role="status">
              {feedback}
            </div>
          )}

          {hasStarted && !existingForSelected && (
            <div className="locked-banner" role="status">
              Over {selectedOver + 1} is locked — pick a later over above.
            </div>
          )}

          <div className="bucket-grid" role="group" aria-label="Prediction run buckets">
            {BUCKETS.map((b) => {
              const isSelected = existingForSelected?.bucket === b.id;
              const isLocked = Boolean(existingForSelected) || hasStarted;
              return (
                <button
                  key={b.id}
                  type="button"
                  className={`bucket-btn ${b.tone} ${isSelected ? 'is-selected' : ''} ${isLocked && !isSelected ? 'is-locked' : ''}`}
                  disabled={submitting || isLocked}
                  aria-pressed={isSelected}
                  onClick={() => submitBucket(b.id)}
                >
                  <strong>{b.label}</strong>
                  <span>
                    {isSelected
                      ? existingForSelected.scored
                        ? getResultBadge(existingForSelected).label
                        : 'Locked in ✓'
                      : hasStarted
                        ? 'Locked'
                        : b.hint}
                  </span>
                </button>
              );
            })}
          </div>

          {existingForSelected && (
            <div className={`pred-confirm ${getResultBadge(existingForSelected).cls}`} role="status">
              <strong>
                Over {selectedOver + 1}: {existingForSelected.bucket} runs
              </strong>
              <span className={`result-chip ${getResultBadge(existingForSelected).cls}`}>
                {getResultBadge(existingForSelected).label}
              </span>
            </div>
          )}
        </>
      )}

      {user && (
        <div className="my-preds">
          <div className="subhead">
            <h3>Your predictions</h3>
            {loading && <span className="mini-muted">Updating...</span>}
          </div>
          {myPredictions.length === 0 ? (
            <p className="mini-muted">No predictions submitted for this match yet.</p>
          ) : (
            <ul className="pred-list">
              {myPredictions.map((p) => {
                const badge = getResultBadge(p);
                return (
                  <li key={p.id} className={`pred-row ${badge.cls}`}>
                    <span>
                      Inn {p.innings} · Over {p.over + 1} · <strong>{p.bucket}</strong>
                    </span>
                    <span className={`result-chip ${badge.cls}`}>{badge.label}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
