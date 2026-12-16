/**
 * Registration, sign-in, verification and password reset.
 *
 * The anonymous endpoints are written so they cannot be used to find out which
 * emails or phone numbers have accounts: registering a taken email and asking for a
 * reset or a login code for an unknown one answer exactly like the successful case,
 * and the messages those requests trigger are sent in the background so the response
 * time is the same either way.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { RESEND_COOLDOWN_SECONDS, UNVERIFIED_ACCOUNT_TTL_HOURS, type AdminLevel, type Language } from '@shared';
import type { Env } from '../../config/env.ts';
import type { Db, DbOrTx } from '../../db/client.ts';
import { sessions, users, verificationCodes, type User } from '../../db/schema.ts';
import { limitKeyOf } from '../../http/address.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { assertResendCooldown, consumeCode, deleteCode, findCode, issueCode, restoreCode } from './codes.ts';
import type { Delivery } from './delivery.ts';
import { codeEmail, noticeEmail, smsText } from './messages.ts';
import type { CaptchaCheck } from '../../services/captcha.ts';
import type { MediaResolver } from '../../services/media.ts';
import { issueChallenge } from './challenge.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { createSession, revokeAllSessions, type IssuedSession, type RequestMeta } from './sessions.ts';
import { claimLoginAttempt, clearLoginFailures } from './throttle.ts';

export interface AuthContext {
  db: Db;
  env: Env;
  delivery: Delivery;
  log: FastifyBaseLogger;
  /** Confirms a visitor is a person; null when no check is configured. */
  captcha?: CaptchaCheck | null;
  /** Turns the key of a profile picture into its address. */
  media?: MediaResolver;
}

/** What a handler returns: the JSON body, and a session to put in the cookie if one was issued. */
export interface AuthReply<T = Record<string, unknown>> {
  body: T;
  session?: IssuedSession;
  /** For an account still being verified: the token its browser keeps, as a cookie. */
  registrationToken?: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: User['role'];
  status: User['status'];
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  preferredLanguage: Language;
  /** The address of the profile picture, or null. */
  profilePicture: string | null;
  /** True once an administrator approved this user's identity document. */
  identityVerified: boolean;
  /** True when signing in takes a code from an authenticator app as well. */
  twoFactorEnabled: boolean;
  /** The version of the terms this account accepted, to compare with the one in force. */
  termsVersion: string | null;
  /** For an administrator: all of the tools ('owner') or the daily ones ('staff'). */
  adminLevel: AdminLevel | null;
}

export function toPublicUser(user: User, media?: MediaResolver): PublicUser {
  return {
    profilePicture: user.profilePictureKey && media ? media(user.profilePictureKey) : null,
    identityVerified: user.identityVerifiedAt !== null,
    twoFactorEnabled: user.totpEnabledAt !== null,
    termsVersion: user.termsVersion,
    adminLevel: user.role === 'admin' ? user.adminLevel : null,
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    isEmailVerified: user.isEmailVerified,
    isPhoneVerified: user.isPhoneVerified,
    preferredLanguage: user.preferredLanguage,
  };
}

const GENERIC_CODE_ERROR = () => new AppError(400, 'INVALID_CODE', 'Invalid verification code.');
const INVALID_CREDENTIALS = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
const BANNED = () => new AppError(403, 'ACCOUNT_BANNED', 'Your account is banned and cannot access the system.');
const PHONE_IN_USE = () => new AppError(409, 'PHONE_IN_USE', 'Phone number is already in use');
const GENERIC_PHONE_LOGIN = 'If an account exists for this number, a login code has been sent via SMS.';
const GENERIC_PHONE_RESEND = 'If an account exists, a verification code has been sent to its phone.';
const GENERIC_RESET = 'If an account exists, you will receive a password reset code shortly.';

/** Throttle scope for messages triggered by anonymous endpoints: the requester's address. */
function requesterScope(meta: RequestMeta): string {
  return `ip:${limitKeyOf(meta.ip)}`;
}

/** Sends in the background; a failure is logged and never changes the response. */
function sendLater(ctx: AuthContext, what: string, send: () => Promise<void>): void {
  send().catch((error: unknown) => {
    const status = error instanceof AppError ? error.statusCode : undefined;
    ctx.log.warn({ what, status, err: status ? undefined : error }, 'background message was not sent');
  });
}

