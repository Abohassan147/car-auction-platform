/**
 * Two-step sign-in, the requirement that administrators use it, the bot check on the
 * sign-in forms, and the recorded acceptance of the terms at registration.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { adminTwoFactorRequired } from '../src/config/env.ts';
import type { Database } from '../src/db/client.ts';
import { sessions, totpRecoveryCodes, users } from '../src/db/schema.ts';
import type { User } from '../src/db/schema.ts';
import { CHALLENGE_TTL_MS, issueChallenge, readChallenge } from '../src/modules/auth/challenge.ts';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  openSecret,
  otpauthUrl,
  sealSecret,
  totpCode,
  totpStep,
  verifyTotp,
} from '../src/modules/auth/totp.ts';
import { RECOVERY_CODE_COUNT } from '../src/modules/auth/twoFactor.ts';
import { createCaptchaCheck } from '../src/services/captcha.ts';
import {
  PASSWORD,
  PRODUCTION_SETTINGS,
  createHarness,
  makeAccount,
  signIn,
  testEnv,
  type Client,
  type Harness,
} from './support/app.ts';
import { makeAuction, makeCar, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;
let user: User;
let client: Client;

const SECRET = 'test-secret-test-secret-test-secret-0123';

beforeAll(async () => {
  database = openTestDatabase(20);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  await resetDatabase(database.db);
  h.clearMessages();
  user = await makeAccount(database.db, { phone: '+972501234567' });
  client = await signIn(h, user);
});

const userNow = async (id = user.id) => (await database.db.select().from(users).where(eq(users.id, id)))[0]!;
const codeNow = (secret: string, offsetSteps = 0) => totpCode(secret, totpStep(new Date()) + offsetSteps);

/** Sets two-step sign-in up through the routes, as the account page does. */
async function turnOn(who: Client = client) {
  const setup = (await who.post('/api/account/2fa/setup', { currentPassword: PASSWORD })).json();
  const enabled = await who.post('/api/account/2fa/enable', { code: codeNow(setup.secret) });
  return { secret: setup.secret as string, recoveryCodes: enabled.json().recoveryCodes as string[], enabled };
}

describe('the codes', () => {
  test('match the published test values', () => {
    // RFC 6238, appendix B: the key "12345678901234567890", six digits.
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const at = (seconds: number) => totpCode(secret, totpStep(new Date(seconds * 1000)));
    expect([at(59), at(1111111109), at(1111111111), at(1234567890), at(2000000000)]).toEqual([
      '287082',
      '081804',
      '050471',
      '005924',
      '279037',
    ]);
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(base32Decode('gezd gnbv-gy3t qojq').toString()).toBe('1234567890');
    expect(() => base32Decode('not base32!')).toThrow();
  });

  test('a code is good for its step and the ones beside it, and only once', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const now = new Date('2026-06-01T12:00:10Z');
    const step = totpStep(now);
    expect(verifyTotp(secret, totpCode(secret, step), now)).toBe(step);
    expect(verifyTotp(secret, totpCode(secret, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(secret, totpCode(secret, step - 2), now)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step + 2), now)).toBeNull();
    // Once a code was accepted, it and anything older is refused.
    expect(verifyTotp(secret, totpCode(secret, step), now, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step - 1), now, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step + 1), now, step)).toBe(step + 1);
    for (const bad of ['', '12345', '1234567', 'abcdef', ' 12345']) {
      expect(verifyTotp(secret, bad, now), bad).toBeNull();
    }
    expect(verifyTotp(generateTotpSecret(), totpCode(secret, step), now)).toBeNull();
  });

  test('the key is stored sealed and names its owner to the app', () => {
    const secret = generateTotpSecret();
    const sealed = sealSecret(secret, SECRET);
    expect(sealed).not.toContain(secret);
    expect(sealSecret(secret, SECRET)).not.toBe(sealed);
    expect(openSecret(sealed, SECRET)).toBe(secret);
    expect(openSecret(sealed, 'another-secret-another-secret-123456')).toBeNull();
    expect(openSecret(`${sealed.slice(0, -2)}xx`, SECRET)).toBeNull();
    expect(openSecret('nonsense', SECRET)).toBeNull();
    const url = new URL(otpauthUrl(secret, 'dana@mail.test', 'Market Auction'));
    expect(url.protocol).toBe('otpauth:');
    expect(decodeURIComponent(url.pathname)).toContain('Market Auction:dana@mail.test');
    expect(url.searchParams.get('secret')).toBe(secret);
    expect(url.searchParams.get('issuer')).toBe('Market Auction');
  });

  test('the token between the two steps is short-lived and cannot be forged', () => {
    const now = new Date();
    const token = issueChallenge(SECRET, { id: 'user-1', tokenVersion: 3 }, now);
    expect(readChallenge(SECRET, token, now)).toEqual({ userId: 'user-1', tokenVersion: 3 });
    expect(readChallenge(SECRET, token, new Date(now.getTime() + CHALLENGE_TTL_MS - 1000))).not.toBeNull();
    expect(readChallenge(SECRET, token, new Date(now.getTime() + CHALLENGE_TTL_MS))).toBeNull();
    expect(readChallenge('another-secret-another-secret-123456', token, now)).toBeNull();
    const [body, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ u: 'admin', v: 3, e: now.getTime() + 60_000 })).toString('base64url');
    expect(readChallenge(SECRET, `${forged}.${signature}`, now)).toBeNull();
    expect(readChallenge(SECRET, `${body}.`, now)).toBeNull();
    expect(readChallenge(SECRET, 'nonsense', now)).toBeNull();
  });
});

