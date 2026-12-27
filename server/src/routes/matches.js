import zlib from 'node:zlib';
import { Router } from 'express';
import { z } from 'zod';
import { getConfig } from '../config.js';
import { AppError } from '../errors.js';
import { matchEvents } from '../events.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  DEMO_MATCH_ID,
  getBallsReplayInfo,
  getMatchDetails,
  getMatchList,
  getMatchOrThrow,
  invalidateBallsCache,
  MAX_BALLS_LIMIT
} from '../services/matches.js';
import { getDemoSimulator } from '../simulator/index.js';

// Keep cached /balls payloads fresh whenever commentary updates on an existing ball.
matchEvents.on('commentary', ({ matchId }) => {
  invalidateBallsCache(matchId);
});

function gzipAsync(buf) {
  return new Promise((resolve, reject) => {
    zlib.gzip(buf, { level: 4 }, (err, compressed) => {
      if (err) reject(err);
      else resolve(compressed);
    });
  });
}

const ballsQuerySchema = z.object({
  since: z
    .string()
    .optional()
    .transform((v) => {
      if (typeof v !== 'string') return 0;
      const trimmed = v.trim();
      if (!/^\d+$/.test(trimmed)) return 0;
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
    }),
  limit: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? String(MAX_BALLS_LIMIT) : v))
    .refine((v) => /^\d+$/.test(v) && Number.parseInt(v, 10) >= 1, {
      message: 'limit must be a positive integer'
    })
    .transform((v) => Math.min(MAX_BALLS_LIMIT, Number.parseInt(v, 10)))
});

const simulateBodySchema = z
  .object({
    action: z.enum(['step', 'fast_forward', 'restart']).default('step'),
    count: z.number().int().min(1).max(60).optional()
  })
  .default({ action: 'step' });

export const matchesRouter = Router();

matchesRouter.get('/', async (_req, res, next) => {
  try {
    const matches = await getMatchList();
    res.status(200).json({ matches });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id', async (req, res, next) => {
  try {
    const match = await getMatchDetails(req.params.id);
    res.status(200).json({ match });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id/balls', validateQuery(ballsQuerySchema), async (req, res, next) => {
  try {
    const info = await getBallsReplayInfo(req.params.id, req.query.since, req.query.limit);
    const cacheEntry = info.cacheEntry;
    let jsonStr;

    if (cacheEntry?.jsonStr) {
      jsonStr = cacheEntry.jsonStr;
    } else {
      const body = { balls: info.balls };
      if (info.staleCursor) {
        body.staleCursor = true;
        body.replayComplete = false;
        body.earliestAvailableSeq = info.earliestAvailableSeq;
      }
      jsonStr = JSON.stringify(body);
      if (cacheEntry) cacheEntry.jsonStr = jsonStr;
    }

    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Vary', 'Accept-Encoding');

    // Gzip large ball payloads using built-in node:zlib (~15-18x smaller over WAN).
    const acceptsGzip = /\bgzip\b/i.test(req.get('Accept-Encoding') || '');
    if (acceptsGzip && jsonStr.length >= 1024) {
      let gzBuf = cacheEntry?.gzipBuf || null;
      if (!gzBuf) {
        gzBuf = await gzipAsync(Buffer.from(jsonStr, 'utf8'));
        if (cacheEntry) cacheEntry.gzipBuf = gzBuf;
      }
      res.set('Content-Encoding', 'gzip');
      res.status(200).send(gzBuf);
      return;
    }

    res.status(200).send(jsonStr);
  } catch (err) {
    next(err);
  }
});

matchesRouter.post(
  '/:id/simulate',
  requireAuth,
  requireRole('admin'),
  validateBody(simulateBodySchema),
  async (req, res, next) => {
    try {
      const matchId = req.params.id;
      await getMatchOrThrow(matchId);

      if (matchId !== DEMO_MATCH_ID) {
        throw new AppError(400, `Simulation is only enabled for match "${DEMO_MATCH_ID}"`, {
          code: 'SIMULATE_NOT_SUPPORTED'
        });
      }

      const sim = getDemoSimulator(getConfig().SIMULATOR_INTERVAL_MS);
      const { action, count } = req.body;

      if (action === 'restart') {
        const restarted = await sim.restartCycle();
        const details = await getMatchDetails(matchId);
        res.status(200).json({
          matchId,
          action,
          cycle: restarted.cycle,
          lastSeq: restarted.lastSeq,
          emittedCount: 0,
          balls: [],
          match: details
        });
        return;
      }

      const targetCount = action === 'fast_forward' ? (count ?? 6) : (count ?? 1);
      const balls =
        targetCount === 1 ? [await sim.step()] : await sim.fastForward(targetCount);
      const details = await getMatchDetails(matchId);

      res.status(200).json({
        matchId,
        action,
        emittedCount: balls.length,
        lastSeq: details.lastSeq,
        balls,
        match: details
      });
    } catch (err) {
      next(err);
    }
  }
);
