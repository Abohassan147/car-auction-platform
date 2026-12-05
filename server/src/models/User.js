import mongoose from 'mongoose';
import { AUTH_PROVIDERS, USER_ROLES, USER_STATUSES } from '../constants/enums.js';
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from '../constants/languages.js';

/**
 * User represents a platform account and all of its auth and profile state.
 * Key fields: identity (name, email, phone) with email/phone verification and
 * pending email/password change flows, auth provider and passwordHash, role and
 * account status (ACTIVE, SUSPENDED, or BANNED), preferred language, watchlist,
 * and profile picture.
 */
const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true },
    phone: { type: String, unique: true, sparse: true },
    isPhoneVerified: { type: Boolean, default: false },
    phoneVerification: {
      phone: { type: String },
      codeHash: { type: String, select: false },
      expiresAt: { type: Date },
      attempts: { type: Number, default: 0 },
      lastSentAt: { type: Date },
    },
    phoneLogin: {
      codeHash: { type: String, select: false },
      expiresAt: { type: Date },
      attempts: { type: Number, default: 0 },
      lastSentAt: { type: Date },
    },
    preferredLanguage: { type: String, enum: SUPPORTED_LANGUAGES, default: DEFAULT_LANGUAGE },
    role: {
      type: String,
      enum: USER_ROLES,
      default: 'user',
    },
    // Account moderation status set by admins (see constants/enums.js).
    status: {
      type: String,
      enum: USER_STATUSES,
      default: 'ACTIVE',
    },
    // Free-text reason an admin recorded with the last status change; shown in the
    // admin user table.
    statusReason: { type: String },
    provider: { type: String, enum: AUTH_PROVIDERS, default: 'local' },
    passwordHash: { type: String, select: false },
    isEmailVerified: { type: Boolean, default: false },
    emailVerification: {
      codeHash: { type: String, select: false },
      expiresAt: { type: Date },
      attempts: { type: Number, default: 0 },
      lastSentAt: { type: Date },
    },
    emailChange: {
      newEmail: { type: String, lowercase: true },
      codeHash: { type: String, select: false },
      expiresAt: { type: Date },
      attempts: { type: Number, default: 0 },
      requestedAt: { type: Date },
    },
    passwordChange: {
      newPasswordHash: { type: String, select: false },
      codeHash: { type: String, select: false },
      expiresAt: { type: Date },
      attempts: { type: Number, default: 0 },
      requestedAt: { type: Date },
    },
    // Bumped on password reset/change and email change; session JWTs carry it as `tv`
    // and are rejected when it no longer matches (see utils/sessionToken.js).
    tokenVersion: { type: Number, default: 0 },
    // Set at registration, cleared once email and phone are both verified. The TTL
    // index below deletes accounts that never finish verification, so a stranger
    // cannot park someone else's email or phone number in a half-created account.
    unverifiedExpiresAt: { type: Date },
    watchlist: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Auction' }],
    profilePicture: {
      key: { type: String },
      url: { type: String },
      expiresAt: { type: Date },
    },
  },
  { timestamps: true }
);

// Note: email already has unique: true which creates an index automatically

// Registration, phone login and phone-change requests all look a number up with
// `$or: [{ phone }, { 'phoneVerification.phone': phone }]`; `phone` is indexed by
// its unique constraint, this covers the pending-number half of that query. Unique
// as well, so two registrations racing on the same number cannot both park it (the
// controllers' check-then-create answers 409 on the duplicate-key error instead).
userSchema.index({ 'phoneVerification.phone': 1 }, { unique: true, sparse: true });

// Admin user list sorts by newest, and the dashboard counts today's sign-ups.
userSchema.index({ createdAt: -1 });

// MongoDB removes a document once unverifiedExpiresAt is in the past; documents
// without the field (verified accounts) are never touched.
userSchema.index({ unverifiedExpiresAt: 1 }, { expireAfterSeconds: 0 });

const User = mongoose.model('User', userSchema);
export default User;
