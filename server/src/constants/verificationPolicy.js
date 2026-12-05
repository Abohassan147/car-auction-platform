/**
 * One place for the numbers every verification flow shares (email verification,
 * phone verification, phone login OTP, email/password change, password reset).
 * They used to be declared separately in authController and
 * accountSettingsController with identical values.
 */

/** Minutes an emailed or texted code stays valid. */
export const CODE_EXPIRATION_MINUTES = 10;

/** Wrong guesses allowed before a code is burned and a new one must be requested. */
export const MAX_CODE_ATTEMPTS = 5;

/** Seconds a user must wait before asking for the same kind of code again. */
export const RESEND_COOLDOWN_SECONDS = 60;
