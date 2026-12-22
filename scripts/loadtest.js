/**
 * 50-client WebSocket load & reconnect correctness test for Krikbuzz Live.
 *
 * Usage:
 *   node scripts/loadtest.js --url ws://localhost:4000 --matchId demo --clients 50 --duration 12
 *
 * Connects N WebSocket clients to `/ws?matchId=<id>&since=0`, randomly drops
 * and reconnects a subset of clients using their `lastSeq`, records live ball
 * receive latency (`Date.now() - serverTs`), verifies every client received a
 * complete, gap-free, strictly ordered `seq` sequence, prints a summary table,
 * and saves a report to `docs/LOADTEST.md`.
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
    output: path.join(repoRoot, 'docs/LOADTEST.md'),
    minSeq: 1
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
  return sorted[Math.max(0, idx)];
}

function toHttpBase(wsUrl) {
  return wsUrl.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:').replace(/\/ws\/?$/i, '').replace(/\/+$/, '');
}

function toWsEndpoint(wsUrl, matchId, since) {
  const base = wsUrl.replace(/\/ws\/?$/i, '').replace(/\/+$/, '');
  return `${base}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const httpBase = toHttpBase(opts.url);

  // Confirm match is reachable via REST first.
  const initialRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(opts.matchId)}/balls?since=0`);
  if (!initialRes.ok) {
    throw new Error(`REST preflight failed: HTTP ${initialRes.status}`);
  }
  const initialData = await initialRes.json();
  const initialMaxSeq = initialData.balls.length > 0 ? initialData.balls[initialData.balls.length - 1].seq : 0;

  const startedAt = new Date().toISOString();
  const liveLatenciesMs = [];
  const errors = [];

  const clients = Array.from({ length: opts.clients }, (_, idx) => ({
    id: idx + 1,
    seqs: [],
    seqSet: new Set(),
    duplicates: 0,
    outOfOrder: 0,
    lastSeq: 0,
    reconnects: 0,
    ws: null,
    active: true,
    connectedAt: 0
  }));

  function connectClient(client, isReconnect = false) {
    return new Promise((resolve) => {
      const ws = new WebSocket(toWsEndpoint(opts.url, opts.matchId, client.lastSeq));
      client.ws = ws;
      if (isReconnect) client.reconnects += 1;
      const openTs = Date.now();
      let settled = false;

      ws.on('open', () => {
        client.connectedAt = Date.now();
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
        if (msg.type !== 'ball') return;

        const receiveTs = Date.now();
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
          if (msg.seq > client.lastSeq) client.lastSeq = msg.seq;
        }

        // Measure latency for live balls emitted strictly after initial connect/replay.
        if (typeof msg.serverTs === 'number' && msg.seq > initialMaxSeq && msg.serverTs >= openTs - 10) {
          const latency = Math.max(0, receiveTs - msg.serverTs);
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

  // Randomly schedule disconnect + reconnect for a subset of clients during the run.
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

  // Wait for test duration plus a short settle window so reconnecting clients catch up.
  await new Promise((r) => setTimeout(r, opts.durationSec * 1000));
  for (const t of churnTimers) clearTimeout(t);

  // Ensure any client still disconnected reconnects for final catch-up verification.
  await Promise.all(
    clients.map((c) => {
      if (!c.ws || c.ws.readyState !== WebSocket.OPEN) {
        return connectClient(c, true);
      }
      return Promise.resolve(true);
    })
  );
  await new Promise((r) => setTimeout(r, 1500));

  // Fetch canonical sequence from REST for comparison.
  const finalRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(opts.matchId)}/balls?since=0`);
  const finalData = await finalRes.json();
  const authoritativeMaxSeq = finalData.balls.length > 0 ? finalData.balls[finalData.balls.length - 1].seq : 0;

  // Stop all sockets cleanly.
  for (const c of clients) {
    c.active = false;
    try {
      c.ws?.close(1000, 'Load test finished');
    } catch {
      // Ignore.
    }
  }

  // Verify every client received 1..clientMaxSeq with zero gaps, zero duplicates,
  // strictly ordered, and caught up to authoritativeMaxSeq.
  let clientsPassed = 0;
  let totalDuplicates = 0;
  let totalGaps = 0;
  let totalOutOfOrder = 0;
  let totalReconnects = 0;
  let clientsBehind = 0;

  for (const c of clients) {
    totalDuplicates += c.duplicates;
    totalOutOfOrder += c.outOfOrder;
    totalReconnects += c.reconnects;

    let gaps = 0;
    for (let i = 0; i < c.seqs.length; i++) {
      const expected = i + 1;
      if (c.seqs[i] !== expected) {
        gaps += 1;
        break;
      }
    }
    const behind = c.lastSeq < authoritativeMaxSeq;
    if (behind) clientsBehind += 1;
    totalGaps += gaps;

    if (gaps === 0 && c.duplicates === 0 && c.outOfOrder === 0 && !behind) {
      clientsPassed += 1;
    }
  }

  const sortedLat = [...liveLatenciesMs].sort((a, b) => a - b);
  const p50 = percentile(sortedLat, 50);
  const p95 = percentile(sortedLat, 95);
  const maxLat = sortedLat.length ? sortedLat[sortedLat.length - 1] : 0;
  const minLat = sortedLat.length ? sortedLat[0] : 0;
  const avgLat = sortedLat.length
    ? Number((sortedLat.reduce((a, b) => a + b, 0) / sortedLat.length).toFixed(1))
    : 0;

  const summary = {
    startedAt,
    targetUrl: opts.url,
    matchId: opts.matchId,
    clients: opts.clients,
    durationSec: opts.durationSec,
    authoritativeMaxSeq,
    clientsPassed,
    clientsFailed: opts.clients - clientsPassed,
    totalReconnects,
    totalGaps,
    totalDuplicates,
    totalOutOfOrder,
    clientsBehind,
    liveSamples: sortedLat.length,
    latencyMs: { min: minLat, p50, p95, max: maxLat, avg: avgLat },
    errors: errors.length
  };

  console.log('\n=== Krikbuzz Live WebSocket Load Test Summary ===');
  console.table([
    {
      Clients: `${summary.clientsPassed}/${summary.clients} passed`,
      Reconnects: summary.totalReconnects,
      MaxSeq: summary.authoritativeMaxSeq,
      Gaps: summary.totalGaps,
      Duplicates: summary.totalDuplicates,
      OutOfOrder: summary.totalOutOfOrder,
      Behind: summary.clientsBehind,
      'p50 (ms)': summary.latencyMs.p50,
      'p95 (ms)': summary.latencyMs.p95,
      'max (ms)': summary.latencyMs.max,
      Samples: summary.liveSamples
    }
  ]);

  const md = `# WebSocket Load Test Results

- **Date (UTC):** ${summary.startedAt}
- **Target:** \`${summary.targetUrl}/ws?matchId=${summary.matchId}\`
- **Clients:** ${summary.clients} (${toChurn.length} randomly disconnected & reconnected with \`since=<lastSeq>\`)
- **Duration:** ${summary.durationSec}s
- **Authoritative Max Seq:** ${summary.authoritativeMaxSeq}

## Summary

| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | ${summary.clientsPassed} / ${summary.clients} |
| Total reconnects performed | ${summary.totalReconnects} |
| Gaps detected | ${summary.totalGaps} |
| Duplicates detected | ${summary.totalDuplicates} |
| Out-of-order deliveries | ${summary.totalOutOfOrder} |
| Clients behind authoritative max seq | ${summary.clientsBehind} |
| Socket/parse errors | ${summary.errors} |

## Live Ball Receive Latency (\`receiveTs - serverTs\`)

| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- |
| ${summary.liveSamples} | ${summary.latencyMs.min} | ${summary.latencyMs.avg} | ${summary.latencyMs.p50} | ${summary.latencyMs.p95} | ${summary.latencyMs.max} |

## How to Reproduce

\`\`\`powershell
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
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
