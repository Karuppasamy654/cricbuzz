/**
 * 50-client WebSocket load & reconnect correctness test for Krikbuzz Live.
 *
 * Usage:
 *   node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15
 *   node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
 *
 * Key reporting guarantees:
 * 1. LIVE ball latency is strictly separated from REPLAY (recovered) balls.
 * 2. Clock-independent fan-out spread per live ball: max(receiveTs) - min(receiveTs)
 *    across live clients on the same load-generator clock (zero clock-skew error).
 * 3. Calibration uncertainty (+- minRTT / 2) is printed beside calibrated latency.
 * 4. Production WAN results and Local Loopback results are kept in separate sections
 *    of `docs/LOADTEST.md`.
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
    label: '',
    serverNotes: ''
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
    else if (key === '--label' && next) { args.label = next; i++; }
    else if (key === '--server-notes' && next) { args.serverNotes = next; i++; }
  }
  return args;
}

function isLoopbackUrl(wsUrl) {
  return /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(wsUrl);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(1));
}

function summarizeNumbers(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { count: 0, min: 0, avg: 0, p50: 0, p95: 0, max: 0 };
  }
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(1)),
    avg: Number((sum / sorted.length).toFixed(1)),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: Number(sorted[sorted.length - 1].toFixed(1))
  };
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
 * `/api/time` and picking the lowest-RTT sample (Cristian's algorithm).
 * Theoretical uncertainty bound is +- (minRttMs / 2).
 */
async function calibrateClockOffset(httpBase) {
  let best = null;
  for (let i = 0; i < 7; i++) {
    try {
      const t0 = Date.now();
      const res = await fetch(`${httpBase}/api/time`, { cache: 'no-store' });
      const t1 = Date.now();
      if (!res.ok) return { calibrated: false, offsetMs: 0, minRttMs: null, uncertaintyMs: null };
      const { serverTs } = await res.json();
      if (typeof serverTs !== 'number') {
        return { calibrated: false, offsetMs: 0, minRttMs: null, uncertaintyMs: null };
      }

      const rttMs = t1 - t0;
      const estimatedClientMid = t0 + rttMs / 2;
      const offsetMs = serverTs - estimatedClientMid;
      if (!best || rttMs < best.rttMs) {
        best = { rttMs, offsetMs };
      }
    } catch {
      return { calibrated: false, offsetMs: 0, minRttMs: null, uncertaintyMs: null };
    }
  }

  return best
    ? {
        calibrated: true,
        offsetMs: Number(best.offsetMs.toFixed(1)),
        minRttMs: best.rttMs,
        uncertaintyMs: Number((best.rttMs / 2).toFixed(1))
      }
    : { calibrated: false, offsetMs: 0, minRttMs: null, uncertaintyMs: null };
}

async function readFlyVmInfo() {
  try {
    const content = await fs.readFile(path.join(repoRoot, 'fly.toml'), 'utf8');
    const region = content.match(/primary_region\s*=\s*"([^"]+)"/)?.[1] || 'unknown';
    const size = content.match(/size\s*=\s*"([^"]+)"/)?.[1] || 'unknown';
    const memory = content.match(/memory\s*=\s*"([^"]+)"/)?.[1] || 'unknown';
    const minMachines = content.match(/min_machines_running\s*=\s*(\d+)/)?.[1] || 'unknown';
    return `region=\`${region}\`, size=\`${size}\`, memory=\`${memory}\`, min_machines_running=\`${minMachines}\``;
  } catch {
    return 'unavailable';
  }
}

