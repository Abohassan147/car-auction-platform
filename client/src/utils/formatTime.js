import { serverNow } from './serverClock';

/**
 * Time formatting shared by the cards, the detail page and the tables. Three
 * countdown implementations and nineteen inline toLocaleString calls with three
 * different locale conventions used to live in the pages.
 */

/**
 * Formats a millisecond duration: "Nd Nh" from a day up, otherwise "Nh Nm Ns".
 * Empty for non-positive or non-finite input.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h >= 24) {
    return `${Math.floor(h / 24)}d ${h % 24}h`;
  }
  return `${h}h ${m}m ${s}s`;
}

/**
 * Countdown to a moment, or the localized "ended" label once it has passed.
 * @param {string|Date} target
 * @param {Function} t - i18next translate function.
 * @param {number} [now]
 * @returns {string}
 */
export function formatCountdown(target, t, now = serverNow()) {
  const remainingMs = new Date(target).getTime() - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return t('home.ended');
  return formatDuration(remainingMs);
}

/**
 * Short "Xh Ym left" / "Ym left" label used by the activity ticker.
 * @param {string|Date} dateString
 * @param {Function} t
 * @returns {string}
 */
export function formatTimeShort(dateString, t) {
  if (!dateString) return '';
  const diff = new Date(dateString).getTime() - serverNow();
  const minutes = Math.max(0, Math.floor(diff / 60000));
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${t('home.left')}`;
  return `${minutes}m ${t('home.left')}`;
}

/**
 * Date and time in the active UI language. Returns a dash for missing or invalid
 * values so tables never render "Invalid Date".
 * @param {string|Date|null|undefined} value
 * @param {string} [locale] - i18n.language; the browser default when omitted.
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string}
 */
export function formatDateTime(value, locale, options) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(locale || undefined, options);
}

/**
 * Time of day only (chat bubbles).
 * @param {string|Date} value
 * @param {string} [locale]
 * @returns {string}
 */
export function formatTimeOfDay(value, locale) {
  return formatDateTime(value, locale, { hour: '2-digit', minute: '2-digit' });
}
