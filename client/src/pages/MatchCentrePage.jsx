import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { apiRequest } from '../api.js';
import AskTab from '../components/AskTab.jsx';
import ChatTab from '../components/ChatTab.jsx';
import FeedTab from '../components/FeedTab.jsx';
import LeaderboardTab from '../components/LeaderboardTab.jsx';
import PredictTab from '../components/PredictTab.jsx';
import ReconnectLab from '../components/ReconnectLab.jsx';
import ScoreboardHeader from '../components/ScoreboardHeader.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useMatchSocket } from '../hooks/useMatchSocket.js';
import { formatBallDescription } from '../utils/ballFormat.js';

const LANG_KEY = 'kb_lang';
const MAX_BALLS_PAGE = 5000;
const MAX_BALL_PAGES = 5;
const TABS = [
  { id: 'feed', label: 'Feed', icon: 'feed' },
  { id: 'predict', label: 'Predict', icon: 'predict' },
  { id: 'leaderboard', label: 'Leaderboard', icon: 'leaderboard' },
  { id: 'chat', label: 'Chat', icon: 'chat' },
  { id: 'ask', label: 'Ask', icon: 'ask' }
];

function TabIcon({ kind }) {
  switch (kind) {
    case 'feed':
      return (
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 5h12M4 10h12M4 15h8" />
        </svg>
      );
    case 'predict':
      return (
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="10" cy="10" r="7" />
          <circle cx="10" cy="10" r="3" />
          <path d="M10 3v2M10 15v2M3 10h2M15 10h2" />
        </svg>
      );
    case 'leaderboard':
      return (
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 16v-5h3v5M8.5 16V6h3v10M13 16v-7h3v7" />
        </svg>
      );
    case 'chat':
      return (
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5v7A1.5 1.5 0 0 1 14.5 14H9l-4 3v-3H5.5A1.5 1.5 0 0 1 4 12.5z" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 3l1.8 4.2L16 9l-4.2 1.8L10 15l-1.8-4.2L4 9l4.2-1.8z" />
        </svg>
      );
  }
}

/**
 * Fetches all retained deliveries ascending from `startSince` using cursor paging
 * against the backend's 5,000-ball cap so initial load always captures the latest
 * active-cycle balls (never stuck on the oldest 500 retained balls).
 */
