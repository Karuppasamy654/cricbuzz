import { Router } from 'express';
import { checkDbHealth } from '../db/connect.js';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  try {
    const ok = await checkDbHealth();
    if (!ok) {
      res.status(503).json({ status: 'error' });
      return;
    }
    res.status(200).json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'error' });
  }
});
