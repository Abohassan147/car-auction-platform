/**
 * Number formatting helpers shared by the forms and the cards.
 */

/**
 * Formats a number with thousand separators (en-US digits, as the money formatter does).
 * Empty for blank or non-numeric input.
 * @param {number|string|null|undefined} value
 * @returns {string}
 */
export function formatNumber(value) {
  if (value === null || value === undefined || value === '') return '';
  const numStr = String(value).replace(/,/g, '').trim();
  if (!numStr) return '';
  const num = Number(numStr);
  if (!Number.isFinite(num)) return '';
  return num.toLocaleString('en-US');
}

/**
 * Strips thousand separators and whitespace, returning the bare numeric string.
 * @param {number|string|null|undefined} value
 * @returns {string}
 */
export function parseNumber(value) {
  if (value === null || value === undefined || value === '') return '';
  return String(value).replace(/,/g, '').trim();
}
