import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AskTab from '../src/components/AskTab.jsx';
import ChatTab from '../src/components/ChatTab.jsx';
import FeedTab from '../src/components/FeedTab.jsx';
import PredictTab from '../src/components/PredictTab.jsx';
import ScoreboardHeader from '../src/components/ScoreboardHeader.jsx';
import { AuthProvider } from '../src/context/AuthContext.jsx';
import MatchCentrePage from '../src/pages/MatchCentrePage.jsx';

function mockFetchSequence(handlers) {
  global.fetch = vi.fn(async (url, opts) => {
    for (const h of handlers) {
      if (h.match(String(url), opts || {})) {
        return {
          ok: h.status >= 200 && h.status < 300,
          status: h.status,
          headers: {
            get: (k) => {
              const lower = k.toLowerCase();
              if (lower === 'content-type') return 'application/json';
              if (lower === 'retry-after' && h.retryAfter) return String(h.retryAfter);
              return null;
            }
          },
          json: async () => h.body
        };
      }
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({})
    };
  });
}

function renderAuthed(ui) {
  window.localStorage.setItem('kb_token', 'fake-jwt-token');
  return render(
    <MemoryRouter>
      <AuthProvider>{ui}</AuthProvider>
    </MemoryRouter>
  );
}

describe('Phase 7 React components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('PredictTab submits bucket prediction and handles 409 lock error', async () => {
    let postAttempt = 0;
    mockFetchSequence([
      {
        match: (u) => u.includes('/api/auth/me'),
        status: 200,
        body: { user: { id: 'u1', name: 'Fan One', email: 'f@e.com', role: 'fan' } }
      },
      {
        match: (u) => u.includes('/predictions/me'),
        status: 200,
        body: { predictions: [] }
      },
      {
        match: (u, o) => u.includes('/predictions') && o.method === 'POST',
        status: 409,
        body: { error: 'Over 1 has already started; predictions are locked' }
      }
    ]);

    renderAuthed(
      <PredictTab
        match={{ id: 'demo', format: 20, status: 'live', currentInnings: 1, scorecard: { innings: 1 } }}
        balls={[{ seq: 1, innings: 1, over: 0, ballInOver: 1, legal: true }]}
      />
    );

    await waitFor(() => expect(screen.getByText('6–10 runs')).toBeInTheDocument());
    fireEvent.click(screen.getByText('6–10 runs'));
    postAttempt += 1;
    expect(postAttempt).toBe(1);

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/already started/i)
    );
  });

  it('ChatTab handles 422 moderation, 429 rate limit, and renders XSS payload as safe plain text', async () => {
    mockFetchSequence([
      {
        match: (u) => u.includes('/api/auth/me'),
        status: 200,
        body: { user: { id: 'u1', name: 'Fan One', email: 'f@e.com', role: 'fan' } }
      },
      {
        match: (u, o) => u.includes('/chat') && o.method === 'POST' && String(o.body).includes('bad'),
        status: 422,
        body: { error: 'Message blocked', reason: 'Contains abusive language' }
      },
      {
        match: (u, o) => u.includes('/chat') && o.method === 'POST' && String(o.body).includes('spam'),
        status: 429,
        retryAfter: 4,
        body: { error: 'Too many requests', retryAfter: 4 }
      }
    ]);

    const xssMsg = '<img src=x onerror="window.__xss=true"><b>hello</b>';
    renderAuthed(
      <ChatTab
        matchId="demo"
        messages={[
          {
            id: 'm1',
            userId: 'u2',
            userName: 'Other Fan',
            text: xssMsg,
            createdAt: new Date().toISOString()
          }
        ]}
        loading={false}
        error=""
        onRetry={() => {}}
      />
    );

    // Safe JSX text node rendering (no img element injected into DOM).
    expect(screen.getByText(xssMsg)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();

    const input = await screen.findByPlaceholderText('Share your reaction...');
    fireEvent.change(input, { target: { value: 'bad words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/Contains abusive language/i)
    );

    fireEvent.change(input, { target: { value: 'spam msg' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/Try again in 4s/i)
    );
  });

  it('AskTab displays answer and expands Show facts used panel', async () => {
    mockFetchSequence([
      {
        match: (u) => u.includes('/api/auth/me'),
        status: 200,
        body: { user: { id: 'u1', name: 'Fan One', email: 'f@e.com', role: 'fan' } }
      },
      {
        match: (u, o) => u.includes('/ask') && o.method === 'POST',
        status: 200,
        body: {
          answer: 'Top scorer is Aarav with 42 runs.',
          source: 'template',
          facts: [
            { key: 'batter', label: 'Top scorer', value: 'Aarav' },
            { key: 'runs', label: 'Runs', value: 42 }
          ]
        }
      }
    ]);

    renderAuthed(<AskTab matchId="demo" />);
    const input = await screen.findByPlaceholderText(/Ask about score/i);
    fireEvent.change(input, { target: { value: 'Who is the top scorer?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    await waitFor(() =>
      expect(screen.getByText(/Top scorer is Aarav with 42 runs/i)).toBeInTheDocument()
    );

    const toggle = screen.getByRole('button', { name: /Show facts used/i });
    expect(screen.queryByText('42')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByText('42')).toBeInTheDocument();
  });

  it('AskTab works for anonymous users and handles 429 rate limits cleanly', async () => {
    mockFetchSequence([
      {
        match: (u, o) => u.includes('/ask') && o.method === 'POST' && String(o.body).includes('score'),
        status: 200,
        body: {
          answer: 'Team is 45/1 in 5.0 overs.',
          source: 'template',
          facts: [{ key: 'runs', label: 'Runs', value: 45 }]
        }
      },
      {
        match: (u, o) => u.includes('/ask') && o.method === 'POST' && String(o.body).includes('limit'),
        status: 429,
        retryAfter: 12,
        body: { error: 'Too many questions.', retryAfter: 12 }
      }
    ]);

    // Render WITHOUT any auth token in localStorage.
    render(
      <MemoryRouter>
        <AuthProvider>
          <AskTab matchId="demo" />
        </AuthProvider>
      </MemoryRouter>
    );

    const input = screen.getByPlaceholderText(/Ask about score/i);
    fireEvent.change(input, { target: { value: 'What is the score?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    await waitFor(() =>
      expect(screen.getByText(/Team is 45\/1 in 5.0 overs/i)).toBeInTheDocument()
    );

    fireEvent.change(input, { target: { value: 'trigger limit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/Try again in 12s/i)
    );
  });

  it('FeedTab switches commentary language and fetches from backend commentary endpoint', async () => {
    mockFetchSequence([
      {
        match: (u) => u.includes('/balls/1/commentary?lang=ta'),
        status: 200,
        body: {
          commentary: {
            seq: 1,
            lang: 'ta',
            text: 'ஃபோர்! Aarav 4 ரன்கள்!',
            source: 'template',
            cached: false
          }
        }
      }
    ]);

    const onChangeLang = vi.fn();
    const { rerender } = render(
      <FeedTab
        matchId="demo"
        balls={[
          {
            seq: 1,
            over: 0,
            ballInOver: 1,
            batter: 'Aarav',
            bowler: 'Sandeep',
            runsBat: 4,
            extras: 0,
            runs: 4,
            commentary: { en: 'FOUR! Aarav drives for 4.' }
          }
        ]}
        summaries={[]}
        loading={false}
        error=""
        onRetry={() => {}}
        lang="en"
        onChangeLang={onChangeLang}
      />
    );

    expect(screen.getByText(/FOUR! Aarav drives for 4/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Commentary language'), { target: { value: 'ta' } });
    expect(onChangeLang).toHaveBeenCalledWith('ta');

    rerender(
      <FeedTab
        matchId="demo"
        balls={[
          {
            seq: 1,
            over: 0,
            ballInOver: 1,
            batter: 'Aarav',
            bowler: 'Sandeep',
            runsBat: 4,
            extras: 0,
            runs: 4,
            commentary: { en: 'FOUR! Aarav drives for 4.' }
          }
        ]}
        summaries={[]}
        loading={false}
        error=""
        onRetry={() => {}}
        lang="ta"
        onChangeLang={onChangeLang}
      />
    );

    await waitFor(() =>
      expect(screen.getByText(/ஃபோர்! Aarav 4 ரன்கள்!/i)).toBeInTheDocument()
    );
  });

  it('MatchCentrePage loads latest active-cycle balls (>500 retained) instead of oldest 500', async () => {
    const origWS = global.WebSocket;
    let lastWsInstance = null;
    global.WebSocket = class MockWS {
      static OPEN = 1;
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        lastWsInstance = this;
      }
      close() {}
    };

    try {
      const requestedUrls = [];
      const balls = Array.from({ length: 600 }, (_, i) => {
        const seq = i + 1;
        const isCycle2 = seq > 550;
        return {
          seq,
          cycle: isCycle2 ? 2 : 1,
          cycleId: isCycle2 ? 'cycle-2' : 'cycle-1',
          innings: 1,
          over: Math.floor(((isCycle2 ? seq - 551 : i) % 120) / 6),
          ballInOver: ((isCycle2 ? seq - 551 : i) % 6) + 1,
          legal: true,
          batter: isCycle2 ? 'CycleTwoBatter' : 'CycleOneBatter',
          bowler: 'Bowler',
          runsBat: 1,
          extras: 0,
          runs: 1,
          commentary: { en: isCycle2 ? `Cycle 2 ball ${seq}` : `Old ball ${seq}` }
        };
      });

      global.fetch = vi.fn(async (url) => {
        const u = String(url);
        requestedUrls.push(u);
        if (u === '/api/matches') {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ matches: [] }) };
        }
        if (u === '/api/matches/demo') {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              match: {
                id: 'demo',
                status: 'live',
                format: 20,
                cycle: 2,
                cycleId: 'cycle-2',
                lastSeq: 600,
                teams: { teamA: 'A', teamB: 'B', teamAShort: 'A', teamBShort: 'B', innings1Team: 'A', innings2Team: 'B' },
                scorecard: { innings: 1, runs: 50, wickets: 0, overs: '8.2', legalBalls: 50, runRate: 6, currentBatters: [], bowlers: [] }
              }
            })
          };
        }
        if (u.includes('/api/matches/demo/balls')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ balls }) };
        }
        if (u.includes('/leaderboard')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ leaderboard: [] }) };
        }
        if (u.includes('/chat')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ messages: [] }) };
        }
        if (u.includes('/summaries')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ summaries: [] }) };
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
      });

      render(
        <MemoryRouter>
          <AuthProvider>
            <MatchCentrePage theme="dark" onToggleTheme={() => {}} />
          </AuthProvider>
        </MemoryRouter>
      );

      await waitFor(() => expect(screen.getByText(/Cycle 2 ball 600/i)).toBeInTheDocument());
      expect(screen.queryByText(/Old ball 1/i)).not.toBeInTheDocument();
      // Must NOT request with limit=500 cap.
      expect(requestedUrls.some((u) => u.includes('limit=500'))).toBe(false);
      expect(lastWsInstance).not.toBeNull();
    } finally {
      global.WebSocket = origWS;
    }
  });

  it('MatchCentrePage clears stale leaderboard & summaries on cycleId rollover and ignores late old-cycle responses', async () => {
    const origWS = global.WebSocket;
    let wsInstance = null;
    global.WebSocket = class MockWS {
      static OPEN = 1;
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        this.onmessage = null;
        wsInstance = this;
      }
      close() {}
    };

    try {
      let currentCycle = 'cycle-1';
      let lbCallCount = 0;
      let resolveLateCycle1Lb = null;

      global.fetch = vi.fn(async (url) => {
        const u = String(url);
        if (u === '/api/matches') {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ matches: [] }) };
        }
        if (u === '/api/matches/demo') {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              match: {
                id: 'demo',
                status: 'live',
                format: 20,
                cycle: currentCycle === 'cycle-1' ? 1 : 2,
                cycleId: currentCycle,
                lastSeq: currentCycle === 'cycle-1' ? 1 : 2,
                teams: { teamA: 'A', teamB: 'B', teamAShort: 'A', teamBShort: 'B', innings1Team: 'A', innings2Team: 'B' },
                scorecard: { innings: 1, runs: 0, wickets: 0, overs: '0.1', legalBalls: 1, runRate: 0, currentBatters: [], bowlers: [] }
              }
            })
          };
        }
        if (u.includes('/balls')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ balls: [] }) };
        }
        if (u.includes('/leaderboard')) {
          lbCallCount += 1;
          if (lbCallCount === 1) {
            return {
              ok: true,
              status: 200,
              headers: { get: () => 'application/json' },
              json: async () => ({
                leaderboard: [{ rank: 1, userId: 'u1', name: 'Old Cycle Leader', points: 10, correct: 1, partial: 0, total: 1 }]
              })
            };
          }
          if (lbCallCount === 2) {
            // Simulate a late response from cycle-1 arriving AFTER cycle-2 started.
            return new Promise((resolve) => {
              resolveLateCycle1Lb = () =>
                resolve({
                  ok: true,
                  status: 200,
                  headers: { get: () => 'application/json' },
                  json: async () => ({
                    leaderboard: [{ rank: 1, userId: 'u1', name: 'STALE OVERWRITE', points: 99, correct: 9, partial: 0, total: 9 }]
                  })
                });
            });
          }
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              leaderboard: [{ rank: 1, userId: 'u2', name: 'Fresh Cycle Leader', points: 10, correct: 1, partial: 0, total: 1 }]
            })
          };
        }
        if (u.includes('/summaries')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              summaries:
                currentCycle === 'cycle-1'
                  ? [{ matchId: 'demo', cycleId: 'cycle-1', innings: 1, text: 'Cycle 1 Summary', highlights: ['h1', 'h2', 'h3'] }]
                  : []
            })
          };
        }
        if (u.includes('/chat')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ messages: [] }) };
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
      });

      render(
        <MemoryRouter>
          <AuthProvider>
            <MatchCentrePage theme="dark" onToggleTheme={() => {}} />
          </AuthProvider>
        </MemoryRouter>
      );

      await waitFor(() => expect(screen.getByText('Cycle 1 Summary')).toBeInTheDocument());

      // Switch to Leaderboard tab and confirm Old Cycle Leader is shown.
      fireEvent.click(screen.getByRole('tab', { name: 'Leaderboard' }));
      expect(screen.getByText('Old Cycle Leader')).toBeInTheDocument();

      // Trigger rollover to cycle-2 via incoming WS ball; fetch #2 hangs (stale response).
      currentCycle = 'cycle-2';
      act(() => {
        wsInstance.onmessage({
          data: JSON.stringify({
            type: 'ball',
            seq: 2,
            cycle: 2,
            cycleId: 'cycle-2',
            innings: 1,
            over: 0,
            ballInOver: 1,
            legal: true,
            batter: 'NewBatter',
            bowler: 'NewBowler',
            runsBat: 0,
            extras: 0,
            runs: 0
          })
        });
      });

      // Stale cycle-1 leader must be cleared immediately on rollover.
      await waitFor(() => expect(screen.queryByText('Old Cycle Leader')).not.toBeInTheDocument());

      // Trigger a second cycle-2 refresh (lbCallCount=3 resolves with Fresh Cycle Leader).
      currentCycle = 'cycle-3';
      act(() => {
        wsInstance.onmessage({
          data: JSON.stringify({
            type: 'ball',
            seq: 3,
            cycle: 3,
            cycleId: 'cycle-3',
            innings: 1,
            over: 0,
            ballInOver: 1,
            legal: true,
            batter: 'NewBatter',
            bowler: 'NewBowler',
            runsBat: 0,
            extras: 0,
            runs: 0
          })
        });
      });

      await waitFor(() => expect(screen.getByText('Fresh Cycle Leader')).toBeInTheDocument());

      // Now resolve the late response from cycle-2 (lbCallCount=2) — MUST be ignored!
      await act(async () => {
        resolveLateCycle1Lb?.();
        await Promise.resolve();
      });

      expect(screen.getByText('Fresh Cycle Leader')).toBeInTheDocument();
      expect(screen.queryByText('STALE OVERWRITE')).not.toBeInTheDocument();
    } finally {
      global.WebSocket = origWS;
    }
  });

  it('MatchCentrePage loads historical match, handles mid-load HTTP-to-WS handoff without dups/gaps, and avoids refetch when cycleId is unchanged', async () => {
    const origWS = global.WebSocket;
    let wsInstance = null;
    global.WebSocket = class MockWS {
      static OPEN = 1;
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        this.onmessage = null;
        wsInstance = this;
      }
      close() {}
    };

    try {
      let resolveBalls = null;
      let lbFetchCount = 0;
      let sumFetchCount = 0;

      global.fetch = vi.fn(async (url) => {
        const u = String(url);
        if (u === '/api/matches') {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ matches: [] }) };
        }
        if (u === '/api/matches/classic-1') {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              match: {
                id: 'classic-1',
                status: 'completed',
                format: 1,
                cycle: 1,
                cycleId: 'classic-1-cycle-1',
                lastSeq: 3,
                teams: { teamA: 'NKN', teamB: 'CKG', teamAShort: 'NKN', teamBShort: 'CKG', innings1Team: 'NKN', innings2Team: 'CKG' },
                scorecard: { innings: 2, runs: 19, wickets: 0, overs: '1.0', legalBalls: 6, runRate: 19, currentBatters: [], bowlers: [] }
              }
            })
          };
        }
        if (u.includes('/balls')) {
          return new Promise((resolve) => {
            resolveBalls = () =>
              resolve({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({
                  balls: [
                    { seq: 1, cycle: 1, cycleId: 'classic-1-cycle-1', innings: 1, over: 0, ballInOver: 1, legal: true, batter: 'Manav', bowler: 'Kiran', runsBat: 4, extras: 0, runs: 4, commentary: { en: 'Historical ball 1' } },
                    { seq: 2, cycle: 1, cycleId: 'classic-1-cycle-1', innings: 1, over: 0, ballInOver: 2, legal: true, batter: 'Manav', bowler: 'Kiran', runsBat: 6, extras: 0, runs: 6, commentary: { en: 'Historical ball 2' } }
                  ]
                })
              });
          });
        }
        if (u.includes('/leaderboard')) {
          lbFetchCount += 1;
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              leaderboard: [{ rank: 1, userId: 'u1', name: 'Stable Leader', points: 10, correct: 1, partial: 0, total: 1 }]
            })
          };
        }
        if (u.includes('/summaries')) {
          sumFetchCount += 1;
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ summaries: [] }) };
        }
        if (u.includes('/chat')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ messages: [] }) };
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
      });

      const { Route, Routes } = await import('react-router-dom');
      render(
        <MemoryRouter initialEntries={['/match/classic-1']}>
          <AuthProvider>
            <Routes>
              <Route
                path="/match/:matchId"
                element={<MatchCentrePage theme="dark" onToggleTheme={() => {}} />}
              />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      );

      // Deliver live ball #3 (plus duplicate #2) via WS BEFORE HTTP balls response resolves!
      await waitFor(() => expect(wsInstance).not.toBeNull());
      act(() => {
        wsInstance.onmessage({
          data: JSON.stringify({
            type: 'ball',
            seq: 2,
            cycle: 1,
            cycleId: 'classic-1-cycle-1',
            innings: 1,
            over: 0,
            ballInOver: 2,
            legal: true,
            batter: 'Manav',
            bowler: 'Kiran',
            runsBat: 6,
            extras: 0,
            runs: 6,
            commentary: { en: 'Historical ball 2' }
          })
        });
        wsInstance.onmessage({
          data: JSON.stringify({
            type: 'ball',
            seq: 3,
            cycle: 1,
            cycleId: 'classic-1-cycle-1',
            innings: 2,
            over: 0,
            ballInOver: 1,
            legal: true,
            batter: 'Tejas',
            bowler: 'Neeraj',
            runsBat: 6,
            extras: 0,
            runs: 6,
            commentary: { en: 'Handoff ball 3' }
          })
        });
      });

      // Now let the initial HTTP balls call finish.
      await act(async () => {
        resolveBalls?.();
        await Promise.resolve();
      });

      // All 3 balls present strictly once (no duplicates, no gap).
      await waitFor(() => {
        expect(screen.getByText(/Historical ball 1/i)).toBeInTheDocument();
        expect(screen.getByText(/Historical ball 2/i)).toBeInTheDocument();
        expect(screen.getByText(/Handoff ball 3/i)).toBeInTheDocument();
      });
      expect(screen.getAllByText('#1')).toHaveLength(1);
      expect(screen.getAllByText('#2')).toHaveLength(1);
      expect(screen.getAllByText('#3')).toHaveLength(1);
      expect(screen.getByText('seq #3')).toBeInTheDocument();

      // Since cycleId stayed 'classic-1-cycle-1', leaderboard & summaries were NOT refetched!
      expect(lbFetchCount).toBe(1);
      expect(sumFetchCount).toBe(1);
    } finally {
      global.WebSocket = origWS;
    }
  });

  it('ScoreboardHeader triggers wicket hero animation only for newly received wickets, not initial load or match switch', () => {
    const matchA = {
      id: 'demo',
      status: 'live',
      format: 20,
      currentInnings: 1,
      teams: { teamA: 'Alpha', teamB: 'Beta', teamAShort: 'ALP', teamBShort: 'BET' },
      scorecard: { innings: 1, runs: 10, wickets: 1, overs: '0.3', runRate: '20.00', currentBatters: [], bowlers: [] }
    };
    const matchB = {
      ...matchA,
      id: 'classic-1',
      status: 'completed'
    };
    const baseProps = {
      matches: [matchA, matchB],
      onSelectMatch: () => {},
      wsStatus: 'connected',
      online: true,
      theme: 'dark',
      onToggleTheme: () => {},
      user: null,
      onLogout: () => {}
    };

    const wicketBall1 = { seq: 3, over: 0, ballInOver: 3, runsBat: 0, extras: 0, wicket: true };
    const wicketBall2 = { seq: 4, over: 0, ballInOver: 4, runsBat: 0, extras: 0, wicket: true };

    // 1. Initial render with a wicket as the latest ball must NOT flash/shake.
    const { container, rerender } = render(
      <MemoryRouter>
        <AuthProvider>
          <ScoreboardHeader {...baseProps} activeMatchId="demo" match={matchA} recentBalls={[wicketBall1]} />
        </AuthProvider>
      </MemoryRouter>
    );
    expect(container.querySelector('.score-card')).not.toHaveClass('hero-flash-wicket');

    // 2. Receiving a new higher-seq wicket ball MUST trigger the animation.
    rerender(
      <MemoryRouter>
        <AuthProvider>
          <ScoreboardHeader {...baseProps} activeMatchId="demo" match={matchA} recentBalls={[wicketBall1, wicketBall2]} />
        </AuthProvider>
      </MemoryRouter>
    );
    expect(container.querySelector('.score-card')).toHaveClass('hero-flash-wicket');

    // 3. Switching to another match whose latest ball is a wicket must NOT trigger the animation.
    rerender(
      <MemoryRouter>
        <AuthProvider>
          <ScoreboardHeader {...baseProps} activeMatchId="classic-1" match={matchB} recentBalls={[wicketBall1]} />
        </AuthProvider>
      </MemoryRouter>
    );
    expect(container.querySelector('.score-card')).not.toHaveClass('hero-flash-wicket');

    // 4. Async initial hydration (empty -> wicket) after match switch must NOT trigger the animation.
    rerender(
      <MemoryRouter>
        <AuthProvider>
          <ScoreboardHeader {...baseProps} activeMatchId="demo" match={matchA} recentBalls={[]} />
        </AuthProvider>
      </MemoryRouter>
    );
    rerender(
      <MemoryRouter>
        <AuthProvider>
          <ScoreboardHeader {...baseProps} activeMatchId="demo" match={matchA} recentBalls={[wicketBall1]} />
        </AuthProvider>
      </MemoryRouter>
    );
    expect(container.querySelector('.score-card')).not.toHaveClass('hero-flash-wicket');
  });

  it('MatchCentrePage updates live score from WS scorecard events without polling GET /api/matches/demo on every ball', async () => {
    const origWS = global.WebSocket;
    let wsInstance = null;
    let matchDetailFetches = 0;

    class MockWebSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        wsInstance = this;
        setTimeout(() => this.onopen?.(), 0);
      }
      close() {
        this.readyState = 3;
      }
    }
    global.WebSocket = MockWebSocket;

    try {
      const baseMatch = {
        id: 'demo',
        status: 'live',
        format: 20,
        cycle: 1,
        cycleId: 'cycle-live-1',
        currentInnings: 1,
        teams: { teamA: 'Alpha', teamB: 'Beta', teamAShort: 'ALP', teamBShort: 'BET' },
        scorecard: { innings: 1, runs: 6, wickets: 0, overs: '0.1', runRate: '36.00', currentBatters: [], bowlers: [] }
      };

      global.fetch = vi.fn(async (url) => {
        const u = String(url);
        if (u.endsWith('/api/matches/demo')) {
          matchDetailFetches += 1;
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ match: baseMatch }) };
        }
        if (u.endsWith('/api/matches')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ matches: [baseMatch] }) };
        }
        if (u.includes('/balls')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              balls: [{ seq: 1, cycle: 1, cycleId: 'cycle-live-1', innings: 1, over: 0, ballInOver: 1, legal: true, batter: 'A', bowler: 'B', runsBat: 6, extras: 0, runs: 6 }]
            })
          };
        }
        if (u.includes('/leaderboard')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ leaderboard: [] }) };
        }
        if (u.includes('/summaries')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ summaries: [] }) };
        }
        if (u.includes('/chat')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ messages: [] }) };
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
      });

      render(
        <MemoryRouter>
          <AuthProvider>
            <MatchCentrePage theme="dark" onToggleTheme={() => {}} />
          </AuthProvider>
        </MemoryRouter>
      );

      await waitFor(() => expect(screen.getByText('6/0')).toBeInTheDocument());
      expect(matchDetailFetches).toBe(1);

      act(() => {
        wsInstance.onmessage({
          data: JSON.stringify({
            type: 'ball',
            seq: 2,
            cycle: 1,
            cycleId: 'cycle-live-1',
            innings: 1,
            over: 0,
            ballInOver: 2,
            legal: true,
            batter: 'A',
            bowler: 'B',
            runsBat: 4,
            extras: 0,
            runs: 4
          })
        });
        wsInstance.onmessage({
          data: JSON.stringify({
            type: 'scorecard',
            matchId: 'demo',
            cycle: 1,
            cycleId: 'cycle-live-1',
            scorecard: { innings: 1, runs: 10, wickets: 0, overs: '0.2', runRate: '30.00', currentBatters: [], bowlers: [] }
          })
        });
      });

      await waitFor(() => expect(screen.getByText('10/0')).toBeInTheDocument());
      // Still ONLY the initial fetch — zero per-ball polling!
      expect(matchDetailFetches).toBe(1);
    } finally {
      global.WebSocket = origWS;
    }
  });

  it('MatchCentrePage surfaces accessible replay_gap alert for WS replay_gap and REST staleCursor responses', async () => {
    const origWS = global.WebSocket;
    let wsInstance = null;

    class MockWebSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        wsInstance = this;
        setTimeout(() => this.onopen?.(), 0);
      }
      close() {
        this.readyState = 3;
      }
    }
    global.WebSocket = MockWebSocket;

    try {
      const baseMatch = {
        id: 'demo',
        status: 'live',
        format: 20,
        cycle: 1,
        cycleId: 'cycle-gap-1',
        currentInnings: 1,
        teams: { teamA: 'Alpha', teamB: 'Beta', teamAShort: 'ALP', teamBShort: 'BET' },
        scorecard: { innings: 1, runs: 12, wickets: 0, overs: '1.0', runRate: '12.00', currentBatters: [], bowlers: [] }
      };

      global.fetch = vi.fn(async (url) => {
        const u = String(url);
        if (u.endsWith('/api/matches/demo')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ match: baseMatch }) };
        }
        if (u.endsWith('/api/matches')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ matches: [baseMatch] }) };
        }
        if (u.includes('/balls')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              staleCursor: true,
              replayComplete: false,
              earliestAvailableSeq: 25,
              balls: [{ seq: 25, cycle: 1, cycleId: 'cycle-gap-1', innings: 1, over: 0, ballInOver: 1, legal: true, batter: 'A', bowler: 'B', runsBat: 1, extras: 0, runs: 1 }]
            })
          };
        }
        if (u.includes('/leaderboard')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ leaderboard: [] }) };
        }
        if (u.includes('/summaries')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ summaries: [] }) };
        }
        if (u.includes('/chat')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ messages: [] }) };
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
      });

      render(
        <MemoryRouter>
          <AuthProvider>
            <MatchCentrePage theme="dark" onToggleTheme={() => {}} />
          </AuthProvider>
        </MemoryRouter>
      );

      // REST staleCursor alert appears immediately.
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(/History before seq 25 is unavailable/i)
      );

      // WS replay_gap message updates the alert cleanly.
      act(() => {
        wsInstance.onmessage({
          data: JSON.stringify({
            type: 'replay_gap',
            matchId: 'demo',
            requestedSince: 10,
            earliestAvailableSeq: 40,
            replayComplete: false,
            message: 'History before seq 40 is unavailable; replaying from seq 40.'
          })
        });
      });

      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(/History before seq 40 is unavailable/i)
      );
    } finally {
      global.WebSocket = origWS;
    }
  });

  it('ScoreboardHeader shows chase line, Model estimate label, floodlight dimming, and Recovered N balls notice', () => {
    const chaseMatch = {
      id: 'demo',
      status: 'live',
      format: 20,
      currentInnings: 2,
      teams: { teamA: 'Western Mavericks', teamB: 'Southern Strikers', teamAShort: 'WM', teamBShort: 'SS', innings1Team: 'Western Mavericks', innings2Team: 'Southern Strikers' },
      scorecard: {
        innings: 2,
        runs: 140,
        wickets: 4,
        legalBalls: 102,
        overs: '17.0',
        runRate: '8.24',
        target: 165,
        requiredRunRate: '8.33',
        currentBatters: [{ name: 'Aarav', runs: 54, balls: 32 }],
        currentBowler: 'Sandeep',
        bowlers: [{ name: 'Sandeep', wickets: 2, runs: 28, overs: '3.0' }]
      }
    };

    const { container } = render(
      <MemoryRouter>
        <AuthProvider>
          <ScoreboardHeader
            matches={[chaseMatch]}
            activeMatchId="demo"
            onSelectMatch={() => {}}
            match={chaseMatch}
            recentBalls={[{ seq: 10, over: 16, ballInOver: 6, runsBat: 4, extras: 0 }]}
            wsStatus="reconnecting"
            online={true}
            recoveredNotice={{ count: 5, at: Date.now() }}
            theme="dark"
            onToggleTheme={() => {}}
            user={null}
            onLogout={() => {}}
          />
        </AuthProvider>
      </MemoryRouter>
    );

    // 165 - 140 = 25 runs from 120 - 102 = 18 balls.
    expect(screen.getByText(/NEED 25 FROM 18 BALLS/i)).toBeInTheDocument();
    expect(screen.getByText('Model estimate')).toBeInTheDocument();
    expect(screen.getByText('Illustrative')).toBeInTheDocument();
    expect(container.querySelector('.scoreboard-header')).toHaveClass('lights-dimmed');
    expect(screen.getByText(/Reconnecting to live stadium feed/i)).toBeInTheDocument();
    expect(screen.getByText('Recovered 5 balls')).toBeInTheDocument();
  });

  it('CricketGround event animations trigger only on new live balls (not load, match switch, or replay)', async () => {
    const CricketGround = (await import('../src/components/CricketGround.jsx')).default;
    const wicketBall1 = { seq: 5, over: 0, ballInOver: 5, runsBat: 0, extras: 0, wicket: true, wicketKind: 'bowled', batter: 'Aarav', bowler: 'Sandeep' };
    const fourBall = { seq: 6, over: 0, ballInOver: 6, runsBat: 4, extras: 0, wicket: false, batter: 'Rohan', bowler: 'Sandeep' };
    const sixBall = { seq: 7, over: 1, ballInOver: 1, runsBat: 6, extras: 0, wicket: false, batter: 'Rohan', bowler: 'Vikram' };

    // 1. Initial load with wicket must NOT shatter stumps or show dismissed card.
    const { container, rerender } = render(
      <CricketGround ball={wicketBall1} matchId="demo" liveEventSeq={null} />
    );
    expect(container.querySelector('.stumps-group')).not.toHaveClass('is-shattered');
    expect(screen.queryByText('WICKET')).not.toBeInTheDocument();

    // 2. Replayed ball (liveEventSeq does not match ball.seq) must NOT fire FOUR FX.
    rerender(
      <CricketGround ball={fourBall} matchId="demo" liveEventSeq={999} />
    );
    expect(container.querySelector('.ground-panel')).not.toHaveClass('ground-fx-four');

    // 3. Genuinely new live SIX ball MUST fire SIX animation + MASSIVE SIX! overlay + gold fireworks.
    rerender(
      <CricketGround ball={sixBall} matchId="demo" liveEventSeq={7} />
    );
    expect(container.querySelector('.ground-panel')).toHaveClass('ground-fx-six');
    expect(screen.getByText('MASSIVE SIX!')).toBeInTheDocument();
    expect(container.querySelectorAll('.fx-firework-dot').length).toBeGreaterThan(0);

    // 4. Match switch must clear any active FX immediately.
    rerender(
      <CricketGround ball={wicketBall1} matchId="classic-1" liveEventSeq={5} />
    );
    expect(container.querySelector('.ground-panel')).not.toHaveClass('ground-fx-six');
    expect(container.querySelector('.stumps-group')).not.toHaveClass('is-shattered');
  });

  it('hides Cycle N label and collapses Innings 1 summary by default in innings 2', async () => {
    const SummaryCards = (await import('../src/components/SummaryCards.jsx')).default;

    const cycle3Match = {
      id: 'demo',
      status: 'live',
      format: 20,
      cycle: 3,
      currentInnings: 2,
      teams: { teamA: 'Alpha', teamB: 'Beta', teamAShort: 'ALP', teamBShort: 'BET', innings1Team: 'Alpha', innings2Team: 'Beta' },
      scorecard: { innings: 2, runs: 80, wickets: 2, legalBalls: 60, overs: '10.0', runRate: '8.00', target: 150, requiredRunRate: '7.00', currentBatters: [], bowlers: [] }
    };

    render(
      <MemoryRouter>
        <AuthProvider>
          <ScoreboardHeader
            matches={[cycle3Match]}
            activeMatchId="demo"
            onSelectMatch={() => {}}
            match={cycle3Match}
            recentBalls={[]}
            wsStatus="connected"
            online={true}
            theme="dark"
            onToggleTheme={() => {}}
            user={null}
            onLogout={() => {}}
          />
          <SummaryCards
            currentInnings={2}
            summaries={[
              { matchId: 'demo', cycleId: 'c3', innings: 1, text: 'Alpha scored 149/7.', highlights: ['Top scorer: A'] }
            ]}
          />
        </AuthProvider>
      </MemoryRouter>
    );

    // No Cycle label in hero header.
    expect(screen.queryByText(/Cycle 3/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/C3\b/)).not.toBeInTheDocument();

    // Innings 1 summary is collapsed by default in innings 2.
    const toggle = screen.getByRole('button', { name: /Innings 1 Summary/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Alpha scored 149/7.')).not.toBeInTheDocument();

    // User can expand manually.
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Alpha scored 149/7.')).toBeInTheDocument();
  });

  it('shows slim sticky score bar above tabs when hero scrolls out of view', async () => {
    const origWS = global.WebSocket;
    const origIO = global.IntersectionObserver;
    let ioCallback = null;

    global.WebSocket = class MockWS {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
      }
      close() {}
    };
    global.IntersectionObserver = class MockIO {
      constructor(cb) {
        ioCallback = cb;
      }
      observe() {}
      disconnect() {}
    };

    try {
      const chaseMatch = {
        id: 'demo',
        status: 'live',
        format: 20,
        cycle: 1,
        cycleId: 'cycle-sticky',
        currentInnings: 2,
        teams: { teamA: 'Alpha', teamB: 'Beta', teamAShort: 'ALP', teamBShort: 'BET', innings1Team: 'Alpha', innings2Team: 'Beta' },
        scorecard: { innings: 2, runs: 110, wickets: 3, legalBalls: 90, overs: '15.0', runRate: '7.33', target: 151, requiredRunRate: '8.20', currentBatters: [], bowlers: [] }
      };

      global.fetch = vi.fn(async (url) => {
        const u = String(url);
        if (u.endsWith('/api/matches/demo')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ match: chaseMatch }) };
        }
        if (u.endsWith('/api/matches')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ matches: [chaseMatch] }) };
        }
        if (u.includes('/balls')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ balls: [] }) };
        }
        if (u.includes('/leaderboard')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ leaderboard: [] }) };
        }
        if (u.includes('/summaries')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ summaries: [] }) };
        }
        if (u.includes('/chat')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ messages: [] }) };
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) };
      });

      const { container } = render(
        <MemoryRouter>
          <AuthProvider>
            <MatchCentrePage theme="dark" onToggleTheme={() => {}} />
          </AuthProvider>
        </MemoryRouter>
      );

      await waitFor(() => expect(screen.getByText('110/3')).toBeInTheDocument());
      expect(screen.queryByRole('region', { name: /Compact live score/i })).not.toBeInTheDocument();

      // Simulate scrolling hero out of view.
      act(() => {
        ioCallback?.([{ isIntersecting: false }]);
      });

      const miniBar = screen.getByRole('region', { name: /Compact live score/i });
      expect(miniBar).toHaveTextContent('BET');
      expect(miniBar).toHaveTextContent('110/3');
      expect(miniBar).toHaveTextContent('(15.0)');
      expect(miniBar).toHaveTextContent('Need 41 off 30');

      // Slim score bar is placed BEFORE the tablist inside sticky-chrome so it never covers tabs.
      const chrome = container.querySelector('.sticky-chrome');
      expect(chrome.firstElementChild).toBe(miniBar);
      expect(chrome.lastElementChild).toHaveAttribute('role', 'tablist');
    } finally {
      global.WebSocket = origWS;
      global.IntersectionObserver = origIO;
    }
  });

  it('LeaderboardTab renders top-3 podium, remaining ranked rows, and highlights current user', async () => {
    const LeaderboardTab = (await import('../src/components/LeaderboardTab.jsx')).default;
    mockFetchSequence([
      {
        match: (u) => u.includes('/api/auth/me'),
        status: 200,
        body: { user: { id: 'u2', name: 'Arun', email: 'a@e.com', role: 'fan' } }
      }
    ]);

    renderAuthed(
      <LeaderboardTab
        loading={false}
        error=""
        onRetry={() => {}}
        leaderboard={[
          { rank: 1, userId: 'u1', name: 'Priya', points: 420, correct: 4, partial: 1, total: 5 },
          { rank: 2, userId: 'u2', name: 'Arun', points: 385, correct: 3, partial: 2, total: 5 },
          { rank: 3, userId: 'u3', name: 'Meera', points: 360, correct: 3, partial: 1, total: 5 },
          { rank: 4, userId: 'u4', name: 'Vikram', points: 300, correct: 2, partial: 1, total: 5 }
        ]}
      />
    );

    await waitFor(() => expect(screen.getByText('You')).toBeInTheDocument());
    expect(screen.getByText('420 pts')).toBeInTheDocument();
    expect(screen.getByText('385 pts')).toBeInTheDocument();
    expect(screen.getByText('360 pts')).toBeInTheDocument();
    expect(screen.getByText('Vikram')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: /Top 3 players/i })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: /Remaining leaderboard rankings/i })).toBeInTheDocument();
  });
});
