const buckets = new Map();

// Each rateLimit() instance gets its own key namespace so endpoints don't
// share counters (otherwise all limited endpoints would drain one per-IP budget).
let nextLimiterId = 0;

/**
 * Derives the rate-limit bucket key for a request from req.ip only.
 * X-Forwarded-For is deliberately NOT read here: the header is client-controlled, so
 * keying on it let any caller pick a fresh bucket per request and bypass every limiter.
 * Behind a reverse proxy, set TRUST_PROXY (see config/env.js) so Express resolves
 * req.ip from the proxy's trusted hop instead of the proxy's own address.
 * @param {import('express').Request} req
 * @returns {string} The client identifier used as the limiter key.
 */
const getKey = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

// Cleanup expired entries every 5 minutes. unref() so the timer never keeps a
// process alive on its own (test runners and one-off scripts that import this).
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets.entries()) {
    if (now > entry.resetAt) {
      buckets.delete(key);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Builds an in-memory fixed-window rate-limiting middleware. Each client key is
 * allowed up to `max` requests per `windowMs`; exceeding it returns 429 with a
 * Retry-After header.
 * @param {{ windowMs?: number, max?: number, keyGenerator?: (req: import('express').Request) => string }} [options]
 * @returns {import('express').RequestHandler} The rate-limiting middleware.
 */
export function rateLimit({ windowMs = 60000, max = 10, keyGenerator = getKey } = {}) {
  const limiterId = nextLimiterId++;
  return (req, res, next) => {
    const key = `${limiterId}:${keyGenerator(req)}`;
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || now > entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (entry.count >= max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ message: 'Too many requests. Please try again later.' });
    }
    entry.count += 1;
    return next();
  };
}
