/**
 * Account settings router.
 * Handles authenticated changes to a user's own account: email/phone/password
 * changes (with verification), language preference, and profile picture. Every
 * body is validated with Joi before the controller runs.
 */
import { Router } from 'express';
import {
  requestEmailChange,
  verifyEmailChange,
  requestPhoneVerification,
  verifyPhoneNumber,
  getPreferences,
  requestPasswordChange,
  updatePreferences,
  verifyPasswordChange,
  updateProfilePicture,
} from '../controllers/accountSettingsController.js';
import { requireAuth } from '../middlewares/auth.js';
import { rateLimit } from '../middlewares/rateLimit.js';
import { schemas, validate } from '../middlewares/validation.js';

const router = Router();

// Rate limiters for email and SMS sending - STRICT LIMITS
const emailRequestLimiter = rateLimit({ windowMs: 15 * 60_000, max: 1 }); // 1 request per 15 minutes
const smsRequestLimiter = rateLimit({ windowMs: 15 * 60_000, max: 1 }); // 1 request per 15 minutes
const passwordRequestLimiter = rateLimit({ windowMs: 15 * 60_000, max: 1 }); // 1 request per 15 minutes

// Start an email-change request (sends a verification code); auth + strict rate limit.
router.post('/email/request', requireAuth, emailRequestLimiter, validate(schemas.emailChangeRequest), requestEmailChange);
// Confirm the new email using the verification code; requires auth.
router.post('/email/verify', requireAuth, validate(schemas.verificationCode), verifyEmailChange);
// Start a phone-number verification (sends an SMS code); auth + strict rate limit.
router.post('/phone/request', requireAuth, smsRequestLimiter, validate(schemas.phoneVerificationRequest), requestPhoneVerification);
// Confirm the phone number using the SMS code; requires auth.
router.post('/phone/verify', requireAuth, validate(schemas.verificationCode), verifyPhoneNumber);
// Start a password-change request (sends a verification code); auth + strict rate limit.
router.post('/password/request', requireAuth, passwordRequestLimiter, validate(schemas.passwordChangeRequest), requestPasswordChange);
// Confirm and apply the new password using the verification code; requires auth.
router.post('/password/verify', requireAuth, validate(schemas.verificationCode), verifyPasswordChange);
// Fetch the current user's account preferences; requires auth.
router.get('/preferences', requireAuth, getPreferences);
// Update the current user's account preferences; requires auth.
router.put('/preferences', requireAuth, validate(schemas.preferences), updatePreferences);
// Update the current user's profile picture; requires auth.
router.put('/profile-picture', requireAuth, validate(schemas.profilePicture), updateProfilePicture);

export default router;