export async function findUserByEmail(db: DbOrTx, email: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return user;
}

/** The account that owns a number, or is in the middle of verifying it. */
async function findUserByPhone(db: DbOrTx, phone: string): Promise<User | undefined> {
  const [owner] = await db.select().from(users).where(eq(users.phone, phone)).limit(1);
  if (owner) return owner;
  const [pending] = await db
    .select({ user: users })
    .from(verificationCodes)
    .innerJoin(users, eq(users.id, verificationCodes.userId))
    .where(and(eq(verificationCodes.purpose, 'phone_verify'), eq(verificationCodes.target, phone)))
    .limit(1);
  return pending?.user;
}

/** True when another account owns the number or is verifying it. */
export async function isPhoneTaken(db: DbOrTx, phone: string, exceptUserId?: string): Promise<boolean> {
  const other = await findUserByPhone(db, phone);
  return other !== undefined && other.id !== exceptUserId;
}

/**
 * Removes accounts that never finished verification and whose time is up, so an
 * abandoned sign-up does not keep someone's email or number out of reach. The periodic
 * job does the same for all of them; this covers the moment between two runs.
 */
async function purgeLapsedAccounts(tx: DbOrTx, now: Date, email: string, phone: string): Promise<void> {
  const holdingPhone = tx
    .select({ id: verificationCodes.userId })
    .from(verificationCodes)
    .where(and(eq(verificationCodes.purpose, 'phone_verify'), eq(verificationCodes.target, phone)));
  await tx
    .delete(users)
    .where(and(lt(users.unverifiedExpiresAt, now), or(eq(users.email, email), inArray(users.id, holdingPhone))));
}

/** Deletes every unverified account past its deadline. Run periodically. */
export async function deleteLapsedAccounts(db: Db, now: Date = new Date()): Promise<number> {
  const removed = await db.delete(users).where(lt(users.unverifiedExpiresAt, now)).returning({ id: users.id });
  return removed.length;
}

/* ---------- registration ---------- */

const registrationHash = (secret: string, token: string): string =>
  createHmac('sha256', `registration:${secret}`).update(token).digest('hex');

/**
 * Ties an unfinished account to the browser making this request. Verification codes
 * arrive by email and SMS, where anyone who registered the address can make them
 * arrive: the code proves the inbox, this token proves which registration it is for.
 * Without it, someone could register a stranger's address with their own password,
 * wait for the stranger to enter the code, and own the verified account.
 */
async function bindRegistration(ctx: AuthContext, db: DbOrTx, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db
    .update(users)
    .set({ registrationTokenHash: registrationHash(ctx.env.AUTH_SECRET, token) })
    .where(eq(users.id, userId));
  return token;
}

/** True when the caller's browser is the one the unfinished account is tied to. */
function holdsRegistration(ctx: AuthContext, user: User, token: string | undefined): boolean {
  if (!token || !user.registrationTokenHash) return false;
  const expected = Buffer.from(user.registrationTokenHash, 'hex');
  const given = Buffer.from(registrationHash(ctx.env.AUTH_SECRET, token), 'hex');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * True for an account whose email nobody confirmed and that has nothing else to its
 * name: a registration that was started and can be started again by anyone.
 */
const isUnclaimed = (user: User): boolean =>
  !user.isEmailVerified && !user.deletedAt && user.role === 'user' && user.status === 'ACTIVE' && !user.totpEnabledAt;

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  phone: string;
  language?: Language;
}

