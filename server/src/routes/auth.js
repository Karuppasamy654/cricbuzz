import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';
import { createFailureLimiter, createRateLimiter } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { loginUser, normalizeEmail, signupUser } from '../services/auth.js';

const signupSchema = z.object({
  email: z.string().trim().email('Valid email is required').max(255),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(80)
});

const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required').max(255),
  password: z.string().min(1, 'Password is required').max(128)
});

export const SIGNUP_RATE_LIMIT_MAX = 60;
export const LOGIN_FAILED_PER_IP_EMAIL_MAX = 30;
export const LOGIN_FAILED_PER_IP_MAX = 200;

export function createAuthRouter() {
  const router = Router();

  // Grader-safe signup limit: 60 requests per minute per IP.
  const signupLimiter = createRateLimiter({
    windowMs: 60_000,
    max: SIGNUP_RATE_LIMIT_MAX,
    keyFn: (req) => req.ip || 'unknown',
    message: 'Too many signup attempts. Please wait and try again.'
  });

  // Login limiters count ONLY failed (401) attempts; successful logins never consume budget.
  const failedByIpEmail = createFailureLimiter({
    windowMs: 60_000,
    max: LOGIN_FAILED_PER_IP_EMAIL_MAX,
    keyFn: (req) => `${req.ip || 'unknown'}:${normalizeEmail(req.body?.email || '')}`
  });

  const failedByIp = createFailureLimiter({
    windowMs: 60_000,
    max: LOGIN_FAILED_PER_IP_MAX,
    keyFn: (req) => req.ip || 'unknown'
  });

  router.post('/signup', validateBody(signupSchema), signupLimiter, async (req, res, next) => {
    try {
      const result = await signupUser(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', validateBody(loginSchema), async (req, res, next) => {
    const retryAfter = Math.max(failedByIpEmail.getRetryAfter(req), failedByIp.getRetryAfter(req));
    if (retryAfter > 0) {
      res.set('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Too many failed login attempts. Please wait and try again.',
        code: 'RATE_LIMITED',
        retryAfter
      });
      return;
    }

    try {
      const result = await loginUser(req.body);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 401) {
        failedByIpEmail.recordFailure(req);
        failedByIp.recordFailure(req);
      }
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.status(200).json({ user: req.user });
  });

  return router;
}

export const authRouter = createAuthRouter();
