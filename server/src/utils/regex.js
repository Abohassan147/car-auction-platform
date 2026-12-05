/**
 * Escapes every regular-expression metacharacter in a string so it can be embedded
 * in `new RegExp()` as a literal. Required wherever user input reaches a Mongo
 * `$regex` filter: unescaped input is both a regex-injection and a ReDoS vector.
 * @param {*} value - The raw value; non-strings are coerced with String().
 * @returns {string} The escaped literal.
 */
export function escapeRegExp(value) {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
}

/**
 * Builds a case-insensitive regex that matches the user-supplied value literally.
 * The input is trimmed and capped at `maxLength` characters so a long string can
 * never produce an expensive pattern.
 * @param {*} value - The raw user input.
 * @param {{ exact?: boolean, maxLength?: number }} [options]
 *   exact: anchor the pattern with ^...$ (whole-field match); default false.
 *   maxLength: maximum input length considered; default 100.
 * @returns {RegExp|null} The safe regex, or null when the input is empty.
 */
export function safeUserRegex(value, { exact = false, maxLength = 100 } = {}) {
  const trimmed = String(value ?? '').trim().slice(0, maxLength);
  if (!trimmed) return null;
  const literal = escapeRegExp(trimmed);
  return new RegExp(exact ? `^${literal}$` : literal, 'i');
}
