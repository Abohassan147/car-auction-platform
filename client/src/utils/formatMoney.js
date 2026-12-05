// Unified money formatter - uses Shekel (₪) instead of Dollar ($)
/**
 * Formats a numeric value as a Shekel currency string with thousands separators.
 * Non-numeric or falsy values are treated as 0.
 * @param {number|string} value - The amount to format.
 * @returns {string} The formatted currency string, e.g. "₪1,250".
 */
export const formatMoney = (value) => `₪${Number(value || 0).toLocaleString('en-US')}`;
