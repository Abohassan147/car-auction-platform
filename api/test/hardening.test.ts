/**
 * The fixes that followed the security review, each pinned through the HTTP API (and,
 * for live connections, a real websocket): taking any of the protections out makes a
 * test here fail.
 */
import { and, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { MAX_CODE_ATTEMPTS, RESEND_COOLDOWN_SECONDS } from '@shared';
import type { Database } from '../src/db/client.ts';
import { auctions, cars, deals, outbox, sessions, users, verificationCodes } from '../src/db/schema.ts';
import type { Auction, Car, Deal, User, VerificationPurpose } from '../src/db/schema.ts';
import { PHONE_COUNTRY_MESSAGE } from '../src/http/validation.ts';
import { closeDueAuctions } from '../src/modules/auctions/lifecycle.ts';
import { ACCOUNT_CODE_GUESSES, issueCode } from '../src/modules/auth/codes.ts';
import {
  ACCOUNT_MAX_FAILED_ATTEMPTS,
  LOGIN_MAX_FAILED_ATTEMPTS,
  claimLoginAttempt,
  clearLoginFailures,
} from '../src/modules/auth/throttle.ts';
import { totpCode, totpStep } from '../src/modules/auth/totp.ts';
import { placeBid } from '../src/modules/bids/placeBid.ts';
import { MAX_UPLOAD_BYTES } from '../src/modules/media/uploads.ts';
import { cancelDeal } from '../src/modules/money/deals.ts';
import { toMessages, userRoom } from '../src/realtime/events.ts';
import {
  ORIGIN,
  PASSWORD,
  createHarness,
  makeAccount,
  signIn,
  testEnv,
  type Client,
  type Harness,
} from './support/app.ts';
import { makeAuction, makeCar, openTestDatabase, recordBid, resetDatabase } from './support/db.ts';
import { closeSockets, connect, startLive, until, type LiveSocket } from './support/live.ts';

let database: Database;
let h: Harness;

beforeAll(async () => {
  database = openTestDatabase(30);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  await resetDatabase(database.db);
  h.clearMessages();
  h.storage.objects.clear();
});

const NEW_USER = {
  acceptTerms: true,
  name: 'Dana Levi',
  email: 'dana@mail.test',
  password: PASSWORD,
  phone: '050-123-4567',
};
const NEW_PHONE = '+972501234567';
const OTHER_PASSWORD = 'Another!Passw0rd';
const WRONG_PASSWORD = 'Wrong!Passw0rd';
const UNKNOWN_EMAIL = 'nobody@mail.test';
const UNKNOWN_PHONE = '+972529999999';
const LONG_AGO = () => new Date(Date.now() - 5 * 60_000);

async function findUser(email: string): Promise<User> {
  const [user] = await database.db.select().from(users).where(eq(users.email, email));
  if (!user) throw new Error(`No account for ${email}`);
  return user;
}

async function userNow(id: string): Promise<User> {
  const [user] = await database.db.select().from(users).where(eq(users.id, id));
  return user!;
}

/** The stored codes, without what changes from row to row by itself. */
async function codeRows(purpose?: VerificationPurpose) {
  const rows = await database.db
    .select()
    .from(verificationCodes)
    .where(purpose ? eq(verificationCodes.purpose, purpose) : undefined);
  return rows
    .map(({ userId, purpose, target, codeHash, attempts, lastSentAt }) => ({
      userId,
      purpose,
      target,
      codeHash,
      attempts,
      lastSentAt,
    }))
    .sort((a, b) => a.purpose.localeCompare(b.purpose));
}

/** Six digits that are not the code. */
const wrongFor = (code: string): string => (code === '000000' ? '000001' : '000000');

/** A request as it arrives from one network address. */
const postFrom = (ip: string, url: string, payload: Record<string, unknown>, app = h.app) =>
  app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload, remoteAddress: ip });
const loginFrom = (ip: string, email: string, password: string) => postFrom(ip, '/api/auth/login', { email, password });

/** Registers NEW_USER from a new browser and waits for both codes. */
async function register(overrides: Partial<typeof NEW_USER> = {}, phone = NEW_PHONE) {
  const client = h.client();
  const body = { ...NEW_USER, ...overrides };
  const res = await client.post('/api/auth/register', body);
  if (res.statusCode !== 201) throw new Error(`Registration failed: ${res.statusCode} ${res.body}`);
  const [emailCode, phoneCode] = await Promise.all([h.codeFor(body.email), h.codeFor(phone)]);
  return { client, res, emailCode, phoneCode };
}

/* ---------- 1. registration belongs to the browser that started it ---------- */

