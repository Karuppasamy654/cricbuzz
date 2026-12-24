/**
 * 50-client WebSocket load & reconnect correctness test for Krikbuzz Live.
 *
 * Usage:
 *   node scripts/loadtest.js --url ws://localhost:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
 *
 * Calibrates client/server clock skew using 7 RTT probes against `GET /api/time`
 * (picking the lowest-RTT sample per Cristian's algorithm) so reported one-way
 * latency is NOT distorted by clock drift between the load generator and server.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(path.join(repoRoot, 'server/package.json'));
const WebSocket = require('ws');

function parseArgs(argv) {
  const args = {
    url: 'ws://127.0.0.1:4000',
    matchId: 'demo',
    clients: 50,
    durationSec: 12,
    disconnectCount: 15,
    output: path.join(repoRoot, 'docs/LOADTEST.md')
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === '--url' && next) { args.url = next; i++; }
    else if (key === '--matchId' && next) { args.matchId = next; i++; }
    else if (key === '--clients' && next) { args.clients = Number(next); i++; }
    else if (key === '--duration' && next) { args.durationSec = Number(next); i++; }
    else if (key === '--disconnects' && next) { args.disconnectCount = Number(next); i++; }
    else if (key === '--output' && next) { args.output = path.resolve(next); i++; }
  }
  return args;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(1));
}

function toHttpBase(wsUrl) {
  return wsUrl
    .replace(/^ws:/i, 'http:')
    .replace(/^wss:/i, 'https:')
    .replace(/\/ws\/?$/i, '')
    .replace(/\/+$/, '');
}

function toWsEndpoint(wsUrl, matchId, since) {
  const base = wsUrl.replace(/\/ws\/?$/i, '').replace(/\/+$/, '');
  return `${base}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

/**
 * Estimates clock offset (serverTime - clientTime) using 7 HTTP probes to
 * `/api/time` and picking the lowest-RTT sample for minimum jitter error.
 */
