/**
 * The "are you a person" check on the pages bots go for: registering, signing in,
 * asking for a code. Cloudflare Turnstile does the judging in the visitor's browser
 * and hands the page a token; here the token is confirmed with Cloudflare.
 *
 * Without TURNSTILE_SECRET_KEY there is no check at all. With it, a missing or refused
 * token is refused; if Cloudflare cannot be reached the request is let through, since
 * the per-account and per-address limits still stand and an outage there must not
 * lock everyone out of signing in.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Env } from '../config/env.ts';

/** True when the token came from a real visit. */
export type CaptchaCheck = (token: string | undefined, ip?: string) => Promise<boolean>;

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 4_000;

/** The check TURNSTILE_SECRET_KEY turns on, or null when nothing is asked for. */
export function createCaptchaCheck(
  env: Env,
  log: FastifyBaseLogger,
  fetchImpl: typeof fetch = fetch
): CaptchaCheck | null {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) return null;
  return async (token, ip) => {
    if (!token || token.length > 2048) return false;
    try {
      const response = await fetchImpl(VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        log.warn({ status: response.status }, 'captcha provider answered with an error; request let through');
        return true;
      }
      const verdict = (await response.json()) as { success?: unknown };
      return verdict.success === true;
    } catch (error) {
      log.warn({ err: error }, 'captcha provider unreachable; request let through');
      return true;
    }
  };
}
