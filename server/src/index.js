import http from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createApp } from './app.js';
import { getConfig } from './config.js';
import { connectDb, disconnectDb } from './db/connect.js';
import { logger } from './logger.js';
import { ensureAllIndexes, Match } from './models/index.js';
import { closeRedis, getRedisCommandClient, initRedis } from './redis/client.js';
import { seedAdminUser } from './services/auth.js';
import { startCommentaryWorker } from './services/commentary.js';
import {
  DEMO_MATCH_ID,
  DEMO_RETENTION_CYCLES,
  pruneOldCycles,
  reconcileLastSeq,
  seedMatches
} from './services/matches.js';
import { startPredictionScorer } from './services/predictions.js';
import { startWicketPushWorker } from './services/push.js';
import { startSummaryWorker } from './services/summaries.js';
import { getDemoSimulator } from './simulator/index.js';
import { SimulatorLeaderElector } from './simulator/leader.js';
import { attachWebSocketHub } from './ws/hub.js';

async function main() {
  const config = getConfig();
  await connectDb(config.MONGODB_URI);
  await ensureAllIndexes();
  await seedAdminUser();
  await seedMatches();
  await reconcileLastSeq();
  const demoMatch = await Match.findById(DEMO_MATCH_ID).select('cycle cycleId').lean();
  if (demoMatch && config.DEMO_PRUNE_OLD_CYCLES) {
    await pruneOldCycles(DEMO_MATCH_ID, demoMatch.cycle || 1, DEMO_RETENTION_CYCLES, {
      activeCycleId: demoMatch.cycleId || null
    });
  }

  await initRedis({
    redisUrl: config.REDIS_URL,
    multiInstance: config.MULTI_INSTANCE
  });

  let wsHub = null;
  const stopPredictionScorer = startPredictionScorer();
  const commentaryWorker = startCommentaryWorker({
    timeoutMs: config.LLM_TIMEOUT_COMMENTARY_MS,
    getViewerCount: (matchId) => wsHub?.getClientCount(matchId) ?? 0
  });
  const stopSummaryWorker = startSummaryWorker({
    timeoutMs: config.LLM_TIMEOUT_ASK_MS
  });
  const stopPushWorker = startWicketPushWorker();
  const simulator = getDemoSimulator(config.SIMULATOR_INTERVAL_MS);
  const leaderElector = new SimulatorLeaderElector({
    mode: config.SIMULATOR_LEADER,
    redisClient: getRedisCommandClient(),
    onAcquire: () => {
      simulator.setLeader(true);
      if (config.SIMULATOR_AUTOSTART) simulator.start();
    },
    onRelease: () => {
      simulator.setLeader(false);
      simulator.stop();
    }
  });
  if (config.SIMULATOR_AUTOSTART) {
    await leaderElector.start();
  }

  const app = createApp();
  const server = http.createServer(app);
  wsHub = attachWebSocketHub(server);

  // Event-loop lag monitor (built-in node:perf_hooks, zero deps) to diagnose WAN tail spikes.
  const elHistogram = monitorEventLoopDelay({ resolution: 20 });
  elHistogram.enable();
  const elTimer = setInterval(() => {
    const maxLagMs = Number((elHistogram.max / 1e6).toFixed(1));
    const p95LagMs = Number((elHistogram.percentile(95) / 1e6).toFixed(1));
    const meanLagMs = Number((elHistogram.mean / 1e6).toFixed(1));
    elHistogram.reset();
    if (maxLagMs >= 250) {
      logger.warn('event_loop_lag', {
        maxLagMs,
        p95LagMs,
        meanLagMs,
        wsClients: wsHub?.getClientCount() ?? 0
      });
    }
  }, 10_000);
  elTimer.unref();

  server.listen(config.PORT, '0.0.0.0', () => {
    logger.info('Krikbuzz Live server started', {
      port: config.PORT,
      env: config.NODE_ENV
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down gracefully', { signal });
    clearInterval(elTimer);
    elHistogram.disable();
    await leaderElector.stop().catch(() => {});
    simulator.stop();
    stopPredictionScorer();
    commentaryWorker.stop();
    stopSummaryWorker();
    stopPushWorker();
    await closeRedis().catch(() => {});
    await wsHub.close().catch((wsErr) => {
      logger.error('Error closing WebSocket hub', {
        error: wsErr instanceof Error ? wsErr.message : String(wsErr)
      });
    });

    server.close(async (err) => {
      if (err) {
        logger.error('Error closing HTTP server', { error: err.message });
      }
      await disconnectDb().catch((dbErr) => {
        logger.error('Error disconnecting MongoDB', {
          error: dbErr instanceof Error ? dbErr.message : String(dbErr)
        });
      });
      process.exit(err ? 1 : 0);
    });

    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('Fatal startup error', {
    error: err instanceof Error ? err.message : String(err)
  });
  process.exit(1);
});
