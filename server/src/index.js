import http from 'node:http';
import { createApp } from './app.js';
import { getConfig } from './config.js';
import { connectDb, disconnectDb } from './db/connect.js';
import { logger } from './logger.js';
import { ensureAllIndexes, Match } from './models/index.js';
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
import { startSummaryWorker } from './services/summaries.js';
import { getDemoSimulator } from './simulator/index.js';
import { attachWebSocketHub } from './ws/hub.js';

async function main() {
  const config = getConfig();
  await connectDb(config.MONGODB_URI);
  await ensureAllIndexes();
  await seedAdminUser();
  await seedMatches();
  await reconcileLastSeq();
  const demoMatch = await Match.findById(DEMO_MATCH_ID).select('cycle cycleId').lean();
  if (demoMatch) {
    await pruneOldCycles(DEMO_MATCH_ID, demoMatch.cycle || 1, DEMO_RETENTION_CYCLES, {
      activeCycleId: demoMatch.cycleId || null
    });
  }

  const stopPredictionScorer = startPredictionScorer();
  const commentaryWorker = startCommentaryWorker({
    timeoutMs: config.LLM_TIMEOUT_COMMENTARY_MS
  });
  const stopSummaryWorker = startSummaryWorker({
    timeoutMs: config.LLM_TIMEOUT_ASK_MS
  });
  const simulator = getDemoSimulator(config.SIMULATOR_INTERVAL_MS);
  if (config.SIMULATOR_AUTOSTART) {
    simulator.start();
  }

  const app = createApp();
  const server = http.createServer(app);
  const wsHub = attachWebSocketHub(server);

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
    simulator.stop();
    stopPredictionScorer();
    commentaryWorker.stop();
    stopSummaryWorker();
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