describe('turning it on', () => {
  test('takes the password, then a code from the app, and gives recovery codes once', async () => {
    expect((await client.get('/api/account/2fa')).json()).toEqual({
      enabled: false,
      required: false,
      mustStayOn: false,
      recoveryCodesLeft: 0,
    });
    expect((await client.post('/api/account/2fa/setup', { currentPassword: 'Wrong!Passw0rd' })).statusCode).toBe(401);
    expect((await client.post('/api/account/2fa/enable', { code: '123456' })).json().code).toBe(
      'TWO_FACTOR_NOT_STARTED'
    );

    const setup = (await client.post('/api/account/2fa/setup', { currentPassword: PASSWORD })).json();
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.otpauthUrl).toContain(`secret=${setup.secret}`);
    // Until a code proves the app has the key, signing in is as before.
    expect((await userNow()).totpEnabledAt).toBeNull();
    expect(
      (await h.client().post('/api/auth/login', { email: user.email, password: PASSWORD })).json().user
    ).toBeTruthy();

    const wrong = await client.post('/api/account/2fa/enable', { code: '000000' });
    expect([wrong.statusCode, wrong.json().code]).toEqual([400, 'INVALID_CODE']);
    const other = await signIn(h, user);
    const enabled = await client.post('/api/account/2fa/enable', { code: codeNow(setup.secret) });
    expect(enabled.statusCode).toBe(200);
    const { recoveryCodes } = enabled.json();
    expect(recoveryCodes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(recoveryCodes).size).toBe(RECOVERY_CODE_COUNT);
    expect(recoveryCodes[0]).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);

    // Sessions opened with the password alone end; the one that set it up stays.
    expect((await other.get('/api/auth/me')).json().user).toBeNull();
    expect((await client.get('/api/auth/me')).json().user).toMatchObject({ twoFactorEnabled: true });
    expect((await client.get('/api/account/2fa')).json()).toEqual({
      enabled: true,
      required: false,
      mustStayOn: false,
      recoveryCodesLeft: RECOVERY_CODE_COUNT,
    });
    // Neither the key nor the recovery codes are stored as they are.
    const stored = await userNow();
    expect(stored.totpSecret).not.toContain(setup.secret);
    const hashes = (await database.db.select().from(totpRecoveryCodes)).map((row) => row.codeHash);
    expect(hashes.some((hash) => recoveryCodes.includes(hash))).toBe(false);
    expect((await client.post('/api/account/2fa/setup', { currentPassword: PASSWORD })).json().code).toBe(
      'TWO_FACTOR_ALREADY_ON'
    );
    expect((await h.client().get('/api/account/2fa')).statusCode).toBe(401);
  });
});

