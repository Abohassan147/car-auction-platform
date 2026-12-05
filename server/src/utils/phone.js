import createError from 'http-errors';

/** E.164: a plus sign, a non-zero digit, then 7 to 14 more digits. */
export const PHONE_REGEX = /^\+[1-9]\d{7,14}$/;

export const PHONE_FORMAT_MESSAGE = 'Invalid phone number format. Use E.164 format (e.g. +15551234567).';

/**
 * @param {unknown} value
 * @returns {boolean} True when the value is a valid E.164 number.
 */
export function isE164(value) {
  return PHONE_REGEX.test(String(value ?? ''));
}

/**
 * Trims a phone number and validates it against E.164.
 * @param {unknown} phone - Raw input.
 * @returns {string} The trimmed number.
 * @throws {HttpError} 400 when the number is not valid E.164.
 */
export function normalizePhoneNumber(phone) {
  const normalized = String(phone || '').trim();
  if (!PHONE_REGEX.test(normalized)) throw createError(400, PHONE_FORMAT_MESSAGE);
  return normalized;
}
