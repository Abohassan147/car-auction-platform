import { hash, verify } from '@node-rs/argon2';

/**
 * Argon2id at the OWASP baseline (19 MiB, 2 passes, 1 lane). The parameters are
 * stored inside each hash, so raising them later does not invalidate old passwords.
 */
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

let dummyHash: Promise<string> | undefined;

/**
 * Checks a password against a stored hash. With no stored hash (unknown account) it
 * still does a full verification against a throwaway hash, so the response time does
 * not tell an attacker whether the email has an account.
 */
export async function verifyPassword(storedHash: string | null | undefined, password: string): Promise<boolean> {
  if (!storedHash) {
    dummyHash ??= hashPassword('not-a-real-password');
    await verify(await dummyHash, password).catch(() => false);
    return false;
  }
  // A malformed stored hash is a failed login, not a server error.
  return verify(storedHash, password).catch(() => false);
}
