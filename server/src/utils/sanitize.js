import sanitizeHtml from 'sanitize-html';

const STRIP_ALL = { allowedTags: [], allowedAttributes: {} };
const HTML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };

/**
 * Removes every HTML tag from user input and trims it. Characters sanitize-html
 * escapes (& < > " ') stay escaped, which is what the existing name/reason/message
 * fields have always stored.
 * @param {unknown} value - Raw user input.
 * @returns {string}
 */
export function stripHtml(value) {
  return sanitizeHtml(String(value ?? '').trim(), STRIP_ALL);
}

/**
 * Like stripHtml, but decodes the entities sanitize-html introduces so "&" is stored
 * as "&" rather than "&amp;". React escapes on render, so raw characters are safe.
 * Used for free text people read back verbatim (support tickets).
 * @param {unknown} value - Raw user input.
 * @returns {string}
 */
export function toPlainText(value) {
  return stripHtml(value).replace(/&(amp|lt|gt|quot|#39|#x27);/g, (m) => HTML_ENTITIES[m]).trim();
}
