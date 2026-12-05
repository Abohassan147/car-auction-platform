import bcrypt from 'bcryptjs';
import createError from 'http-errors';
import User from '../models/User.js';
import { sendEmail } from '../services/mailer.js';
import { sendSms } from '../services/sms.js';
import { SMS_MESSAGE_TYPES } from '../services/smsTemplates.js';
import { generateSignedUrl, isCdnConfigured, uploadToCdn } from '../services/cdn.js';
import { nanoid } from 'nanoid';
import { revokeAllSessions, signSessionToken } from '../utils/sessionToken.js';
import {
  assertResendCooldown,
  buildCodeEmail,
  consumePendingCode,
  issueCode,
  sendOrRollback,
} from '../services/verificationCodes.js';
import { CODE_EXPIRATION_MINUTES } from '../constants/verificationPolicy.js';
import { ALLOWED_IMAGE_TYPES, BCRYPT_ROUNDS, MAX_PROFILE_PICTURE_BYTES } from '../constants/security.js';
import { normalizeLanguage } from '../constants/languages.js';
import { normalizePhoneNumber } from '../utils/phone.js';
import { parseBase64File } from '../utils/base64File.js';



/**
 * Loads a user by id including normally hidden secret fields (password hash and
 * pending change/verification code hashes).
 * @param {string} userId The user id to look up.
 * @returns {Promise<object>} The user document with secret fields selected.
 * @throws {HttpError} 404 if the user does not exist.
 */
async function getUserWithSecrets(userId) {
  const user = await User.findById(userId).select(
    '+passwordHash +emailChange.codeHash +passwordChange.codeHash +passwordChange.newPasswordHash +phoneVerification.codeHash'
  );
  if (!user) throw createError(404, 'User not found');
  return user;
}

/**
 * Checks the caller's current password on a password-based account.
 * @param {object} user - User loaded with +passwordHash.
 * @param {string} currentPassword
 * @param {string} purpose - Used in the "password-based account required" message.
 * @throws {HttpError} 400 when the account has no password or it does not match.
 */
async function assertCurrentPassword(user, currentPassword, purpose) {
  if (!user.passwordHash) throw createError(400, `Password-based account required to change ${purpose}`);
  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) throw createError(400, 'Current password is incorrect');
}

/**
 * Handles POST /account/email/request. Verifies the current password, ensures the
 * new email is different and unused, stores a hashed verification code, emails it
 * to the new address, and responds with a confirmation message.
 */
export async function requestEmailChange(req, res) {
  const { newEmail: normalizedEmail, currentPassword } = req.body;
  const user = await getUserWithSecrets(req.user._id);
  if (user.email === normalizedEmail) throw createError(400, 'New email must be different from current email');
  await assertCurrentPassword(user, currentPassword, 'email');

  const emailTaken = await User.exists({ email: normalizedEmail, _id: { $ne: user._id } });
  if (emailTaken) throw createError(409, 'Email is already in use');

  const { code, record } = await issueCode();
  user.emailChange = { newEmail: normalizedEmail, codeHash: record.codeHash, expiresAt: record.expiresAt, attempts: 0, requestedAt: record.lastSentAt };
  await user.save();

  await sendEmail({ to: normalizedEmail, ...buildCodeEmail('Confirm your email change', code), limitScope: `user:${user._id}` });

  res.json({ message: 'Verification code sent to the new email address' });
}

/**
 * Handles POST /account/email/verify. Checks the code against the pending request
 * (expiry and attempt limits), applies the new email, retires every older session
 * token and responds with the updated email plus a fresh token for this session.
 */
export async function verifyEmailChange(req, res) {
  const { code } = req.body;
  const user = await getUserWithSecrets(req.user._id);
  const pending = user.emailChange || {};
  if (!pending.codeHash || !pending.newEmail) throw createError(400, 'No pending email change request');
  await consumePendingCode(user, 'emailChange', code);

  const emailTaken = await User.exists({ email: pending.newEmail, _id: { $ne: user._id } });
  if (emailTaken) {
    user.emailChange = undefined;
    await user.save();
    throw createError(409, 'Email is already in use. Request a new change with a different email.');
  }

  user.email = pending.newEmail;
  user.emailChange = undefined;
  // Tokens issued so far carry the old email claim; retire them and hand this
  // session a fresh one so the user stays signed in.
  revokeAllSessions(user);
  await user.save();

  res.json({ message: 'Email updated successfully', email: user.email, token: signSessionToken(user) });
}

/**
 * Handles POST /account/password/request. Verifies the current password and that
 * the new one differs (its strength is checked by schemas.passwordChangeRequest, the
 * same rule registration and reset use), stores the hashed code and new password,
 * emails the code, and responds with a confirmation message.
 */
export async function requestPasswordChange(req, res) {
  const { currentPassword, newPassword } = req.body;


  const user = await getUserWithSecrets(req.user._id);
  await assertCurrentPassword(user, currentPassword, 'password');
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw createError(400, 'New password must be different from the current password');
  }

  const { code, record } = await issueCode();
  const newPasswordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  user.passwordChange = { newPasswordHash, codeHash: record.codeHash, expiresAt: record.expiresAt, attempts: 0, requestedAt: record.lastSentAt };
  await user.save();

  await sendEmail({ to: user.email, ...buildCodeEmail('Confirm your password change', code), limitScope: `user:${user._id}` });

  res.json({ message: 'Verification code sent to your email' });
}

/**
 * Handles POST /account/password/verify. Checks the code against the pending
 * request, applies the new password hash, signs every other session out and
 * responds with a fresh token for this session.
 */
