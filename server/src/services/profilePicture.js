import { generateSignedUrl, isCdnConfigured } from './cdn.js';

/** Re-sign when the stored URL expires within this margin. */
const REFRESH_MARGIN_MS = 60_000;

/**
 * Returns a displayable URL for a user's profile picture, re-signing the stored
 * object key when the saved URL is missing or about to expire. Shared by /auth/me
 * and the post-sale chat contact card, which used to carry two copies of this.
 * @param {object|null} user - User document or lean object with `profilePicture`.
 * @param {{ persist?: boolean }} [options] - persist: save the refreshed URL back on a document.
 * @returns {Promise<string|null>} The URL, or null when the user has no picture.
 */
export async function resolveProfilePictureUrl(user, { persist = false } = {}) {
  const picture = user?.profilePicture;
  if (!picture) return null;
  if (typeof picture === 'string') return picture;
  if (!picture.key) return picture.url || null;
  if (!isCdnConfigured()) return picture.url || null;

  const expiryMs = picture.expiresAt ? new Date(picture.expiresAt).getTime() : 0;
  const needsRefresh = !picture.url || !expiryMs || expiryMs <= Date.now() + REFRESH_MARGIN_MS;
  if (!needsRefresh) return picture.url;

  try {
    const signed = await generateSignedUrl(picture.key);
    if (persist && typeof user.save === 'function') {
      user.profilePicture.url = signed.url;
      user.profilePicture.expiresAt = signed.expiresAt;
      await user.save();
    }
    return signed.url;
  } catch (err) {
    console.error('Failed to refresh profile picture URL:', err?.message || err);
    return picture.url || null;
  }
}
