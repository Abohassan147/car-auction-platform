/**
 * Password and code hashing cost. One value for account passwords, verification
 * codes and the seed scripts, so a cost change is a one-line edit.
 */
export const BCRYPT_ROUNDS = 10;

/** Largest decoded profile picture accepted (bytes). */
export const MAX_PROFILE_PICTURE_BYTES = 5 * 1024 * 1024;

/** Largest decoded listing image accepted by POST /media/upload (bytes). */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/** Image types accepted anywhere a picture is uploaded. */
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];

/**
 * The one password rule: at least 8 characters with upper case, lower case, a digit
 * and a symbol. Registration, password reset and password change all validate
 * against it (registration and reset used to accept any 6 characters).
 */
export const PASSWORD_POLICY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
export const PASSWORD_POLICY_MESSAGE = 'Password must be at least 8 characters with upper, lower, number, and symbol.';

