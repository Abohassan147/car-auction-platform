/**
 * Server-side sessions.
 *
 * The browser gets a random 256-bit token in an httpOnly cookie, so page scripts
 * (and an XSS bug) cannot read it. The database keeps only the token's SHA-256.
 * Because the session lives in the database, signing out, a password change or an
 * admin ban ends it at once; a signed token would stay valid until it expired.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { Env } from '../../config/env.ts';
import type { Db, DbOrTx } from '../../db/client.ts';
import { sessions, users, type User } from '../../db/schema.ts';
import { recordTraces } from '../risk/traces.ts';

/** A session ends this long after sign-in, however active it is. */
export const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
/** A session unused for this long ends. */
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
/** last_seen_at is refreshed at most this often, to avoid a write on every request. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  /** The random id the client keeps in the browser and sends with its requests. */
  deviceId?: string;
}

export interface IssuedSession {
  token: string;
  expiresAt: Date;
}

export interface ResolvedSession {
  sessionId: string;
  user: User;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * In production the `__Host-` prefix makes browsers refuse the cookie unless it is
 * Secure, has Path=/ and no Domain, so a sibling subdomain cannot plant one.
 */
export function sessionCookieName(env: Env): string {
  return env.NODE_ENV === 'production' ? '__Host-ma_session' : 'ma_session';
}

export function sessionCookieOptions(env: Env) {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: env.SESSION_COOKIE_SAMESITE,
    path: '/',
  } as const;
}

export async function createSession(
  db: DbOrTx,
  user: Pick<User, 'id' | 'tokenVersion'>,
  meta: RequestMeta = {},
  now: Date = new Date()
): Promise<IssuedSession> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
  await db.insert(sessions).values({
    userId: user.id,
    tokenHash: hashToken(token),
    tokenVersion: user.tokenVersion,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 512) ?? null,
    lastSeenAt: now,
    expiresAt,
  });
  // Where the account signed in from, for the risk engine.
  await recordTraces(db, user.id, meta, now);
  return { token, expiresAt };
}

/** Looks a cookie token up. Returns null for anything that is not a live session. */
export async function resolveSession(db: Db, token: string, now: Date = new Date()): Promise<ResolvedSession | null> {
  // Tokens are 43 base64url characters; do not spend a query on anything else.
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        gt(sessions.expiresAt, now),
        gt(sessions.lastSeenAt, new Date(now.getTime() - SESSION_IDLE_MS)),
        eq(sessions.tokenVersion, users.tokenVersion),
        isNull(users.deletedAt)
      )
    )
    .limit(1);
  if (!row) return null;

  if (now.getTime() - row.session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.session.id));
  }
  return { sessionId: row.session.id, user: row.user };
}

/**
 * Which of these sessions are still good. A long-lived connection (a websocket) is
 * authenticated once when it opens, so it has to be checked again from time to time:
 * signing out, a password change or a ban must end it too.
 */
export async function liveSessionIds(db: Db, sessionIds: string[], now: Date = new Date()): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        inArray(sessions.id, sessionIds),
        gt(sessions.expiresAt, now),
        gt(sessions.lastSeenAt, new Date(now.getTime() - SESSION_IDLE_MS)),
        eq(sessions.tokenVersion, users.tokenVersion),
        isNull(users.deletedAt),
        ne(users.status, 'BANNED')
      )
    );
  return new Set(rows.map((row) => row.id));
}

export async function revokeSession(db: DbOrTx, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

/**
 * Ends every session of a user. Bumping tokenVersion as well covers a session row
 * that a concurrent sign-in inserts while the delete runs.
 * @returns the user's new tokenVersion, for issuing a fresh session.
 */
export async function revokeAllSessions(db: DbOrTx, userId: string): Promise<number> {
  const [row] = await db
    .update(users)
    .set({ tokenVersion: sql`${users.tokenVersion} + 1` })
    .where(eq(users.id, userId))
    .returning({ tokenVersion: users.tokenVersion });
  await db.delete(sessions).where(eq(sessions.userId, userId));
  return row?.tokenVersion ?? 0;
}

/** Removes sessions past their hard or idle limit. Run periodically. */
export async function deleteExpiredSessions(db: Db, now: Date = new Date()): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.delete(sessions).where(lt(sessions.lastSeenAt, new Date(now.getTime() - SESSION_IDLE_MS)));
}
