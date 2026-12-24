import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  DEFAULT_CHAT_LIMIT,
  getChatHistory,
  MAX_CHAT_LIMIT,
  postChatMessage
} from '../services/chat.js';

const chatBodySchema = z.object({
  text: z
    .string({ required_error: 'Message text is required' })
    .trim()
    .min(1, 'Message cannot be empty')
    .max(500, 'Message must be 500 characters or fewer')
});

const chatQuerySchema = z.object({
  limit: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? String(DEFAULT_CHAT_LIMIT) : v))
    .refine((v) => /^\d+$/.test(v) && Number.parseInt(v, 10) >= 1, {
      message: 'limit must be a positive integer'
    })
    .transform((v) => Math.min(MAX_CHAT_LIMIT, Number.parseInt(v, 10)))
});

export function createChatRouter(options = {}) {
  const router = Router({ mergeParams: true });

  // Sliding-window limit: 5 messages per 10 seconds per authenticated user.
  const chatRateLimiter =
    options.rateLimiter ||
    createRateLimiter({
      windowMs: 10_000,
      max: 5,
      keyFn: (req) => req.user?.id || req.ip || 'anonymous',
      message: 'Slow down! Limit is 5 messages per 10 seconds.'
    });

  router.get('/chat', validateQuery(chatQuerySchema), async (req, res, next) => {
    try {
      const messages = await getChatHistory(req.params.id, req.query.limit);
      res.status(200).json({ messages });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/chat',
    requireAuth,
    validateBody(chatBodySchema),
    chatRateLimiter,
    async (req, res, next) => {
      try {
        const message = await postChatMessage({
          matchId: req.params.id,
          user: req.user,
          text: req.body.text,
          moderationOptions: options.moderationOptions
        });
        res.status(201).json({ message });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

export const chatRouter = createChatRouter();