describe('a sign-up is finished by the browser that started it', () => {
  test('the right code from another browser is answered like a wrong one, and verifies nothing', async () => {
    const { client: owner, emailCode, phoneCode } = await register();
    const stranger = h.client();
    const forger = h.client();
    forger.cookies.set('ma_session_reg', 'A'.repeat(43));
    const wrong = await owner.post('/api/auth/verify-email', { email: NEW_USER.email, code: wrongFor(emailCode) });
    const unknown = await stranger.post('/api/auth/verify-email', { email: UNKNOWN_EMAIL, code: emailCode });
    expect(unknown.json()).toEqual({ message: 'Invalid verification code.', code: 'INVALID_CODE' });

    for (const [url, code] of [
      ['/api/auth/verify-email', emailCode],
      ['/api/auth/verify-phone', phoneCode],
    ] as const) {
      for (const client of [stranger, forger]) {
        const res = await client.post(url, { email: NEW_USER.email, code });
        expect([res.statusCode, res.json().code], url).toEqual([wrong.statusCode, wrong.json().code]);
        // Word for word what an address with no account gets.
        expect(res.json(), url).toEqual(unknown.json());
        expect(client.cookies.has('ma_session')).toBe(false);
      }
    }
    expect(await findUser(NEW_USER.email)).toMatchObject({
      isEmailVerified: false,
      isPhoneVerified: false,
      phone: null,
    });
    // The strangers used up none of the owner's guesses; only the owner's own wrong one counted.
    expect((await codeRows()).map((row) => [row.purpose, row.attempts])).toEqual([
      ['email_verify', 1],
      ['phone_verify', 0],
    ]);

    // The same codes still work where the sign-up was started.
    expect((await owner.post('/api/auth/verify-email', { email: NEW_USER.email, code: emailCode })).statusCode).toBe(
      200
    );
    const done = await owner.post('/api/auth/verify-phone', { email: NEW_USER.email, code: phoneCode });
    expect(done.json().user).toMatchObject({ email: NEW_USER.email, isEmailVerified: true, isPhoneVerified: true });
  });

  test('another browser asking for the codes again is told what anyone is told, and nothing is sent', async () => {
    const { client: owner } = await register();
    // Past the cooldown, so a wait is not what stops the stranger.
    await database.db.update(verificationCodes).set({ lastSentAt: LONG_AGO() });
    const before = await codeRows();
    h.clearMessages();

    const stranger = h.client();
    for (const url of ['/api/auth/resend-verification', '/api/auth/resend-phone-verification']) {
      const res = await stranger.post(url, { email: NEW_USER.email });
      const unknown = await stranger.post(url, { email: UNKNOWN_EMAIL });
      expect(res.statusCode, url).toBe(200);
      expect([unknown.statusCode, unknown.json()], url).toEqual([200, res.json()]);
    }
    expect(h.emails).toHaveLength(0);
    expect(h.texts).toHaveLength(0);
    expect(await codeRows()).toEqual(before);

    // The browser that registered gets the same answer and, with it, new codes.
    expect((await owner.post('/api/auth/resend-verification', { email: NEW_USER.email })).statusCode).toBe(200);
    expect((await owner.post('/api/auth/resend-phone-verification', { email: NEW_USER.email })).statusCode).toBe(200);
    expect(h.emails.map((message) => message.to)).toEqual([NEW_USER.email]);
    expect(h.texts.map((message) => message.to)).toEqual([NEW_PHONE]);
  });

  test('registering an address nobody confirmed starts the sign-up over for the new browser', async () => {
    const { client: first } = await register();
    h.clearMessages();

    const secondPhone = '+972527654321';
    const {
      client: second,
      emailCode,
      phoneCode,
    } = await register({ name: 'Real Owner', password: OTHER_PASSWORD, phone: '052-765-4321' }, secondPhone);
    expect(await findUser(NEW_USER.email)).toMatchObject({ name: 'Real Owner', phone: null, isEmailVerified: false });

    // The earlier password is just a wrong password now.
    expect((await h.client().post('/api/auth/login', { email: NEW_USER.email, password: PASSWORD })).statusCode).toBe(
      401
    );
    // The earlier phone is no longer waiting on this account, and is free for someone else.
    expect((await codeRows('phone_verify')).map((row) => row.target)).toEqual([secondPhone]);
    const third = await h.client().post('/api/auth/register', { ...NEW_USER, email: 'third@mail.test' });
    expect(third.statusCode).toBe(201);
    expect((await findUser('third@mail.test')).isEmailVerified).toBe(false);

    // The earlier browser cannot finish it, even holding the new code.
    const stale = await first.post('/api/auth/verify-email', { email: NEW_USER.email, code: emailCode });
    expect([stale.statusCode, stale.json()]).toEqual([
      400,
      { message: 'Invalid verification code.', code: 'INVALID_CODE' },
    ]);
    expect((await findUser(NEW_USER.email)).isEmailVerified).toBe(false);

    // The new one can, and is signed in with the password it chose.
    expect((await second.post('/api/auth/verify-email', { email: NEW_USER.email, code: emailCode })).statusCode).toBe(
      200
    );
    const done = await second.post('/api/auth/verify-phone', { email: NEW_USER.email, code: phoneCode });
    expect(done.statusCode).toBe(200);
    expect((await second.get('/api/auth/me')).json().user).toMatchObject({ email: NEW_USER.email, name: 'Real Owner' });
    expect(await findUser(NEW_USER.email)).toMatchObject({ phone: secondPhone, isPhoneVerified: true });
    expect(
      (await h.client().post('/api/auth/login', { email: NEW_USER.email, password: OTHER_PASSWORD })).statusCode
    ).toBe(200);
  });

  test('a sign-up whose email was confirmed, and an unconfirmed account that is banned, are not started over', async () => {
    const { client: owner, emailCode } = await register();
    await owner.post('/api/auth/verify-email', { email: NEW_USER.email, code: emailCode });
    const banned = await makeAccount(database.db, { isEmailVerified: false, status: 'BANNED' });
    const before = await findUser(NEW_USER.email);
    h.clearMessages();

    for (const email of [NEW_USER.email, banned.email]) {
      const stranger = h.client();
      const res = await stranger.post('/api/auth/register', {
        ...NEW_USER,
        email,
        name: 'Someone Else',
        password: OTHER_PASSWORD,
        phone: '052-765-4321',
      });
      expect(res.statusCode, email).toBe(201);
      // Nothing ties the stranger's browser to the account.
      expect(stranger.cookies.size, email).toBe(0);
      // The owner hears of it; no code goes anywhere.
      expect((await h.emailTo(email)).text).not.toMatch(/\d{6}/);
    }
    expect(await findUser(NEW_USER.email)).toEqual(before);
    expect(await findUser(banned.email)).toMatchObject({
      name: banned.name,
      status: 'BANNED',
      passwordHash: banned.passwordHash,
    });
    expect(h.texts).toHaveLength(0);
  });

  test('the right password on an unverified account is refused, but lets that browser enter the codes', async () => {
    const { emailCode, phoneCode } = await register();
    const other = h.client();

    const wrong = await other.post('/api/auth/login', { email: NEW_USER.email, password: WRONG_PASSWORD });
    expect(wrong.statusCode).toBe(401);
    expect(other.cookies.size).toBe(0);
    expect((await other.post('/api/auth/verify-email', { email: NEW_USER.email, code: emailCode })).statusCode).toBe(
      400
    );

    const right = await other.post('/api/auth/login', { email: NEW_USER.email, password: PASSWORD });
    expect([right.statusCode, right.json().code]).toEqual([403, 'ACCOUNT_NOT_VERIFIED']);
    expect([...other.cookies.keys()]).toEqual(['ma_session_reg']);

    expect((await other.post('/api/auth/verify-email', { email: NEW_USER.email, code: emailCode })).statusCode).toBe(
      200
    );
    const done = await other.post('/api/auth/verify-phone', { email: NEW_USER.email, code: phoneCode });
    expect(done.json().user).toMatchObject({ email: NEW_USER.email, isEmailVerified: true, isPhoneVerified: true });
    expect(other.cookies.has('ma_session')).toBe(true);
  });

  test('the token is kept as a hash, out of reach of page scripts, and dropped once the account is verified', async () => {
    const { client, res, emailCode, phoneCode } = await register();
    const cookie = res.cookies.find((item) => item.name === 'ma_session_reg')!;
    expect(cookie.httpOnly).toBe(true);
    const stored = (await findUser(NEW_USER.email)).registrationTokenHash!;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toContain(cookie.value);

    await client.post('/api/auth/verify-email', { email: NEW_USER.email, code: emailCode });
    expect((await findUser(NEW_USER.email)).registrationTokenHash).toBe(stored);
    await client.post('/api/auth/verify-phone', { email: NEW_USER.email, code: phoneCode });
    expect((await findUser(NEW_USER.email)).registrationTokenHash).toBeNull();
    expect([...client.cookies.keys()]).toEqual(['ma_session']);
  });
});

