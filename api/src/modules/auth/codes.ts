/**
 * The one implementation of "send a 6-digit code, then check it", shared by email
 * and phone verification, phone login, password reset, and email / password change.
 */
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { CODE_EXPIRATION_MINUTES, MAX_CODE_ATTEMPTS, RESEND_COOLDOWN_SECONDS } from '@shared';
import type { Db, DbOrTx } from '../../db/client.ts';
import { verificationCodes, type VerificationCode, type VerificationPurpose } from '../../db/schema.ts';
import { AppError, isUniqueViolation } from '../../http/errors.ts';
import { claimLoginAttempt, clearLoginFailures } from './throttle.ts';

/**
 * Wrong codes an account may enter for one purpose before a pause, counted across
 * codes: two codes' worth. A single code still stops at MAX_CODE_ATTEMPTS.
 */
export const ACCOUNT_CODE_GUESSES = MAX_CODE_ATTEMPTS * 2;

export function generateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/**
 * A 6-digit code has only a million values, so a plain hash could be reversed by
 * anyone holding a copy of the table. Keying the hash with a server secret means the
 * table alone is not enough. Purpose and user are mixed in so a code cannot be
 * replayed for another flow or account.
 */
function hashCode(secret: string, purpose: VerificationPurpose, userId: string, code: string): string {
  return createHmac('sha256', secret).update(`${purpose}:${userId}:${code}`).digest('hex');
}

export interface IssueCodeInput {
  userId: string;
  purpose: VerificationPurpose;
  secret: string;
  target?: string | null;
  newPasswordHash?: string | null;
  now?: Date;
}

/**
 * Stores a fresh code for the user and purpose, replacing any earlier one, and
 * returns the plain code for delivery.
 * @throws AppError 409 PHONE_IN_USE when another account is already verifying that number.
 */
export async function issueCode(db: DbOrTx, input: IssueCodeInput): Promise<string> {
  const now = input.now ?? new Date();
  const code = generateCode();
  const row = {
    target: input.target ?? null,
    codeHash: hashCode(input.secret, input.purpose, input.userId, code),
    newPasswordHash: input.newPasswordHash ?? null,
    attempts: 0,
    expiresAt: new Date(now.getTime() + CODE_EXPIRATION_MINUTES * 60_000),
    lastSentAt: now,
  };
  try {
    await db
      .insert(verificationCodes)
      .values({ userId: input.userId, purpose: input.purpose, ...row })
      .onConflictDoUpdate({ target: [verificationCodes.userId, verificationCodes.purpose], set: row });
  } catch (error) {
    if (isUniqueViolation(error, 'verification_codes_pending_phone_key')) {
      throw new AppError(409, 'PHONE_IN_USE', 'Phone number is already in use');
    }
    throw error;
  }
  return code;
}

export async function findCode(
  db: DbOrTx,
  userId: string,
  purpose: VerificationPurpose
): Promise<VerificationCode | undefined> {
  const [row] = await db
    .select()
    .from(verificationCodes)
    .where(and(eq(verificationCodes.userId, userId), eq(verificationCodes.purpose, purpose)))
    .limit(1);
  return row;
}

export async function deleteCode(db: DbOrTx, userId: string, purpose: VerificationPurpose): Promise<void> {
  await db
    .delete(verificationCodes)
    .where(and(eq(verificationCodes.userId, userId), eq(verificationCodes.purpose, purpose)));
}

/** Puts back the row a newly issued code replaced, when its message could not be sent. */
export async function restoreCode(
  db: DbOrTx,
  previous: VerificationCode | undefined,
  userId: string,
  purpose: VerificationPurpose
) {
  if (!previous) return deleteCode(db, userId, purpose);
  const values = {
    target: previous.target,
    codeHash: previous.codeHash,
    newPasswordHash: previous.newPasswordHash,
    attempts: previous.attempts,
    expiresAt: previous.expiresAt,
    lastSentAt: previous.lastSentAt,
  };
  await db
    .update(verificationCodes)
    .set(values)
    .where(and(eq(verificationCodes.userId, userId), eq(verificationCodes.purpose, purpose)));
}

