import { Router } from 'express';
import { z } from 'zod';
import { getConfig } from '../config.js';
import { AppError } from '../errors.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  DEMO_MATCH_ID,
  getBallsSince,
  getMatchDetails,
  getMatchList,
  getMatchOrThrow,
  MAX_BALLS_LIMIT
} from '../services/matches.js';
import { getDemoSimulator } from '../simulator/index.js';

const ballsQuerySchema = z.object({
  since: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? '0' : v))
    .refine((v) => /^\d+$/.test(v), { message: 'since must be a non-negative integer' })
    .transform((v) => Number.parseInt(v, 10)),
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
    const balls = await getBallsSince(req.params.id, req.query.since, req.query.limit);
    res.status(200).json({ balls });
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
