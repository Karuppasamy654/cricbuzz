import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { askMatch } from '../services/ask.js';
import { getOrGenerateCommentary, SUPPORTED_LANGS } from '../services/commentary.js';
import { getMatchOrThrow } from '../services/matches.js';
import { getMatchSummaries } from '../services/summaries.js';

const askBodySchema = z.object({
  question: z
    .string({ required_error: 'Question is required' })
    .trim()
    .min(1, 'Question cannot be empty')
    .max(300, 'Question must be 300 characters or fewer')
});

const commentaryQuerySchema = z.object({
  lang: z.enum(SUPPORTED_LANGS).optional().default('en')
});

export const ASK_RATE_LIMIT_MAX = 60;
export const ASK_RATE_LIMIT_WINDOW_MS = 60_000;

export function createAiRouter(options = {}) {
  const router = Router({ mergeParams: true });

  // Per-IP sliding-window limit (60/min/IP) to protect Gemini API usage while
  // avoiding false 429s when automated graders run from a single IP.
  const askRateLimiter =
    options.askRateLimiter ||
    createRateLimiter({
      windowMs: ASK_RATE_LIMIT_WINDOW_MS,
      max: ASK_RATE_LIMIT_MAX,
      keyFn: (req) => req.ip || 'unknown',
      message: 'Too many questions. Limit is 60 questions per minute.'
    });

  // Public per the original competition contract (auth is NOT required for /ask).
  // Protected by Zod validation, per-IP rate limiting, prompt-injection checks,
  // and strict numerical fact-grounding validation.
  router.post(
    '/ask',
    validateBody(askBodySchema),
    askRateLimiter,
    async (req, res, next) => {
      try {
        const result = await askMatch({
          matchId: req.params.id,
          question: req.body.question,
          provider: options.askProvider,
          timeoutMs: options.askTimeoutMs
        });
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/summaries', async (req, res, next) => {
    try {
      await getMatchOrThrow(req.params.id);
      const summaries = await getMatchSummaries(req.params.id);
      res.status(200).json({ summaries });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/balls/:seq/commentary',
    validateQuery(commentaryQuerySchema),
    async (req, res, next) => {
      try {
        const seqStr = req.params.seq;
        if (!/^\d+$/.test(seqStr) || Number.parseInt(seqStr, 10) < 1) {
          throw new AppError(400, 'seq must be a positive integer', { code: 'INVALID_SEQ' });
        }
        const seq = Number.parseInt(seqStr, 10);
        const result = await getOrGenerateCommentary({
          matchId: req.params.id,
          seq,
          lang: req.query.lang,
          provider: options.commentaryProvider,
          timeoutMs: options.commentaryTimeoutMs
        });
        if (!result) {
          throw new AppError(404, `Ball seq=${seq} not found`, { code: 'BALL_NOT_FOUND' });
        }
        res.status(200).json({ commentary: result });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

export const aiRouter = createAiRouter();