export async function register(ctx: AuthContext, input: RegisterInput, meta: RequestMeta): Promise<AuthReply> {
  const now = new Date();
  // Hashed before looking anything up, so a taken email costs the same time as a new one.
  const passwordHash = await hashPassword(input.password);
  const language = input.language ?? 'he';
  const scope = requesterScope(meta);

  type Outcome = { existing: User } | { emailCode: string; phoneCode: string; registrationToken: string };
  let outcome: Outcome;
  const unverifiedExpiresAt = new Date(now.getTime() + UNVERIFIED_ACCOUNT_TTL_HOURS * 60 * 60_000);
  try {
    outcome = await ctx.db.transaction(async (tx): Promise<Outcome> => {
      await purgeLapsedAccounts(tx, now, input.email, input.phone);
      const existing = await findUserByEmail(tx, input.email);
      // The phone is checked before the email decides anything. The other way round, a
      // number already in use answered differently for a registered email and a free
      // one, which told the asker which emails have accounts.
      if (await isPhoneTaken(tx, input.phone, existing?.id)) throw PHONE_IN_USE();
      if (existing && !isUnclaimed(existing)) return { existing };

      if (existing) {
        // Nobody has proved they own this address yet, so whoever registers it now
        // starts over: the earlier password, phone and codes are gone. Otherwise the
        // first to type an address could leave their own password on it.
        await tx
          .update(users)
          .set({
            name: input.name,
            passwordHash,
            preferredLanguage: language,
            phone: null,
            isPhoneVerified: false,
            termsAcceptedAt: now,
            termsVersion: ctx.env.TERMS_VERSION,
            tokenVersion: existing.tokenVersion + 1,
            unverifiedExpiresAt,
          })
          .where(eq(users.id, existing.id));
        await tx.delete(sessions).where(eq(sessions.userId, existing.id));
        const base = { userId: existing.id, secret: ctx.env.AUTH_SECRET, now };
        return {
          emailCode: await issueCode(tx, { ...base, purpose: 'email_verify' }),
          phoneCode: await issueCode(tx, { ...base, purpose: 'phone_verify', target: input.phone }),
          registrationToken: await bindRegistration(ctx, tx, existing.id),
        };
      }

      const [user] = await tx
        .insert(users)
        .values({
          name: input.name,
          email: input.email,
          passwordHash,
          preferredLanguage: language,
          // Registering takes accepting the terms; which version is kept with the account.
          termsAcceptedAt: now,
          termsVersion: ctx.env.TERMS_VERSION,
          unverifiedExpiresAt,
        })
        .returning();
      const base = { userId: user!.id, secret: ctx.env.AUTH_SECRET, now };
      return {
        emailCode: await issueCode(tx, { ...base, purpose: 'email_verify' }),
        phoneCode: await issueCode(tx, { ...base, purpose: 'phone_verify', target: input.phone }),
        registrationToken: await bindRegistration(ctx, tx, user!.id),
      };
    });
  } catch (error) {
    // Two sign-ups for the same email at once: the loser is told what any repeat is told.
    if (!isUniqueViolation(error, 'users_email_key')) throw error;
    const existing = await findUserByEmail(ctx.db, input.email);
    if (!existing) throw error;
    outcome = { existing };
  }

  if ('existing' in outcome) {
    // The owner of the address learns about it by email; the caller learns nothing.
    const { email, preferredLanguage } = outcome.existing;
    sendLater(ctx, 'already-registered notice', () =>
      ctx.delivery.email(scope, noticeEmail('already_registered', preferredLanguage, email))
    );
  } else {
    const { emailCode, phoneCode } = outcome;
    sendLater(ctx, 'verification email', () =>
      ctx.delivery.email(scope, codeEmail('verify_email', language, input.email, emailCode))
    );
    sendLater(ctx, 'verification sms', () =>
      ctx.delivery.sms(scope, input.phone, smsText('phone_verify', language, phoneCode))
    );
  }

  return {
    body: {
      ok: true,
      emailQueued: true,
      message: 'Account created. Verification email sent.',
      requiresVerification: true,
      email: input.email,
    },
    ...('registrationToken' in outcome ? { registrationToken: outcome.registrationToken } : {}),
  };
}

/* ---------- sign-in ---------- */

/** What a sign-in answers, instead of a session, for an account with two-step sign-in on. */
function secondStep(ctx: AuthContext, user: User): AuthReply {
  return { body: { requiresTwoFactor: true, challenge: issueChallenge(ctx.env.AUTH_SECRET, user) } };
}

function assertVerified(user: User): void {
  if (user.isEmailVerified && user.isPhoneVerified) return;
  if (!user.isEmailVerified && user.isPhoneVerified) {
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Check your email for the verification code.');
  }
  if (user.isEmailVerified && !user.isPhoneVerified) {
    throw new AppError(403, 'PHONE_NOT_VERIFIED', 'Check your phone for the verification code.');
  }
  throw new AppError(403, 'ACCOUNT_NOT_VERIFIED', 'Verify your email and phone to activate your account.');
}

