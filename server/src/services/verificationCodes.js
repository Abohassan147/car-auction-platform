import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../constants/security.js';
import createError from 'http-errors';
import { generateVerificationCode } from '../utils/codeGenerator.js';
import {
  CODE_EXPIRATION_MINUTES,
  MAX_CODE_ATTEMPTS,
  RESEND_COOLDOWN_SECONDS,
} from '../constants/verificationPolicy.js';

/**
 * Shared mechanics of every "send a 6-digit code, then check it" flow. The seven
 * copies of the check (expiry → attempts → bcrypt.compare → increment → "N attempts
 * remaining" → clear) had drifted apart in small ways; this is the single version.
 */

export const CODE_EXPIRED_MESSAGE = 'Verification code expired. Request a new code.';
export const MAX_ATTEMPTS_MESSAGE = 'Maximum verification attempts exceeded. Request a new code.';

/**
 * Generates a fresh code and the record to store next to it on the user document.
 * @param {{ expiresInMinutes?: number, extra?: object }} [options]
 *   `extra` is merged into the record (e.g. the phone number a verification is for).
 * @returns {Promise<{ code: string, record: { codeHash: string, expiresAt: Date, attempts: number, lastSentAt: Date } }>}
 */
export async function issueCode({ expiresInMinutes = CODE_EXPIRATION_MINUTES, extra = {} } = {}) {
  const code = generateVerificationCode();
  const codeHash = await bcrypt.hash(code, BCRYPT_ROUNDS);
  return {
    code,
    record: {
      ...extra,
      codeHash,
      expiresAt: new Date(Date.now() + expiresInMinutes * 60 * 1000),
      attempts: 0,
      lastSentAt: new Date(),
    },
  };
}

/**
 * Seconds left before another code may be requested; 0 when no wait applies.
 * @param {Date|undefined|null} lastSentAt - When the previous code went out.
 * @param {number} [cooldownSeconds]
 * @returns {number}
 */
export function remainingCooldownSeconds(lastSentAt, cooldownSeconds = RESEND_COOLDOWN_SECONDS) {
  if (!lastSentAt) return 0;
  const elapsedSeconds = Math.floor((Date.now() - new Date(lastSentAt).getTime()) / 1000);
  return elapsedSeconds < cooldownSeconds ? cooldownSeconds - elapsedSeconds : 0;
}

/**
 * Throws 429 while the resend cooldown is still running.
 * @param {Date|undefined|null} lastSentAt
 * @param {number} [cooldownSeconds]
 * @throws {HttpError} 429 with the remaining seconds.
 */
export function assertResendCooldown(lastSentAt, cooldownSeconds = RESEND_COOLDOWN_SECONDS) {
  const remaining = remainingCooldownSeconds(lastSentAt, cooldownSeconds);
  if (remaining) {
    throw createError(429, `Please wait ${remaining} seconds before requesting a new code.`);
  }
}

/**
 * Checks a submitted code against the pending record stored at `user[field]`.
 * Presence of a pending record is the caller's job (the "nothing pending" messages
 * differ per flow); this handles everything after that and persists the attempt
 * counter. On success the record is left in place for the caller to apply and clear.
 *
 * @param {object} user - Mongoose user document, loaded with the record's codeHash selected.
 * @param {string} field - Path of the pending record (e.g. 'emailVerification').
 * @param {string|number} code - The code the user typed.
 * @param {{ clearOnExpiry?: boolean, expiredMessage?: string }} [options]
 *   `clearOnExpiry` (default true) removes an expired record before answering 410.
 * @returns {Promise<object>} The pending record that matched.
 * @throws {HttpError} 410 expired, 429 too many attempts, 400 wrong code.
 */
export async function consumePendingCode(user, field, code, { clearOnExpiry = true, expiredMessage = CODE_EXPIRED_MESSAGE } = {}) {
  const pending = user.get(field) || {};

  if (!pending.expiresAt || new Date(pending.expiresAt) < new Date()) {
    if (clearOnExpiry) {
      user.set(field, undefined);
      await user.save();
    }
    throw createError(410, expiredMessage);
  }

  if ((pending.attempts || 0) >= MAX_CODE_ATTEMPTS) {
    throw createError(429, MAX_ATTEMPTS_MESSAGE);
  }

  const isValid = await bcrypt.compare(String(code), pending.codeHash);
  if (!isValid) {
    const attempts = (pending.attempts || 0) + 1;
    user.set(`${field}.attempts`, attempts);
    await user.save();
    if (attempts >= MAX_CODE_ATTEMPTS) {
      throw createError(429, MAX_ATTEMPTS_MESSAGE);
    }
    const remaining = MAX_CODE_ATTEMPTS - attempts;
    throw createError(400, `Invalid verification code. ${remaining} attempt(s) remaining.`);
  }

  return pending;
}

/**
 * Runs a send and, if it throws, restores `user[field]` to its previous value and
 * saves, so a failed email/SMS never leaves a code the user can never receive.
 * @param {object} user - Mongoose user document (already saved with the new record).
 * @param {string} field - Path of the record to roll back.
 * @param {*} previousValue - What to restore on failure.
 * @param {() => Promise<*>} send - The send to attempt.
 * @returns {Promise<*>} The send's result.
 */
export async function sendOrRollback(user, field, previousValue, send) {
  try {
    return await send();
  } catch (err) {
    user.set(field, previousValue);
    await user.save();
    throw err;
  }
}

/**
 * Subject/text/html for the plain "here is your code" email every flow sends.
 * @param {string} subject
 * @param {string} code
 * @param {number} [minutes]
 * @returns {{ subject: string, text: string, html: string }}
 */
export function buildCodeEmail(subject, code, minutes = CODE_EXPIRATION_MINUTES) {
  return {
    subject,
    text: `Your verification code is ${code}. It expires in ${minutes} minutes.`,
    html: `<p>Your verification code is <strong>${code}</strong>. It expires in ${minutes} minutes.</p>`,
  };
}