async function fetchAllMatchBalls(matchId, startSince = 0) {
  const collected = [];
  let cursor = startSince;
  let replayGap = null;

  for (let page = 0; page < MAX_BALL_PAGES; page++) {
    const res = await apiRequest(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${cursor}`
    );
    if (page === 0 && (res.staleCursor || res.replayComplete === false)) {
      replayGap = {
        requestedSince: cursor,
        earliestAvailableSeq: res.earliestAvailableSeq,
        replayComplete: false,
        message:
          res.earliestAvailableSeq !== undefined
            ? `History before seq ${res.earliestAvailableSeq} is unavailable; showing retained deliveries from seq ${res.earliestAvailableSeq}.`
            : 'Earlier ball history is unavailable; showing the latest retained deliveries.'
      };
    }
    const batch = res.balls || [];
    if (batch.length === 0) break;
    for (const b of batch) collected.push(b);
    const lastBatchSeq = batch[batch.length - 1].seq;
    if (batch.length < MAX_BALLS_PAGE || lastBatchSeq <= cursor) break;
    cursor = lastBatchSeq;
  }

  return { balls: collected, replayGap };
}

function mergeBallsBySeq(existing, incoming) {
  const bySeq = new Map();
  for (const b of existing) bySeq.set(b.seq, b);
  for (const b of incoming) {
    if (!bySeq.has(b.seq)) bySeq.set(b.seq, b);
  }
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

export default function MatchCentrePage({ theme, onToggleTheme }) {
  const { matchId: routeMatchId } = useParams();
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const activeMatchId = routeMatchId || 'demo';

  const [activeTab, setActiveTab] = useState('feed');
  const [matches, setMatches] = useState([]);
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [restReplayGap, setRestReplayGap] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [online, setOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [lang, setLang] = useState(() => {
    try {
      return window.localStorage.getItem(LANG_KEY) || 'en';
    } catch {
      return 'en';
    }
  });

  const lastAnnounceRef = useRef(0);
  const activeCycleIdRef = useRef(null);
  const cycleReqTokenRef = useRef(0);
  const headerRef = useRef(null);
  const [heroOutOfView, setHeroOutOfView] = useState(false);

  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        setHeroOutOfView(!entry.isIntersecting);
      },
      { threshold: 0.05 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const changeLang = useCallback((nextLang) => {
    setLang(nextLang);
    try {
      window.localStorage.setItem(LANG_KEY, nextLang);
    } catch {
      // Ignore storage failures.
    }
  }, []);

  useEffect(() => {
    const onUp = () => setOnline(true);
    const onDown = () => setOnline(false);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }, []);

  // Fetches leaderboard & summaries for a specific cycleId, ignoring late
  // responses from any superseded cycle or match.
  const fetchCycleScopedPanels = useCallback(async (targetMatchId, targetCycleId) => {
    const reqToken = ++cycleReqTokenRef.current;
    try {
      const [lbRes, sumRes] = await Promise.all([
        apiRequest(`/api/matches/${encodeURIComponent(targetMatchId)}/leaderboard`),
        apiRequest(`/api/matches/${encodeURIComponent(targetMatchId)}/summaries`)
      ]);
      if (cycleReqTokenRef.current !== reqToken) return;
      if (activeCycleIdRef.current !== targetCycleId) return;
      setLeaderboard(lbRes.leaderboard || []);
      setSummaries(sumRes.summaries || []);
    } catch {
      // Ignore transient refresh failure; live WS continues.
    }
  }, []);

  const refreshMatchDetails = useCallback(async () => {
    try {
      const data = await apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}`);
      if (!data.match) return;

      const prevCycleId = activeCycleIdRef.current;
      const nextCycleId = data.match.cycleId || null;

      setMatch(data.match);

      // Detect demo cycle rollover: immediately clear stale cycle-specific
      // leaderboard & summaries and refetch fresh cycle data without resetting
      // the WebSocket connection or sequence cursor.
      if (prevCycleId && nextCycleId && nextCycleId !== prevCycleId) {
        activeCycleIdRef.current = nextCycleId;
        setLeaderboard([]);
        setSummaries([]);
        void fetchCycleScopedPanels(activeMatchId, nextCycleId);
      } else if (!prevCycleId && nextCycleId) {
        activeCycleIdRef.current = nextCycleId;
      }
    } catch {
      // Ignore transient refresh failure; live WS continues.
    }
  }, [activeMatchId, fetchCycleScopedPanels]);

  const announceBall = useCallback((ball) => {
    const now = Date.now();
    // Throttle screen-reader announcements (except wickets).
    if (!ball.wicket && !ball.isWicket && now - lastAnnounceRef.current < 2500) return;
    lastAnnounceRef.current = now;
    setAnnouncement(
      `Ball ${ball.over}.${ball.ballInOver}: ${ball.batter} faces ${ball.bowler}. ${formatBallDescription(ball)}.`
    );
  }, []);

  const {
    status: wsStatus,
    lastSeq,
    lastLiveBallSeq,
    replayGap: wsReplayGap,
    recoveredNotice,
    offlineLab,
    simulateOffline,
    manualReconnect,
    resetTracking,
    seedSeenSeqs
  } = useMatchSocket(activeMatchId, {
      onBall: useCallback(
        (ball) => {
          setBalls((prev) => {
            if (prev.some((b) => b.seq === ball.seq)) return prev;
            const next = [...prev, ball];
            next.sort((a, b) => a.seq - b.seq);
            return next;
          });
          announceBall(ball);
          // Only refetch full match metadata when a new simulator cycle starts;
          // live scoreboard numbers arrive directly via WS `type: "scorecard"`.
          if (
            ball.cycleId &&
            ball.cycleId !== 'legacy' &&
            activeCycleIdRef.current &&
            ball.cycleId !== activeCycleIdRef.current
          ) {
            void refreshMatchDetails();
          }
        },
        [announceBall, refreshMatchDetails]
      ),
      onScorecard: useCallback((msg) => {
        if (!msg.scorecard) return;
        if (
          msg.cycleId &&
          msg.cycleId !== 'legacy' &&
          activeCycleIdRef.current &&
          msg.cycleId !== activeCycleIdRef.current
        ) {
          return;
        }
        setMatch((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            scorecard: msg.scorecard,
            currentInnings: msg.scorecard.innings ?? prev.currentInnings
          };
        });
      }, []),
      onCommentary: useCallback((msg) => {
        setBalls((prev) =>
          prev.map((b) =>
            b.seq === msg.seq
              ? {
                  ...b,
                  commentary: { ...(b.commentary || {}), [msg.lang || 'en']: msg.text },
                  commentarySource: {
                    ...(b.commentarySource || {}),
                    [msg.lang || 'en']: msg.source || 'template'
                  }
                }
              : b
          )
        );
      }, []),
      onChat: useCallback((msg) => {
        if (!msg.message) return;
        setChatMessages((prev) => {
          if (prev.some((m) => m.id === msg.message.id)) return prev;
          return [...prev, msg.message];
        });
      }, []),
      onLeaderboard: useCallback((msg) => {
        if (!Array.isArray(msg.leaderboard)) return;
        if (msg.cycleId && activeCycleIdRef.current && msg.cycleId !== activeCycleIdRef.current) {
          return;
        }
        setLeaderboard(msg.leaderboard);
      }, []),
      onSummary: useCallback((msg) => {
        if (!msg.summary) return;
        if (
          msg.summary.cycleId &&
          activeCycleIdRef.current &&
          msg.summary.cycleId !== activeCycleIdRef.current
        ) {
          return;
        }
        setSummaries((prev) => {
          if (
            prev.some(
              (s) =>
                s.innings === msg.summary.innings &&
                s.matchId === msg.summary.matchId &&
                (s.cycleId || null) === (msg.summary.cycleId || null)
            )
          ) {
            return prev;
          }
          return [...prev, msg.summary].sort((a, b) => a.innings - b.innings);
        });
        // Refresh match metadata once at innings end / match completion (target, status, resultText).
        void refreshMatchDetails();
      }, [refreshMatchDetails])
    });

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setError('');
    setRestReplayGap(null);
    setBalls([]);
    setLeaderboard([]);
    setSummaries([]);
    setChatMessages([]);
    activeCycleIdRef.current = null;
    const reqToken = ++cycleReqTokenRef.current;
    resetTracking(0);
    try {
      const [listRes, detailRes, ballsResult, lbRes, chatRes, sumRes] = await Promise.all([
        apiRequest('/api/matches'),
        apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}`),
        fetchAllMatchBalls(activeMatchId, 0),
        apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/leaderboard`),
        apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/chat?limit=50`),
        apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/summaries`)
      ]);

      if (cycleReqTokenRef.current !== reqToken) return;

      const loadedBalls = ballsResult.balls || [];
      setRestReplayGap(ballsResult.replayGap || null);

      const loadedMatch = detailRes.match || null;
      const loadedCycleId = loadedMatch?.cycleId || null;
      activeCycleIdRef.current = loadedCycleId;

      setMatches(listRes.matches || []);
      setMatch(loadedMatch);

      // Seed the WS cursor with ALL loaded sequence numbers (including older cycles)
      // so WS replay starts strictly after the highest known ball seq with zero duplicates.
      seedSeenSeqs(loadedBalls.map((b) => b.seq));

      // Keep active-cycle deliveries (plus any live balls already delivered by WS
      // during initial HTTP loading) sorted strictly ascending by seq.
      const relevantBalls = loadedCycleId
        ? loadedBalls.filter((b) => !b.cycleId || b.cycleId === loadedCycleId || (b.cycle ?? 1) === (loadedMatch.cycle ?? 1))
        : loadedBalls;
      setBalls((prev) => mergeBallsBySeq(prev, relevantBalls));

      setLeaderboard(lbRes.leaderboard || []);
      setChatMessages(chatRes.messages || []);
      setSummaries(sumRes.summaries || []);
    } catch (err) {
      if (cycleReqTokenRef.current !== reqToken) return;
      setError(err.message || 'Failed to load match data.');
    } finally {
      if (cycleReqTokenRef.current === reqToken) {
        setLoading(false);
      }
    }
  }, [activeMatchId, resetTracking, seedSeenSeqs]);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  const currentCycleBalls = match?.cycle
    ? balls.filter((b) => {
        if (match.cycleId && b.cycleId && b.cycleId !== 'legacy') {
          return b.cycleId === match.cycleId;
        }
        return (b.cycle ?? 1) === match.cycle;
      })
    : balls;

  function handleTabKeyDown(e, idx) {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveTab(TABS[(idx + 1) % TABS.length].id);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveTab(TABS[(idx - 1 + TABS.length) % TABS.length].id);
    }
  }

  const effectiveReplayGap = wsReplayGap || restReplayGap;
  const scorecard = match?.scorecard;
  const activeInnings = scorecard?.innings ?? match?.currentInnings ?? 1;
  const battingTeamShort =
    activeInnings === 2
      ? match?.teams?.teamBShort || match?.teams?.innings2Team || match?.teams?.teamB
      : match?.teams?.teamAShort || match?.teams?.innings1Team || match?.teams?.teamA;
  const totalBalls = Math.max(6, Number(match?.format || 20) * 6);
  const ballsLeft = Math.max(0, totalBalls - Number(scorecard?.legalBalls ?? 0));
  const hasChaseTarget =
    activeInnings === 2 && scorecard?.target !== null && scorecard?.target !== undefined;
  const runsNeeded = hasChaseTarget ? Math.max(0, Number(scorecard.target) - Number(scorecard.runs ?? 0)) : 0;
  const showStickyChase =
    hasChaseTarget &&
    runsNeeded > 0 &&
    ballsLeft > 0 &&
    Number(scorecard?.wickets ?? 0) < 10 &&
    match?.status !== 'completed';
  const stickyBadgeKey = !online ? 'offline' : wsStatus;

  return (
    <div className="app-container">
      {/* Throttled screen-reader announcements for live balls and wickets */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <ScoreboardHeader
        headerRef={headerRef}
        matches={matches}
        activeMatchId={activeMatchId}
        onSelectMatch={(id) => navigate(id === 'demo' ? '/' : `/match/${id}`)}
        match={match}
        recentBalls={currentCycleBalls}
        wsStatus={wsStatus}
        online={online}
        replayGap={effectiveReplayGap}
        recoveredNotice={recoveredNotice}
        lastLiveBallSeq={lastLiveBallSeq}
        theme={theme}
        onToggleTheme={onToggleTheme}
        user={user}
        onLogout={logout}
      />

      <div className="sticky-chrome">
        {heroOutOfView && scorecard && (
          <div className="sticky-score-bar" role="region" aria-label="Compact live score">
            <span className="sticky-team">{battingTeamShort}</span>
            <strong className="sticky-score">
              {scorecard.runs}/{scorecard.wickets}
            </strong>
            <span className="sticky-overs">({scorecard.overs})</span>
            {showStickyChase && (
              <span className="sticky-chase">
                Need {runsNeeded} off {ballsLeft}
              </span>
            )}
            <span
              className={`sticky-status-dot conn-${stickyBadgeKey}`}
              aria-label={`Status: ${stickyBadgeKey}`}
            />
          </div>
        )}

        <nav className="tab-bar" role="tablist" aria-label="Match centre sections">
          {TABS.map((t, idx) => (
            <button
              key={t.id}
              id={`tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              aria-controls={`panel-${t.id}`}
              tabIndex={activeTab === t.id ? 0 : -1}
              className={`tab-btn ${activeTab === t.id ? 'active' : ''}`}
              onClick={() => setActiveTab(t.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              <TabIcon kind={t.icon} />
              <span className="tab-label">{t.label}</span>
            </button>
          ))}
        </nav>
      </div>

      <main
        id={`panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`tab-${activeTab}`}
        className="main-content"
      >
        {activeTab === 'feed' && (
          <FeedTab
            matchId={activeMatchId}
            balls={currentCycleBalls}
            summaries={summaries}
            currentInnings={activeInnings}
            loading={loading}
            error={error}
            onRetry={loadInitialData}
            lang={lang}
            onChangeLang={changeLang}
          />
        )}

        {activeTab === 'predict' && <PredictTab match={match} balls={currentCycleBalls} />}

        {activeTab === 'leaderboard' && (
          <LeaderboardTab
            leaderboard={leaderboard}
            loading={loading}
            error={error}
            onRetry={loadInitialData}
          />
        )}

        {activeTab === 'chat' && (
          <ChatTab
            matchId={activeMatchId}
            messages={chatMessages}
            loading={loading}
            error={error}
            onRetry={loadInitialData}
            onSent={(msg) =>
              setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
            }
          />
        )}

        {activeTab === 'ask' && <AskTab matchId={activeMatchId} />}

        <ReconnectLab
          offlineLab={offlineLab}
          lastSeq={lastSeq}
          onSimulateOffline={simulateOffline}
          onManualReconnect={manualReconnect}
        />
      </main>
    </div>
  );
}
