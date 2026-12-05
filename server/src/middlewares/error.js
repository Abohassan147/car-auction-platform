import { config } from '../config/env.js';

/**
 * Express middleware for unmatched routes. Logs the 404 (ignoring common browser
 * asset requests) and responds with a JSON 404 payload including the request path.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 */
export function notFound(req, res, _next) {
  // Log 404 errors for debugging (but ignore favicon and common browser requests)
  const ignorePaths = ['/favicon.ico', '/robots.txt', '/apple-touch-icon.png'];
  if (!ignorePaths.some(path => req.path.includes(path))) {
    console.warn(`[404] Not found: ${req.method} ${req.path}`, {
      query: req.query,
      params: req.params,
      ip: req.headers['x-forwarded-for'] || req.ip,
    });
  }
  res.status(404).json({ message: 'Not found', path: req.path });
}

/**
 * Central Express error handler. Normalizes status/message, hides 500 details in
 * production (logging full details server-side), maps common Mongo/Mongoose errors
 * (duplicate key, validation, cast) to 400 responses, and returns a JSON error body.
 * @param {Error} err - The error passed via next(err).
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 */
export function errorHandler(err, req, res, _next) {
  let status = err.status || err.statusCode || 500;
  let message = err.message || 'Unexpected error';
  const errorCode = typeof err.code === 'string' ? err.code : null;

  if (status >= 500) {
    console.error('[Server Error]', err);
  }

  // Mongo duplicate key: a conflict with existing data, the same 409 the controllers
  // answer when they detect the duplicate themselves.
  if (err.code === 11000) {
    status = 409;
    const fields = Object.keys(err.keyValue || err.keyPattern || {});
    if (fields.includes('plateNumber')) {
      message = 'This plate number is already in use for another listing.';
    } else if (fields.some((f) => f === 'phone' || f === 'phoneVerification.phone')) {
      message = 'Phone number is already in use';
    } else if (fields.includes('email')) {
      message = 'Email is already in use';
    } else {
      message = 'Duplicate value. Please use a unique value.';
    }
  }

  // Mongoose validation
  if (err.name === 'ValidationError') {
    status = 400;
    message = Object.values(err.errors || {})
      .map((e) => e.message)
      .filter(Boolean)
      .join(', ') || 'Invalid data';
  }

  if (err.name === 'CastError') {
    status = 400;
    message = 'Invalid identifier provided.';
  }

  // A 5xx message is whatever the failing library threw (Mongo, SendGrid, Twilio,
  // the S3 SDK...). In production that text, and the stack, stay in the server log
  // only; the client gets a generic message plus the request id to quote to support.
  const exposeInternals = !config.isProduction;
  if (status >= 500 && !exposeInternals) {
    message = 'Internal server error';
  }

  const payload = { message };
  if (errorCode) payload.code = errorCode;
  if (req?.requestId) payload.requestId = req.requestId;
  if (status >= 500 && exposeInternals) payload.stack = err.stack;

  res.status(status).json(payload);
}
