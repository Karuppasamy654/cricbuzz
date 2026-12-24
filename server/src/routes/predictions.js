import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  getLeaderboard,
  getUserPredictions,
  placePrediction,
  VALID_BUCKETS
} from '../services/predictions.js';

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0),
  bucket: z.enum(VALID_BUCKETS)
});

export const predictionsRouter = Router({ mergeParams: true });

predictionsRouter.post('/predictions', requireAuth, validateBody(predictionSchema), async (req, res, next) => {
  try {
    const prediction = await placePrediction({
      userId: req.user.id,
      matchId: req.params.id,
      innings: req.body.innings,
      over: req.body.over,
      bucket: req.body.bucket
    });
    res.status(201).json({ prediction });
  } catch (err) {
    next(err);
  }
});

predictionsRouter.get('/predictions/me', requireAuth, async (req, res, next) => {
  try {
    const predictions = await getUserPredictions(req.params.id, req.user.id);
    res.status(200).json({ predictions });
  } catch (err) {
    next(err);
  }
});

predictionsRouter.get('/leaderboard', async (req, res, next) => {
  try {
    const leaderboard = await getLeaderboard(req.params.id);
    res.status(200).json({ leaderboard });
  } catch (err) {
    next(err);
  }
});
