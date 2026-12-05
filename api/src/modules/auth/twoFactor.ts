/**
 * Signing in with a second step: a code from an authenticator app on top of the
 * password. Anyone can turn it on; administrators must (see ADMIN_2FA_REQUIRED).
 *
 * With it on, a correct password (or SMS code) does not start a session. It gets a
 * short-lived challenge, and the session starts when that challenge comes back with a
 * valid code. Lost the phone: each of the recovery codes shown at setup works once.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { sessions, totpRecoveryCodes, users, type User } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { readChallenge } from './challenge.ts';
import { verifyPassword } from './passwords.ts';
import { toPublicUser, type AuthContext, type AuthReply } from './service.ts';
import { createSession, type RequestMeta } from './sessions.ts';
import { claimLoginAttempt, clearLoginFailures } from './throttle.ts';
import { base32Encode, generateTotpSecret, openSecret, otpauthUrl, sealSecret, verifyTotp } from './totp.ts';

export const RECOVERY_CODE_COUNT = 8;
export const TOTP_ISSUER = 'Market Auction';
/**
 * Wrong codes are counted per account, wherever they come from: someone who has the
 * password must not get a fresh set of guesses from every new address.
 */
const THROTTLE_SCOPE = 'two-factor';

const INVALID_CODE = () => new AppError(400, 'INVALID_CODE', 'Invalid verification code.');
const sign = (secret: string, text: string): string =>
  createHmac('sha256', `two-factor:${secret}`).update(text).digest('base64url');
const hashRecoveryCode = (secret: string, code: string): string =>
  sign(secret, `recovery:${code.toUpperCase().replace(/[^A-Z2-7]/g, '')}`);

/* ---------- checking a code ---------- */

/**
 * Accepts a code from the app, or an unused recovery code, and records its use so
 * that neither works a second time.
 */
async function acceptSecondFactor(ctx: AuthContext, user: User, code: string, now: Date): Promise<boolean> {
  const secret = user.totpSecret ? openSecret(user.totpSecret, ctx.env.AUTH_SECRET) : null;
  if (!secret) return false;

  const step = verifyTotp(secret, code.trim(), now, user.totpLastStep);
  if (step !== null) {
    // Compare-and-set: of two requests carrying the same code, one gets through.
    const taken = await ctx.db
      .update(users)
      .set({ totpLastStep: step })
      .where(
        and(
          eq(users.id, user.id),
          user.totpLastStep === null ? isNull(users.totpLastStep) : eq(users.totpLastStep, user.totpLastStep)
        )
      )
      .returning({ id: users.id });
    return taken.length === 1;
  }

  const used = await ctx.db
    .update(totpRecoveryCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(totpRecoveryCodes.userId, user.id),
        eq(totpRecoveryCodes.codeHash, hashRecoveryCode(ctx.env.AUTH_SECRET, code)),
        isNull(totpRecoveryCodes.usedAt)
      )
    )
    .returning({ id: totpRecoveryCodes.id });
  return used.length === 1;
}

/** Checks a code with the wrong-guess limit applied. @throws AppError when wrong or locked. */
async function requireSecondFactor(ctx: AuthContext, user: User, code: string, now: Date): Promise<void> {
  await claimLoginAttempt(ctx.db, user.id, THROTTLE_SCOPE, now);
  if (!(await acceptSecondFactor(ctx, user, code, now))) throw INVALID_CODE();
  await clearLoginFailures(ctx.db, user.id, THROTTLE_SCOPE);
}

/* ---------- signing in ---------- */