export async function login(
  ctx: AuthContext,
  input: { email: string; password: string },
  meta: RequestMeta
): Promise<AuthReply> {
  const found = await findUserByEmail(ctx.db, input.email);
  const user = found && !found.deletedAt ? found : undefined;

  // The guess is counted before the password is looked at; a right one is given back.
  // An address with no account is counted as well, under a key made from the address:
  // if only real accounts ever locked, the lock itself would say which emails exist.
  await claimLoginAttempt(ctx.db, user?.id ?? `no-account:${input.email.trim().toLowerCase()}`, meta.ip);
  const valid = await verifyPassword(user?.passwordHash, input.password);
  if (!user || !valid) throw INVALID_CREDENTIALS();
  await clearLoginFailures(ctx.db, user.id, meta.ip);

  // Only someone who knows the password is told the account's state.
  if (user.status === 'BANNED') throw BANNED();
  try {
    assertVerified(user);
  } catch (error) {
    // Knowing the password is as good as having registered from this browser: it may
    // go on to enter the codes.
    if (error instanceof AppError) {
      throw Object.assign(error, { registrationToken: await bindRegistration(ctx, ctx.db, user.id) });
    }
    throw error;
  }

  // With two-step sign-in on, the password alone starts no session.
  if (user.totpEnabledAt) return secondStep(ctx, user);
  return { body: { user: toPublicUser(user, ctx.media) }, session: await createSession(ctx.db, user, meta) };
}

/** The account a confirmed number belongs to. A number still being verified signs nobody in. */
async function findUserByConfirmedPhone(db: DbOrTx, phone: string): Promise<User | undefined> {
  const [owner] = await db
    .select()
    .from(users)
    .where(and(eq(users.phone, phone), eq(users.isPhoneVerified, true)))
    .limit(1);
  return owner;
}

/** True for an account that may sign in with a code sent to its phone. */
const maySignInByPhone = (user: User | undefined): user is User =>
  user !== undefined && !user.deletedAt && user.status !== 'BANNED' && user.isEmailVerified && user.isPhoneVerified;

export async function requestPhoneLogin(ctx: AuthContext, phone: string, meta: RequestMeta): Promise<AuthReply> {
  const user = await findUserByConfirmedPhone(ctx.db, phone);
  // An unknown number, a banned account, an unfinished one: the same answer as
  // success, so the form says nothing about who has an account.
  if (!maySignInByPhone(user)) return { body: { message: GENERIC_PHONE_LOGIN } };

  const previous = await findCode(ctx.db, user.id, 'phone_login');
  assertResendCooldown(previous?.lastSentAt);
  const code = await issueCode(ctx.db, { userId: user.id, purpose: 'phone_login', secret: ctx.env.AUTH_SECRET });
  try {
    await ctx.delivery.sms(requesterScope(meta), phone, smsText('login_otp', user.preferredLanguage, code));
  } catch (error) {
    // A code nobody received must not stay valid, or count towards the cooldown.
    await restoreCode(ctx.db, previous, user.id, 'phone_login');
    throw error;
  }
  return { body: { message: GENERIC_PHONE_LOGIN } };
}

export async function verifyPhoneLogin(
  ctx: AuthContext,
  input: { phone: string; code: string },
  meta: RequestMeta
): Promise<AuthReply> {
  const user = await findUserByConfirmedPhone(ctx.db, input.phone);
  if (!maySignInByPhone(user)) throw GENERIC_CODE_ERROR();

  await consumeCode(ctx.db, {
    userId: user.id,
    purpose: 'phone_login',
    code: input.code,
    secret: ctx.env.AUTH_SECRET,
    missingMessage: 'No pending login code. Request a new code.',
  });
  // A code sent to the phone is one step; an account with two-step sign-in needs the other too.
  if (user.totpEnabledAt) return secondStep(ctx, user);
  return { body: { user: toPublicUser(user, ctx.media) }, session: await createSession(ctx.db, user, meta) };
}

/* ---------- verification after registration ---------- */

