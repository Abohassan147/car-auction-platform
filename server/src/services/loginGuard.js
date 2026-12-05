import createError from 'http-errors';

/**
 * Failed-password-login throttling, keyed by (account, client IP).
 *
 * The previous scheme counted failures on the user document and locked the whole
 * account after five of them, before the password was even checked. Anyone who knew
 * a victim's email could keep their account locked forever from anywhere. Scoping the
 * lock to the attacker's IP keeps the brute-force protection for that source while the
 * legitimate owner, on another network, can still sign in. The route-level limiter
 * (30 attempts per IP per minute) and bcrypt's cost bound distributed guessing.
 *
 * State is in-memory, like the rate limiter: it resets on restart and is per
 * instance, which is acceptable for this deployment.
 */

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCK_MINUTES = 15;
const LOCK_MS = LOGIN_LOCK_MINUTES * 60 * 1000;
// A failure streak that goes quiet for this long is forgotten.
const STREAK_TTL_MS = 60 * 60 * 1000;

const buckets = new Map();

function keyFor(accountId, ip) {
  return `${String(accountId)}|${ip || 'unknown'}`;
}

/**
 * Throws 429 when this (account, ip) pair is currently locked out.
 * @param {string|object} accountId - The user's id.
 * @param {string} ip - The requesting client's address (req.ip).
 * @throws {HttpError} 429 with the remaining lock time.
 */
export function assertLoginAllowed(accountId, ip) {
  const entry = buckets.get(keyFor(accountId, ip));
  if (!entry?.lockUntil) return;
  const now = Date.now();
  if (entry.lockUntil > now) {
    const remainingMinutes = Math.max(1, Math.ceil((entry.lockUntil - now) / 60000));
    throw createError(429, `Too many failed login attempts. Please try again in ${remainingMinutes} minute(s).`);
  }
  // Lock expired: start a fresh streak.
  buckets.delete(keyFor(accountId, ip));
}

/**
 * Records a failed password attempt for the (account, ip) pair, locking it for
 * LOGIN_LOCK_MINUTES once LOGIN_MAX_FAILED_ATTEMPTS consecutive failures are reached.
 * @param {string|object} accountId
 * @param {string} ip
 * @returns {{ failedAttempts: number, lockUntil: Date|null }} The updated state.
 */
export function recordLoginFailure(accountId, ip) {
  const key = keyFor(accountId, ip);
  const now = Date.now();
  const previous = buckets.get(key);
  const failedAttempts = (previous && now - previous.updatedAt < STREAK_TTL_MS ? previous.failedAttempts : 0) + 1;
  const lockUntil = failedAttempts >= LOGIN_MAX_FAILED_ATTEMPTS ? now + LOCK_MS : null;
  buckets.set(key, { failedAttempts, lockUntil, updatedAt: now });
  return { failedAttempts, lockUntil: lockUntil ? new Date(lockUntil) : null };
}

/**
 * Clears the failure streak for the pair after a successful login.
 * @param {string|object} accountId
 * @param {string} ip
 */
export function clearLoginFailures(accountId, ip) {
  buckets.delete(keyFor(accountId, ip));
}

/** Test hook: forgets every recorded streak. */
export function resetLoginGuard() {
  buckets.clear();
}

const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets) {
    const lockOver = !entry.lockUntil || entry.lockUntil <= now;
    if (lockOver && now - entry.updatedAt > STREAK_TTL_MS) buckets.delete(key);
  }
}, 5 * 60 * 1000);
cleanup.unref?.();
