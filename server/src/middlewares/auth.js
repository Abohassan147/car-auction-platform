import createError from 'http-errors';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';
import { config } from '../config/env.js';
import { isTokenVersionCurrent } from '../utils/sessionToken.js';

/**
 * Reads the Bearer token from the Authorization header, if any.
 * @param {import('express').Request} req
 * @returns {string|null}
 */
function bearerToken(req) {
  const authHeader = req.headers.authorization || '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
}

/**
 * Resolves the account a verified JWT payload belongs to, or null when the token
 * does not bind to a current account.
 * The token binds to exactly the account it was issued for. The old fallback that
 * looked the user up by the email claim when `sub` did not resolve let a token for
 * a deleted account attach to whoever registered that email afterwards. Tokens
 * issued before the last password/email change carry an older `tv` and are
 * rejected too.
 * @param {object} payload - Verified JWT payload.
 * @returns {Promise<object|null>}
 */
async function userForPayload(payload) {
  const user = mongoose.isValidObjectId(payload?.sub)
    ? await User.findById(payload.sub).catch(() => null)
    : null;
  if (!user || !isTokenVersionCurrent(payload, user)) return null;
  return user;
}

/**
 * Best-effort identification for middleware that only needs to know who is asking
 * (the maintenance gate): a missing, invalid or stale token yields null instead of
 * an error, and nothing is attached to the request.
 * @param {import('express').Request} req
 * @returns {Promise<object|null>} The account, or null.
 */
export async function resolveRequestUser(req) {
  const token = bearerToken(req);
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    return await userForPayload(payload);
  } catch (_err) {
    return null;
  }
}

/**
 * Express middleware that parses a Bearer JWT from the Authorization header and, if
 * present and valid, stores the decoded payload on req.auth. A missing token is
 * allowed through (auth is enforced later); an invalid token yields a 401.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function verifyToken(req, res, next) {
  const token = bearerToken(req);
  if (!token) return next();
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    req.auth = { payload };
    return next();
  } catch (_err) {
    return next(createError(401, 'Invalid token'));
  }
}

/**
 * Loads the user referenced by the verified JWT payload and attaches it to req.user,
 * rejecting banned accounts entirely. Suspended accounts are attached normally so
 * they can log in and browse; feature routes block them via requireActiveStatus.
 * When required is false, requests without a valid user simply continue
 * unauthenticated.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 * @param {{ required: boolean }} options - Whether authentication is mandatory.
 * @returns {Promise<void>}
 */
async function loadRequestUser(req, _res, next, { required }) {
  const payload = req.auth?.payload;
  const user = payload ? await userForPayload(payload) : null;
  if (!user) {
    if (required) return next(createError(401, 'Unauthorized'));
    return next();
  }

  if (user.status === 'BANNED') {
    return next(createError(403, 'Your account is banned and cannot access the system.'));
  }

  req.user = user;
  return next();
}

/**
 * Middleware chain that verifies the JWT and requires an authenticated, non-banned
 * user; otherwise responds 401/403.
 */
export const requireAuth = [
  verifyToken,
  (req, res, next) => loadRequestUser(req, res, next, { required: true }),
];

/**
 * Middleware chain that verifies the JWT and attaches the user when present, but
 * allows anonymous requests to proceed.
 */
export const optionalAuth = [
  verifyToken,
  (req, res, next) => loadRequestUser(req, res, next, { required: false }),
];

/**
 * Builds a middleware that authorizes the request only if the user's role is in the
 * allowed list.
 * @param {...string} allowedRoles - Roles permitted to access the route.
 * @returns {import('express').RequestHandler} The role-checking middleware.
 */
export function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) return next(createError(401, 'Unauthorized'));
    if (allowedRoles.includes(req.user.role)) return next();
    return next(createError(403, 'Insufficient role'));
  };
}

/** Authorization middleware allowing only the admin role. */
export const adminOnly = requireRole('admin');

/**
 * Blocks suspended accounts from main features (bidding, listing cars/auctions).
 * Banned accounts never reach this point (rejected in loadRequestUser), but the check
 * is kept for defense in depth.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function requireActiveStatus(req, _res, next) {
  if (!req.user) return next(createError(401, 'Unauthorized'));
  if (req.user.status === 'BANNED') {
    return next(createError(403, 'Your account is banned and cannot access the system.'));
  }
  if (req.user.status === 'SUSPENDED') {
    return next(createError(403, 'Your account is suspended. You cannot use this feature until an administrator reactivates your account.'));
  }
  return next();
}
