import crypto from 'crypto';

/**
 * Generate a 6-digit verification code
 * @returns {string} - 6-digit code padded with zeros
 */
export function generateVerificationCode() {
  const value = crypto.randomInt(0, 1000000);
  return value.toString().padStart(6, '0');
}

/**
 * Generate a phone verification code (same as verification code)
 * @returns {string} - 6-digit code padded with zeros
 */
export function generatePhoneCode() {
  return generateVerificationCode();
}
