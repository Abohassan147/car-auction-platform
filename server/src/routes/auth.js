/**
 * Authentication router.
 * Handles registration, password and phone (OTP) login, email/phone verification,
 * resend flows, password reset, and fetching the current authenticated user.
 * Each endpoint applies a tailored rate limiter and validates its body with Joi
 * before the controller runs.
 */
import { Router } from 'express';
import {
  getMe,
  login,
  register,
  resendPhoneVerification,
  resendVerification,
  requestPhoneLogin,
  verifyEmail,
  verifyPhone,
  verifyPhoneLogin,
  requestPasswordReset,
  resetPassword,
} from '../controllers/authController.js';
import { requireAuth } from '../middlewares/auth.js';
import { rateLimit } from '../middlewares/rateLimit.js';
import { schemas, validate } from '../middlewares/validation.js';

const loginLimiter = rateLimit({ windowMs: 60_000, max: 30 }); // 30 login attempts per minute
const registerLimiter = rateLimit({ windowMs: 60_000, max: 10 }); // 10 registration attempts per minute
const phoneRequestLimiter = rateLimit({ windowMs: 60_000, max: 5 }); // 5 phone login requests per minute
const phoneVerifyLimiter = rateLimit({ windowMs: 60_000, max: 10 }); // 10 verification attempts per minute
const verificationLimiter = rateLimit({ windowMs: 60_000, max: 5 }); // 5 resend requests per minute
const passwordResetLimiter = rateLimit({ windowMs: 60_000, max: 10 }); // 10 password reset attempts per minute

const router = Router();

// Register a new account; rate limited.
router.post('/register', registerLimiter, validate(schemas.register), register);
// Log in with email/password; rate limited.
router.post('/login', loginLimiter, validate(schemas.login), login);
// Request a phone (OTP) login code; strict rate limit.
router.post('/phone/request', phoneRequestLimiter, validate(schemas.phoneLoginRequest), requestPhoneLogin);
// Verify the phone login code and issue a session; rate limited.
router.post('/phone/verify', phoneVerifyLimiter, validate(schemas.phoneLoginVerify), verifyPhoneLogin);
// Verify an email address using the emailed code; rate limited.
router.post('/verify-email', verificationLimiter, validate(schemas.emailWithCode), verifyEmail);
// Resend the email verification code; rate limited.
router.post('/resend-verification', verificationLimiter, validate(schemas.emailOnly), resendVerification);
// Verify a phone number using the SMS code; rate limited.
router.post('/verify-phone', verificationLimiter, validate(schemas.emailWithCode), verifyPhone);
// Resend the phone verification SMS code; rate limited.
router.post('/resend-phone-verification', verificationLimiter, validate(schemas.emailOnly), resendPhoneVerification);
// Request a password reset email; rate limited.
router.post('/password/forgot', passwordResetLimiter, validate(schemas.emailOnly), requestPasswordReset);
// Complete a password reset using the reset code; rate limited.
router.post('/password/reset', passwordResetLimiter, validate(schemas.passwordReset), resetPassword);
// Get the currently authenticated user; requires auth.
router.get('/me', requireAuth, getMe);

export default router;
