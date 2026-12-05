/**
 * Changes a signed-in user makes to their own account.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { Database } from '../src/db/client.ts';
import { users, verificationCodes } from '../src/db/schema.ts';
import { createHarness, makeAccount, PASSWORD, signIn, type Harness } from './support/app.ts';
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

async function reload(id: string) {
  const [user] = await database.db.select().from(users).where(eq(users.id, id));
  return user!;
}

test('changing the email needs the password and a code sent to the new address', async () => {
  const user = await makeAccount(database.db, { email: 'old@mail.test', preferredLanguage: 'en' });
  const client = await signIn(h, user);
  const otherDevice = await signIn(h, user);
  const cookieBefore = client.cookies.get('ma_session');

  const wrong = await client.post('/api/account/email/request', {
    newEmail: 'new@mail.test',
    currentPassword: 'Wrong!Passw0rd',
  });
  expect(wrong.statusCode).toBe(400);
  expect(wrong.json().code).toBe('WRONG_PASSWORD');

  const asked = await client.post('/api/account/email/request', {
    newEmail: 'New@Mail.Test',
    currentPassword: PASSWORD,
  });
  expect(asked.statusCode).toBe(200);
  // Nothing changes until the code is confirmed.
  expect((await reload(user.id)).email).toBe('old@mail.test');

  const done = await client.post('/api/account/email/verify', { code: await h.codeFor('new@mail.test') });
  expect(done.statusCode).toBe(200);
  expect(done.json()).toMatchObject({ email: 'new@mail.test' });
  expect((await reload(user.id)).email).toBe('new@mail.test');

  // This device continues on a new session; the other one is signed out.
  expect(client.cookies.get('ma_session')).not.toBe(cookieBefore);
  expect((await client.get('/api/auth/me')).json().user.email).toBe('new@mail.test');
  expect((await otherDevice.get('/api/auth/me')).json()).toEqual({ user: null });

  // The old address is told.
  expect((await h.emailTo('old@mail.test', 'email was changed')).text).toContain('no longer linked');
});

test('an email that belongs to someone else, or the current one, is refused', async () => {
  const user = await makeAccount(database.db);
  const other = await makeAccount(database.db);
  const client = await signIn(h, user);

  const same = await client.post('/api/account/email/request', { newEmail: user.email, currentPassword: PASSWORD });
  expect(same.json().code).toBe('SAME_EMAIL');
  const taken = await client.post('/api/account/email/request', { newEmail: other.email, currentPassword: PASSWORD });
  expect(taken.statusCode).toBe(409);
  expect(h.emails).toHaveLength(0);
});

test('an email taken between the request and the code is refused at the end', async () => {
  const user = await makeAccount(database.db);
  const client = await signIn(h, user);
  await client.post('/api/account/email/request', { newEmail: 'wanted@mail.test', currentPassword: PASSWORD });
  const code = await h.codeFor('wanted@mail.test');
  await makeAccount(database.db, { email: 'wanted@mail.test' });

  const res = await client.post('/api/account/email/verify', { code });
  expect(res.statusCode).toBe(409);
  expect((await reload(user.id)).email).toBe(user.email);
  // The failed change did not sign the user out.
  expect((await client.get('/api/auth/me')).json().user.id).toBe(user.id);
});

test('changing the password needs the old one and an emailed code, and signs other devices out', async () => {
  const user = await makeAccount(database.db, { preferredLanguage: 'en' });
  const client = await signIn(h, user);
  const otherDevice = await signIn(h, user);
  const next = 'Another!Passw0rd';

  const same = await client.post('/api/account/password/request', { currentPassword: PASSWORD, newPassword: PASSWORD });
  expect(same.json().code).toBe('SAME_PASSWORD');
  const weak = await client.post('/api/account/password/request', { currentPassword: PASSWORD, newPassword: 'weak' });
  expect(weak.json().code).toBe('VALIDATION_ERROR');

  await client.post('/api/account/password/request', { currentPassword: PASSWORD, newPassword: next });
  // The new password is not active before the code.
  expect((await h.client().post('/api/auth/login', { email: user.email, password: next })).statusCode).toBe(401);

  const code = await h.codeFor(user.email);
  const wrong = code === '000000' ? '000001' : '000000';
  expect((await client.post('/api/account/password/verify', { code: wrong })).statusCode).toBe(400);
  expect((await client.post('/api/account/password/verify', { code })).statusCode).toBe(200);

  expect((await client.get('/api/auth/me')).json().user.id).toBe(user.id);
  expect((await otherDevice.get('/api/auth/me')).json()).toEqual({ user: null });
  expect((await h.client().post('/api/auth/login', { email: user.email, password: PASSWORD })).statusCode).toBe(401);
  expect((await h.client().post('/api/auth/login', { email: user.email, password: next })).statusCode).toBe(200);
  await h.emailTo(user.email, 'password was changed');
});

test('a password reset cancels a password change that was waiting for its code', async () => {
  const user = await makeAccount(database.db);
  const hijacked = await signIn(h, user);
  await hijacked.post('/api/account/password/request', { currentPassword: PASSWORD, newPassword: 'Hijack!Passw0rd' });
  const changeCode = await h.codeFor(user.email);
  h.clearMessages();

  await h.client().post('/api/auth/password/forgot', { email: user.email });
  const resetCode = await h.codeFor(user.email);
  await h
    .client()
    .post('/api/auth/password/reset', { email: user.email, code: resetCode, newPassword: 'Owner!Passw0rd1' });

  expect(await database.db.select().from(verificationCodes)).toHaveLength(0);
  expect((await hijacked.post('/api/account/password/verify', { code: changeCode })).statusCode).toBe(401);
});

test('changing the phone keeps the old number until the new one is confirmed', async () => {
  const user = await makeAccount(database.db, { phone: '+972501111111' });
  const other = await makeAccount(database.db, { phone: '+972502222222' });
  const client = await signIn(h, user);

  const noPassword = await client.post('/api/account/phone/request', { phone: '0503333333' });
  expect(noPassword.statusCode).toBe(400);
  const taken = await client.post('/api/account/phone/request', { phone: other.phone, currentPassword: PASSWORD });
  expect(taken.statusCode).toBe(409);
  const current = await client.post('/api/account/phone/request', { phone: user.phone, currentPassword: PASSWORD });
  expect(current.json().code).toBe('PHONE_ALREADY_VERIFIED');

  const asked = await client.post('/api/account/phone/request', { phone: '050-333-3333', currentPassword: PASSWORD });
  expect(asked.statusCode).toBe(200);
  expect(await reload(user.id)).toMatchObject({ phone: '+972501111111', isPhoneVerified: true });
  expect((await client.get('/api/account/preferences')).json()).toMatchObject({
    phone: '+972501111111',
    pendingPhone: '+972503333333',
  });

  const done = await client.post('/api/account/phone/verify', { code: await h.codeFor('+972503333333') });
  expect(done.json()).toMatchObject({ phone: '+972503333333' });
  expect(await reload(user.id)).toMatchObject({ phone: '+972503333333', isPhoneVerified: true });
});

test('the language preference is saved and validated', async () => {
  const user = await makeAccount(database.db);
  const client = await signIn(h, user);
  const saved = await client.put('/api/account/preferences', { preferredLanguage: 'ar' });
  expect(saved.json()).toMatchObject({ preferredLanguage: 'ar' });
  expect((await reload(user.id)).preferredLanguage).toBe('ar');
  expect((await client.put('/api/account/preferences', { preferredLanguage: 'fr' })).statusCode).toBe(400);
});