/** @throws AppError 429 while the resend cooldown is still running. */
export function assertResendCooldown(lastSentAt: Date | undefined, now: Date = new Date()): void {
  if (!lastSentAt) return;
  const elapsed = Math.floor((now.getTime() - lastSentAt.getTime()) / 1000);
  if (elapsed < RESEND_COOLDOWN_SECONDS) {
    const retryAfter = RESEND_COOLDOWN_SECONDS - elapsed;
    throw new AppError(429, 'RESEND_COOLDOWN', `Please wait ${retryAfter} seconds before requesting a new code.`, {
      retryAfter,
    });
  }
}

export interface ConsumeCodeInput {
  userId: string;
  purpose: VerificationPurpose;
  code: string;
  secret: string;
  now?: Date;
  /** Keep an expired row (phone verification needs its number for the resend). */
  keepOnExpiry?: boolean;
  /** Message when nothing is pending. */
  missingMessage?: string;
}

/**
 * Checks a submitted code. On a match the pending row is deleted and returned, so a
 * code works once.
 *
 * The attempt is counted by an atomic UPDATE before the code is compared. Counting
 * after the comparison would let a burst of simultaneous guesses all be compared
 * before any of them was counted, which defeats the attempt limit.
 *
 * @throws AppError 400 nothing pending or wrong code, 410 expired, 429 attempts used up.
 */
export async function consumeCode(db: Db, input: ConsumeCodeInput): Promise<VerificationCode> {
  const now = input.now ?? new Date();
  const mine = and(eq(verificationCodes.userId, input.userId), eq(verificationCodes.purpose, input.purpose));
  // A code allows five guesses, but asking for a new code would hand out five more.
  // This allowance belongs to the account and survives a new code.
  const scope = `code:${input.purpose}`;
  await claimLoginAttempt(db, input.userId, scope, now, ACCOUNT_CODE_GUESSES);

  const [claimed] = await db
    .update(verificationCodes)
    .set({ attempts: sql`${verificationCodes.attempts} + 1` })
    .where(and(mine, gt(verificationCodes.expiresAt, now), lt(verificationCodes.attempts, MAX_CODE_ATTEMPTS)))
    .returning();

  if (!claimed) {
    const existing = await findCode(db, input.userId, input.purpose);
    if (!existing) {
      throw new AppError(400, 'NO_PENDING_CODE', input.missingMessage ?? 'No pending request. Request a new code.');
    }
    if (existing.expiresAt <= now) {
      if (!input.keepOnExpiry) await deleteCode(db, input.userId, input.purpose);
      throw new AppError(410, 'CODE_EXPIRED', 'Verification code expired. Request a new code.');
    }
    throw new AppError(429, 'CODE_ATTEMPTS_EXCEEDED', 'Maximum verification attempts exceeded. Request a new code.');
  }

  const expected = Buffer.from(claimed.codeHash, 'hex');
  const given = Buffer.from(hashCode(input.secret, input.purpose, input.userId, input.code), 'hex');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    const remaining = MAX_CODE_ATTEMPTS - claimed.attempts;
    if (remaining <= 0) {
      throw new AppError(429, 'CODE_ATTEMPTS_EXCEEDED', 'Maximum verification attempts exceeded. Request a new code.');
    }
    throw new AppError(400, 'INVALID_CODE', `Invalid verification code. ${remaining} attempt(s) remaining.`, {
      attemptsRemaining: remaining,
    });
  }

  // Deleting by id makes the code single-use even if two correct submissions race.
  const [used] = await db.delete(verificationCodes).where(eq(verificationCodes.id, claimed.id)).returning();
  if (!used) throw new AppError(400, 'INVALID_CODE', 'Invalid verification code.');
  await clearLoginFailures(db, input.userId, scope);
  return used;
}

/** Removes codes that expired more than a day ago. Run periodically. */
export async function deleteStaleCodes(db: Db, now: Date = new Date()): Promise<void> {
  await db.delete(verificationCodes).where(lt(verificationCodes.expiresAt, new Date(now.getTime() - 24 * 60 * 60_000)));
}
