/**
 * Lightweight in-memory sliding-window rate limiter factory.
 * Cleans up expired buckets periodically so memory stays bounded.
 */
export function createRateLimiter({ windowMs, max, keyFn, message = 'Too many requests' }) {
  const hits = new Map();

  const cleanup = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, fresh);
      }
    }
  }, Math.max(windowMs, 10000));
  cleanup.unref();

  return function rateLimitMiddleware(req, res, next) {
    const key = keyFn(req);
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = hits.get(key) || [];
    const recent = prev.filter((ts) => ts > cutoff);

    if (recent.length >= max) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: message,
        code: 'RATE_LIMITED',
        retryAfter: retryAfterSec
      });
      return;
    }

    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

/**
 * Sliding-window limiter that ONLY counts explicitly recorded failures
 * (e.g. failed login attempts) so valid requests never consume the budget.
 */
export function createFailureLimiter({ windowMs, max, keyFn }) {
  const failures = new Map();

  const cleanup = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of failures.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        failures.delete(key);
      } else {
        failures.set(key, fresh);
      }
    }
  }, Math.max(windowMs, 10000));
  cleanup.unref();

  return {
    getRetryAfter(req) {
      const key = keyFn(req);
      const now = Date.now();
      const cutoff = now - windowMs;
      const recent = (failures.get(key) || []).filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        failures.delete(key);
        return 0;
      }
      failures.set(key, recent);
      if (recent.length >= max) {
        return Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      }
      return 0;
    },
    recordFailure(req) {
      const key = keyFn(req);
      const now = Date.now();
      const cutoff = now - windowMs;
      const recent = (failures.get(key) || []).filter((ts) => ts > cutoff);
      recent.push(now);
      failures.set(key, recent);
    }
  };
}
