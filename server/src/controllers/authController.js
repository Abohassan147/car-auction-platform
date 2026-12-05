import createError from 'http-errors';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import { sendEmail } from '../services/mailer.js';
import { sendSms } from '../services/sms.js';
import { SMS_MESSAGE_TYPES } from '../services/smsTemplates.js';
import { assertLoginAllowed, clearLoginFailures, recordLoginFailure } from '../services/loginGuard.js';
import {
  assertResendCooldown,
  buildCodeEmail,
  consumePendingCode,
  issueCode,
  sendOrRollback,
} from '../services/verificationCodes.js';
import { CODE_EXPIRATION_MINUTES } from '../constants/verificationPolicy.js';
import { normalizePhoneNumber } from '../utils/phone.js';
import { toPublicUser } from '../utils/publicUser.js';
import { stripHtml } from '../utils/sanitize.js';
import { BCRYPT_ROUNDS } from '../constants/security.js';
import { resolveProfilePictureUrl } from '../services/profilePicture.js';
import { revokeAllSessions, signSessionToken } from '../utils/sessionToken.js';


// An account that has not verified both email and phone within this window is
// removed by the TTL index on User.unverifiedExpiresAt, so nobody can park someone
// else's email or phone number in a half-created account indefinitely.
export const UNVERIFIED_ACCOUNT_TTL_HOURS = 24;

// bcrypt hash of a throwaway string. Login runs a compare against it when the email
// is unknown so an unknown address answers in the same time as a wrong password.
const DUMMY_PASSWORD_HASH = '$2a$10$O.YoMIYT0YRq.UahRGOYSekcF40aVY9FBjLd/Cw1nDWbjtumuHQGi';

// Answers that never reveal whether an account exists.
const GENERIC_CODE_ERROR = 'Invalid verification code.';
const GENERIC_PHONE_LOGIN_MESSAGE = 'If an account exists for this number, a login code has been sent via SMS.';
const GENERIC_PHONE_RESEND_MESSAGE = 'If an account exists, a verification code has been sent to its phone.';

/**
 * Backoff scope for messages triggered by anonymous endpoints: the requester's
 * address, so one caller cannot exhaust another person's email/SMS allowance.
 * @param {import('express').Request} req
 * @returns {string}
 */
function requesterScope(req) {
  return `ip:${req.ip || 'unknown'}`;
}

/**
 * Expiry for a freshly registered, still unverified account.
 * @returns {Date}
 */
function unverifiedExpiry() {
  return new Date(Date.now() + UNVERIFIED_ACCOUNT_TTL_HOURS * 60 * 60 * 1000);
}

/**
 * Once both channels are verified the account is permanent: drop the TTL marker.
 * @param {object} user - Mongoose user document (mutated, not saved).
 */
function settleVerificationExpiry(user) {
  if (user.isEmailVerified === true && user.isPhoneVerified === true) {
    user.unverifiedExpiresAt = undefined;
  }
}

/**
 * Builds the subject, plaintext and HTML body for a password reset email message.
 *
 * @param {string} code - The password reset code to embed in the message.
 * @returns {{subject: string, text: string, html: string}} The email content.
 */
function buildPasswordResetEmail(code) {
  const subject = 'Reset your password';
  const text = `Your password reset code is ${code}. It expires in ${CODE_EXPIRATION_MINUTES} minutes. If you did not request this, you can ignore this message.`;
  const html = `<p>Your password reset code is <strong>${code}</strong>. It expires in ${CODE_EXPIRATION_MINUTES} minutes.</p>
<p>If you did not request a password reset, you can safely ignore this email.</p>`;
  return { subject, text, html };
}

/**
 * Sends an email verification message to the given recipient.
 *
 * @param {string} to - The recipient email address.
 * @param {string} code - The verification code to send.
 * @returns {Promise<void>} Resolves once the email has been dispatched.
 */