async function calibrateClockOffset(httpBase) {
  let best = null;
  for (let i = 0; i < 7; i++) {
    try {
      const t0 = Date.now();
      const res = await fetch(`${httpBase}/api/time`, { cache: 'no-store' });
      const t1 = Date.now();
      if (!res.ok) return { calibrated: false, offsetMs: 0, minRttMs: null };
      const { serverTs } = await res.json();
      if (typeof serverTs !== 'number') return { calibrated: false, offsetMs: 0, minRttMs: null };

      const rttMs = t1 - t0;
      const estimatedClientMid = t0 + rttMs / 2;
      const offsetMs = serverTs - estimatedClientMid;
      if (!best || rttMs < best.rttMs) {
        best = { rttMs, offsetMs };
      }
    } catch {
      return { calibrated: false, offsetMs: 0, minRttMs: null };
    }
  }

  return best
    ? { calibrated: true, offsetMs: Number(best.offsetMs.toFixed(1)), minRttMs: best.rttMs }
    : { calibrated: false, offsetMs: 0, minRttMs: null };
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const httpBase = toHttpBase(opts.url);

  const initialRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(opts.matchId)}/balls?since=0`);
  if (!initialRes.ok) {
    throw new Error(`REST preflight failed: HTTP ${initialRes.status}`);
  }
  const initialData = await initialRes.json();
  const initialMaxSeq =
    initialData.balls.length > 0 ? initialData.balls[initialData.balls.length - 1].seq : 0;

  const clock = await calibrateClockOffset(httpBase);
  if (clock.calibrated) {
    console.log(
      `Clock calibrated via /api/time: offset=${clock.offsetMs}ms (min RTT=${clock.minRttMs}ms)`
    );
  } else {
    console.warn(
      'WARNING: /api/time unavailable — latency measurements are uncalibrated and may include clock skew!'
    );
  }

  const startedAt = new Date().toISOString();
  const liveLatenciesMs = [];
  const errors = [];

  const clients = Array.from({ length: opts.clients }, (_, idx) => ({
    id: idx + 1,
    seqs: [],
    seqSet: new Set(),
    totalMessages: 0,
    duplicates: 0,
    outOfOrder: 0,
    lastSeq: 0,
    reconnects: 0,
    recoveredBalls: 0,
    ws: null,
    active: true,
    isReconnecting: false
  }));

  function connectClient(client, isReconnect = false) {
    return new Promise((resolve) => {
      const ws = new WebSocket(toWsEndpoint(opts.url, opts.matchId, client.lastSeq));
      client.ws = ws;
      if (isReconnect) {
        client.reconnects += 1;
        client.isReconnecting = true;
      }
      const openServerEstTs = Date.now() + clock.offsetMs;
      let settled = false;

      ws.on('open', () => {
        if (!settled) {
          settled = true;
          resolve(true);
        }
      });

      ws.on('message', (raw) => {
        if (client.ws !== ws) return;
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          errors.push(`Client ${client.id}: invalid JSON message`);
          return;
        }
        client.totalMessages += 1;
        if (msg.type !== 'ball') return;

        const receiveServerEstTs = Date.now() + clock.offsetMs;
        if (typeof msg.seq !== 'number' || !Number.isInteger(msg.seq)) {
          errors.push(`Client ${client.id}: non-integer seq ${msg.seq}`);
          return;
        }

        if (client.seqSet.has(msg.seq)) {
          client.duplicates += 1;
        } else {
          client.seqSet.add(msg.seq);
          if (client.seqs.length > 0 && msg.seq <= client.seqs[client.seqs.length - 1]) {
            client.outOfOrder += 1;
          }
          client.seqs.push(msg.seq);
          if (client.isReconnecting) client.recoveredBalls += 1;
          if (msg.seq > client.lastSeq) client.lastSeq = msg.seq;
        }

        // Measure calibrated one-way latency strictly for live balls emitted after connect.
        if (
          typeof msg.serverTs === 'number' &&
          msg.seq > initialMaxSeq &&
          msg.serverTs >= openServerEstTs - 20 &&
          !client.isReconnecting
        ) {
          const latency = Math.max(0, receiveServerEstTs - msg.serverTs);
          liveLatenciesMs.push(latency);
        }
      });

      ws.on('error', (err) => {
        if (client.active) errors.push(`Client ${client.id}: ${err.message}`);
        if (!settled) {
          settled = true;
          resolve(false);
        }
      });
    });
  }

  console.log(`Connecting ${opts.clients} WebSocket clients to ${opts.url} (matchId=${opts.matchId})...`);
  await Promise.all(clients.map((c) => connectClient(c, false)));

  const shuffled = [...clients].sort(() => Math.random() - 0.5);
  const toChurn = shuffled.slice(0, Math.min(opts.disconnectCount, opts.clients));
  const churnTimers = [];

  for (const client of toChurn) {
    const dropAfterMs = 1000 + Math.floor(Math.random() * Math.max(1000, opts.durationSec * 450));
    const downForMs = 600 + Math.floor(Math.random() * 1400);
    const t = setTimeout(() => {
      if (!client.active) return;
      try {
        client.ws?.close(1000, 'Simulated client disconnect');
      } catch {
        // Ignore close errors.
      }
      const rt = setTimeout(() => {
        if (!client.active) return;
        void connectClient(client, true);
      }, downForMs);
      churnTimers.push(rt);
    }, dropAfterMs);
    churnTimers.push(t);
  }

  await new Promise((r) => setTimeout(r, opts.durationSec * 1000));
  for (const t of churnTimers) clearTimeout(t);

  await Promise.all(
    clients.map((c) => {
      if (!c.ws || c.ws.readyState !== WebSocket.OPEN) {
        return connectClient(c, true);
      }
      return Promise.resolve(true);
    })
  );
  await new Promise((r) => setTimeout(r, 1500));

  const finalRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(opts.matchId)}/balls?since=0`);
  const finalData = await finalRes.json();
  const authoritativeMaxSeq =
    finalData.balls.length > 0 ? finalData.balls[finalData.balls.length - 1].seq : 0;

  for (const c of clients) {
    c.active = false;
    try {
      c.ws?.close(1000, 'Load test finished');
    } catch {
      // Ignore.
    }
  }

  let clientsPassed = 0;
  let totalMessagesReceived = 0;
  let totalBallMessages = 0;
  let totalDuplicates = 0;
  let totalMissing = 0;
  let totalOutOfOrder = 0;
  let totalReconnects = 0;
  let totalRecovered = 0;
  let clientsBehind = 0;

  for (const c of clients) {
    totalMessagesReceived += c.totalMessages;
    totalBallMessages += c.seqs.length;
    totalDuplicates += c.duplicates;
    totalOutOfOrder += c.outOfOrder;
    totalReconnects += c.reconnects;
    totalRecovered += c.recoveredBalls;

    let gaps = 0;
    for (let i = 0; i < c.seqs.length; i++) {
      if (c.seqs[i] !== i + 1) {
        gaps += 1;
        break;
      }
    }
    const behind = c.lastSeq < authoritativeMaxSeq;
    if (behind) clientsBehind += 1;
    totalMissing += gaps;

    if (gaps === 0 && c.duplicates === 0 && c.outOfOrder === 0 && !behind) {
      clientsPassed += 1;
    }
  }

  const sortedLat = [...liveLatenciesMs].sort((a, b) => a - b);
  const p50 = percentile(sortedLat, 50);
  const p95 = percentile(sortedLat, 95);
  const maxLat = sortedLat.length ? Number(sortedLat[sortedLat.length - 1].toFixed(1)) : 0;
  const minLat = sortedLat.length ? Number(sortedLat[0].toFixed(1)) : 0;
  const avgLat = sortedLat.length
    ? Number((sortedLat.reduce((a, b) => a + b, 0) / sortedLat.length).toFixed(1))
    : 0;

  const summary = {
    startedAt,
    targetUrl: opts.url,
    matchId: opts.matchId,
    clients: opts.clients,
    durationSec: opts.durationSec,
    clockCalibrated: clock.calibrated,
    clockOffsetMs: clock.offsetMs,
    minRttMs: clock.minRttMs,
    authoritativeMaxSeq,
    clientsPassed,
    totalMessagesReceived,
    totalBallMessages,
    totalReconnects,
    totalRecovered,
    totalMissing,
    totalDuplicates,
    totalOutOfOrder,
    clientsBehind,
    liveSamples: sortedLat.length,
    latencyMs: { min: minLat, avg: avgLat, p50, p95, max: maxLat },
    errors: errors.length
  };

  console.log('\n=== Krikbuzz Live WebSocket Load Test Summary ===');
  console.table([
    {
      Clients: `${summary.clientsPassed}/${summary.clients} passed`,
      TotalMsgs: summary.totalMessagesReceived,
      BallMsgs: summary.totalBallMessages,
      Reconnects: summary.totalReconnects,
      Recovered: summary.totalRecovered,
      Missing: summary.totalMissing,
      Duplicates: summary.totalDuplicates,
      OutOfOrder: summary.totalOutOfOrder,
      'Calibrated?': summary.clockCalibrated ? 'yes' : 'NO',
      'p50 (ms)': summary.latencyMs.p50,
      'p95 (ms)': summary.latencyMs.p95,
      'max (ms)': summary.latencyMs.max
    }
  ]);

  const md = `# WebSocket Load Test Results

- **Date (UTC):** ${summary.startedAt}
- **Target:** \`${summary.targetUrl}/ws?matchId=${summary.matchId}\`
- **Clients:** ${summary.clients} (${toChurn.length} randomly disconnected & reconnected with \`since=<lastSeq>\`)
- **Duration:** ${summary.durationSec}s
- **Clock calibration:** ${summary.clockCalibrated ? `RTT-calibrated via \`GET /api/time\` (offset \`${summary.clockOffsetMs} ms\`, min RTT \`${summary.minRttMs} ms\`)` : '**Uncalibrated** (`/api/time` not available on target — do NOT treat latency as true one-way delay!)'}
- **Authoritative Max Seq:** ${summary.authoritativeMaxSeq}

