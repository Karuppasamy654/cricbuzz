import { useCallback, useEffect, useRef, useState } from 'react';
import { buildWsUrl } from '../utils/ballFormat.js';

const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;

/**
 * Computes exponential backoff with random jitter so reconnect storms spread out.
 */
export function computeReconnectDelay(attempt, rng = Math.random) {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(attempt, 6));
  const jitter = Math.floor(rng() * 400);
  return exp + jitter;
}

/**
 * Reusable WebSocket hook for a single match room.
 * - Connects to `/ws?matchId=<id>&since=<lastSeq>`.
 * - Guarantees a single active socket per matchId (no duplicates on re-renders / StrictMode).
 * - Deduplicates balls by `seq`, sorts replays cleanly, and handles
 *   `ball`, `commentary`, `chat`, `leaderboard`, and `summary` messages.
 * - Supports a real 10s offline test (`simulateOffline`) for the Reconnect Lab.
 */
export function useMatchSocket(
  matchId,
  { onBall, onCommentary, onChat, onLeaderboard, onSummary, initialLastSeq = 0 } = {}
) {
  const [status, setStatus] = useState('reconnecting'); // 'connected' | 'reconnecting' | 'offline'
  const [lastSeq, setLastSeq] = useState(initialLastSeq);
  const [offlineLab, setOfflineLab] = useState({
    active: false,
    remainingSec: 0,
    disconnectedAtSeq: null,
    recoveredSeqs: [],
    duplicateCount: 0,
    gapDetected: false,
    completed: false
  });

  const callbacksRef = useRef({ onBall, onCommentary, onChat, onLeaderboard, onSummary });
  callbacksRef.current = { onBall, onCommentary, onChat, onLeaderboard, onSummary };

  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const labTimerRef = useRef(null);
  const labCountdownRef = useRef(null);
  const attemptRef = useRef(0);
  const lastSeqRef = useRef(initialLastSeq);
  const seenSeqsRef = useRef(new Set());
  const pausedRef = useRef(false);
  const recoveryRef = useRef(null); // tracks active Reconnect Lab catch-up stats
  const mountedRef = useRef(false);
  const connectFnRef = useRef(null);

  const resetTracking = useCallback((seq = 0) => {
    lastSeqRef.current = seq;
    seenSeqsRef.current = new Set();
    setLastSeq(seq);
  }, []);

  const seedSeenSeqs = useCallback((seqs) => {
    let max = lastSeqRef.current;
    for (const s of seqs) {
      if (typeof s === 'number' && Number.isInteger(s)) {
        seenSeqsRef.current.add(s);
        if (s > max) max = s;
      }
    }
    if (max > lastSeqRef.current) {
      lastSeqRef.current = max;
      setLastSeq(max);
    }
  }, []);

  useEffect(() => {
    if (!matchId) return undefined;
    mountedRef.current = true;
    pausedRef.current = false;
    attemptRef.current = 0;

    function clearTimers() {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    }

    function connect() {
      if (!mountedRef.current || pausedRef.current) return;
      clearTimers();

      // Close any previous socket before opening a new one (prevents duplicate connections).
      if (wsRef.current) {
        const old = wsRef.current;
        wsRef.current = null;
        try {
          old.close(1000, 'Reconnecting');
        } catch {
          // Ignore close error.
        }
      }

      setStatus('reconnecting');
      const url = buildWsUrl(matchId, lastSeqRef.current);
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current || wsRef.current !== ws) {
          ws.close();
          return;
        }
        attemptRef.current = 0;
        setStatus('connected');
      };

      ws.onmessage = (event) => {
        if (!mountedRef.current || wsRef.current !== ws) return;
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          const seq = msg.seq;
          if (typeof seq !== 'number' || !Number.isInteger(seq)) return;

          if (seenSeqsRef.current.has(seq)) {
            if (recoveryRef.current) {
              recoveryRef.current.duplicateCount += 1;
            }
            return;
          }

          const prevSeq = lastSeqRef.current;
          seenSeqsRef.current.add(seq);
          if (seq > prevSeq) {
            lastSeqRef.current = seq;
            setLastSeq(seq);
          }

          if (recoveryRef.current) {
            const rec = recoveryRef.current;
            rec.recoveredSeqs.push(seq);
            const expected =
              rec.recoveredSeqs.length === 1
                ? rec.disconnectedAtSeq + 1
                : rec.recoveredSeqs[rec.recoveredSeqs.length - 2] + 1;
            if (seq !== expected) {
              rec.gapDetected = true;
            }
            setOfflineLab({
              active: false,
              remainingSec: 0,
              disconnectedAtSeq: rec.disconnectedAtSeq,
              recoveredSeqs: [...rec.recoveredSeqs],
              duplicateCount: rec.duplicateCount,
              gapDetected: rec.gapDetected,
              completed: true
            });
          }

          callbacksRef.current.onBall?.(msg);
          return;
        }

        if (msg.type === 'commentary') {
          callbacksRef.current.onCommentary?.(msg);
          return;
        }
        if (msg.type === 'chat') {
          callbacksRef.current.onChat?.(msg);
          return;
        }
        if (msg.type === 'leaderboard') {
          callbacksRef.current.onLeaderboard?.(msg);
          return;
        }
        if (msg.type === 'summary') {
          callbacksRef.current.onSummary?.(msg);
        }
      };

      ws.onclose = () => {
        if (!mountedRef.current || wsRef.current !== ws) return;
        wsRef.current = null;
        if (pausedRef.current) {
          setStatus('offline');
          return;
        }
        setStatus('reconnecting');
        const delay = computeReconnectDelay(attemptRef.current);
        attemptRef.current += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        // onclose will trigger reconnect with backoff.
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      };
    }

    connectFnRef.current = connect;

    const handleOnline = () => {
      if (!pausedRef.current && !wsRef.current) {
        attemptRef.current = 0;
        connect();
      }
    };
    const handleOffline = () => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        setStatus('offline');
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    connect();

    return () => {
      mountedRef.current = false;
      connectFnRef.current = null;
      clearTimers();
      if (labTimerRef.current) clearTimeout(labTimerRef.current);
      if (labCountdownRef.current) clearInterval(labCountdownRef.current);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (wsRef.current) {
        const current = wsRef.current;
        wsRef.current = null;
        current.close(1000, 'Component unmounted');
      }
    };
  }, [matchId]);

  const simulateOffline = useCallback((durationSec = 10) => {
    if (pausedRef.current) return;
    pausedRef.current = true;
    const startSeq = lastSeqRef.current;
    recoveryRef.current = {
      disconnectedAtSeq: startSeq,
      recoveredSeqs: [],
      duplicateCount: 0,
      gapDetected: false
    };

    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      const active = wsRef.current;
      wsRef.current = null;
      active.close(1000, 'Reconnect Lab test disconnect');
    }

    setStatus('offline');
    setOfflineLab({
      active: true,
      remainingSec: durationSec,
      disconnectedAtSeq: startSeq,
      recoveredSeqs: [],
      duplicateCount: 0,
      gapDetected: false,
      completed: false
    });

    let remaining = durationSec;
    labCountdownRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        setOfflineLab((prev) => ({ ...prev, remainingSec: remaining }));
      } else {
        clearInterval(labCountdownRef.current);
        labCountdownRef.current = null;
      }
    }, 1000);

    labTimerRef.current = setTimeout(() => {
      labTimerRef.current = null;
      pausedRef.current = false;
      setOfflineLab((prev) => ({ ...prev, active: false, remainingSec: 0, completed: true }));
      connectFnRef.current?.();
    }, durationSec * 1000);
  }, []);

  const manualReconnect = useCallback(() => {
    pausedRef.current = false;
    attemptRef.current = 0;
    if (labTimerRef.current) {
      clearTimeout(labTimerRef.current);
      labTimerRef.current = null;
    }
    if (labCountdownRef.current) {
      clearInterval(labCountdownRef.current);
      labCountdownRef.current = null;
    }
    setOfflineLab((prev) => ({ ...prev, active: false, remainingSec: 0 }));
    connectFnRef.current?.();
  }, []);

  return {
    status,
    lastSeq,
    offlineLab,
    simulateOffline,
    manualReconnect,
    resetTracking,
    seedSeenSeqs
  };
}