/** The second step of a sign-in: the challenge from the first step and a code. */
export async function completeSignIn(
  ctx: AuthContext,
  input: { challenge: string; code: string },
  meta: RequestMeta,
  now: Date = new Date()
): Promise<AuthReply> {
  const challenge = readChallenge(ctx.env.AUTH_SECRET, input.challenge, now);
  if (!challenge) {
    throw new AppError(401, 'CHALLENGE_EXPIRED', 'Sign in again: the first step is too long ago.');
  }
  const [user] = await ctx.db.select().from(users).where(eq(users.id, challenge.userId));
  // A password change since the first step, a ban, a removed account: start over.
  if (!user || user.deletedAt || user.tokenVersion !== challenge.tokenVersion || !user.totpEnabledAt) {
    throw new AppError(401, 'CHALLENGE_EXPIRED', 'Sign in again: the first step is too long ago.');
  }
  if (user.status === 'BANNED') {
    throw new AppError(403, 'ACCOUNT_BANNED', 'Your account is banned and cannot access the system.');
  }
  await requireSecondFactor(ctx, user, input.code, now);
  return { body: { user: toPublicUser(user, ctx.media) }, session: await createSession(ctx.db, user, meta, now) };
}

/* ---------- turning it on and off ---------- */

async function requirePassword(user: User, password: string): Promise<void> {
  if (!(await verifyPassword(user.passwordHash, password))) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
  }
}

/**
 * Makes a new key for the user's authenticator app. Nothing changes about signing in
 * until `enable` proves the app really has it.
 */
export async function beginSetup(ctx: AuthContext, user: User, password: string) {
  await requirePassword(user, password);
  if (user.totpEnabledAt) {
    throw new AppError(
      409,
      'TWO_FACTOR_ALREADY_ON',
      'Two-step sign-in is already on. Turn it off first to set it up again.'
    );
  }
  const secret = generateTotpSecret();
  await ctx.db
    .update(users)
    .set({ totpSecret: sealSecret(secret, ctx.env.AUTH_SECRET), totpLastStep: null })
    .where(eq(users.id, user.id));
  return { secret, otpauthUrl: otpauthUrl(secret, user.email, TOTP_ISSUER) };
}

/**
 * Turns the second step on once a code from the app checks out. Returns the recovery
 * codes, which are shown this once, and signs the account out everywhere else.
 */
export async function enable(ctx: AuthContext, user: User, code: string, sessionId: string, now: Date = new Date()) {
  if (user.totpEnabledAt) throw new AppError(409, 'TWO_FACTOR_ALREADY_ON', 'Two-step sign-in is already on.');
  if (!user.totpSecret) throw new AppError(400, 'TWO_FACTOR_NOT_STARTED', 'Start the setup first.');
  await requireSecondFactor(ctx, user, code, now);

  const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const raw = base32Encode(randomBytes(7)).slice(0, 10);
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  await ctx.db.transaction(async (tx) => {
    await tx.update(users).set({ totpEnabledAt: now }).where(eq(users.id, user.id));
    await tx.delete(totpRecoveryCodes).where(eq(totpRecoveryCodes.userId, user.id));
    await tx
      .insert(totpRecoveryCodes)
      .values(
        recoveryCodes.map((value) => ({ userId: user.id, codeHash: hashRecoveryCode(ctx.env.AUTH_SECRET, value) }))
      );
    // Sessions opened with the password alone end here; this one stays.
    await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, sessionId)));
  });
  return { recoveryCodes };
}

/** Turns the second step off. Needs the password and a current code (or a recovery code). */
export async function disable(ctx: AuthContext, user: User, password: string, code: string, now: Date = new Date()) {
  if (!user.totpEnabledAt) throw new AppError(409, 'TWO_FACTOR_OFF', 'Two-step sign-in is not on.');
  await requirePassword(user, password);
  await requireSecondFactor(ctx, user, code, now);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null })
      .where(eq(users.id, user.id));
    await tx.delete(totpRecoveryCodes).where(eq(totpRecoveryCodes.userId, user.id));
  });
}

/** How many recovery codes the user has left. */
export async function recoveryCodesLeft(ctx: AuthContext, userId: string): Promise<number> {
  const rows = await ctx.db
    .select({ id: totpRecoveryCodes.id })
    .from(totpRecoveryCodes)
    .where(and(eq(totpRecoveryCodes.userId, userId), isNull(totpRecoveryCodes.usedAt)));
  return rows.length;
}
