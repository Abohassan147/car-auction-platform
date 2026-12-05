import crypto from 'crypto';

/**
 * Converts an elapsed high-resolution interval to milliseconds.
 * @param {bigint} start - A process.hrtime.bigint() timestamp marking the start.
 * @returns {number} Elapsed time in milliseconds.
 */
const toMs = (start) => Number(process.hrtime.bigint() - start) / 1e6;

/**
 * Serializes a query object into a stable, sorted querystring (ignoring undefined
 * values) so the same parameters always produce the same dedupe key.
 * @param {Record<string, any>} query - The request query object.
 * @returns {string} The canonical querystring (without leading "?").
 */
export const stableQuery = (query) => {
  if (!query) return '';
  const keys = Object.keys(query).filter((key) => query[key] !== undefined);
  if (!keys.length) return '';
  keys.sort();
  return keys.map((key) => `${key}=${encodeURIComponent(String(query[key]))}`).join('&');
};

/**
 * Builds a request de-duplication key from the method, path, and stable querystring.
 * @param {import('express').Request} req
 * @returns {string} A key uniquely identifying the request shape.
 */
export function buildDedupeKey(req) {
  const qs = stableQuery(req.query);
  return `${req.method}:${req.path}${qs ? `?${qs}` : ''}`;
}

/**
 * Express middleware that assigns a request id, start timestamp, performance
 * accumulators, and dedupe key to the request, exposes the id/dedupe key as response
 * headers, and logs a timing summary for /api requests when the response finishes.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export function attachRequestContext(req, res, next) {
  const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  req.requestId = id;
  req.requestStart = process.hrtime.bigint();
  req.perf = { dbMs: 0, db: {} };
  req.dedupeKey = buildDedupeKey(req);

  res.set('X-Request-Id', id);
  res.set('X-Dedupe-Key', req.dedupeKey);

  res.on('finish', () => {
    if (!req.path.startsWith('/api')) return;
    const totalMs = toMs(req.requestStart);
    const dbMs = req.perf?.dbMs || 0;
    const dbBreakdown = req.perf?.db || {};
    const dbSummary = Object.keys(dbBreakdown).length
      ? ` db=${Object.entries(dbBreakdown).map(([label, ms]) => `${label}:${ms.toFixed(1)}ms`).join(',')}`
      : '';
    console.log(
      `[req] id=${id} ${req.method} ${req.originalUrl} status=${res.statusCode} total=${totalMs.toFixed(1)}ms db=${dbMs.toFixed(1)}ms dedupe=${req.dedupeKey}${dbSummary}`
    );
  });
  next();
}

/**
 * Runs an async DB operation while recording its duration into req.perf, both as a
 * running total and per-label breakdown for the request timing log.
 * @param {import('express').Request} req - The current request (may be null/undefined).
 * @param {string} label - A label identifying the operation in the breakdown.
 * @param {() => Promise<any>} fn - The async operation to time and execute.
 * @returns {Promise<any>} The result of fn.
 */
export async function withDbTiming(req, label, fn) {
  if (!req) return fn();
  const start = process.hrtime.bigint();
  try {
    return await fn();
  } finally {
    const ms = toMs(start);
    if (!req.perf) req.perf = { dbMs: 0, db: {} };
    req.perf.dbMs += ms;
    req.perf.db[label] = (req.perf.db[label] || 0) + ms;
  }
}
