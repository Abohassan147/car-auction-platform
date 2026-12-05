/**
 * Response shapes for documents that must not leave the server whole. A User document
 * carries pending-change state (`emailChange.newEmail`, `phoneVerification.phone`),
 * the watchlist and the profile picture's storage key; none of that belongs in an
 * admin table or a populated `actorId`. These presenters, and the matching `select`
 * projections, are the only way a user reaches a JSON response outside auth.
 */

/** Fields the admin user table needs. Used both as a `select` and by toAdminUser. */
export const ADMIN_USER_FIELDS = [
  'name',
  'email',
  'phone',
  'role',
  'status',
  'statusReason',
  'provider',
  'isEmailVerified',
  'isPhoneVerified',
  'preferredLanguage',
  'createdAt',
  'updatedAt',
].join(' ');

/** Projection for a user referenced from another document (ticket owner, audit actor). */
export const USER_REF_FIELDS = 'name email role';

/**
 * The admin view of an account: identity, moderation state and verification flags,
 * nothing from the pending-change sub-documents.
 * @param {object} user - Mongoose document or lean object.
 * @returns {object}
 */
export function toAdminUser(user) {
  if (!user) return null;
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    phone: user.phone ?? null,
    role: user.role,
    status: user.status,
    statusReason: user.statusReason ?? '',
    provider: user.provider,
    isEmailVerified: user.isEmailVerified === true,
    isPhoneVerified: user.isPhoneVerified === true,
    preferredLanguage: user.preferredLanguage,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

/**
 * The counterpart card the post-sale chat shows. The phone is exposed only once the
 * owner verified it.
 * @param {object} user - Lean user with name/email/phone/isPhoneVerified.
 * @param {string|null} profilePictureUrl - Fresh signed URL, or null.
 * @returns {object}
 */
export function toChatContact(user, profilePictureUrl) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    phone: user.isPhoneVerified ? user.phone : null,
    isPhoneVerified: user.isPhoneVerified === true,
    profilePicture: profilePictureUrl,
  };
}

/**
 * The list envelope for the admin endpoints. They are capped rather than paginated,
 * so `total` tells the dashboard how many rows exist beyond the cap.
 * @param {Array} items
 * @param {number} total
 * @returns {{items: Array, total: number}}
 */
export function adminList(items, total) {
  return { items, total };
}
