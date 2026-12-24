import { useMemo, useState } from 'react';
import { apiRequest } from '../api.js';
import { useAuth } from '../context/AuthContext.jsx';

const SUGGESTED_QUESTIONS = [
  'What is the current score?',
  'Who is the top scorer?',
  'Who is the most economical bowler?',
  'How many boundaries so far?',
  'Show me the last 5 balls',
  'How many extras have been conceded?'
];

export default function AskTab({ matchId }) {
  const { token } = useAuth();
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [showFacts, setShowFacts] = useState(false);
  const [listening, setListening] = useState(false);

  const SpeechRecognition = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }, []);

  async function submitQuestion(qText) {
    const trimmed = qText.trim();
    if (!trimmed || loading) return;

    setLoading(true);
    setError('');
    setShowFacts(false);
    try {
      const data = await apiRequest(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
        method: 'POST',
        ...(token ? { token } : {}),
        body: { question: trimmed }
      });
      setResult({ question: trimmed, ...data });
    } catch (err) {
      if (err.status === 429) {
        const wait = err.retryAfter ? ` Try again in ${err.retryAfter}s.` : '';
        setError(`Rate limit reached (60 questions per minute).${wait}`);
      } else {
        setError(err.message || 'Unable to answer right now.');
      }
    } finally {
      setLoading(false);
    }
  }

  function handleVoice() {
    if (!SpeechRecognition || listening) return;
    const recognition = new SpeechRecognition();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    setListening(true);
    setError('');
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setQuestion(transcript);
        void submitQuestion(transcript);
      }
    };
    recognition.onerror = () => {
      setError('Voice recognition failed. Please type your question.');
    };
    recognition.onend = () => setListening(false);
    recognition.start();
  }

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Ask the Match</h2>
        <span className="pill-subtle">Fact-grounded AI · 60/min</span>
      </div>

      <>
          <form
            className="ask-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submitQuestion(question);
            }}
          >
            <label htmlFor="ask-input" className="sr-only">
              Ask a question about this match
            </label>
            <input
              id="ask-input"
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about score, top scorer, economy, last 5 balls..."
              maxLength={300}
              disabled={loading}
            />
            {SpeechRecognition && (
              <button
                type="button"
                className={`btn-secondary btn-sm ${listening ? 'is-listening' : ''}`}
                onClick={handleVoice}
                aria-label="Ask with voice"
                disabled={loading}
              >
                {listening ? 'Listening...' : 'Voice'}
              </button>
            )}
            <button
              type="submit"
              className="btn-primary btn-sm"
              disabled={loading || !question.trim()}
            >
              {loading ? 'Asking...' : 'Ask'}
            </button>
          </form>

          <div className="suggest-row" role="group" aria-label="Suggested questions">
            {SUGGESTED_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                className="suggest-chip"
                disabled={loading}
                onClick={() => {
                  setQuestion(q);
                  void submitQuestion(q);
                }}
              >
                {q}
              </button>
            ))}
          </div>

          {error && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}

          {loading && (
            <div className="answer-card" aria-busy="true">
              <div className="skeleton-line w-80" />
              <div className="skeleton-line w-60" />
            </div>
          )}

          {!loading && result && (
            <article className="answer-card" aria-live="polite">
              <div className="answer-head">
                <span className="mini-muted">Q: {result.question}</span>
                {result.source && (
                  <span className={`source-tag source-${result.source === 'ai' ? 'ai' : 'template'}`}>
                    {result.source === 'ai'
                      ? 'AI'
                      : result.source === 'refusal'
                        ? 'Refused'
                        : 'Facts'}
                  </span>
                )}
              </div>
              <p className="answer-text">{result.answer}</p>

              {Array.isArray(result.facts) && result.facts.length > 0 && (
                <div className="facts-wrap">
                  <button
                    type="button"
                    className="link-btn"
                    aria-expanded={showFacts}
                    onClick={() => setShowFacts((v) => !v)}
                  >
                    {showFacts ? 'Hide facts used' : 'Show facts used'}
                  </button>

                  {showFacts && (
                    <ul className="facts-list">
                      {result.facts.map((fact, idx) => (
                        <li key={fact.key || idx}>
                          <span className="fact-label">{fact.label || fact.key}</span>
                          <span className="fact-val">
                            {typeof fact.value === 'object'
                              ? JSON.stringify(fact.value)
                              : String(fact.value)}
                          </span>
                          <span className="fact-source">
                            {fact.source || 'MongoDB scorecard'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </article>
          )}
        </>
    </div>
  );
}
