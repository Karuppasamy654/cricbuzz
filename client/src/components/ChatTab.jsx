import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatTimestamp } from '../utils/ballFormat.js';

function getInitials(name) {
  if (!name) return 'F';
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return String(name).slice(0, 2).toUpperCase();
}

export default function ChatTab({ matchId, messages, loading, error, onRetry, onSent }) {
  const { user, token } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [unreadBelow, setUnreadBelow] = useState(false);

  const listRef = useRef(null);
  const nearBottomRef = useRef(true);

  function handleScroll() {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distance < 80;
    nearBottomRef.current = isNear;
    if (isNear) setUnreadBelow(false);
  }

  function scrollToBottom() {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    nearBottomRef.current = true;
    setUnreadBelow(false);
  }

  useEffect(() => {
    if (messages.length === 0) return;
    if (nearBottomRef.current) {
      scrollToBottom();
    } else {
      setUnreadBelow(true);
    }
  }, [messages.length]);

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
      nearBottomRef.current = true;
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
    <div className="panel fanzone-panel chat-panel">
      <div className="panel-header">
        <h2 className="stadium-heading">Match chat</h2>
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
        <div className="chat-scroll-wrap">
          <ul
            ref={listRef}
            onScroll={handleScroll}
            className="chat-list"
            aria-label="Chat messages"
          >
            {messages.map((m) => {
              const isMine = user && m.userId === user.id;
              return (
                <li key={m.id} className={`chat-item ${isMine ? 'mine' : ''}`}>
                  <span className={`row-avatar sm ${isMine ? 'avatar-mine' : ''}`} aria-hidden="true">
                    {getInitials(m.userName)}
                  </span>
                  <div className="chat-bubble">
                    <div className="chat-meta">
                      <strong>{isMine ? 'You' : m.userName}</strong>
                      <span>{formatTimestamp(m.createdAt)}</span>
                    </div>
                    {/* Rendered strictly as JSX text node — never dangerouslySetInnerHTML. */}
                    <p className="chat-text">{m.text}</p>
                  </div>
                </li>
              );
            })}
          </ul>
          {unreadBelow && (
            <button type="button" className="jump-latest-btn" onClick={scrollToBottom}>
              New messages ↓
            </button>
          )}
        </div>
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
          <button type="submit" className="btn-primary" disabled={sending || !text.trim()}>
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
