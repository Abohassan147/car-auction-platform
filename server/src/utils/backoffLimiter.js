/**
 * In-memory send limiter shared by the email and SMS services (the two used to
 * carry byte-identical copies of this logic).
 *
 * Two layers:
 * - a per-(requester, recipient) backoff: the first `schedule.length` sends in a
 *   rolling window are spaced by the schedule, later ones by `fallbackMs`;
 * - a global cap of `globalMax` sends per `globalWindowMs` across all recipients.
 *
 * State resets on process restart and is per instance.
 */

/**
 * @param {object} options
 * @param {number[]} options.schedule - Delay (ms) required before attempt n+1, for n < schedule.length.
 * @param {number} options.fallbackMs - Delay between attempts once the schedule is exhausted.
 * @param {number} options.windowMs - Rolling window after which a recipient's attempt count resets.
 * @param {number} options.globalMax - Max sends per global window.
 * @param {number} options.globalWindowMs - Length of the global window.
 * @param {(recipient: string) => string} [options.normalize] - Canonical recipient form.
 * @param {(retryAfter: number) => string} options.recipientMessage - 429 text for the per-recipient backoff.
 * @param {(retryAfter: number) => string} options.globalMessage - 429 text for the global cap.
 * @returns {{ check: (recipient: string, scope?: string) => object, reset: (key: string) => void }}
 */
export function createBackoffLimiter({
  schedule,
  fallbackMs,
  windowMs,
  globalMax,
  globalWindowMs,
  normalize = (value) => String(value).trim(),
  recipientMessage,
  globalMessage,
}) {
  const buckets = new Map();
  let global = null;

  const delayForAttempt = (attempt) => {
    if (attempt <= 0) return 0;
    if (attempt <= schedule.length) return schedule[attempt - 1];
    return fallbackMs;
  };

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets) {
      if (!entry.firstAttemptAt || now - entry.firstAttemptAt > windowMs) buckets.delete(key);
    }
    if (global && now > global.resetAt) global = null;
  }, 5 * 60 * 1000);
  cleanup.unref?.();

  /**
   * Records an attempt for the (scope, recipient) pair when it is allowed.
   * The bucket key is scoped by the requester so one caller cannot exhaust another
   * person's allowance for the same recipient.
   * @param {string} recipient
   * @param {string} [scope] - Requester scope (e.g. `ip:…` or `user:…`); omitted = recipient-only.
   * @returns {{ allowed: true, recipient: string, key: string } | { allowed: false, retryAfter: number, message: string }}
   */
  function check(recipient, scope) {
    const normalized = normalize(recipient);
    const key = scope ? `${scope}|${normalized}` : normalized;
    const now = Date.now();

    let entry = buckets.get(key);
    if (!entry || !entry.firstAttemptAt || now - entry.firstAttemptAt >= windowMs) {
      entry = { attempts: 0, firstAttemptAt: now, nextAllowedAt: now };
    }

    if (now < entry.nextAllowedAt) {
      const retryAfter = Math.ceil((entry.nextAllowedAt - now) / 1000);
      return { allowed: false, retryAfter, message: recipientMessage(retryAfter) };
    }

    // The global cap is checked before the recipient's streak is advanced: a refusal
    // here sends nothing, so it must not cost the recipient their next slot.
    if (global && now <= global.resetAt && global.count >= globalMax) {
      const retryAfter = Math.ceil((global.resetAt - now) / 1000);
      return { allowed: false, retryAfter, message: globalMessage(retryAfter) };
    }

    entry.attempts += 1;
    entry.nextAllowedAt = now + delayForAttempt(entry.attempts);
    buckets.set(key, entry);

    if (!global || now > global.resetAt) {
      global = { count: 1, resetAt: now + globalWindowMs };
    } else {
      global.count += 1;
    }

    return { allowed: true, recipient: normalized, key };
  }

  /**
   * Forgets a bucket (and gives back one global slot) so a failed send can be retried at once.
   * @param {string} key - The `key` returned by check().
   */
  function reset(key) {
    buckets.delete(key);
    if (global && global.count > 0) {
      global.count -= 1;
      if (global.count === 0) global = null;
    }
  }

  return { check, reset };
}

/** Formats a retry delay as "Xm Ys" for the per-recipient messages. */
export function formatRetryDelay(retryAfterSeconds) {
  const minutes = Math.floor(retryAfterSeconds / 60);
  const seconds = retryAfterSeconds % 60;
  return `${minutes}m ${seconds}s`;
}
