/**
 * Account rules the server enforces and the client mirrors in its forms.
 */

/** At least 8 characters with a lower-case letter, an upper-case letter, a digit and a symbol. */
export const PASSWORD_POLICY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
export const PASSWORD_MAX_LENGTH = 128;

/** E.164: a plus sign, a non-zero digit, then 7 to 14 more digits. */
export const PHONE_REGEX = /^\+[1-9]\d{7,14}$/;

/** Minutes an emailed or texted code stays valid. */
export const CODE_EXPIRATION_MINUTES = 10;
/** Wrong guesses allowed before a code is burned and a new one must be requested. */
export const MAX_CODE_ATTEMPTS = 5;
/** Seconds to wait before asking for the same kind of code again. */
export const RESEND_COOLDOWN_SECONDS = 60;
/** An account that has not verified both email and phone is removed after this long. */
export const UNVERIFIED_ACCOUNT_TTL_HOURS = 24;

/**
 * Turns what people type into E.164, or returns null when it is not a phone number.
 * Spaces, dashes, dots and brackets are dropped. Israeli local numbers are accepted
 * the way they are written day to day: `050-123-4567` and `972501234567` both become
 * `+972501234567`.
 */
/**
 * Country prefixes a phone number may have. The site texts a code to every number it
 * is given, and a text to a far-away or premium-rate number is paid for by the site:
 * numbers are accepted only for the countries it serves.
 */
export const ALLOWED_PHONE_PREFIXES = ['+972'] as const;

export function isAllowedPhone(phone: string): boolean {
  return ALLOWED_PHONE_PREFIXES.some((prefix) => phone.startsWith(prefix));
}

export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim().replace(/[\s\-().]/g, '');
  if (value.startsWith('00')) value = `+${value.slice(2)}`;
  else if (/^0[2-9]\d{7,8}$/.test(value)) value = `+972${value.slice(1)}`;
  else if (/^972\d{8,9}$/.test(value)) value = `+${value}`;
  // "+9720501234567": the trunk zero is not part of the international form.
  if (value.startsWith('+9720')) value = `+972${value.slice(5)}`;
  return PHONE_REGEX.test(value) ? value : null;
}