async function readExistingSection(filePath, markerStart, markerEnd) {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    const s = text.indexOf(markerStart);
    const e = text.indexOf(markerEnd);
    if (s !== -1 && e !== -1 && e > s) {
      return text.slice(s + markerStart.length, e).trim();
    }
  } catch {
    // File does not exist yet.
  }
  return '';
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const httpBase = toHttpBase(opts.url);
  const loopback = isLoopbackUrl(opts.url);

  const initialRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(opts.matchId)}/balls?since=0`);
  if (!initialRes.ok) {
    throw new Error(`REST preflight failed: HTTP ${initialRes.status}`);
  }
  const initialData = await initialRes.json();
  const initialMaxSeq =
    initialData.balls.length > 0 ? initialData.balls[initialData.balls.length - 1].seq : 0;

  const clock = await calibrateClockOffset(httpBase);
  const uncertaintyText = clock.calibrated ? `±${clock.uncertaintyMs} ms` : 'unknown (uncalibrated)';
  if (clock.calibrated) {
    console.log(
      `Clock calibrated via /api/time: offset=${clock.offsetMs}ms (min RTT=${clock.minRttMs}ms, uncertainty=${uncertaintyText})`
    );
  } else {
    console.warn(
      'WARNING: /api/time unavailable — latency measurements are uncalibrated and may include clock skew!'
    );
  }

  const startedAt = new Date().toISOString();
  const liveLatenciesMs = [];
  const liveReceiveTimesBySeq = new Map(); // seq -> raw client receive timestamps (same clock!)
  const replayCatchUpDurationsMs = [];
  const errors = [];
  let globalMaxSeqSeen = initialMaxSeq;
  let initialReplayBalls = 0;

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
    replayCeiling: initialMaxSeq,
    replayStartTs: 0,
    replayLastBallTs: 0,
    inReconnectReplay: false,
    ws: null,
    active: true
  }));

  function connectClient(client, isReconnect = false) {
    return new Promise((resolve) => {
      const since = client.lastSeq;
      const ws = new WebSocket(toWsEndpoint(opts.url, opts.matchId, since));
      client.ws = ws;
      const connectTs = Date.now();
      client.replayStartTs = connectTs;
      client.replayLastBallTs = 0;

      if (isReconnect) {
        client.reconnects += 1;
        // Any ball up to the highest seq already seen by peer clients is REPLAY (recovered).
        client.replayCeiling = globalMaxSeqSeen;
        client.inReconnectReplay = true;
      } else {
        client.replayCeiling = initialMaxSeq;
        client.inReconnectReplay = false;
      }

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

        const receiveTs = Date.now();
        const receiveServerEstTs = receiveTs + clock.offsetMs;
        if (typeof msg.seq !== 'number' || !Number.isInteger(msg.seq)) {
          errors.push(`Client ${client.id}: non-integer seq ${msg.seq}`);
          return;
        }

        if (client.seqSet.has(msg.seq)) {
          client.duplicates += 1;
          return;
        }

        client.seqSet.add(msg.seq);
        if (client.seqs.length > 0 && msg.seq <= client.seqs[client.seqs.length - 1]) {
          client.outOfOrder += 1;
        }
        client.seqs.push(msg.seq);
        if (msg.seq > client.lastSeq) client.lastSeq = msg.seq;
        if (msg.seq > globalMaxSeqSeen) globalMaxSeqSeen = msg.seq;

        // Classify strictly as REPLAY vs LIVE (never mix them in latency stats!).
        if (msg.seq <= client.replayCeiling) {
          if (client.inReconnectReplay) {
            client.recoveredBalls += 1;
            client.replayLastBallTs = receiveTs;
            if (msg.seq >= client.replayCeiling) {
              replayCatchUpDurationsMs.push(Math.max(0, receiveTs - client.replayStartTs));
              client.inReconnectReplay = false;
            }
          } else {
            initialReplayBalls += 1;
          }
          return;
        }

        // If a reconnecting client jumped straight past replayCeiling without receiving
        // replayCeiling itself, mark replay complete without corrupting live stats for
        // the catch-up frame.
        if (client.inReconnectReplay) {
          if (client.replayLastBallTs > 0) {
            replayCatchUpDurationsMs.push(Math.max(0, client.replayLastBallTs - client.replayStartTs));
          }
          client.inReconnectReplay = false;
        }

        // LIVE ball: record calibrated one-way latency AND clock-independent receive spread.
        if (typeof msg.serverTs === 'number') {
          liveLatenciesMs.push(Math.max(0, receiveServerEstTs - msg.serverTs));
        }

        let times = liveReceiveTimesBySeq.get(msg.seq);
        if (!times) {
          times = [];
          liveReceiveTimesBySeq.set(msg.seq, times);
        }
        times.push(receiveTs);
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
    const downForMs = 1000 + Math.floor(Math.random() * 2500);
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
  await new Promise((r) => setTimeout(r, 2000));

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

  // Clock-independent fan-out spread per live ball (max receive - min receive across clients).
  const spreadValuesMs = [];
  let totalLiveClientsAcrossBalls = 0;
  for (const times of liveReceiveTimesBySeq.values()) {
    if (times.length < 2) continue;
    let minT = times[0];
    let maxT = times[0];
    for (const t of times) {
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }
    spreadValuesMs.push(maxT - minT);
    totalLiveClientsAcrossBalls += times.length;
  }

  const liveLatStats = summarizeNumbers(liveLatenciesMs);
  const spreadStats = summarizeNumbers(spreadValuesMs);
  const catchUpStats = summarizeNumbers(replayCatchUpDurationsMs);
  const avgLiveClientsPerBall =
    spreadStats.count > 0 ? Number((totalLiveClientsAcrossBalls / spreadStats.count).toFixed(1)) : 0;

  const envLabel =
    opts.label ||
    (loopback
      ? `local loopback, RTT ${clock.calibrated ? clock.minRttMs : '?'} ms`
      : `production WAN, run from a home connection, RTT ${clock.calibrated ? clock.minRttMs : '?'} ms`);
  const vmInfo = await readFlyVmInfo();

  console.log('\n=== Krikbuzz Live WebSocket Load Test Summary ===');
  console.log(`Environment: ${envLabel}`);
  console.log(`Clock calibration uncertainty: ${uncertaintyText}`);
  console.table([
    {
      Clients: `${summaryClients(clientsPassed, opts.clients)}`,
      TotalMsgs: totalMessagesReceived,
      BallMsgs: totalBallMessages,
      Reconnects: totalReconnects,
      Recovered: totalRecovered,
      Missing: totalMissing,
      Duplicates: totalDuplicates,
      OutOfOrder: totalOutOfOrder,
      Behind: clientsBehind
    }
  ]);
  console.log('\nLIVE ball latency (calibrated, excludes ALL replay balls):');
  console.table([
    {
      Samples: liveLatStats.count,
      'p50 (ms)': liveLatStats.p50,
      'p95 (ms)': liveLatStats.p95,
      'max (ms)': liveLatStats.max,
      Uncertainty: uncertaintyText
    }
  ]);
  console.log('Clock-independent fan-out spread (max - min receiveTs per live ball):');
  console.table([
    {
      Balls: spreadStats.count,
      AvgClients: avgLiveClientsPerBall,
      'p50 (ms)': spreadStats.p50,
      'p95 (ms)': spreadStats.p95,
      'max (ms)': spreadStats.max
    }
  ]);
  console.log('REPLAY / reconnect catch-up (separate from live latency):');
  console.table([
    {
      InitialReplayBalls: initialReplayBalls,
      RecoveredBalls: totalRecovered,
      CatchUpEvents: catchUpStats.count,
      'CatchUp p50 (ms)': catchUpStats.p50,
      'CatchUp max (ms)': catchUpStats.max
    }
  ]);

  const sectionBody = `### Environment