/** Signs the user in once both channels are verified; otherwise says what is still missing. */
async function verificationReply(ctx: AuthContext, user: User, message: string, meta: RequestMeta): Promise<AuthReply> {
  if (user.isEmailVerified && user.isPhoneVerified) {
    await ctx.db.update(users).set({ registrationTokenHash: null }).where(eq(users.id, user.id));
    if (user.status === 'BANNED') throw BANNED();
    return { body: { message, user: toPublicUser(user, ctx.media) }, session: await createSession(ctx.db, user, meta) };
  }
  return {
    body: {
      message,
      requiresVerification: true,
      isEmailVerified: user.isEmailVerified,
      isPhoneVerified: user.isPhoneVerified,
    },
  };
}

export async function verifyEmail(
  ctx: AuthContext,
  input: { email: string; code: string },
  meta: RequestMeta,
  registrationToken?: string
): Promise<AuthReply> {
  const user = await findUserByEmail(ctx.db, input.email);
  // An unknown address, one already confirmed, a browser that did not start this
  // registration: one answer for all, which says nothing about the address.
  if (!user || user.isEmailVerified || !holdsRegistration(ctx, user, registrationToken)) throw GENERIC_CODE_ERROR();

  await consumeCode(ctx.db, {
    userId: user.id,
    purpose: 'email_verify',
    code: input.code,
    secret: ctx.env.AUTH_SECRET,
    missingMessage: 'No verification request found. Request a new code.',
  });
  const [updated] = await ctx.db
    .update(users)
    .set({
      isEmailVerified: true,
      // Fully verified accounts are permanent.
      unverifiedExpiresAt: sql`case when ${users.isPhoneVerified} then null else ${users.unverifiedExpiresAt} end`,
    })
    .where(eq(users.id, user.id))
    .returning();
  return verificationReply(ctx, updated!, 'Email verified successfully.', meta);
}

export async function verifyPhone(
  ctx: AuthContext,
  input: { email: string; code: string },
  meta: RequestMeta,
  registrationToken?: string
): Promise<AuthReply> {
  const user = await findUserByEmail(ctx.db, input.email);
  if (!user || user.isPhoneVerified || !holdsRegistration(ctx, user, registrationToken)) throw GENERIC_CODE_ERROR();

  // An expired row is kept: the resend endpoint reads the number from it.
  const used = await consumeCode(ctx.db, {
    userId: user.id,
    purpose: 'phone_verify',
    code: input.code,
    secret: ctx.env.AUTH_SECRET,
    keepOnExpiry: true,
    missingMessage: 'No phone verification request found. Request a new code.',
  });
  const updated = await confirmPhone(ctx.db, user.id, used.target);
  return verificationReply(ctx, updated, 'Phone verified successfully.', meta);
}

/** Puts a confirmed number on the account. */
export async function confirmPhone(db: Db, userId: string, phone: string | null): Promise<User> {
  if (!phone) throw new AppError(400, 'NO_PENDING_CODE', 'No phone verification request found. Request a new code.');
  try {
    const [updated] = await db
      .update(users)
      .set({
        phone,
        isPhoneVerified: true,
        unverifiedExpiresAt: sql`case when ${users.isEmailVerified} then null else ${users.unverifiedExpiresAt} end`,
      })
      .where(eq(users.id, userId))
      .returning();
    return updated!;
  } catch (error) {
    if (isUniqueViolation(error, 'users_phone_key')) throw PHONE_IN_USE();
    throw error;
  }
}

const GENERIC_EMAIL_RESEND = 'If an account exists, you will receive a verification email shortly.';

export async function resendVerification(
  ctx: AuthContext,
  email: string,
  meta: RequestMeta,
  registrationToken?: string
): Promise<AuthReply> {
  const user = await findUserByEmail(ctx.db, email);
  if (!user || user.isEmailVerified || !holdsRegistration(ctx, user, registrationToken)) {
    return { body: { message: GENERIC_EMAIL_RESEND } };
  }

  const previous = await findCode(ctx.db, user.id, 'email_verify');
  assertResendCooldown(previous?.lastSentAt);
  const code = await issueCode(ctx.db, { userId: user.id, purpose: 'email_verify', secret: ctx.env.AUTH_SECRET });
  try {
    await ctx.delivery.email(requesterScope(meta), codeEmail('verify_email', user.preferredLanguage, user.email, code));
  } catch (error) {
    await restoreCode(ctx.db, previous, user.id, 'email_verify');
    throw error;
  }
  return { body: { message: GENERIC_EMAIL_RESEND } };
}

