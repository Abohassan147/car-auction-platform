/**
 * Abuse limits kept in PostgreSQL so they hold across every API instance and survive
 * a restart: the failed-login lock and the pacing of outgoing emails and SMS.
 */
import { createHash } from 'node:crypto';
import { eq, inArray, lt } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.ts';
import { throttles } from '../../db/schema.ts';
import { limitKeyOf } from '../../http/address.ts';
import { AppError } from '../../http/errors.ts';

type ThrottleRow = typeof throttles.$inferSelect;

/** Keys are hashed so the table holds no addresses, emails or phone numbers. */
function throttleKey(...parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

/** Locks the row for a key, creating it if needed. A row past its expiry reads as empty. */
async function lockRow(tx: Tx, key: string, now: Date): Promise<ThrottleRow> {
  await tx.insert(throttles).values({ key, hits: 0, windowStartedAt: now, expiresAt: now }).onConflictDoNothing();
  const [row] = await tx.select().from(throttles).where(eq(throttles.key, key)).for('update');
  if (!row || row.expiresAt <= now) return { key, hits: 0, windowStartedAt: now, blockedUntil: null, expiresAt: now };
  return row;
}

async function saveRow(tx: Tx, row: ThrottleRow): Promise<void> {
  const { key, ...values } = row;
  await tx.update(throttles).set(values).where(eq(throttles.key, key));
}

/* ---------- failed logins ---------- */

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCK_MINUTES = 15;
/** A failure streak that goes quiet for this long is forgotten. */
const LOGIN_STREAK_TTL_MS = 60 * 60_000;

/**
 * The lock is per (account, requester address). Locking the account itself would let
 * anyone who knows a victim's email keep them locked out; this way the guessing
 * source is stopped while the owner, on another network, can still sign in.
 */
function loginKey(userId: string, ip: string | undefined): string {
  return throttleKey('login', userId, limitKeyOf(ip));
}

/**
 * A second, much higher ceiling per account, whatever the addresses: guessing spread
 * over a botnet is stopped by it, while a few wrong passwords from a stranger are far
 * from locking the owner out.
 */
export const ACCOUNT_MAX_FAILED_ATTEMPTS = 50;
const accountKey = (userId: string): string => throttleKey('login-account', userId);

const locked = (until: Date, now: Date): AppError => {
  const minutes = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000));
  return new AppError(429, 'LOGIN_LOCKED', `Too many failed attempts. Please try again in ${minutes} minute(s).`, {
    retryAfter: minutes * 60,
  });
};

/**
 * Takes one guess from the allowance, before the secret is compared. Checking the
 * lock and counting the guess are one step under a row lock: a burst of simultaneous
 * guesses is counted one by one, so it cannot slip past the limit together.
 * A correct guess gives the allowance back (`clearLoginFailures`).
 *
 * @param scope - the requester's address, or the name of an account-wide check
 * ("two-factor", "code:password_reset").
 * @throws AppError 429 while the account is locked for this requester, or for everyone.
 */
export async function claimLoginAttempt(
  db: Db,
  userId: string,
  scope: string | undefined,
  now = new Date(),
  max = LOGIN_MAX_FAILED_ATTEMPTS
) {
  await db.transaction(async (tx) => {
    // Always the account row first, so two claims cannot lock the pair in opposite order.
    const account = await lockRow(tx, accountKey(userId), now);
    const pair = await lockRow(tx, loginKey(userId, scope), now);
    for (const row of [account, pair]) {
      if (row.blockedUntil && row.blockedUntil > now) throw locked(row.blockedUntil, now);
    }
    const next = (row: ThrottleRow, max: number): ThrottleRow => {
      // A lock that has run out starts a fresh streak.
      const hits = (row.blockedUntil && row.blockedUntil <= now ? 0 : row.hits) + 1;
      return {
        ...row,
        hits,
        // The guess that uses the allowance up is still made; the next one is refused.
        blockedUntil: hits >= max ? new Date(now.getTime() + LOGIN_LOCK_MINUTES * 60_000) : null,
        expiresAt: new Date(now.getTime() + LOGIN_STREAK_TTL_MS),
      };
    };
    await saveRow(tx, next(account, ACCOUNT_MAX_FAILED_ATTEMPTS));
    await saveRow(tx, next(pair, max));
  });
}

