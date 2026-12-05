/**
 * The server's clock, as far as this browser can tell.
 *
 * An auction ends when the server says so. A visitor whose computer clock is a minute
 * off would otherwise watch a countdown that ends a minute early or late, so every
 * countdown and "is it live?" decision reads the time from here instead of Date.now().
 * The offset comes from the server's own timestamps (its greeting on the live
 * connection and the auction responses) and is zero until one has arrived.
 */

let offsetMs = 0;

/**
 * Records what the server's clock showed in a message that has just arrived.
 * @param {number} serverMs - The server's time in epoch milliseconds.
 * @param {number} [receivedAt] - When the message arrived, by this browser's clock.
 * @returns {void}
 */
export function setServerTime(serverMs, receivedAt = Date.now()) {
  if (!Number.isFinite(serverMs)) return;
  offsetMs = serverMs - receivedAt;
}

/**
 * The current time by the server's clock, in epoch milliseconds.
 * @returns {number}
 */
export function serverNow() {
  return Date.now() + offsetMs;
}

/** For tests. */
export function resetServerClock() {
  offsetMs = 0;
}
