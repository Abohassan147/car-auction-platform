/**
 * The user summary the API hands back after login/verification and from /auth/me.
 * Always `id` (never `_id`), always real booleans for the verification flags.
 * @param {object} user - Mongoose user document or lean object.
 * @param {object} [extra] - Additional fields to merge (e.g. profilePicture).
 * @returns {object}
 */
export function toPublicUser(user, extra = {}) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    isEmailVerified: user.isEmailVerified === true,
    isPhoneVerified: user.isPhoneVerified === true,
    ...extra,
  };
}