describe('signing in with it on', () => {
  const firstStep = (who = h.client()) => who.post('/api/auth/login', { email: user.email, password: PASSWORD });

  test('the password alone starts no session; the code completes it', async () => {
    const { secret } = await turnOn();
    const fresh = h.client();
    const first = await firstStep(fresh);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ requiresTwoFactor: true, challenge: expect.any(String) });
    expect(fresh.cookies.size).toBe(0);
    expect((await fresh.get('/api/auth/me')).json().user).toBeNull();

    // The code that turned it on was used; the next step's code is fresh.
    const done = await fresh.post('/api/auth/2fa/verify', {
      challenge: first.json().challenge,
      code: codeNow(secret, 1),
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().user).toMatchObject({ id: user.id, twoFactorEnabled: true });
    expect((await fresh.get('/api/auth/me')).json().user.id).toBe(user.id);
  });

  test('a code works once, and a wrong password never reaches the second step', async () => {
    const { secret } = await turnOn();
    const code = codeNow(secret, 1);
    const one = await firstStep();
    expect((await h.client().post('/api/auth/2fa/verify', { challenge: one.json().challenge, code })).statusCode).toBe(
      200
    );
    const two = await firstStep();
    const replay = await h.client().post('/api/auth/2fa/verify', { challenge: two.json().challenge, code });
    expect([replay.statusCode, replay.json().code]).toEqual([400, 'INVALID_CODE']);
    // The code that set it up cannot be used again either.
    const old = await h
      .client()
      .post('/api/auth/2fa/verify', { challenge: two.json().challenge, code: codeNow(secret) });
    expect(old.statusCode).toBe(400);

    const bad = await h.client().post('/api/auth/login', { email: user.email, password: 'Wrong!Passw0rd' });
    expect([bad.statusCode, bad.json().challenge]).toEqual([401, undefined]);
  });

  test('wrong codes lock the second step for the account, whatever address they come from', async () => {
    await turnOn();
    const { challenge } = (await firstStep()).json();
    for (let i = 0; i < 5; i += 1) {
      const res = await h.client().post('/api/auth/2fa/verify', { challenge, code: '000000' });
      expect(res.statusCode, `attempt ${i}`).toBe(400);
    }
    const locked = await h.client().post('/api/auth/2fa/verify', { challenge, code: '000000' });
    expect([locked.statusCode, locked.json().code]).toEqual([429, 'LOGIN_LOCKED']);
    expect((await database.db.select().from(sessions).where(eq(sessions.userId, user.id))).length).toBe(1);
  });

  test('a recovery code stands in for the app, once', async () => {
    const { recoveryCodes } = await turnOn();
    const one = (await firstStep()).json();
    const typed = recoveryCodes[0]!.toLowerCase().replace('-', ' ');
    expect((await h.client().post('/api/auth/2fa/verify', { challenge: one.challenge, code: typed })).statusCode).toBe(
      200
    );
    const two = (await firstStep()).json();
    expect(
      (await h.client().post('/api/auth/2fa/verify', { challenge: two.challenge, code: recoveryCodes[0] })).statusCode
    ).toBe(400);
    expect(
      (await h.client().post('/api/auth/2fa/verify', { challenge: two.challenge, code: recoveryCodes[1] })).statusCode
    ).toBe(200);
    expect((await client.get('/api/account/2fa')).json().recoveryCodesLeft).toBe(RECOVERY_CODE_COUNT - 2);
    // Another account's recovery code is nothing here.
    const stranger = await makeAccount(database.db);
    const theirs = await turnOn(await signIn(h, stranger));
    const three = (await firstStep()).json();
    expect(
      (await h.client().post('/api/auth/2fa/verify', { challenge: three.challenge, code: theirs.recoveryCodes[0] }))
        .statusCode
    ).toBe(400);
  });

  test('a code sent to the phone is one step, not both', async () => {
    const { secret } = await turnOn();
    const fresh = h.client();
    await fresh.post('/api/auth/phone/request', { phone: user.phone });
    const res = await fresh.post('/api/auth/phone/verify', { phone: user.phone, code: await h.codeFor(user.phone!) });
    expect(res.json()).toEqual({ requiresTwoFactor: true, challenge: expect.any(String) });
    expect(fresh.cookies.size).toBe(0);
    const done = await fresh.post('/api/auth/2fa/verify', {
      challenge: res.json().challenge,
      code: codeNow(secret, 1),
    });
    expect(done.statusCode).toBe(200);
  });

  test('a challenge dies with a password change, a ban, or its five minutes', async () => {
    const { secret } = await turnOn();
    const verify = (challenge: string, offset: number) =>
      h.client().post('/api/auth/2fa/verify', { challenge, code: codeNow(secret, offset) });
    const stale = (await firstStep()).json().challenge;
    await database.db
      .update(users)
      .set({ tokenVersion: user.tokenVersion + 1 })
      .where(eq(users.id, user.id));
    const res = await verify(stale, 1);
    expect([res.statusCode, res.json().code]).toEqual([401, 'CHALLENGE_EXPIRED']);

    const banned = (await firstStep()).json().challenge;
    await database.db.update(users).set({ status: 'BANNED' }).where(eq(users.id, user.id));
    expect((await verify(banned, 1)).statusCode).toBe(403);
    await database.db.update(users).set({ status: 'ACTIVE' }).where(eq(users.id, user.id));

    const old = issueChallenge(h.env.AUTH_SECRET, await userNow(), new Date(Date.now() - CHALLENGE_TTL_MS - 1000));
    expect((await verify(old, 1)).statusCode).toBe(401);
    for (const body of [{ challenge: 'x'.repeat(30), code: '123456' }, { code: '123456' }, { challenge: old }]) {
      expect(
        (await h.client().post('/api/auth/2fa/verify', body)).statusCode,
        JSON.stringify(body).slice(0, 30)
      ).toBeGreaterThanOrEqual(400);
    }
  });

  test('turning it off takes the password and a code', async () => {
    const { secret } = await turnOn();
    const off = (currentPassword: string, code: string) =>
      client.post('/api/account/2fa/disable', { currentPassword, code });
    expect((await off('Wrong!Passw0rd', codeNow(secret, 1))).statusCode).toBe(401);
    expect((await off(PASSWORD, '000000')).statusCode).toBe(400);
    expect((await userNow()).totpEnabledAt).not.toBeNull();
    expect((await off(PASSWORD, codeNow(secret, 1))).json()).toEqual({ ok: true });
    expect(await userNow()).toMatchObject({ totpEnabledAt: null, totpSecret: null });
    expect(await database.db.select().from(totpRecoveryCodes)).toHaveLength(0);
    expect((await firstStep()).json().user).toBeTruthy();
    expect((await off(PASSWORD, '123456')).json().code).toBe('TWO_FACTOR_OFF');
  });
});