/* ---------- 2. the password-reset code ---------- */

describe('guessing a password-reset code', () => {
  const reset = (email: string, code: string, newPassword = OTHER_PASSWORD) =>
    h.client().post('/api/auth/password/reset', { email, code, newPassword });
  const freshCode = (user: User) =>
    issueCode(database.db, { userId: user.id, purpose: 'password_reset', secret: h.env.AUTH_SECRET });

  /** Wrong guesses, each expected to be told "wrong", spread over fresh codes so that none is used up. */
  async function guessWrong(user: User, guesses: number): Promise<string> {
    let code = '';
    for (let made = 0; made < guesses; made += 1) {
      if (made % (MAX_CODE_ATTEMPTS - 1) === 0) code = await freshCode(user);
      const res = await reset(user.email, wrongFor(code));
      expect([res.statusCode, res.json().code], `wrong guess ${made + 1}`).toEqual([400, 'INVALID_CODE']);
    }
    return code;
  }

  test('asking again within the cooldown leaves the code as it is and sends nothing', async () => {
    const user = await makeAccount(database.db);
    const first = await h.client().post('/api/auth/password/forgot', { email: user.email });
    const code = await h.codeFor(user.email);
    expect((await reset(user.email, wrongFor(code))).statusCode).toBe(400);
    const before = await codeRows('password_reset');
    expect(before).toMatchObject([{ userId: user.id, attempts: 1 }]);
    h.clearMessages();

    const again = await h.client().post('/api/auth/password/forgot', { email: user.email });
    expect([again.statusCode, again.json()]).toEqual([first.statusCode, first.json()]);
    expect(await codeRows('password_reset')).toEqual(before);
    // Still inside the cooldown, by a few seconds.
    const almost = new Date(Date.now() - (RESEND_COOLDOWN_SECONDS - 5) * 1000);
    await database.db.update(verificationCodes).set({ lastSentAt: almost });
    await h.client().post('/api/auth/password/forgot', { email: user.email });
    expect(await codeRows('password_reset')).toEqual([{ ...before[0]!, lastSentAt: almost }]);

    // Once it has passed, a request (here from elsewhere) gets a new code: the only email since.
    await database.db.update(verificationCodes).set({ lastSentAt: LONG_AGO() });
    await postFrom('198.51.100.7', '/api/auth/password/forgot', { email: user.email });
    await h.codeFor(user.email);
    expect(h.emails).toHaveLength(1);
    const [after] = await codeRows('password_reset');
    expect(after!.attempts).toBe(0);
    expect(after!.lastSentAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  test(`${ACCOUNT_CODE_GUESSES} wrong guesses in all stop the guessing, whatever code is current`, async () => {
    const user = await makeAccount(database.db);
    const code = await guessWrong(user, ACCOUNT_CODE_GUESSES);
    // The code in hand has guesses left of its own.
    const [row] = await codeRows('password_reset');
    expect(row!.attempts).toBeLessThan(MAX_CODE_ATTEMPTS - 1);

    const right = await reset(user.email, code);
    expect([right.statusCode, right.json().code]).toEqual([429, 'LOGIN_LOCKED']);
    // A new code does not bring new guesses.
    const next = await reset(user.email, await freshCode(user));
    expect([next.statusCode, next.json().code]).toEqual([429, 'LOGIN_LOCKED']);
    expect((await userNow(user.id)).passwordHash).toBe(user.passwordHash);
  });

  test('a correct code before that gives the allowance back', async () => {
    const user = await makeAccount(database.db);
    await guessWrong(user, ACCOUNT_CODE_GUESSES - 2);
    expect((await reset(user.email, await freshCode(user))).statusCode).toBe(200);
    // Had the count carried on, the second guess from here would be refused.
    await guessWrong(user, ACCOUNT_CODE_GUESSES - 2);
    expect((await reset(user.email, await freshCode(user), PASSWORD)).statusCode).toBe(200);
  });
});

/* ---------- 3. sign-in attempts ---------- */

describe('guessing a password', () => {
  test(`a burst of simultaneous wrong passwords gets ${LOGIN_MAX_FAILED_ATTEMPTS} tries between them`, async () => {
    const user = await makeAccount(database.db);
    const results = await Promise.all(
      Array.from({ length: 30 }, () => loginFrom('203.0.113.9', user.email, WRONG_PASSWORD))
    );
    expect(results.filter((res) => res.statusCode === 401)).toHaveLength(LOGIN_MAX_FAILED_ATTEMPTS);
    const refused = results.filter((res) => res.statusCode === 429);
    expect(refused).toHaveLength(30 - LOGIN_MAX_FAILED_ATTEMPTS);
    expect(new Set(refused.map((res) => res.json().code))).toEqual(new Set(['LOGIN_LOCKED']));
  });

  const address = (i: number) => `198.51.${100 + Math.floor(i / 250)}.${(i % 250) + 1}`;

  test(`${ACCOUNT_MAX_FAILED_ATTEMPTS} wrong passwords from as many addresses lock the account for everyone`, async () => {
    const user = await makeAccount(database.db);
    for (let i = 0; i < ACCOUNT_MAX_FAILED_ATTEMPTS; i += 1) {
      await claimLoginAttempt(database.db, user.id, address(i));
    }
    await expect(claimLoginAttempt(database.db, user.id, address(ACCOUNT_MAX_FAILED_ATTEMPTS))).rejects.toMatchObject({
      statusCode: 429,
      code: 'LOGIN_LOCKED',
    });
    // The sign-in form answers the same from an address that never guessed, right password or not.
    const owner = await loginFrom('203.0.113.200', user.email, PASSWORD);
    expect([owner.statusCode, owner.json().code]).toEqual([429, 'LOGIN_LOCKED']);
    expect(await database.db.select().from(sessions)).toHaveLength(0);

    await clearLoginFailures(database.db, user.id, address(0));
    expect((await loginFrom('203.0.113.200', user.email, PASSWORD)).statusCode).toBe(200);
  });

  test('a successful sign-in starts the count for the account again', async () => {
    const user = await makeAccount(database.db);
    for (let round = 0; round < 2; round += 1) {
      for (let i = 0; i < ACCOUNT_MAX_FAILED_ATTEMPTS - 1; i += 1) {
        await claimLoginAttempt(database.db, user.id, address(i + round * ACCOUNT_MAX_FAILED_ATTEMPTS));
      }
      expect((await loginFrom('203.0.113.200', user.email, PASSWORD)).statusCode, `round ${round}`).toBe(200);
    }
  });

  test('failed sign-ins from one IPv6 /64 lock the rest of that /64 and no other', async () => {
    const user = await makeAccount(database.db);
    for (let i = 1; i <= LOGIN_MAX_FAILED_ATTEMPTS; i += 1) {
      expect((await loginFrom(`2001:db8:1:2::${i}`, user.email, WRONG_PASSWORD)).statusCode).toBe(401);
    }
    const neighbour = await loginFrom('2001:db8:1:2:aaaa:bbbb:cccc:dddd', user.email, PASSWORD);
    expect([neighbour.statusCode, neighbour.json().code]).toEqual([429, 'LOGIN_LOCKED']);
    expect((await loginFrom('2001:db8:1:3::1', user.email, PASSWORD)).statusCode).toBe(200);
  });
});

/* ---------- 5. which numbers are texted ---------- */

describe('only Israeli numbers are texted', () => {
  const FOREIGN = ['+15551234567', '+447911123456', '001 555 123 4567'];

  function expectCountryRefusal(res: LightMyRequestResponse) {
    expect([res.statusCode, res.json().code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(res.json().message).toContain(PHONE_COUNTRY_MESSAGE);
  }

  test('registering with a number from another country is refused and sends nothing', async () => {
    for (const phone of FOREIGN) {
      expectCountryRefusal(await h.client().post('/api/auth/register', { ...NEW_USER, phone }));
    }
    expect(await database.db.select().from(users)).toHaveLength(0);
    expect(h.texts).toHaveLength(0);
    expect(h.emails).toHaveLength(0);
  });

  test('the international and the local spelling of an Israeli number are accepted', async () => {
    const forms = [
      ['+972501234567', '+972501234567'],
      ['052-765-4321', '+972527654321'],
    ] as const;
    for (const [index, [typed, stored]] of forms.entries()) {
      const email = `israeli-${index}@mail.test`;
      expect((await h.client().post('/api/auth/register', { ...NEW_USER, email, phone: typed })).statusCode).toBe(201);
      expect(await h.codeFor(stored)).toMatch(/^\d{6}$/);
    }
  });

  test('signing in by phone refuses one before looking anything up, even for an account that has it', async () => {
    await makeAccount(database.db, { phone: '+15551234567' });
    for (const phone of FOREIGN) {
      expectCountryRefusal(await h.client().post('/api/auth/phone/request', { phone }));
      expectCountryRefusal(await h.client().post('/api/auth/phone/verify', { phone, code: '123456' }));
    }
    expect(h.texts).toHaveLength(0);
    expect(await codeRows()).toEqual([]);
  });

  test('a user cannot change to one, and an administrator cannot type one in', async () => {
    const user = await makeAccount(database.db, { phone: NEW_PHONE });
    const client = await signIn(h, user);
    const asAdmin = await signIn(h, await makeAccount(database.db, { role: 'admin' }));
    for (const phone of FOREIGN) {
      expectCountryRefusal(await client.post('/api/account/phone/request', { phone, currentPassword: PASSWORD }));
      expectCountryRefusal(await asAdmin.put(`/api/admin/users/${user.id}`, { phone }));
    }
    expect(h.texts).toHaveLength(0);
    expect(await codeRows()).toEqual([]);
    expect(await userNow(user.id)).toMatchObject({ phone: NEW_PHONE, isPhoneVerified: true });
  });
});

/* ---------- 6. signing in by phone ---------- */

describe('a number nobody confirmed signs nobody in', () => {
  const loginCode = (user: User) =>
    issueCode(database.db, { userId: user.id, purpose: 'phone_login', secret: h.env.AUTH_SECRET });

  /**
   * Asks for a code for the number, then enters a real login code of the account:
   * neither may get anywhere. Returns that code.
   */
  async function expectNoWayIn(phone: string, user: User): Promise<string> {
    const unknownAsk = await h.client().post('/api/auth/phone/request', { phone: UNKNOWN_PHONE });
    const ask = await h.client().post('/api/auth/phone/request', { phone });
    expect([ask.statusCode, ask.json()]).toEqual([200, unknownAsk.json()]);
    expect(h.texts).toHaveLength(0);
    expect(await codeRows('phone_login')).toEqual([]);

    const code = await loginCode(user);
    const client = h.client();
    const unknownTry = await h.client().post('/api/auth/phone/verify', { phone: UNKNOWN_PHONE, code });
    const res = await client.post('/api/auth/phone/verify', { phone, code });
    expect(unknownTry.json()).toEqual({ message: 'Invalid verification code.', code: 'INVALID_CODE' });
    expect([res.statusCode, res.json()]).toEqual([400, unknownTry.json()]);
    expect(client.cookies.size).toBe(0);
    expect(await database.db.select().from(sessions)).toHaveLength(0);
    return code;
  }

  const cases: [string, Parameters<typeof makeAccount>[1]][] = [
    ['an account whose number was never confirmed', { isPhoneVerified: false }],
    ['an account whose email was never confirmed', { isEmailVerified: false }],
    ['a banned account', { status: 'BANNED' }],
    ['a removed account', { deletedAt: new Date() }],
  ];
  test.each(cases)('%s gets the answer an unknown number gets, no SMS and no session', async (_who, overrides) => {
    const user = await makeAccount(database.db, { phone: NEW_PHONE, ...overrides });
    await expectNoWayIn(NEW_PHONE, user);
  });

  test('a number still waiting for its code is nobody’s yet', async () => {
    const confirmed = '+972501111111';
    const waiting = '+972503333333';
    const user = await makeAccount(database.db, { phone: confirmed });
    await issueCode(database.db, {
      userId: user.id,
      purpose: 'phone_verify',
      target: waiting,
      secret: h.env.AUTH_SECRET,
    });
    const code = await expectNoWayIn(waiting, user);

    // The same code with the number the account did confirm signs it in.
    const res = await h.client().post('/api/auth/phone/verify', { phone: confirmed, code });
    expect([res.statusCode, res.json().user.id]).toEqual([200, user.id]);
  });
});

/* ---------- 7. uploads ---------- */

describe('uploads', () => {
  test('a visitor is turned away before the file is looked at, whatever its size or type', async () => {
    const routes = [
      ['POST', '/api/media/upload?purpose=car_image'],
      ['PUT', '/api/account/profile-picture'],
    ] as const;
    const overJsonLimit = Buffer.alloc(200 * 1024, 1);
    const overUploadLimit = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 1);
    const bodies = [
      [overJsonLimit, 'image/jpeg'],
      [overUploadLimit, 'image/jpeg'],
      [overJsonLimit, 'video/mp4'],
    ] as const;

    for (const [method, url] of routes) {
      for (const [bytes, type] of bodies) {
        const res = await h.client().upload(url, bytes, type, method);
        expect([res.statusCode, res.json().code], `${method} ${url} ${type} ${bytes.length}`).toEqual([
          401,
          'UNAUTHORIZED',
        ]);
      }
    }

    // From a signed-in user the same requests are judged on the body.
    const member = await signIn(h, await makeAccount(database.db));
    for (const [method, url] of routes) {
      expect((await member.upload(url, overUploadLimit, 'image/jpeg', method)).statusCode).toBe(413);
      expect((await member.upload(url, overJsonLimit, 'video/mp4', method)).statusCode).toBe(415);
    }
    expect(h.storage.objects.size).toBe(0);
  });
});

/* ---------- 8. two-step sign-in and administrators ---------- */

describe('administrators and two-step sign-in', () => {
  let strict: Harness;
  let admin: User;
  let asAdmin: Client;

  const codeNow = (secret: string, offsetSteps = 0) => totpCode(secret, totpStep(new Date()) + offsetSteps);

  /** Sets two-step sign-in up through the routes, as the account page does. */
  async function turnOn(who: Client): Promise<string> {
    const setup = (await who.post('/api/account/2fa/setup', { currentPassword: PASSWORD })).json();
    const enabled = await who.post('/api/account/2fa/enable', { code: codeNow(setup.secret) });
    if (enabled.statusCode !== 200) throw new Error(`Two-step sign-in was not turned on: ${enabled.body}`);
    return setup.secret as string;
  }
  /** The code that turned it on is spent, so turning it off takes the next one. */
  const turnOff = (who: Client, secret: string) =>
    who.post('/api/account/2fa/disable', { currentPassword: PASSWORD, code: codeNow(secret, 1) });

  beforeAll(async () => {
    strict = await createHarness(database.db, { env: testEnv({ ADMIN_2FA_REQUIRED: 'true' }) });
  });
  afterAll(() => strict.app.close());
  beforeEach(async () => {
    strict.clearMessages();
    admin = await makeAccount(database.db, { role: 'admin', phone: '+972501111111' });
    asAdmin = await signIn(strict, admin);
    await turnOn(asAdmin);
  });

  const update = (target: User, body: Record<string, unknown>) => asAdmin.put(`/api/admin/users/${target.id}`, body);

  test('nobody is made an administrator before they have two-step sign-in on', async () => {
    const user = await makeAccount(database.db);
    const refused = await update(user, { role: 'admin' });
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'TWO_FACTOR_REQUIRED']);
    expect((await userNow(user.id)).role).toBe('user');
    // Another role asks for nothing.
    expect((await update(user, { role: 'dealer' })).json().role).toBe('dealer');

    const asUser = await signIn(strict, user);
    await turnOn(asUser);
    const promoted = await update(user, { role: 'admin' });
    expect([promoted.statusCode, promoted.json().role]).toEqual([200, 'admin']);
    expect((await asUser.get('/api/admin/stats')).statusCode).toBe(200);
  });

  test('where it is not required, a user is made an administrator without it', async () => {
    const user = await makeAccount(database.db);
    const plainAdmin = await signIn(h, await makeAccount(database.db, { role: 'admin' }));
    const res = await plainAdmin.put(`/api/admin/users/${user.id}`, { role: 'admin' });
    expect([res.statusCode, res.json().role]).toEqual([200, 'admin']);
  });

  test('an administrator cannot turn their own off; an ordinary user can', async () => {
    const colleague = await makeAccount(database.db, { role: 'admin' });
    const asColleague = await signIn(strict, colleague);
    const secret = await turnOn(asColleague);
    const refused = await turnOff(asColleague, secret);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'TWO_FACTOR_REQUIRED']);
    expect((await userNow(colleague.id)).totpEnabledAt).not.toBeNull();
    expect((await asColleague.get('/api/admin/stats')).statusCode).toBe(200);

    const user = await makeAccount(database.db);
    const asUser = await signIn(strict, user);
    expect((await turnOff(asUser, await turnOn(asUser))).json()).toEqual({ ok: true });
    expect(await userNow(user.id)).toMatchObject({ totpEnabledAt: null, totpSecret: null });

    // Where administrators are not required to have it, they may take it off as well.
    const elsewhere = await makeAccount(database.db, { role: 'admin' });
    const asElsewhere = await signIn(h, elsewhere);
    expect((await turnOff(asElsewhere, await turnOn(asElsewhere))).json()).toEqual({ ok: true });
  });

  test("another administrator's name and phone are not theirs to change, nor their own phone from here", async () => {
    const colleague = await makeAccount(database.db, { role: 'admin', phone: '+972502222222' });
    const asColleague = await signIn(strict, colleague);
    for (const body of [{ name: 'Renamed' }, { phone: '050-999-8877' }, { name: 'Renamed', phone: '050-999-8877' }]) {
      const res = await update(colleague, body);
      expect([res.statusCode, res.json().code], JSON.stringify(body)).toEqual([403, 'FORBIDDEN']);
    }
    expect(await userNow(colleague.id)).toMatchObject({
      name: colleague.name,
      phone: colleague.phone,
      isPhoneVerified: true,
    });
    expect((await asColleague.get('/api/auth/me')).json().user.id).toBe(colleague.id);

    const own = await update(admin, { phone: '050-999-8877' });
    expect([own.statusCode, own.json().code]).toEqual([400, 'CANNOT_CHANGE_SELF']);
    expect(await userNow(admin.id)).toMatchObject({ phone: admin.phone, isPhoneVerified: true });
    expect(await codeRows('phone_verify')).toEqual([]);
    expect((await asAdmin.get('/api/admin/stats')).statusCode).toBe(200);
  });

  const TYPED = '+972509998877';

  test('a number typed by an administrator is unconfirmed, waits for its code, and ends the user’s sessions', async () => {
    const user = await makeAccount(database.db, { phone: '+972503333333' });
    const theirs = await signIn(strict, user);
    const cookie = theirs.cookies.get('ma_session')!;

    expect((await update(user, { phone: '050-999-8877' })).statusCode).toBe(200);
    expect(await userNow(user.id)).toMatchObject({ phone: TYPED, isPhoneVerified: false });
    expect(await codeRows()).toMatchObject([{ userId: user.id, purpose: 'phone_verify', target: TYPED, attempts: 0 }]);

    expect(await database.db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
    expect((await theirs.get('/api/account/preferences')).statusCode).toBe(401);
    const replay = strict.client();
    replay.cookies.set('ma_session', cookie);
    expect((await replay.get('/api/auth/me')).json()).toEqual({ user: null });

    // Until its owner confirms it, the typed number is not a way in, and the old one is gone.
    for (const phone of [TYPED, '+972503333333']) {
      expect((await strict.client().post('/api/auth/phone/request', { phone })).statusCode).toBe(200);
    }
    expect(strict.texts).toHaveLength(0);
  });

  test('the user confirms the typed number at the next sign-in', async () => {
    const user = await makeAccount(database.db, { phone: '+972503333333' });
    await update(user, { phone: '050-999-8877' });

    const client = strict.client();
    const refused = await client.post('/api/auth/login', { email: user.email, password: PASSWORD });
    expect([refused.statusCode, refused.json().code]).toEqual([403, 'PHONE_NOT_VERIFIED']);
    // The stored code was never sent; the user asks for one once the cooldown is over.
    await database.db.update(verificationCodes).set({ lastSentAt: LONG_AGO() });
    expect((await client.post('/api/auth/resend-phone-verification', { email: user.email })).statusCode).toBe(200);
    const done = await client.post('/api/auth/verify-phone', { email: user.email, code: await strict.codeFor(TYPED) });
    expect(done.json().user).toMatchObject({ id: user.id, isPhoneVerified: true });
    expect(await userNow(user.id)).toMatchObject({ phone: TYPED, isPhoneVerified: true });
  });
});

/* ---------- 9. what others may see ---------- */

describe('what others may see', () => {
  let seller: User;
  let alice: User;
  let bob: User;
  let admin: User;
  let auction: Auction;

  beforeEach(async () => {
    const { db } = database;
    [seller, alice, bob, admin] = await Promise.all([
      makeAccount(db),
      makeAccount(db),
      makeAccount(db),
      makeAccount(db, { role: 'admin' }),
    ]);
    auction = await makeAuction(db, await makeCar(db, seller), { startPrice: 20_000 });
  });

  test('why an auction was suspended is told to its seller and the administrators, nobody else', async () => {
    const reason = 'Checking the ownership papers';
    await recordBid(database.db, auction, alice, 21_000);
    const [asSeller, asAlice, asAdmin] = await Promise.all([signIn(h, seller), signIn(h, alice), signIn(h, admin)]);
    const suspended = await asAdmin.post(`/api/admin/auctions/${auction.id}/suspend`, { isSuspended: true, reason });
    expect(suspended.statusCode).toBe(200);

    for (const client of [asSeller, asAdmin]) {
      const res = await client.get(`/api/auctions/${auction.id}`);
      expect(res.json().auction).toMatchObject({ isSuspended: true, suspensionReason: reason });
    }
    // A bidder on it and a visitor see that it is stopped, not why.
    for (const client of [asAlice, h.client()]) {
      const res = await client.get(`/api/auctions/${auction.id}`);
      expect(res.json().auction).toMatchObject({ isSuspended: true, suspensionReason: null });
      expect(res.body).not.toContain(reason);
      expect((await client.get('/api/auctions?status=paused')).body).not.toContain(reason);
    }
  });

  /** Bob wins and backs out, so Alice, the next bidder, is offered the car. */
  async function offerToAlice(): Promise<{ first: Deal; offer: Deal }> {
    const { db } = database;
    for (const [user, amount] of [
      [alice, 21_000],
      [bob, 30_000],
    ] as const) {
      const bid = await placeBid(db, { auctionId: auction.id, userId: user.id, amount, confirmedLarge: true });
      if (!bid.ok) throw new Error(`Bid refused: ${bid.code}`);
    }
    await db
      .update(auctions)
      .set({ endsAt: new Date(Date.now() - 1000) })
      .where(eq(auctions.id, auction.id));
    await closeDueAuctions(db);
    const [first] = await db.select().from(deals).where(eq(deals.auctionId, auction.id));
    if (!first) throw new Error('The auction closed without a deal');
    await cancelDeal(db, first.id, bob.id);
    const [offer] = await db
      .select()
      .from(deals)
      .where(and(eq(deals.auctionId, auction.id), eq(deals.state, 'offered')));
    if (!offer) throw new Error('No second-chance offer was made');
    return { first, offer };
  }

  test('a seller cannot read an offer the next bidder has not taken, or one they turned down', async () => {
    const { first, offer } = await offerToAlice();
    expect(offer.buyerUserId).toBe(alice.id);
    const [asSeller, asAlice, asBob, asAdmin] = await Promise.all([
      signIn(h, seller),
      signIn(h, alice),
      signIn(h, bob),
      signIn(h, admin),
    ]);
    const read = async (client: Client, id = offer.id) => {
      const res = await client.get(`/api/deals/${id}`);
      return [res.statusCode, res.statusCode === 200 ? res.json().deal.state : res.json()];
    };
    const missing = await read(asSeller, '3f0e7c1a-1111-4222-8333-444455556666');
    expect(missing).toEqual([404, { message: 'Deal not found', code: 'DEAL_NOT_FOUND' }]);

    // To the seller it is as if there were no such deal; so it is to someone it was never offered to.
    expect(await read(asSeller)).toEqual(missing);
    expect(await read(asBob)).toEqual(missing);
    expect(await read(asAlice)).toEqual([200, 'offered']);
    expect(await read(asAdmin)).toEqual([200, 'offered']);
    // The sale that fell through is still theirs to read.
    expect(await read(asSeller, first.id)).toEqual([200, 'cancelled']);

    expect((await asAlice.post(`/api/deals/${offer.id}/decline`)).json().deal.state).toBe('declined');
    expect(await read(asSeller)).toEqual(missing);
    expect(await read(asAlice)).toEqual([200, 'declined']);

    // And what was announced about it went to the bidder's own room only.
    const events = await database.db.select().from(outbox).where(eq(outbox.topic, 'deal.updated')).orderBy(outbox.id);
    const about = events.filter((event) => event.payload.dealId === offer.id);
    expect(about.map((event) => event.payload.state)).toEqual(['offered', 'declined']);
    for (const event of about) {
      const rooms = toMessages(event.topic, event.payload, h.env.AUTH_SECRET).map((message) => message.room);
      expect(rooms, String(event.payload.state)).toEqual([userRoom(alice.id)]);
    }
  });
});

/* ---------- 10. a listing people have bid on ---------- */

describe('a listing people have bid on', () => {
  let seller: User;
  let bidder: User;
  let client: Client;

  beforeEach(async () => {
    [seller, bidder] = await Promise.all([makeAccount(database.db), makeAccount(database.db)]);
    client = await signIn(h, seller);
  });

  const listed = (owner: User = seller) => makeCar(database.db, owner, { description: 'As listed', images: [] });
  const edit = (car: Car, body: Record<string, unknown> = { description: 'Rewritten' }, who: Client = client) =>
    who.put(`/api/cars/${car.id}`, body);
  const stored = async (car: Car) => (await database.db.select().from(cars).where(eq(cars.id, car.id)))[0]!;

  test('is frozen for its owner from the first bid, text and photos alike', async () => {
    const car = await listed();
    const auction = await makeAuction(database.db, car);
    // Nobody has bid: the owner may still correct it.
    expect((await edit(car, { description: 'Before any bid' })).statusCode).toBe(200);

    await recordBid(database.db, auction, bidder, 1500);
    for (const body of [{ description: 'Never in an accident' }, { images: ['/demo-cars/2.jpg'] }, {}]) {
      const res = await edit(car, body);
      expect([res.statusCode, res.json().code], JSON.stringify(body)).toEqual([409, 'LISTING_LOCKED']);
    }
    expect(await stored(car)).toMatchObject({ description: 'Before any bid', images: [] });

    // An administrator can still put something right.
    const asAdmin = await signIn(h, await makeAccount(database.db, { role: 'admin' }));
    expect((await edit(car, { description: 'Corrected by support' }, asAdmin)).statusCode).toBe(200);
  });

  test('stays frozen while the auction is stopped, and is the owner’s again once it is over', async () => {
    const paused = await listed();
    await recordBid(
      database.db,
      await makeAuction(database.db, paused, { status: 'paused', isSuspended: true }),
      bidder,
      1500
    );
    expect((await edit(paused)).json().code).toBe('LISTING_LOCKED');

    for (const status of ['ended', 'cancelled'] as const) {
      const car = await listed();
      const over = await makeAuction(database.db, car, { status, endsAt: new Date(Date.now() - 1000) });
      await recordBid(database.db, over, bidder, 1500);
      expect((await edit(car)).statusCode, status).toBe(200);

      // Listed again: the bids on the finished auction do not freeze the new one, its own first bid does.
      const again = await makeAuction(database.db, car);
      expect((await edit(car, { description: 'Second try' })).statusCode, status).toBe(200);
      await recordBid(database.db, again, bidder, 1500);
      expect((await edit(car)).json().code, status).toBe('LISTING_LOCKED');
      expect((await stored(car)).description).toBe('Second try');
    }
  });

  test('an account that may not trade cannot rewrite its listing', async () => {
    for (const status of ['SUSPENDED', 'LIMITED', 'UNDER_REVIEW'] as const) {
      const owner = await makeAccount(database.db, { status });
      const car = await listed(owner);
      const res = await edit(car, { description: 'Rewritten' }, await signIn(h, owner));
      expect([res.statusCode, res.json().code], status).toEqual([403, 'ACCOUNT_RESTRICTED']);
      expect((await stored(car)).description).toBe('As listed');
    }
  });
});

/* ---------- 11. live connections ---------- */

describe('live connections from one address', () => {
  afterEach(() => {
    closeSockets();
  });

  const anAuction = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const watch = (socket: LiveSocket, i: number) => socket.ask('watch', { auctionId: anAuction(i) });
  /** Connects as if through the one trusted proxy, which reports this address. */
  const from = (url: string, address: string) => connect(url, { headers: { 'x-forwarded-for': address } });

  test('share one allowance of requests, which another address does not use up', async () => {
    const perAddress = 2;
    const small = await startLive(database, {
      env: testEnv({ SOCKET_MAX_PER_ADDRESS: String(perAddress), TRUST_PROXY: '1' }),
    });
    try {
      const [first, second, elsewhere] = await Promise.all([
        from(small.url, '203.0.113.7'),
        from(small.url, '203.0.113.7'),
        from(small.url, '198.51.100.7'),
      ]);
      // Three requests for each connection the address may hold.
      for (let i = 0; i < (perAddress * 3) / 2; i += 1) {
        expect((await watch(first, i)).ok).toBe(true);
        expect((await watch(second, i)).ok).toBe(true);
      }
      // Each connection sent a handful, far below what one connection may; the next one is over.
      second.socket.emit('watch', { auctionId: anAuction(99) });
      await until(() => !second.socket.connected, 'the connection over the allowance to be dropped');
      expect((await watch(elsewhere, 0)).ok).toBe(true);
      expect(elsewhere.socket.connected).toBe(true);
    } finally {
      closeSockets();
      await small.app.close();
    }
  });

  test('an IPv6 /64 holds no more connections than one address may', async () => {
    const small = await startLive(database, { env: testEnv({ SOCKET_MAX_PER_ADDRESS: '2', TRUST_PROXY: '1' }) });
    try {
      await from(small.url, '2001:db8:1:2::1');
      await from(small.url, '2001:db8:1:2::2');
      await expect(from(small.url, '2001:db8:1:2:aaaa:bbbb:cccc:dddd')).rejects.toThrow('TOO_MANY_CONNECTIONS');
      expect((await watch(await from(small.url, '2001:db8:1:3::1'), 0)).ok).toBe(true);
    } finally {
      closeSockets();
      await small.app.close();
    }
  });
});
