/**
 * The password rule the server enforces on registration, reset and change
 * (server/src/constants/security.js). The pages check it before sending so the
 * message appears without a round trip; the server remains the authority.
 */
export const PASSWORD_POLICY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

/**
 * True when the password has at least 8 characters with upper case, lower case, a
 * digit and a symbol.
 * @param {string} value
 * @returns {boolean}
 */
export function isStrongPassword(value) {
  return PASSWORD_POLICY_REGEX.test(String(value || ''));
}
