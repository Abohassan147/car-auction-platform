/**
 * Identity helpers for API records, which arrive either populated (an object with
 * `_id`) or as a bare id string, and for the session user (which carries `id`).
 */

/**
 * The id of a record or reference, as a string, or null.
 * @param {object|string|null|undefined} value
 * @returns {string|null}
 */
export function idOf(value) {
  if (!value) return null;
  if (typeof value === 'object') {
    const raw = value._id ?? value.id ?? value.auctionId ?? null;
    return raw ? String(raw) : null;
  }
  return String(value);
}

/**
 * True when both values resolve to the same id.
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
export function sameId(a, b) {
  const left = idOf(a);
  const right = idOf(b);
  return Boolean(left && right && left === right);
}