async function sendVerificationEmail(to, code, limitScope) {
  await sendEmail({ to, ...buildCodeEmail('Verify your email', code), limitScope });
}

/**
 * Tells the owner of an already-registered address that someone (possibly they
 * themselves) tried to sign up with it again. Sent instead of answering 409, which
 * would let anyone test which emails have accounts.
 *
 * @param {string} to - The existing account's email.
 * @param {string} limitScope - Backoff scope of the requester.
 * @returns {Promise<void>}
 */
async function sendAlreadyRegisteredEmail(to, limitScope) {
  const subject = 'You already have a Market Auction account';
  const text = [
    'Someone just tried to create a Market Auction account with this email address.',
    'An account already exists for it. If that was you, simply sign in; if you forgot',
    'your password, use "Forgot password?" on the sign-in page.',
    'If this was not you, no action is needed.',
  ].join(' ');
  const html = `<p>${text}</p>`;
  await sendEmail({ to, subject, text, html, limitScope });
}

/**
 * Sends a password reset email message to the given recipient.
 *
 * @param {string} to - The recipient email address.
 * @param {string} code - The password reset code to send.
 * @returns {Promise<void>} Resolves once the email has been dispatched.
 */
async function sendPasswordResetEmail(to, code, limitScope) {
  const { subject, text, html } = buildPasswordResetEmail(code);
  await sendEmail({ to, subject, text, html, limitScope });
}

/**
 * Guards login flows by rejecting banned accounts. Suspended accounts may still
 * log in; they are blocked from main features by requireActiveStatus on the
 * feature routes.
 *
 * @param {object} user - The user document to check.
 * @returns {void}
 * @throws {HttpError} 403 if the account is banned.
 */
function assertAccountMayPasswordOrPhoneLogin(user) {
  if (user.status === 'BANNED') {
    throw createError(403, 'Your account is banned and cannot access the system.');
  }
}

/**
 * Builds the response payload after a verification step. When both email and
 * phone are verified, it includes a signed JWT and user summary; otherwise it
 * signals that further verification is still required.
 *
 * @param {object} user - The user document after the verification update.
 * @param {string} message - A human-readable message describing the result.
 * @returns {object} A response payload, either with a token or with verification flags.
 */
function buildVerificationResponse(user, message) {
  const isEmailVerified = user.isEmailVerified === true;
  const isPhoneVerified = user.isPhoneVerified === true;
  if (isEmailVerified && isPhoneVerified) {
        return { message, user: toPublicUser(user), token: signSessionToken(user) };
  }
  return {
    message,
    requiresVerification: true,
    isEmailVerified,
    isPhoneVerified,
  };
}

