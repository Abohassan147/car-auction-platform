/**
 * Duration and datetime-local helpers for the create-auction schedule. Pure, so they
 * can be tested without rendering the form.
 */

/** Minutes in a day. */
const DAY_MINUTES = 1440;

/**
 * Splits a total minute count into days, hours and minutes.
 * @param {number} totalMinutes
 * @returns {{days: number, hours: number, minutes: number}}
 */
export function splitMinutes(totalMinutes) {
  const total = Math.max(0, Number(totalMinutes) || 0);
  const days = Math.floor(total / DAY_MINUTES);
  const hours = Math.floor((total % DAY_MINUTES) / 60);
  const minutes = Math.floor(total % 60);
  return { days, hours, minutes };
}

/**
 * Renders a total minute count as "X days Y hours Z minutes".
 * @param {number} totalMinutes
 * @returns {string}
 */
export function minutesToDHm(totalMinutes) {
  const { days, hours, minutes } = splitMinutes(totalMinutes);
  const parts = [];
  if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (hours) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
  if (minutes || parts.length === 0) parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
  return parts.join(' ');
}

/**
 * Coerces a duration field to a non-negative integer, clamped to an optional maximum.
 * @param {*} value
 * @param {number} [max]
 * @returns {number}
 */
export function normalizeDurationPart(value, max) {
  const numeric = Math.floor(Number(value));
  if (!Number.isFinite(numeric)) return 0;
  const clamped = max === undefined ? numeric : Math.min(max, numeric);
  return Math.max(0, clamped);
}

/**
 * Total minutes represented by a {days, hours, minutes} triple (hours and minutes clamped).
 * @param {{days?: *, hours?: *, minutes?: *}} parts
 * @returns {number}
 */
export function durationPartsToMinutes(parts) {
  const days = normalizeDurationPart(parts?.days);
  const hours = normalizeDurationPart(parts?.hours, 23);
  const minutes = normalizeDurationPart(parts?.minutes, 59);
  return days * DAY_MINUTES + hours * 60 + minutes;
}

/**
 * Parses a date-like value, or null when it is missing or invalid.
 * @param {string|Date|null|undefined} isoOrDate
 * @returns {Date|null}
 */
export function toDateOrNull(isoOrDate) {
  if (!isoOrDate) return null;
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Localized, readable date-and-time label for the schedule preview.
 * @param {string|Date} isoOrDate
 * @returns {string}
 */
export function formatLocalDateTime(isoOrDate) {
  const date = toDateOrNull(isoOrDate);
  if (!date) return '';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Converts a date to the local "YYYY-MM-DDTHH:mm" value a datetime-local input expects.
 * @param {string|Date} isoOrDate
 * @returns {string}
 */
export function toLocalInputValue(isoOrDate) {
  const date = toDateOrNull(isoOrDate);
  if (!date) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