## Reliability Summary

| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | ${summary.clientsPassed} / ${summary.clients} |
| Total WebSocket messages received (all types) | ${summary.totalMessagesReceived} |
| Total unique ball messages received | ${summary.totalBallMessages} |
| Total reconnects performed | ${summary.totalReconnects} |
| Balls recovered post-reconnect | ${summary.totalRecovered} |
| Missing sequences (gaps) | ${summary.totalMissing} |
| Duplicate sequences | ${summary.totalDuplicates} |
| Out-of-order deliveries | ${summary.totalOutOfOrder} |
| Clients behind authoritative max seq | ${summary.clientsBehind} |
| Socket/parse errors | ${summary.errors} |

## ${summary.clockCalibrated ? 'Calibrated' : 'Uncalibrated'} Live Ball Receive Latency

| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- |
| ${summary.liveSamples} | ${summary.latencyMs.min} | ${summary.latencyMs.avg} | ${summary.latencyMs.p50} | ${summary.latencyMs.p95} | ${summary.latencyMs.max} |

> **Note:** Previous uncalibrated Fly.io production test (2026-12-22T14:21Z) confirmed **50/50 reliability** (0 gaps, 0 duplicates, 0 out-of-order, 15 reconnects), but its raw \`8573–9609 ms\` timestamps reflected local-vs-server clock skew and are intentionally **not** reported as delivery latency. Re-run this script against Fly.io after deploying \`GET /api/time\` for calibrated WAN latency numbers.

## How to Reproduce

\`\`\`powershell
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
# Or against deployed production once GET /api/time is deployed:
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 30 --disconnects 15
\`\`\`

${errors.length > 0 ? `## Errors\n\n${errors.slice(0, 20).map((e) => `- ${e}`).join('\n')}\n` : ''}
`;

  await fs.mkdir(path.dirname(opts.output), { recursive: true });
  await fs.writeFile(opts.output, md, 'utf8');
  console.log(`Saved report to ${path.relative(repoRoot, opts.output)}`);

  if (summary.clientsPassed !== opts.clients || summary.errors > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
