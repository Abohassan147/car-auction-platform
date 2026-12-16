/**
 * Registration, verification, sign-in and password reset over HTTP.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { MAX_CODE_ATTEMPTS } from '@shared';
import type { Database } from '../src/db/client.ts';
import { sessions, users, verificationCodes } from '../src/db/schema.ts';
import { LOGIN_MAX_FAILED_ATTEMPTS } from '../src/modules/auth/throttle.ts';
import { createHarness, makeAccount, ORIGIN, PASSWORD, signIn, type Harness } from './support/app.ts';
import { openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
let h: Harness;

beforeAll(async () => {
  database = openTestDatabase(10);
  h = await createHarness(database.db);
});
afterAll(async () => {
  await h.app.close();
  await database.close();
});
beforeEach(async () => {
  await resetDatabase(database.db);
  h.clearMessages();
  h.failEmail = false;
  h.failSms = false;
});

const NEW_USER = {
  acceptTerms: true,
  name: 'Dana Levi',
  email: 'dana@mail.test',
  password: PASSWORD,
  phone: '050-123-4567',
};
const NEW_PHONE = '+972501234567';

async function findUser(email: string) {
  const [user] = await database.db.select().from(users).where(eq(users.email, email));
  return user;
}

describe('registration and verification', () => {
  test('a new account must verify email and phone, and is then signed in by cookie', async () => {
    const client = h.client();
    const registered = await client.post('/api/auth/register', { ...NEW_USER, email: '  Dana@Mail.Test ' });
    expect(registered.statusCode).toBe(201);
    expect(registered.json()).toMatchObject({ requiresVerification: true, email: 'dana@mail.test' });
    // No session yet: the only cookie is the one that ties this browser to the sign-up.
    expect([...client.cookies.keys()]).toEqual(['ma_session_reg']);

    const created = await findUser('dana@mail.test');
    expect(created).toMatchObject({ isEmailVerified: false, isPhoneVerified: false, phone: null, role: 'user' });
    expect(created!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(created!.unverifiedExpiresAt).not.toBeNull();

    // Signing in is refused until both are verified.
    const early = await client.post('/api/auth/login', { email: NEW_USER.email, password: PASSWORD });
    expect(early.statusCode).toBe(403);
    expect(early.json().code).toBe('ACCOUNT_NOT_VERIFIED');

    const emailStep = await client.post('/api/auth/verify-email', {
      email: NEW_USER.email,
      code: await h.codeFor(NEW_USER.email),
    });
    expect(emailStep.json()).toMatchObject({
      requiresVerification: true,
      isEmailVerified: true,
      isPhoneVerified: false,
    });
    expect(client.cookies.has('ma_session')).toBe(false);

    // The local number was stored in international form and the SMS went there.
    const phoneStep = await client.post('/api/auth/verify-phone', {
      email: NEW_USER.email,
      code: await h.codeFor(NEW_PHONE),
    });
    expect(phoneStep.statusCode).toBe(200);
    expect(phoneStep.json().user).toMatchObject({
      email: NEW_USER.email,
      isEmailVerified: true,
      isPhoneVerified: true,
    });
    // The session is in the cookie only, never in the body.
    expect(phoneStep.json().token).toBeUndefined();
    expect(client.cookies.has('ma_session')).toBe(true);

    const verified = await findUser(NEW_USER.email);
    expect(verified).toMatchObject({ phone: NEW_PHONE, unverifiedExpiresAt: null });

    const me = await client.get('/api/auth/me');
    expect(me.json().user).toMatchObject({ email: NEW_USER.email, name: 'Dana Levi' });
    expect(me.json().user.passwordHash).toBeUndefined();
  });

  test('the session cookie is httpOnly and SameSite=Lax; in production it is Secure with the __Host- prefix', async () => {
    const user = await makeAccount(database.db);
    const res = await h.client().post('/api/auth/login', { email: user.email, password: PASSWORD });
    const cookie = res.cookies.find((c) => c.name === 'ma_session')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(cookie.domain).toBeUndefined();

    const production = await createHarness(database.db, {
      env: {
        ...h.env,
        NODE_ENV: 'production',
        LOG_LEVEL: 'silent',
      },
    });
    try {
      const prod = await production.client().post('/api/auth/login', { email: user.email, password: PASSWORD });
      const secure = prod.cookies.find((c) => c.name === '__Host-ma_session')!;
      expect(secure).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
    } finally {
      await production.app.close();
    }
  });

  test('registering a taken email answers like a new one and tells only the owner', async () => {
    const owner = await makeAccount(database.db, { email: 'taken@mail.test', preferredLanguage: 'ar' });
    const fresh = await h.client().post('/api/auth/register', NEW_USER);
    const repeat = await h.client().post('/api/auth/register', {
      ...NEW_USER,
      email: owner.email,
      phone: '0521111111',
    });
    expect(repeat.statusCode).toBe(fresh.statusCode);
    expect({ ...repeat.json(), email: '' }).toEqual({ ...fresh.json(), email: '' });

    const notice = await h.emailTo(owner.email);
    expect(notice.subject).toBe('لديك حساب بالفعل');
    expect(notice.text).not.toMatch(/\d{6}/);
    // The existing account is untouched.
    expect((await findUser(owner.email))!.passwordHash).toBe(owner.passwordHash);
  });

  test('neither the lock nor a taken phone number says which emails have accounts', async () => {
    const known = await makeAccount(database.db);
    const guess = (email: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: ORIGIN },
        payload: { email, password: 'Wrong!Passw0rd' },
        remoteAddress: '203.0.113.50',
      });
    // An address nobody registered locks after the same number of wrong guesses.
    for (const email of [known.email, 'nobody@mail.test']) {
      for (let i = 0; i < LOGIN_MAX_FAILED_ATTEMPTS; i += 1) expect((await guess(email)).statusCode).toBe(401);
      expect([email, (await guess(email)).json().code]).toEqual([email, 'LOGIN_LOCKED']);
    }

    // Registering with a number that is already someone's is refused the same way
    // whether the email is free or already has an account.
    await makeAccount(database.db, { phone: NEW_PHONE });
    for (const email of [known.email, 'free@mail.test']) {
      const res = await h.client().post('/api/auth/register', { ...NEW_USER, email });
      expect([email, res.statusCode, res.json().code]).toEqual([email, 409, 'PHONE_IN_USE']);
    }
  });

  test('a phone number in use, verified or still pending, is refused', async () => {
    await makeAccount(database.db, { phone: NEW_PHONE });
    const owned = await h.client().post('/api/auth/register', NEW_USER);
    expect(owned.statusCode).toBe(409);
    expect(owned.json().code).toBe('PHONE_IN_USE');

    await h.client().post('/api/auth/register', { ...NEW_USER, phone: '0527777777' });
    const pending = await h
      .client()
      .post('/api/auth/register', { ...NEW_USER, email: 'other@mail.test', phone: '+972527777777' });
    expect(pending.statusCode).toBe(409);
    expect(await findUser('other@mail.test')).toBeUndefined();
  });

  test('weak passwords, bad emails and bad phone numbers are rejected', async () => {
    const attempt = (patch: object) => h.client().post('/api/auth/register', { ...NEW_USER, ...patch });
    for (const patch of [{ password: 'short1!' }, { password: 'alllowercase1!' }, { email: 'nope' }, { phone: '12' }]) {
      const res = await attempt(patch);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
    }
    // Markup cannot ride in on the name.
    await attempt({ name: '<b>Dana</b>  <script>' });
    expect((await findUser(NEW_USER.email))!.name).toBe('bDana/b script');
  });

  test('an abandoned sign-up stops holding its email and phone once it lapses', async () => {
    await h.client().post('/api/auth/register', NEW_USER);
    await database.db.update(users).set({ unverifiedExpiresAt: new Date(Date.now() - 1000) });
    h.clearMessages();

    const again = await h.client().post('/api/auth/register', { ...NEW_USER, name: 'Someone Else' });
    expect(again.statusCode).toBe(201);
    expect((await findUser(NEW_USER.email))!.name).toBe('Someone Else');
    // A fresh code went out; it is not the "already registered" notice.
    expect(await h.codeFor(NEW_USER.email)).toMatch(/^\d{6}$/);
  });

  test(`a code is burned after ${MAX_CODE_ATTEMPTS} wrong guesses, even if the next guess is right`, async () => {
    const client = h.client();
    await client.post('/api/auth/register', NEW_USER);
    const right = await h.codeFor(NEW_USER.email);
    const wrong = right === '000000' ? '000001' : '000000';

    for (let i = 1; i < MAX_CODE_ATTEMPTS; i += 1) {
      const res = await client.post('/api/auth/verify-email', { email: NEW_USER.email, code: wrong });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'INVALID_CODE', attemptsRemaining: MAX_CODE_ATTEMPTS - i });
    }
    const last = await client.post('/api/auth/verify-email', { email: NEW_USER.email, code: wrong });
    expect(last.statusCode).toBe(429);
    const locked = await client.post('/api/auth/verify-email', { email: NEW_USER.email, code: right });
    expect(locked.statusCode).toBe(429);
    expect((await findUser(NEW_USER.email))!.isEmailVerified).toBe(false);
  });

  test('a burst of simultaneous guesses cannot get more tries than the limit', async () => {
    const client = h.client();
    await client.post('/api/auth/register', NEW_USER);
    const right = await h.codeFor(NEW_USER.email);
    const guesses = Array.from({ length: 40 }, (_, i) => String(100000 + i)).filter((g) => g !== right);

    const results = await Promise.all(
      guesses.map((code) => client.post('/api/auth/verify-email', { email: NEW_USER.email, code }))
    );
    // Four guesses were told "wrong", the fifth used the last attempt, the rest were never compared.
    expect(results.filter((r) => r.statusCode === 400)).toHaveLength(MAX_CODE_ATTEMPTS - 1);
    expect(results.filter((r) => r.statusCode === 429)).toHaveLength(guesses.length - (MAX_CODE_ATTEMPTS - 1));
    const [row] = await database.db
      .select()
      .from(verificationCodes)
      .where(eq(verificationCodes.purpose, 'email_verify'));
    expect(row!.attempts).toBe(MAX_CODE_ATTEMPTS);
  });

  test('an expired code answers 410, and a resend waits for the cooldown', async () => {
    const client = h.client();
    await client.post('/api/auth/register', NEW_USER);
    const code = await h.codeFor(NEW_USER.email);

    const tooSoon = await client.post('/api/auth/resend-verification', { email: NEW_USER.email });
    expect(tooSoon.statusCode).toBe(429);
    expect(tooSoon.json().code).toBe('RESEND_COOLDOWN');

    await database.db
      .update(verificationCodes)
      .set({ expiresAt: new Date(Date.now() - 1000), lastSentAt: new Date(Date.now() - 5 * 60_000) });
    const expired = await client.post('/api/auth/verify-email', { email: NEW_USER.email, code });
    expect(expired.statusCode).toBe(410);

    // The phone row survives expiry so the resend still knows the number.
    const phoneExpired = await client.post('/api/auth/verify-phone', {
      email: NEW_USER.email,
      code: await h.codeFor(NEW_PHONE),
    });
    expect(phoneExpired.statusCode).toBe(410);
    h.clearMessages();
    const resent = await client.post('/api/auth/resend-phone-verification', { email: NEW_USER.email });
    expect(resent.statusCode).toBe(200);
    const verified = await client.post('/api/auth/verify-phone', {
      email: NEW_USER.email,
      code: await h.codeFor(NEW_PHONE),
    });
    expect(verified.json()).toMatchObject({ isPhoneVerified: true, isEmailVerified: false });
  });

  test('a resend whose message cannot be delivered leaves the earlier code usable', async () => {
    const client = h.client();
    await client.post('/api/auth/register', NEW_USER);
    const original = await h.codeFor(NEW_USER.email);
    await database.db.update(verificationCodes).set({ lastSentAt: new Date(Date.now() - 5 * 60_000) });

    h.failEmail = true;
    const failed = await client.post('/api/auth/resend-verification', { email: NEW_USER.email });
    expect(failed.statusCode).toBe(502);
    h.failEmail = false;

    const ok = await client.post('/api/auth/verify-email', { email: NEW_USER.email, code: original });
    expect(ok.statusCode).toBe(200);
  });
});

describe('sign-in', () => {
  test('wrong password and unknown email give the same answer', async () => {
    const user = await makeAccount(database.db);
    const wrong = await h.client().post('/api/auth/login', { email: user.email, password: 'Wrong!Passw0rd' });
    const unknown = await h.client().post('/api/auth/login', { email: 'nobody@mail.test', password: PASSWORD });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
  });

  test(`${LOGIN_MAX_FAILED_ATTEMPTS} failures lock that address only; the owner elsewhere still signs in`, async () => {
    const user = await makeAccount(database.db);
    const tryLogin = (ip: string, password: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: ORIGIN },
        payload: { email: user.email, password },
        remoteAddress: ip,
      });

    for (let i = 0; i < LOGIN_MAX_FAILED_ATTEMPTS; i += 1) {
      expect((await tryLogin('203.0.113.9', 'Wrong!Passw0rd')).statusCode).toBe(401);
    }
    // Locked now, even with the right password.
    const locked = await tryLogin('203.0.113.9', PASSWORD);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe('LOGIN_LOCKED');

    expect((await tryLogin('198.51.100.7', PASSWORD)).statusCode).toBe(200);
  });

  test('a successful sign-in clears the failure streak', async () => {
    const user = await makeAccount(database.db);
    const client = h.client();
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < LOGIN_MAX_FAILED_ATTEMPTS - 1; i += 1) {
        await client.post('/api/auth/login', { email: user.email, password: 'Wrong!Passw0rd' });
      }
      expect((await client.post('/api/auth/login', { email: user.email, password: PASSWORD })).statusCode).toBe(200);
    }
  });

  test('a banned account is told so only after the right password, and its sessions stop working', async () => {
    const user = await makeAccount(database.db);
    const client = await signIn(h, user);
    await database.db.update(users).set({ status: 'BANNED' }).where(eq(users.id, user.id));

    expect((await client.get('/api/auth/me')).statusCode).toBe(403);
    expect((await client.get('/api/account/preferences')).json().code).toBe('ACCOUNT_BANNED');

    const wrong = await h.client().post('/api/auth/login', { email: user.email, password: 'Wrong!Passw0rd' });
    expect(wrong.statusCode).toBe(401);
    const right = await h.client().post('/api/auth/login', { email: user.email, password: PASSWORD });
    expect(right.statusCode).toBe(403);
    expect(right.json().code).toBe('ACCOUNT_BANNED');
  });

  test('sign-out ends the session on the server, not just in the browser', async () => {
    const user = await makeAccount(database.db);
    const client = await signIn(h, user);
    const stolen = client.cookies.get('ma_session')!;

    expect((await client.post('/api/auth/logout')).statusCode).toBe(200);
    expect(client.cookies.has('ma_session')).toBe(false);
    expect(await database.db.select().from(sessions)).toHaveLength(0);

    // A copy of the old cookie is worthless.
    const replay = h.client();
    replay.cookies.set('ma_session', stolen);
    expect((await replay.get('/api/auth/me')).json()).toEqual({ user: null });
    expect(replay.cookies.has('ma_session')).toBe(false);
  });

  test('logout-all ends the sessions on every device', async () => {
    const user = await makeAccount(database.db);
    const laptop = await signIn(h, user);
    const phone = await signIn(h, user);

    expect((await laptop.post('/api/auth/logout-all')).statusCode).toBe(200);
    expect((await phone.get('/api/auth/me')).json()).toEqual({ user: null });
    expect((await laptop.get('/api/account/preferences')).statusCode).toBe(401);
  });

  test('only the hash of the session token is stored', async () => {
    const user = await makeAccount(database.db);
    const client = await signIn(h, user);
    const token = client.cookies.get('ma_session')!;
    const [row] = await database.db.select().from(sessions);
    expect(row!.tokenHash).not.toContain(token);
    expect(row!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test('anonymous /me is an ordinary answer and protected routes answer 401', async () => {
    expect((await h.client().get('/api/auth/me')).json()).toEqual({ user: null });
    const res = await h.client().get('/api/account/preferences');
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('UNAUTHORIZED');
  });
});

describe('phone sign-in', () => {
  test('a texted code signs the owner of a verified number in', async () => {
    const user = await makeAccount(database.db, { phone: NEW_PHONE, preferredLanguage: 'he' });
    const client = h.client();
    const asked = await client.post('/api/auth/phone/request', { phone: '050 123 4567' });
    expect(asked.statusCode).toBe(200);
    expect(h.texts.at(-1)!.body).toContain('קוד ההתחברות');

    const res = await client.post('/api/auth/phone/verify', { phone: NEW_PHONE, code: await h.codeFor(NEW_PHONE) });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.id).toBe(user.id);
    expect((await client.get('/api/auth/me')).json().user.id).toBe(user.id);

    // The code worked once.
    const again = await h.client().post('/api/auth/phone/verify', { phone: NEW_PHONE, code: '123456' });
    expect(again.statusCode).toBe(400);
  });

  test('an unknown number gets the same answer and no SMS', async () => {
    await makeAccount(database.db, { phone: NEW_PHONE });
    const known = await h.client().post('/api/auth/phone/request', { phone: NEW_PHONE });
    const unknown = await h.client().post('/api/auth/phone/request', { phone: '+972529999999' });
    expect(unknown.statusCode).toBe(known.statusCode);
    expect(unknown.json()).toEqual(known.json());
    expect(h.texts).toHaveLength(1);
  });

  test('an SMS that fails to send leaves no usable code and no cooldown', async () => {
    await makeAccount(database.db, { phone: NEW_PHONE });
    h.failSms = true;
    expect((await h.client().post('/api/auth/phone/request', { phone: NEW_PHONE })).statusCode).toBe(502);
    expect(await database.db.select().from(verificationCodes)).toHaveLength(0);
    h.failSms = false;
    expect((await h.client().post('/api/auth/phone/request', { phone: NEW_PHONE })).statusCode).toBe(200);
  });
});

describe('password reset', () => {
  test('the emailed code sets a new password and signs every session out', async () => {
    const user = await makeAccount(database.db, { preferredLanguage: 'en' });
    const oldSession = await signIn(h, user);

    const asked = await h.client().post('/api/auth/password/forgot', { email: user.email });
    expect(asked.statusCode).toBe(200);
    const code = await h.codeFor(user.email);

    const weak = await h
      .client()
      .post('/api/auth/password/reset', { email: user.email, code, newPassword: 'weakpass' });
    expect(weak.statusCode).toBe(400);

    const next = 'Another!Passw0rd';
    const reset = await h.client().post('/api/auth/password/reset', { email: user.email, code, newPassword: next });
    expect(reset.statusCode).toBe(200);

    expect((await oldSession.get('/api/auth/me')).json()).toEqual({ user: null });
    expect((await h.client().post('/api/auth/login', { email: user.email, password: PASSWORD })).statusCode).toBe(401);
    expect((await h.client().post('/api/auth/login', { email: user.email, password: next })).statusCode).toBe(200);
    // The owner is told the password changed.
    expect((await h.emailTo(user.email, 'password was changed')).text).toContain('signed out');

    // The code cannot be used a second time.
    const replay = await h
      .client()
      .post('/api/auth/password/reset', { email: user.email, code, newPassword: PASSWORD });
    expect(replay.statusCode).toBe(400);
  });

  test('asking for an unknown email answers the same and sends nothing', async () => {
    const user = await makeAccount(database.db);
    const known = await h.client().post('/api/auth/password/forgot', { email: user.email });
    const unknown = await h.client().post('/api/auth/password/forgot', { email: 'nobody@mail.test' });
    expect(unknown.json()).toEqual(known.json());
    await h.codeFor(user.email);
    expect(h.emails).toHaveLength(1);
  });

  test('resetting an account whose email was never verified drops the phone attached to it', async () => {
    const user = await makeAccount(database.db, { isEmailVerified: false, phone: NEW_PHONE });
    await h.client().post('/api/auth/password/forgot', { email: user.email });
    const code = await h.codeFor(user.email);
    await h.client().post('/api/auth/password/reset', { email: user.email, code, newPassword: 'Another!Passw0rd' });
    expect(await findUser(user.email)).toMatchObject({ phone: null, isPhoneVerified: false });
  });
});