export async function verifyPasswordChange(req, res) {
  const { code } = req.body;
  const user = await getUserWithSecrets(req.user._id);
  const pending = user.passwordChange || {};
  if (!pending.codeHash || !pending.newPasswordHash) throw createError(400, 'No pending password change request');
  await consumePendingCode(user, 'passwordChange', code);

  user.passwordHash = pending.newPasswordHash;
  user.passwordChange = undefined;
  // A password change signs every other session out (a stolen token must not
  // outlive the password it came with); this session gets a fresh token.
  revokeAllSessions(user);
  await user.save();

  res.json({ message: 'Password updated successfully', token: signSessionToken(user) });
}

/**
 * Handles POST /account/phone/request. Normalizes the number, enforces uniqueness
 * and the resend cooldown, stores a hashed code, sends it via SMS, and responds
 * with a confirmation message.
 */
export async function requestPhoneVerification(req, res) {
  const normalizedPhone = normalizePhoneNumber(req.body.phone);
  const user = await getUserWithSecrets(req.user._id);

  if (user.phone === normalizedPhone && user.isPhoneVerified === true) {
    throw createError(400, 'Phone number already verified');
  }

  const existing = await User.exists({
    _id: { $ne: user._id },
    $or: [{ phone: normalizedPhone }, { 'phoneVerification.phone': normalizedPhone }],
  });
  if (existing) throw createError(409, 'Phone number is already in use');

  assertResendCooldown(user.phoneVerification?.lastSentAt);

  // The currently verified number (and isPhoneVerified) stay untouched until the new
  // number is confirmed in verifyPhoneNumber, so a failed SMS never costs phone login.
  const previousPhoneVerification = user.phoneVerification?.codeHash ? user.phoneVerification : undefined;
  const { code, record } = await issueCode({ extra: { phone: normalizedPhone } });
  user.phoneVerification = record;
  await user.save();

  await sendOrRollback(user, 'phoneVerification', previousPhoneVerification, () =>
    sendSms({
      to: normalizedPhone,
      type: SMS_MESSAGE_TYPES.PHONE_VERIFY,
      language: user.preferredLanguage,
      params: { code, minutes: CODE_EXPIRATION_MINUTES },
      isVerified: false,
      limitScope: `user:${user._id}`,
    })
  );

  res.json({ message: 'Verification code sent to your phone.' });
}

/**
 * Handles POST /account/phone/verify. Checks the code against the pending
 * verification, marks the phone verified, and responds with the verified number.
 */
export async function verifyPhoneNumber(req, res) {
  const { code } = req.body;
  const user = await getUserWithSecrets(req.user._id);
  const pending = user.phoneVerification || {};
  if (!pending.codeHash || !pending.phone) throw createError(400, 'No pending phone verification request');
  await consumePendingCode(user, 'phoneVerification', code);

  user.phone = pending.phone;
  user.isPhoneVerified = true;
  user.phoneVerification = undefined;
  await user.save();

  res.json({ message: 'Phone number verified successfully', phone: user.phone });
}

/**
 * Handles GET /account/preferences. Responds with the user's preferred language,
 * phone, verification status, and any pending phone number.
 */
export async function getPreferences(req, res) {
  const user = await User.findById(req.user._id);
  if (!user) throw createError(404, 'User not found');
  res.json({
    preferredLanguage: user.preferredLanguage,
    phone: user.phone,
    isPhoneVerified: user.isPhoneVerified,
    pendingPhone: user.phoneVerification?.phone,
  });
}

/**
 * Handles PUT /account/preferences. Applies the validated preferred language and
 * responds with the updated value.
 */
export async function updatePreferences(req, res) {
  const { preferredLanguage } = req.body;
  const user = await User.findById(req.user._id);
  if (!user) throw createError(404, 'User not found');

  if (preferredLanguage) user.preferredLanguage = normalizeLanguage(preferredLanguage);
  await user.save();
  res.json({ message: 'Preferences updated', preferredLanguage: user.preferredLanguage });
}

/**
 * Handles PUT /account/profile-picture. Reads file and contentType from the
 * validated body, requires CDN configuration, checks image type and size, uploads
 * to the CDN, stores the signed URL on the user, and responds with the picture.
 * Oversized files answer 413, like every other upload.
 */
export async function updateProfilePicture(req, res) {
  const { file, contentType } = req.body;
  if (!isCdnConfigured()) {
    const error = createError(503, 'Profile picture upload is currently unavailable. CDN service is not configured.');
    error.code = 'CDN_NOT_CONFIGURED';
    throw error;
  }

  const { buffer, contentType: detectedType } = parseBase64File(file, contentType);
  if (!ALLOWED_IMAGE_TYPES.includes(detectedType)) {
    throw createError(400, 'Invalid file type. Only JPEG, PNG, WebP, GIF and AVIF are allowed.');
  }
  if (buffer.length > MAX_PROFILE_PICTURE_BYTES) {
    throw createError(413, 'File size exceeds 5MB limit');
  }

  const user = await User.findById(req.user._id);
  if (!user) throw createError(404, 'User not found');

  const key = `profile-pictures/${user._id}/${Date.now()}-${nanoid(10)}`;
  await uploadToCdn({ key, buffer, contentType: detectedType });
  const signed = await generateSignedUrl(key);

  user.profilePicture = { key, url: signed.url, expiresAt: signed.expiresAt };
  await user.save();

  res.json({ message: 'Profile picture updated successfully', profilePicture: user.profilePicture });
}