export async function clearLoginFailures(db: Db, userId: string, ip: string | undefined): Promise<void> {
  await db.delete(throttles).where(inArray(throttles.key, [loginKey(userId, ip), accountKey(userId)]));
}

/* ---------- outgoing messages ---------- */

export type MessageChannel = 'email' | 'sms';

/**
 * Wait required before send n+1 to the same recipient by the same requester, within
 * a 24-hour window: at once, then 2, 5 and 10 minutes, then an hour between sends.
 */
const SEND_SCHEDULE_MS = [0, 2 * 60_000, 5 * 60_000, 10 * 60_000];
const SEND_FALLBACK_MS = 60 * 60_000;
const SEND_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Ceiling on all sends per minute, whatever the recipient. It bounds the bill if
 * someone finds a way to make the platform send messages in bulk (SMS pumping).
 */
export const GLOBAL_SENDS_PER_MINUTE: Record<MessageChannel, number> = { email: 120, sms: 30 };

export interface SendSlot {
  /** Gives the slot back when the message could not be sent, so a retry is not penalised. */
  release: () => Promise<void>;
}

function formatDelay(seconds: number): string {
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * Reserves the right to send one message.
 *
 * @param scope who is asking (`ip:…` for anonymous endpoints, `user:…` otherwise).
 *   It is part of the key, so one caller cannot use up another person's allowance
 *   for the same recipient.
 * @throws AppError 429 when the requester must wait or the global ceiling is reached.
 */
export async function takeSendSlot(
  db: Db,
  channel: MessageChannel,
  scope: string,
  recipient: string,
  now: Date = new Date()
): Promise<SendSlot> {
  const globalKey = throttleKey('send', channel, 'global');
  const recipientKey = throttleKey('send', channel, scope, recipient.trim().toLowerCase());

  await db.transaction(async (tx) => {
    // Always the global row first, so two sends cannot lock the pair in opposite order.
    const global = await lockRow(tx, globalKey, now);
    const mine = await lockRow(tx, recipientKey, now);

    if (mine.blockedUntil && mine.blockedUntil > now) {
      const retryAfter = Math.ceil((mine.blockedUntil.getTime() - now.getTime()) / 1000);
      throw new AppError(
        429,
        'SEND_RATE_LIMITED',
        `Too many messages sent to this ${channel === 'email' ? 'address' : 'number'}. Please wait ${formatDelay(retryAfter)} before requesting again.`,
        { retryAfter }
      );
    }
    if (global.hits >= GLOBAL_SENDS_PER_MINUTE[channel]) {
      const retryAfter = Math.max(1, Math.ceil((global.expiresAt.getTime() - now.getTime()) / 1000));
      throw new AppError(429, 'SEND_RATE_LIMITED', `Message service is busy. Please wait ${retryAfter} seconds.`, {
        retryAfter,
      });
    }

    const attempts = mine.hits + 1;
    const delay = attempts <= SEND_SCHEDULE_MS.length ? SEND_SCHEDULE_MS[attempts - 1]! : SEND_FALLBACK_MS;
    await saveRow(tx, {
      ...mine,
      hits: attempts,
      blockedUntil: new Date(now.getTime() + delay),
      expiresAt: new Date(mine.windowStartedAt.getTime() + SEND_WINDOW_MS),
    });
    await saveRow(tx, {
      ...global,
      hits: global.hits + 1,
      expiresAt: global.hits === 0 ? new Date(now.getTime() + 60_000) : global.expiresAt,
    });
  });

  return {
    release: async () => {
      await db.transaction(async (tx) => {
        const global = await lockRow(tx, globalKey, now);
        const mine = await lockRow(tx, recipientKey, now);
        if (mine.hits > 0) await saveRow(tx, { ...mine, hits: mine.hits - 1, blockedUntil: null });
        if (global.hits > 0) await saveRow(tx, { ...global, hits: global.hits - 1 });
      });
    },
  };
}

/** Removes rows that no longer count. Run periodically. */
export async function deleteExpiredThrottles(db: Db, now: Date = new Date()): Promise<void> {
  await db.delete(throttles).where(lt(throttles.expiresAt, now));
}
