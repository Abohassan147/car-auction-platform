import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';

export const SESSION_TOKEN_TTL = '7d';

/**
 * Current token version of a user document. Users created before the field existed
 * have no value, which counts as version 0 so their existing tokens stay valid.
 * @param {{ tokenVersion?: number }|null|undefined} user
 * @returns {number}
 */
export function currentTokenVersion(user) {
  const value = Number(user?.tokenVersion);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Signs the session JWT for a user. Besides the identity claims it carries `tv`, the
 * user's token version: bumping `tokenVersion` on the user (password reset, password or
 * email change) invalidates every token issued before the bump, so a stolen token does
 * not outlive the credential it was obtained with.
 * @param {object} user - The authenticated user document.
 * @returns {string} The signed JWT.
 * @throws {Error} If the JWT secret is not configured.
 */
export function signSessionToken(user) {
  if (!config.jwtSecret) throw new Error('JWT_SECRET is not configured');
  return jwt.sign(
    {
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
      name: user.name,
      tv: currentTokenVersion(user),
    },
    config.jwtSecret,
    { expiresIn: SESSION_TOKEN_TTL }
  );
}

/**
 * True when a verified JWT payload was issued for the user's current token version.
 * A payload without `tv` (issued before versions existed) matches version 0 only.
 * @param {{ tv?: number }} payload - Decoded JWT payload.
 * @param {{ tokenVersion?: number }} user - The user the token points at.
 * @returns {boolean}
 */
export function isTokenVersionCurrent(payload, user) {
  const claimed = Number(payload?.tv);
  const normalizedClaim = Number.isFinite(claimed) && claimed > 0 ? claimed : 0;
  return normalizedClaim === currentTokenVersion(user);
}

/**
 * Invalidates every session token issued so far for the user. Call before saving the
 * document that changes the credential; the caller usually answers with a fresh token
 * from signSessionToken so the requesting session itself stays signed in.
 * @param {object} user - Mongoose user document (mutated, not saved).
 * @returns {void}
 */
export function revokeAllSessions(user) {
  user.tokenVersion = currentTokenVersion(user) + 1;
}
