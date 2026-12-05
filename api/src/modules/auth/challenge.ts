/**
 * The token between the two steps of a sign-in: proof, for a few minutes, that the
 * first step (the password, or an SMS code) was passed for an account. It starts no
 * session by itself.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { User } from '../../db/schema.ts';

export const CHALLENGE_TTL_MS = 5 * 60_000;

const sign = (secret: string, text: string): string =>
  createHmac('sha256', `two-factor-challenge:${secret}`).update(text).digest('base64url');

/** Proof, for a few minutes, that the first step was passed for this account. */
export function issueChallenge(
  secret: string,
  user: Pick<User, 'id' | 'tokenVersion'>,
  now: Date = new Date()
): string {
  const body = Buffer.from(
    JSON.stringify({ u: user.id, v: user.tokenVersion, e: now.getTime() + CHALLENGE_TTL_MS })
  ).toString('base64url');
  return `${body}.${sign(secret, body)}`;
}

export function readChallenge(
  secret: string,
  token: string,
  now: Date = new Date()
): { userId: string; tokenVersion: number } | null {
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(secret, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      u?: unknown;
      v?: unknown;
      e?: unknown;
    };
    if (typeof parsed.u !== 'string' || typeof parsed.v !== 'number' || typeof parsed.e !== 'number') return null;
    if (parsed.e <= now.getTime()) return null;
    return { userId: parsed.u, tokenVersion: parsed.v };
  } catch {
    return null;
  }
}