- **Label:** ${envLabel}
- **Date (UTC):** ${startedAt}
- **Target:** \`${opts.url}/ws?matchId=${opts.matchId}\`
- **Clients:** ${opts.clients} (${toChurn.length} randomly disconnected & reconnected with \`since=<lastSeq>\`)
- **Duration:** ${opts.durationSec}s
- **Authoritative Max Seq:** ${authoritativeMaxSeq}
- **Clock calibration:** ${clock.calibrated ? `RTT-calibrated via \`GET /api/time\` (offset \`${clock.offsetMs} ms\`, min RTT \`${clock.minRttMs} ms\`, uncertainty \`${uncertaintyText}\`)` : '**Uncalibrated** (`/api/time` unavailable)'}
- **Fly machine config (\`fly.toml\`):** ${vmInfo}${opts.serverNotes ? `\n- **Server runtime notes:** ${opts.serverNotes}` : ''}

### Reliability Summary
| Metric | Value |
| --- | --- |
| Clients passed (complete, gap-free, ordered, caught up) | ${clientsPassed} / ${opts.clients} |
| Total WebSocket messages received (all types) | ${totalMessagesReceived} |
| Total unique ball messages received | ${totalBallMessages} |
| Total reconnects performed | ${totalReconnects} |
| Missing sequences (gaps) | ${totalMissing} |
| Duplicate sequences | ${totalDuplicates} |
| Out-of-order deliveries | ${totalOutOfOrder} |
| Clients behind authoritative max seq | ${clientsBehind} |
| Socket/parse errors | ${errors.length} |

### LIVE Ball Latency (excludes replay/recovered balls)
| Samples | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) | Uncertainty |
| --- | --- | --- | --- | --- | --- | --- |
| ${liveLatStats.count} | ${liveLatStats.min} | ${liveLatStats.avg} | ${liveLatStats.p50} | ${liveLatStats.p95} | ${liveLatStats.max} | ${uncertaintyText} |

### Clock-Independent Fan-Out Spread (\`max(receiveTs) - min(receiveTs)\` per live ball)
| Live Balls | Avg Live Clients/Ball | Min (ms) | Avg (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| ${spreadStats.count} | ${avgLiveClientsPerBall} | ${spreadStats.min} | ${spreadStats.avg} | ${spreadStats.p50} | ${spreadStats.p95} | ${spreadStats.max} |

### REPLAY / Reconnect Catch-Up (separate from live latency)
| Initial Replay Balls | Reconnect Recovered Balls | Catch-Up Events | Min (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| ${initialReplayBalls} | ${totalRecovered} | ${catchUpStats.count} | ${catchUpStats.min} | ${catchUpStats.p50} | ${catchUpStats.p95} | ${catchUpStats.max} |
${errors.length > 0 ? `\n### Errors\n${errors.slice(0, 20).map((e) => `- ${e}`).join('\n')}\n` : ''}`;

  const PROD_START = '<!-- PROD_RESULTS_START -->';
  const PROD_END = '<!-- PROD_RESULTS_END -->';
  const LOCAL_START = '<!-- LOCAL_RESULTS_START -->';
  const LOCAL_END = '<!-- LOCAL_RESULTS_END -->';

  let prodSection = await readExistingSection(opts.output, PROD_START, PROD_END);
  let localSection = await readExistingSection(opts.output, LOCAL_START, LOCAL_END);

  if (loopback) {
    localSection = sectionBody;
  } else {
    prodSection = sectionBody;
  }

  const md = `# WebSocket Load Test Results

## Production WAN Results
${PROD_START}
${prodSection || '_Pending production WAN run against `wss://krikbuzz-live-karuppasamy.fly.dev` after deploying latest `main`._'}
${PROD_END}

---

## Local Loopback Results (NOT Production WAN Evidence)
${LOCAL_START}
${localSection || '_No local loopback run recorded yet._'}
${LOCAL_END}

---

## How to Reproduce

\`\`\`powershell
# Production WAN (real 3000ms interval, 50 clients, 60s, 15 disconnects):
node scripts/loadtest.js --url wss://krikbuzz-live-karuppasamy.fly.dev --matchId demo --clients 50 --duration 60 --disconnects 15

# Local loopback:
node scripts/loadtest.js --url ws://127.0.0.1:4000 --matchId demo --clients 50 --duration 12 --disconnects 15
\`\`\`
`;

  await fs.mkdir(path.dirname(opts.output), { recursive: true });
  await fs.writeFile(opts.output, md, 'utf8');
  console.log(`\nSaved report to ${path.relative(repoRoot, opts.output)}`);

  if (clientsPassed !== opts.clients || errors.length > 0) {
    process.exitCode = 1;
  }
}

function summaryClients(passed, total) {
  return `${passed}/${total} passed`;
}

run().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