export async function resendPhoneVerification(
  ctx: AuthContext,
  email: string,
  meta: RequestMeta,
  registrationToken?: string
): Promise<AuthReply> {
  const user = await findUserByEmail(ctx.db, email);
  if (!user || user.isPhoneVerified || !holdsRegistration(ctx, user, registrationToken)) {
    return { body: { message: GENERIC_PHONE_RESEND } };
  }

  const previous = await findCode(ctx.db, user.id, 'phone_verify');
  const phone = previous?.target;
  if (!phone) return { body: { message: GENERIC_PHONE_RESEND } };
  assertResendCooldown(previous.lastSentAt);
  const code = await issueCode(ctx.db, {
    userId: user.id,
    purpose: 'phone_verify',
    target: phone,
    secret: ctx.env.AUTH_SECRET,
  });
  try {
    await ctx.delivery.sms(requesterScope(meta), phone, smsText('phone_verify', user.preferredLanguage, code));
  } catch (error) {
    await restoreCode(ctx.db, previous, user.id, 'phone_verify');
    throw error;
  }
  return { body: { message: GENERIC_PHONE_RESEND } };
}

/* ---------- password reset ---------- */

export async function requestPasswordReset(
  ctx: AuthContext,
  email: string,
  meta: RequestMeta,
  now: Date = new Date()
): Promise<AuthReply> {
  const user = await findUserByEmail(ctx.db, email);
  const previous = user ? await findCode(ctx.db, user.id, 'password_reset') : undefined;
  // Asked again within the cooldown: the code already sent stays as it is. Without
  // this, every request would hand out a fresh code with a fresh set of guesses.
  const cooledDown = !previous || now.getTime() - previous.lastSentAt.getTime() >= RESEND_COOLDOWN_SECONDS * 1000;
  if (user && !user.deletedAt && user.passwordHash && cooledDown) {
    const code = await issueCode(ctx.db, { userId: user.id, purpose: 'password_reset', secret: ctx.env.AUTH_SECRET });
    sendLater(ctx, 'password reset email', () =>
      ctx.delivery.email(requesterScope(meta), codeEmail('password_reset', user.preferredLanguage, user.email, code))
    );
  }
  return { body: { message: GENERIC_RESET } };
}

export async function resetPassword(
  ctx: AuthContext,
  input: { email: string; code: string; newPassword: string }
): Promise<AuthReply> {
  const invalid = 'Invalid or expired reset code.';
  const user = await findUserByEmail(ctx.db, input.email);
  if (!user || user.deletedAt) throw new AppError(400, 'INVALID_CODE', invalid);

  await consumeCode(ctx.db, {
    userId: user.id,
    purpose: 'password_reset',
    code: input.code,
    secret: ctx.env.AUTH_SECRET,
    missingMessage: invalid,
  });
  const passwordHash = await hashPassword(input.newPassword);

  await ctx.db.transaction(async (tx) => {
    await tx
      .update(users)
      .set(
        user.isEmailVerified
          ? { passwordHash }
          : // The code proves control of an email that was never verified, so the phone
            // on this account was attached by someone who could not prove the email was
            // theirs. Drop it, or the phone login would let that person back in.
            { passwordHash, phone: null, isPhoneVerified: false }
      )
      .where(eq(users.id, user.id));
    if (!user.isEmailVerified) {
      await deleteCode(tx, user.id, 'phone_verify');
      await deleteCode(tx, user.id, 'phone_login');
    }
    // A change that was waiting for its code would otherwise put the old-session
    // holder's chosen password back.
    await deleteCode(tx, user.id, 'password_change');
    // Whoever held a session before the reset, including whoever made it necessary,
    // is signed out.
    await revokeAllSessions(tx, user.id);
  });

  sendLater(ctx, 'password-changed notice', () =>
    ctx.delivery.email(`user:${user.id}`, noticeEmail('password_changed', user.preferredLanguage, user.email))
  );
  return { body: { message: 'Password reset successfully. You can now sign in.' } };
}

/** Other accounts using this email. */
export async function isEmailTaken(db: DbOrTx, email: string, exceptUserId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email), ne(users.id, exceptUserId)))
    .limit(1);
  return row !== undefined;
}