describe('administrators must use it', () => {
  let strict: Harness;
  let admin: User;
  let seller: User;

  beforeAll(async () => {
    strict = await createHarness(database.db, { env: testEnv({ ADMIN_2FA_REQUIRED: 'true' }) });
  });
  afterAll(() => strict.app.close());
  beforeEach(async () => {
    [admin, seller] = await Promise.all([makeAccount(database.db, { role: 'admin' }), makeAccount(database.db)]);
  });

  test('by default in production, and not elsewhere unless asked', () => {
    expect(adminTwoFactorRequired(testEnv())).toBe(false);
    expect(adminTwoFactorRequired(testEnv({ ADMIN_2FA_REQUIRED: 'true' }))).toBe(true);
    expect(adminTwoFactorRequired(testEnv(PRODUCTION_SETTINGS))).toBe(true);
    // In production it cannot be switched off at all.
    expect(() => testEnv({ ...PRODUCTION_SETTINGS, ADMIN_2FA_REQUIRED: 'false' })).toThrow(/ADMIN_2FA_REQUIRED/);
  });

  test("without it an administrator has none of the administrator's powers, on any route", async () => {
    const asAdmin = await signIn(strict, admin);
    const auction = await makeAuction(database.db, await makeCar(database.db, seller));
    const stats = await asAdmin.get('/api/admin/stats');
    expect([stats.statusCode, stats.json().code]).toEqual([403, 'TWO_FACTOR_REQUIRED']);
    for (const res of [
      await asAdmin.get('/api/admin/users'),
      await asAdmin.get('/api/admin/fraud/signals'),
      await asAdmin.get('/api/admin/deals'),
      await asAdmin.get('/api/admin/verification'),
      await asAdmin.put('/api/admin/money/settings', {}),
    ]) {
      expect(res.statusCode).toBe(403);
    }
    // Routes that are open to everyone but give an administrator more.
    expect((await asAdmin.post(`/api/auctions/${auction.id}/cancel`)).statusCode).toBe(403);
    expect((await asAdmin.delete(`/api/auctions/${auction.id}`)).statusCode).toBe(403);
    expect((await asAdmin.post(`/api/admin/auctions/${auction.id}/cancel`)).statusCode).toBe(403);
    expect((await asAdmin.post('/api/categories', { name: 'New', slug: 'new' })).statusCode).toBe(403);

    // The page is told why, so it can send the administrator to set it up.
    expect((await asAdmin.get('/api/auth/me')).json().user).toMatchObject({ role: 'admin', twoFactorRequired: true });
    expect((await asAdmin.get('/api/account/2fa')).json()).toMatchObject({ enabled: false, required: true });
  });

  test('with it on, the same session gets them back', async () => {
    const asAdmin = await signIn(strict, admin);
    await turnOn(asAdmin);
    expect((await asAdmin.get('/api/admin/stats')).statusCode).toBe(200);
    const me = (await asAdmin.get('/api/auth/me')).json().user;
    expect(me).toMatchObject({ role: 'admin', twoFactorEnabled: true });
    expect(me.twoFactorRequired).toBeUndefined();
    // An ordinary user is asked for nothing.
    const asSeller = await signIn(strict, seller);
    expect((await asSeller.get('/api/auth/me')).json().user.twoFactorRequired).toBeUndefined();
    expect((await asSeller.get('/api/admin/stats')).json().code).toBe('FORBIDDEN');
  });

  test('where it is not required, an administrator works without it', async () => {
    const asAdmin = await signIn(h, admin);
    expect((await asAdmin.get('/api/admin/stats')).statusCode).toBe(200);
  });
});

