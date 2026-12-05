import { getErrorCode, getErrorMessage } from '../utils/errorHandler';

/** The refusals of the sign-in hardening that have their own wording, by server code. */
const ERROR_KEYS = {
  INVALID_CODE: 'security.twoFactor.errors.invalidCode',
  CHALLENGE_EXPIRED: 'security.twoFactor.errors.challengeExpired',
  INVALID_CREDENTIALS: 'security.twoFactor.errors.wrongPassword',
  TWO_FACTOR_ALREADY_ON: 'security.twoFactor.errors.alreadyOn',
  TWO_FACTOR_NOT_STARTED: 'security.twoFactor.errors.notStarted',
  TWO_FACTOR_OFF: 'security.twoFactor.errors.alreadyOff',
  CAPTCHA_FAILED: 'security.captcha.failed',
};

/**
 * True when the server refused the request because the bot check did not pass (no
 * token, or a token that was already used or has expired).
 * @param {*} err
 * @returns {boolean}
 */
export function isCaptchaFailure(err) {
  return getErrorCode(err) === 'CAPTCHA_FAILED';
}

/**
 * The text to show for a failed two-step sign-in call. The refusals listed above are
 * worded in the user's language; a lock (too many wrong codes) keeps the server's
 * message, which says how long it lasts; anything else falls back like every other page.
 * @param {*} err - The error (axios or plain).
 * @param {(key: string) => string} t
 * @param {string} [fallback]
 * @returns {string}
 */
export function securityErrorMessage(err, t, fallback) {
  const code = getErrorCode(err);
  if (code && ERROR_KEYS[code]) return t(ERROR_KEYS[code]);
  if (code === 'LOGIN_LOCKED') return err?.response?.data?.message || t('security.twoFactor.errors.locked');
  return getErrorMessage(err, fallback);
}

/**
 * The setup key as people type it into an authenticator app: in groups of four.
 * @param {string} secret - Base32 text.
 * @returns {string}
 */
export function groupSecret(secret) {
  const plain = String(secret || '').replace(/\s+/g, '');
  return plain.match(/.{1,4}/g)?.join(' ') || '';
}

/**
 * The recovery codes as one text for the clipboard, one code per line.
 * @param {string[]} codes
 * @returns {string}
 */
export function recoveryCodesText(codes) {
  return (Array.isArray(codes) ? codes : []).join('\n');
}

/**
 * Whether the recovery codes are about to run out and the user should be told.
 * @param {number} left
 * @returns {boolean}
 */
export function recoveryCodesLow(left) {
  return Number(left) <= 2;
}
