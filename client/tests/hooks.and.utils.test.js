import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeReconnectDelay, useMatchSocket } from '../src/hooks/useMatchSocket.js';
import { formatBallDescription, getBallChip } from '../src/utils/ballFormat.js';
import { estimateWinProbability } from '../src/utils/winProb.js';

class FakeWebSocket {
  static instances = [];
  static OPEN = 1;
  static CLOSED = 3;

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.OPEN;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    FakeWebSocket.instances.push(this);
  }

  close() {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  emitOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emitJson(obj) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

describe('Frontend utilities (unit)', () => {
  it('formats ball chips across outcomes', () => {
    expect(getBallChip({ wicket: true })).toEqual({ label: 'W', kind: 'wicket' });
    expect(getBallChip({ extraType: 'wide', extras: 1 })).toEqual({ label: 'Wd', kind: 'wide' });
    expect(getBallChip({ extraType: 'noball', runsBat: 4, extras: 1 })).toEqual({
      label: '4+Nb',
      kind: 'noball'
    });
    expect(getBallChip({ runsBat: 6, runs: 6 })).toEqual({ label: '6', kind: 'six' });
    expect(getBallChip({ runsBat: 4, runs: 4 })).toEqual({ label: '4', kind: 'four' });
    expect(getBallChip({ runsBat: 0, runs: 0 })).toEqual({ label: '0', kind: 'dot' });
  });

  it('treats omitted nullable fields in slimmed ball payloads as null', () => {
    const slimBall = { runsBat: 1, extras: 0, runs: 1, wicket: false, isWicket: false };
    expect(getBallChip(slimBall)).toEqual({ label: '1', kind: 'run' });
    expect(formatBallDescription(slimBall)).toBe('1 run');
    expect(formatBallDescription({ runsBat: 0, extras: 0, runs: 0, wicket: true, isWicket: true })).toBe(
      'Wicket (out)'
    );
  });

  it('computes transparent win probability / pressure estimate in innings 1 and chase', () => {
    const inn1 = estimateWinProbability({ innings: 1, runs: 60, wickets: 1, legalBalls: 36 }, 20);
    expect(inn1.mode).toBe('first-innings');
    expect(inn1.battingTeamPct).toBeGreaterThan(50);
    expect(inn1.factors.length).toBeGreaterThan(0);

    const chase = estimateWinProbability(
      { innings: 2, runs: 100, wickets: 2, legalBalls: 60, target: 130 },
      20
    );
    expect(chase.mode).toBe('chase');
    expect(chase.battingTeamPct).toBeGreaterThan(50);
    expect(chase.requiredRunRate).toBe(3);

    const won = estimateWinProbability(
      { innings: 2, runs: 130, wickets: 2, legalBalls: 60, target: 130 },
      20
    );
    expect(won.battingTeamPct).toBe(100);
  });

  it('computeReconnectDelay applies exponential backoff with jitter', () => {
    expect(computeReconnectDelay(0, () => 0)).toBe(500);
    expect(computeReconnectDelay(1, () => 0)).toBe(1000);
    expect(computeReconnectDelay(2, () => 0.5)).toBe(2200);
    expect(computeReconnectDelay(10, () => 0)).toBe(15_000);
  });
});

describe('useMatchSocket hook (reconnect, dedupe, replay ordering, Reconnect Lab)', () => {
  let originalWS;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    originalWS = global.WebSocket;
    global.WebSocket = FakeWebSocket;
  });

  afterEach(() => {
    global.WebSocket = originalWS;
    vi.useRealTimers();
  });

  it('deduplicates balls by seq, keeps lastSeq, and reconnects with since=<lastSeq>', () => {
    const receivedBalls = [];
    const commentaries = [];

    const { result, unmount } = renderHook(() =>
      useMatchSocket('demo', {
        onBall: (b) => receivedBalls.push(b.seq),
        onCommentary: (c) => commentaries.push(c)
      })
    );

    expect(FakeWebSocket.instances.length).toBe(1);
    const ws1 = FakeWebSocket.instances[0];
    expect(ws1.url).toContain('matchId=demo&since=0');

    act(() => {
      ws1.emitOpen();
    });
    expect(result.current.status).toBe('connected');

    act(() => {
      ws1.emitJson({ type: 'ball', seq: 1 });
      ws1.emitJson({ type: 'ball', seq: 1 }); // duplicate!
      ws1.emitJson({ type: 'ball', seq: 2 });
      ws1.emitJson({ type: 'commentary', seq: 2, lang: 'en', text: 'Four!', source: 'template' });
    });

    expect(receivedBalls).toEqual([1, 2]);
    expect(commentaries.length).toBe(1);
    expect(result.current.lastSeq).toBe(2);

    // Simulate network drop -> auto-reconnect with since=2.
    act(() => {
      ws1.close();
    });
    expect(result.current.status).toBe('reconnecting');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(FakeWebSocket.instances.length).toBe(2);
    const ws2 = FakeWebSocket.instances[1];
    expect(ws2.url).toContain('matchId=demo&since=2');

    act(() => {
      ws2.emitOpen();
      ws2.emitJson({ type: 'ball', seq: 2 }); // overlap duplicate ignored
      ws2.emitJson({ type: 'ball', seq: 3 });
      ws2.emitJson({ type: 'ball', seq: 4 });
    });
    expect(receivedBalls).toEqual([1, 2, 3, 4]);
    expect(result.current.lastSeq).toBe(4);
    unmount();
  });

  it('Reconnect Lab disconnects for 10s and verifies recovered sequences with zero gaps/duplicates', () => {
    const { result, unmount } = renderHook(() => useMatchSocket('demo'));
    const ws1 = FakeWebSocket.instances[0];
    act(() => {
      ws1.emitOpen();
      ws1.emitJson({ type: 'ball', seq: 1 });
      ws1.emitJson({ type: 'ball', seq: 2 });
    });

    act(() => {
      result.current.simulateOffline(10);
    });
    expect(result.current.status).toBe('offline');
    expect(result.current.offlineLab.active).toBe(true);
    expect(result.current.offlineLab.disconnectedAtSeq).toBe(2);

    // Advance 10s so reconnect fires with since=2.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    const ws2 = FakeWebSocket.instances[1];
    expect(ws2.url).toContain('since=2');

    act(() => {
      ws2.emitOpen();
      ws2.emitJson({ type: 'ball', seq: 2 }); // duplicate
      ws2.emitJson({ type: 'ball', seq: 3 });
      ws2.emitJson({ type: 'ball', seq: 4 });
    });

    expect(result.current.offlineLab.recoveredSeqs).toEqual([3, 4]);
    expect(result.current.offlineLab.duplicateCount).toBe(1);
    expect(result.current.offlineLab.gapDetected).toBe(false);
    unmount();
  });
});
