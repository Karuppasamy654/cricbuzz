import { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatTimestamp } from '../utils/ballFormat.js';

export default function ChatTab({ matchId, messages, loading, error, onRetry, onSent }) {
  const { user, token } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !token || sending) return;

    setSendError('');
    setSending(true);
    try {
      const data = await apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: 'POST',
        token,
        body: { text: trimmed }
      });
      setText('');
      if (data.message) onSent?.(data.message);
    } catch (err) {
      if (err.status === 422) {
        setSendError(
          `Message blocked: ${err.reason || err.message || 'violates community guidelines'}.`
        );
      } else if (err.status === 429) {
        const wait = err.retryAfter ? ` Try again in ${err.retryAfter}s.` : '';
        setSendError(`Rate limit reached (5 messages per 10 seconds).${wait}`);
      } else {
        setSendError(err.message || 'Could not send message.');
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="panel chat-panel">
      <div className="panel-header">
        <h2>Fan chat</h2>
        <span className="pill-subtle">5 msgs / 10s · Moderated</span>
      </div>

      {loading ? (
        <div aria-busy="true">
          <div className="skeleton-line w-80" />
          <div className="skeleton-line w-60" />
          <div className="skeleton-line w-80" />
        </div>
      ) : error ? (
        <div className="error-panel" role="alert">
          <p>{error}</p>
          <button type="button" className="btn-secondary btn-sm" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : messages.length === 0 ? (
        <div className="empty-state">
          <p>No messages yet. Start the match conversation!</p>
        </div>
      ) : (
        <ul className="chat-list" aria-label="Chat messages">
          {messages.map((m) => (
            <li key={m.id} className={`chat-item ${user && m.userId === user.id ? 'mine' : ''}`}>
              <div className="chat-meta">
                <strong>{m.userName}</strong>
                <span>{formatTimestamp(m.createdAt)}</span>
              </div>
              {/* Rendered strictly as JSX text node — never dangerouslySetInnerHTML. */}
              <p className="chat-text">{m.text}</p>
            </li>
          ))}
        </ul>
      )}

      {sendError && (
        <div className="error-box" role="alert">
          {sendError}
        </div>
      )}

      {user ? (
        <form onSubmit={handleSubmit} className="chat-form">
          <label htmlFor="chat-input" className="sr-only">
            Send a chat message
          </label>
          <input
            id="chat-input"
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Share your reaction..."
            maxLength={500}
            disabled={sending}
          />
          <button type="submit" className="btn-primary btn-sm" disabled={sending || !text.trim()}>
            {sending ? 'Sending...' : 'Send'}
          </button>
        </form>
      ) : (
        <div className="auth-inline">
          <span>Sign in to post in fan chat.</span>
          <Link to="/login" className="btn-primary btn-sm">
            Login
          </Link>
        </div>
      )}
    </div>
  );
}