describe('accepting the terms', () => {
  const NEW = { name: 'Dana Levi', email: 'dana@mail.test', password: PASSWORD, phone: '050-765-4321' };

  test('nobody registers without it, and the account records what was accepted', async () => {
    for (const acceptTerms of [undefined, false, 'yes']) {
      const res = await h.client().post('/api/auth/register', { ...NEW, acceptTerms });
      expect([res.statusCode, res.json().code], String(acceptTerms)).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(await database.db.select().from(users).where(eq(users.email, NEW.email))).toHaveLength(0);

    const before = Date.now();
    expect((await h.client().post('/api/auth/register', { ...NEW, acceptTerms: true })).statusCode).toBe(201);
    const [created] = await database.db.select().from(users).where(eq(users.email, NEW.email));
    expect(created!.termsVersion).toBe(h.env.TERMS_VERSION);
    expect(created!.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect((await h.client().get('/api/policy')).json()).toMatchObject({
      termsVersion: h.env.TERMS_VERSION,
      captchaRequired: false,
    });
  });
});

describe('the bot check', () => {
  test('where one is configured, the sign-in forms need a good token', async () => {
    const seen: (string | undefined)[] = [];
    const guarded = await createHarness(database.db, {
      env: testEnv({ TURNSTILE_SECRET_KEY: 'secret' }),
      captcha: async (token) => {
        seen.push(token);
        return token === 'good-token';
      },
    });
    try {
      const anonymous = () => guarded.client();
      const NEW = {
        name: 'Dana Levi',
        email: 'bot@mail.test',
        password: PASSWORD,
        phone: '050-765-4321',
        acceptTerms: true,
      };
      const cases: [string, Record<string, unknown>][] = [
        ['/api/auth/register', NEW],
        ['/api/auth/login', { email: user.email, password: PASSWORD }],
        ['/api/auth/phone/request', { phone: user.phone }],
        ['/api/auth/password/forgot', { email: user.email }],
      ];
      for (const [url, body] of cases) {
        for (const captchaToken of [undefined, 'bad-token', 42]) {
          const res = await anonymous().post(url, { ...body, captchaToken });
          expect([res.statusCode, res.json().code], `${url} ${String(captchaToken)}`).toEqual([400, 'CAPTCHA_FAILED']);
        }
      }
      expect(await database.db.select().from(users).where(eq(users.email, NEW.email))).toHaveLength(0);
      expect(guarded.texts).toHaveLength(0);
      expect(guarded.emails).toHaveLength(0);

      const ok = await anonymous().post('/api/auth/login', {
        email: user.email,
        password: PASSWORD,
        captchaToken: 'good-token',
      });
      expect(ok.statusCode).toBe(200);
      expect((await anonymous().post('/api/auth/register', { ...NEW, captchaToken: 'good-token' })).statusCode).toBe(
        201
      );
      expect(seen).toContain('good-token');
      // A malformed request is turned away before the check is spent on it.
      const calls = seen.length;
      expect(
        (await anonymous().post('/api/auth/login', { email: 'not-an-email', captchaToken: 'good-token' })).statusCode
      ).toBe(400);
      expect(seen.length).toBe(calls);
      expect((await anonymous().get('/api/policy')).json().captchaRequired).toBe(true);
    } finally {
      await guarded.app.close();
    }
  });

  test('asks Cloudflare, refuses a bad verdict, and lets requests through when Cloudflare is down', async () => {
    const log = h.app.log;
    expect(createCaptchaCheck(testEnv(), log)).toBeNull();

    const requests: { url: string; body: string }[] = [];
    let answer: () => Promise<Response> = async () => Response.json({ success: true });
    const check = createCaptchaCheck(testEnv({ TURNSTILE_SECRET_KEY: 'the-secret' }), log, (async (
      url: string,
      init: RequestInit
    ) => {
      requests.push({ url, body: String(init.body) });
      return answer();
    }) as unknown as typeof fetch)!;

    expect(await check('token-1', '203.0.113.9')).toBe(true);
    expect(requests[0]!.url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(requests[0]!.body).toBe('secret=the-secret&response=token-1&remoteip=203.0.113.9');

    answer = async () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] });
    expect(await check('token-2')).toBe(false);
    // No token, or an absurd one: refused without asking.
    const asked = requests.length;
    expect(await check(undefined)).toBe(false);
    expect(await check('')).toBe(false);
    expect(await check('x'.repeat(3000))).toBe(false);
    expect(requests.length).toBe(asked);

    answer = async () => {
      throw new Error('network down');
    };
    expect(await check('token-3')).toBe(true);
    answer = async () => new Response('oops', { status: 503 });
    expect(await check('token-4')).toBe(true);
  });
});