/**
 * Express handler for POST /auth/register. Reads name, email, password, and phone
 * from req.body. Validates input, ensures the email and phone are unique, hashes the
 * password, creates verification records, and creates the user. Sends an email
 * verification code and an SMS phone code, then responds 201 with the queued status
 * and a flag indicating verification is required.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function register(req, res) {
  const { name, email: normalizedEmail, password, phone } = req.body;
  const normalizedPhone = normalizePhoneNumber(phone);
  const requester = requesterScope(req);

  const existing = await User.findOne({ email: normalizedEmail });
  if (existing) {
    // Same answer as a fresh registration, so the endpoint cannot be used to test
    // which emails have accounts. The address owner learns about it by email.
    sendAlreadyRegisteredEmail(normalizedEmail, requester).catch((err) =>
      console.error('Register: already-registered notice failed', { status: err.status, message: err.message })
    );
    res.status(201).json({
      ok: true,
      emailQueued: true,
      message: 'Account created. Verification email sent.',
      requiresVerification: true,
      email: normalizedEmail,
    });
    return;
  }

  const existingPhone = await User.findOne({
    $or: [{ phone: normalizedPhone }, { 'phoneVerification.phone': normalizedPhone }],
  });
  if (existingPhone) throw createError(409, 'Phone number is already in use');
    const { code: phoneCode, record: phoneVerification } = await issueCode({ extra: { phone: normalizedPhone } });

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const { code, record } = await issueCode();

  const sanitizedName = stripHtml(name);


  const user = await User.create({
    name: sanitizedName,
    email: normalizedEmail,
    passwordHash,
    role: 'user',
    provider: 'local',
    isEmailVerified: false,
    emailVerification: record,
    phoneVerification,
    isPhoneVerified: false,
    status: 'ACTIVE',
    unverifiedExpiresAt: unverifiedExpiry(),
  });

  let emailQueued = false;
  let emailError = null;
  try {
    await sendVerificationEmail(normalizedEmail, code, requester);
    emailQueued = true;
  } catch (err) {
    emailError = err?.message || 'Failed to send verification email';
    console.error('Register: verification email failed', { status: err.status, message: err.message });
  }

  if (phoneVerification && phoneCode) {
    sendSms({
      to: phoneVerification.phone,
      type: SMS_MESSAGE_TYPES.PHONE_VERIFY,
      language: 'en',
      params: { code: phoneCode, minutes: CODE_EXPIRATION_MINUTES },
      isVerified: false,
      limitScope: requester,
    }).catch((err) => console.error('Register: SMS send failed', { message: err.message }));
  }

  const message = emailQueued
    ? 'Account created. Verification email sent.'
    : 'Account created, but verification email could not be sent right now. Please resend verification.';

  res.status(201).json({
    ok: true,
    emailQueued,
    ...(emailError && { emailError }),
    message,
    requiresVerification: true,
    email: user.email,
  });
}

/**
 * Express handler for POST /auth/login. Reads email and password from req.body,
 * looks up a local/dev-spoof account, enforces login throttling and account
 * status, and verifies the password. On success it resets login protection and
 * responds with a signed JWT and user summary. Unverified email/phone yields a 403.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function login(req, res) {
  const { email: normalizedEmail, password } = req.body;
  const user = await User.findOne({ email: normalizedEmail, provider: { $in: ['local', 'dev-spoof'] } }).select(
    '+passwordHash'
  );
  if (!user || !user.passwordHash) {
    // Spend the same bcrypt work as a real check so response time does not reveal
    // whether the email has an account.
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    throw createError(401, 'Invalid credentials');
  }

  // Lockout is per (account, requester IP): the owner is never locked out by a
  // stranger hammering their email from elsewhere.
  assertLoginAllowed(user._id, req.ip);

  assertAccountMayPasswordOrPhoneLogin(user);

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    recordLoginFailure(user._id, req.ip);
    throw createError(401, 'Invalid credentials');
  }

  clearLoginFailures(user._id, req.ip);

  const needsEmailVerification = user.isEmailVerified !== true;
  const needsPhoneVerification = user.isPhoneVerified !== true;
  if (needsEmailVerification || needsPhoneVerification) {
    let message = 'Verify your email and phone to activate your account.';
    let code = 'ACCOUNT_NOT_VERIFIED';
    if (needsEmailVerification && !needsPhoneVerification) {
      message = 'Check your email for the verification code.';
      code = 'EMAIL_NOT_VERIFIED';
    } else if (!needsEmailVerification && needsPhoneVerification) {
      message = 'Check your phone for the verification code.';
      code = 'PHONE_NOT_VERIFIED';
    }
    throw createError(403, message, { code });
  }

    res.json({ user: toPublicUser(user), token: signSessionToken(user) });
}

/**
 * Express handler for GET /auth/me. Reads the authenticated user from req.user
 * (populated by auth middleware). Refreshes the signed CDN URL for the profile
 * picture when configured and near expiry, then responds with the current user's
 * public profile, or { user: null } when not authenticated.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function getMe(req, res) {
    if (!req.user) {
    return res.json({ user: null });
  }
  const profilePictureUrl = await resolveProfilePictureUrl(req.user, { persist: true });
  res.json({ user: toPublicUser(req.user, { profilePicture: profilePictureUrl }) });
}

/**
 * Express handler for POST /auth/phone-login/request. Reads phone from req.body,
 * normalizes it, and locates the account. Requires the account to be active and
 * to have verified email and phone, enforces a resend cooldown, then generates
 * and sends an SMS login code. Responds with a confirmation message; rolls back
 * the stored code if the SMS fails.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function requestPhoneLogin(req, res) {
  const normalizedPhone = normalizePhoneNumber(req.body.phone);
  const user = await User.findOne({
    $or: [{ phone: normalizedPhone }, { 'phoneVerification.phone': normalizedPhone }],
  });
  // Unknown number: same answer as success, so the endpoint cannot be used to find
  // out which phone numbers have accounts.
  if (!user) return res.json({ message: GENERIC_PHONE_LOGIN_MESSAGE });
  assertAccountMayPasswordOrPhoneLogin(user);
  if (user.isEmailVerified !== true) {
    throw createError(403, 'Verify your email first, then you can use phone login.', { code: 'EMAIL_NOT_VERIFIED' });
  }
  if (user.isPhoneVerified !== true) {
    throw createError(403, 'Verify your phone number first, then you can use phone login.', { code: 'PHONE_NOT_VERIFIED' });
  }

    assertResendCooldown(user.phoneLogin?.lastSentAt);

  const { code, record } = await issueCode();
  user.phoneLogin = record;
  await user.save();

  await sendOrRollback(user, 'phoneLogin', undefined, () =>
    sendSms({
      to: normalizedPhone,
      type: SMS_MESSAGE_TYPES.LOGIN_OTP,
      language: user.preferredLanguage,
      params: { code, minutes: CODE_EXPIRATION_MINUTES },
      isVerified: user.isPhoneVerified === true,
      limitScope: requesterScope(req),
    })
  );


  res.json({ message: GENERIC_PHONE_LOGIN_MESSAGE });
}

/**
 * Express handler for POST /auth/phone-login/verify. Reads phone and code from
 * req.body, locates the account, and validates the pending phone login code
 * (checking expiry and attempt limits). On success it clears the login code and
 * responds with a signed JWT and user summary.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function verifyPhoneLogin(req, res) {
  const { phone, code } = req.body;
  const normalizedPhone = normalizePhoneNumber(phone);
  const user = await User.findOne({
    $or: [{ phone: normalizedPhone }, { 'phoneVerification.phone': normalizedPhone }],
  }).select('+phoneLogin.codeHash');
  if (!user) throw createError(400, GENERIC_CODE_ERROR);
  assertAccountMayPasswordOrPhoneLogin(user);
  if (user.isEmailVerified !== true) throw createError(403, 'Email is not verified.', { code: 'EMAIL_NOT_VERIFIED' });
  if (user.isPhoneVerified !== true) throw createError(403, 'Phone number is not verified');

    if (!user.phoneLogin?.codeHash) throw createError(400, 'No pending login code. Request a new code.');
  await consumePendingCode(user, 'phoneLogin', code, { expiredMessage: 'Login code expired. Request a new code.' });

  user.phoneLogin = undefined;
  await user.save();

    res.json({ user: toPublicUser(user), token: signSessionToken(user) });
}

/**
 * Express handler for POST /auth/verify-email. Reads email and code from
 * req.body, locates the account, and validates the pending email verification
 * code (checking expiry and attempt limits). On success it marks the email
 * verified and responds via buildVerificationResponse; if already verified it
 * returns the current verification status.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function verifyEmail(req, res) {
  const { email: normalizedEmail, code } = req.body;
  const user = await User.findOne({ email: normalizedEmail }).select('+emailVerification.codeHash');
  // Unknown email answers exactly like a wrong code (user enumeration).
  if (!user) throw createError(400, GENERIC_CODE_ERROR);

  if (user.isEmailVerified === true) {
    res.json({
      message: 'Email already verified.',
      requiresVerification: user.isPhoneVerified !== true,
      isEmailVerified: true,
      isPhoneVerified: user.isPhoneVerified === true,
    });
    return;
  }

    if (!user.emailVerification?.codeHash) throw createError(400, 'No verification request found. Request a new code.');
  await consumePendingCode(user, 'emailVerification', code);

  user.isEmailVerified = true;
  user.emailVerification = undefined;
  settleVerificationExpiry(user);
  await user.save();

  const payload = buildVerificationResponse(user, 'Email verified successfully.');
  res.json(payload);
}

/**
 * Express handler for POST /auth/verify-phone. Reads email and code from
 * req.body, locates the account, and validates the pending phone verification
 * code (checking expiry and attempt limits). On success it sets the verified
 * phone number, marks the phone verified, and responds via
 * buildVerificationResponse; if already verified it returns the current status.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function verifyPhone(req, res) {
  const { email: normalizedEmail, code } = req.body;
  const user = await User.findOne({ email: normalizedEmail }).select('+phoneVerification.codeHash');
  // Unknown email answers exactly like a wrong code (user enumeration).
  if (!user) throw createError(400, GENERIC_CODE_ERROR);

  if (user.isPhoneVerified === true) {
    res.json({
      message: 'Phone already verified.',
      requiresVerification: user.isEmailVerified !== true,
      isEmailVerified: user.isEmailVerified === true,
      isPhoneVerified: true,
    });
    return;
  }

    const pending = user.phoneVerification || {};
  if (!pending.codeHash || !pending.phone) {
    throw createError(400, 'No phone verification request found. Request a new code.');
  }
  // The record is kept on expiry so resendPhoneVerification still knows the number.
  await consumePendingCode(user, 'phoneVerification', code, { clearOnExpiry: false });

  user.phone = pending.phone;
  user.isPhoneVerified = true;
  user.phoneVerification = undefined;
  settleVerificationExpiry(user);
  await user.save();

  const payload = buildVerificationResponse(user, 'Phone verified successfully.');
  res.json(payload);
}

/**
 * Express handler for POST /auth/resend-phone-verification. Reads email from
 * req.body, locates the account, and (when the phone is not yet verified)
 * enforces a resend cooldown before generating and sending a new SMS phone
 * verification code. Responds with a confirmation message; restores the previous
 * verification record if the SMS fails.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function resendPhoneVerification(req, res) {
  const { email: normalizedEmail } = req.body;
  const user = await User.findOne({ email: normalizedEmail }).select('+phoneVerification.codeHash');
  // Unknown email: same answer as success (user enumeration).
  if (!user) return res.json({ message: GENERIC_PHONE_RESEND_MESSAGE });
  if (user.isPhoneVerified === true) throw createError(400, 'Phone already verified');

  const pendingPhone = user.phoneVerification?.phone || user.phone;
  if (!pendingPhone) {
    throw createError(400, 'No phone verification request found. Contact support.');
  }

    assertResendCooldown(user.phoneVerification?.lastSentAt);

  const previousPhoneVerification = user.phoneVerification;
  const { code, record } = await issueCode({ extra: { phone: pendingPhone } });
  user.phoneVerification = record;
  user.isPhoneVerified = false;
  await user.save();

  await sendOrRollback(user, 'phoneVerification', previousPhoneVerification, () =>
    sendSms({
      to: pendingPhone,
      type: SMS_MESSAGE_TYPES.PHONE_VERIFY,
      language: user.preferredLanguage,
      params: { code, minutes: CODE_EXPIRATION_MINUTES },
      isVerified: false,
      limitScope: requesterScope(req),
    })
  );


  res.json({ message: GENERIC_PHONE_RESEND_MESSAGE });
}

/**
 * Express handler for POST /auth/resend-verification. Reads email from req.body
 * and resends the email verification code. Uses generic responses to avoid user
 * enumeration, returns early if already verified, and enforces a resend
 * cooldown before generating and sending a new code.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function resendVerification(req, res) {
  const { email: normalizedEmail } = req.body;
  const user = await User.findOne({ email: normalizedEmail });
  if (!user) {
    return res.json({ message: 'If an account exists, you will receive a verification email shortly.' });
  }
  if (user.isEmailVerified === true) {
    return res.json({ message: 'Already verified.' });
  }

  // 429 like the phone resend; the client used to show the "please wait" answer as a
  // success because this endpoint alone returned it with 200.
  assertResendCooldown(user.emailVerification?.lastSentAt);

  const { code, record } = await issueCode();
  user.emailVerification = record;
  user.isEmailVerified = false;
  await user.save();

  try {
    await sendVerificationEmail(user.email, code, requesterScope(req));
  } catch (err) {
    console.error('Resend verification: email failed', { status: err.status, message: err.message });
    throw createError(503, 'Verification email could not be sent. Please try again later.');
  }
  return res.json({ message: 'Verification code resent.' });
}

/**
 * Express handler for POST /auth/request-password-reset. Reads email from
 * req.body and, for an existing local/dev-spoof account, stores a hashed reset
 * code and emails it to the user. Always responds with a generic success message
 * to avoid user enumeration.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function requestPasswordReset(req, res) {
  const { email: normalizedEmail } = req.body;
  const user = await User.findOne({ email: normalizedEmail, provider: { $in: ['local', 'dev-spoof'] } }).select(
    '_id email passwordChange'
  );

  // Always return generic response to avoid user enumeration
  const genericMessage = 'If an account exists, you will receive a password reset code shortly.';
  if (!user) {
    return res.status(200).json({ message: genericMessage });
  }

    const { code, record } = await issueCode();
  user.passwordChange = {
    newPasswordHash: undefined,
    codeHash: record.codeHash,
    expiresAt: record.expiresAt,
    attempts: 0,
    requestedAt: record.lastSentAt,
  };
  await user.save();

  try {
    await sendPasswordResetEmail(user.email, code, requesterScope(req));
  } catch (err) {
    // Log but don't leak details to client
    console.error('Password reset email failed', { status: err.status, message: err.message });
  }

  return res.status(200).json({ message: genericMessage });
}

/**
 * Express handler for POST /auth/reset-password. Reads email, code and
 * newPassword from req.body, validates input, and verifies the pending password
 * reset code (checking expiry and attempt limits). On success it hashes and
 * stores the new password, clears the reset record, and responds with a success
 * message.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @returns {Promise<void>}
 */
export async function resetPassword(req, res) {
  const { email: normalizedEmail, code, newPassword } = req.body;
  const user = await User.findOne({ email: normalizedEmail, provider: { $in: ['local', 'dev-spoof'] } }).select(
    '+passwordChange.codeHash passwordChange.expiresAt passwordChange.attempts'
  );
  if (!user) throw createError(400, 'Invalid or expired reset code.');

    if (!user.passwordChange?.codeHash || !user.passwordChange?.expiresAt) {
    throw createError(400, 'Invalid or expired reset code.');
  }
  await consumePendingCode(user, 'passwordChange', code);


  user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  user.passwordChange = undefined;
  // Whoever held a session token before the reset (including whoever made the reset
  // necessary) is signed out.
  revokeAllSessions(user);
  if (user.isEmailVerified !== true) {
    // The reset code proves control of the email, which was never verified: the phone
    // on this account was attached by someone who could not prove the email was
    // theirs (pre-hijack). Drop it so the phone OTP path cannot be used to come back.
    user.phone = undefined;
    user.isPhoneVerified = false;
    user.phoneVerification = undefined;
    user.phoneLogin = undefined;
  }
  await user.save();

  res.json({ message: 'Password reset successfully. You can now sign in.' });
}
