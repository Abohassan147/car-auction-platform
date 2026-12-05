/**
 * The pieces under the auth routes: message pacing, session lifetimes, cleanup,
 * the provider adapters and configuration checks.
 */
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { normalizePhone } from '@shared';
import { loadEnv } from '../src/config/env.ts';
import type { Database } from '../src/db/client.ts';
import { sessions, throttles, users, verificationCodes } from '../src/db/schema.ts';
import { AppError } from '../src/http/errors.ts';
import { startScheduler } from '../src/jobs/scheduler.ts';
import { deleteStaleCodes, issueCode } from '../src/modules/auth/codes.ts';
import { createDelivery, createMailDomainCheck } from '../src/modules/auth/delivery.ts';
import { codeEmail, noticeEmail, smsText } from '../src/modules/auth/messages.ts';
import { hashPassword, verifyPassword } from '../src/modules/auth/passwords.ts';
import { deleteLapsedAccounts } from '../src/modules/auth/service.ts';
import {
  createSession,
  deleteExpiredSessions,
  resolveSession,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
} from '../src/modules/auth/sessions.ts';
import { deleteExpiredThrottles, GLOBAL_SENDS_PER_MINUTE, takeSendSlot } from '../src/modules/auth/throttle.ts';
import { createMailer } from '../src/services/mailer.ts';
import { createSmsSender } from '../src/services/sms.ts';
import { PRODUCTION_SETTINGS, testEnv } from './support/app.ts';
import { makeUser, openTestDatabase, resetDatabase } from './support/db.ts';

let database: Database;
const SECRET = 'test-secret-test-secret-test-secret-0123';
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as unknown as FastifyBaseLogger;

beforeAll(() => {
  database = openTestDatabase(5);
});
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  await resetDatabase(database.db);
  vi.clearAllMocks();
});

const minutes = (n: number) => n * 60_000;
const at = (base: Date, offsetMs: number) => new Date(base.getTime() + offsetMs);

describe('phone numbers', () => {
  test('local and international forms normalise to E.164', () => {
    expect(normalizePhone('050-123-4567')).toBe('+972501234567');
    expect(normalizePhone('(050) 123 4567')).toBe('+972501234567');
    expect(normalizePhone('972501234567')).toBe('+972501234567');
    expect(normalizePhone('00972501234567')).toBe('+972501234567');
    expect(normalizePhone('+972 050 123 4567')).toBe('+972501234567');
    expect(normalizePhone('04-8123456')).toBe('+97248123456');
    expect(normalizePhone('+15551234567')).toBe('+15551234567');
  });

  test('anything else is rejected', () => {
    for (const bad of ['', '12345', 'phone', '+0501234567', '050123456789012345', null, 501234567]) {
      expect(normalizePhone(bad)).toBeNull();
    }
  });
});

describe('passwords', () => {
  test('hashes are Argon2id, salted, and verify only the right password', async () => {
    const [a, b] = await Promise.all([hashPassword('Str0ng!Passw0rd'), hashPassword('Str0ng!Passw0rd')]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword(a, 'Str0ng!Passw0rd')).toBe(true);
    expect(await verifyPassword(a, 'str0ng!Passw0rd')).toBe(false);
  });

  test('a missing or corrupt stored hash is a failed check, not an error', async () => {
    expect(await verifyPassword(null, 'anything')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });
});

describe('sessions', () => {
  test('a session ends at its hard limit and after a week unused, and a touch keeps it alive', async () => {
    const user = await makeUser(database.db);
    const start = new Date('2026-01-01T00:00:00Z');
    const { token } = await createSession(database.db, user, {}, start);

    expect(await resolveSession(database.db, token, at(start, SESSION_IDLE_MS - 1000))).not.toBeNull();
    // That use refreshed last_seen_at, so the idle clock restarted from there.
    expect(await resolveSession(database.db, token, at(start, SESSION_IDLE_MS + minutes(60)))).not.toBeNull();
    expect(await resolveSession(database.db, token, at(start, 3 * SESSION_IDLE_MS))).toBeNull();

    const fresh = await createSession(database.db, user, {}, start);
    for (let day = 5; day < 30; day += 5) {
      expect(await resolveSession(database.db, fresh.token, at(start, day * 24 * minutes(60)))).not.toBeNull();
    }
    expect(await resolveSession(database.db, fresh.token, at(start, SESSION_ABSOLUTE_MS + 1))).toBeNull();
  });

  test('a session issued before the token version changed is dead', async () => {
    const user = await makeUser(database.db);
    const { token } = await createSession(database.db, user);
    expect((await resolveSession(database.db, token))!.user.id).toBe(user.id);
    await database.db.update(users).set({ tokenVersion: user.tokenVersion + 1 });
    expect(await resolveSession(database.db, token)).toBeNull();
  });

  test('malformed tokens are rejected without a lookup error', async () => {
    for (const token of ['', 'short', "x' or '1'='1", 'a'.repeat(500)]) {
      expect(await resolveSession(database.db, token)).toBeNull();
    }
  });
});

describe('message pacing', () => {
  const scope = 'ip:203.0.113.5';
  const to = 'someone@mail.test';

  test('sends to one recipient are spaced at once, then 2, 5 and 10 minutes, then an hour', async () => {
    const t0 = new Date('2026-01-01T00:00:00Z');
    const take = (offset: number) => takeSendSlot(database.db, 'email', scope, to, at(t0, offset));

    await take(0);
    await take(1000);
    await expect(take(minutes(1))).rejects.toMatchObject({ statusCode: 429, code: 'SEND_RATE_LIMITED' });
    await take(minutes(2) + 2000);
    await expect(take(minutes(5))).rejects.toMatchObject({ statusCode: 429 });
    await take(minutes(8));
    await expect(take(minutes(17))).rejects.toMatchObject({ statusCode: 429 });
    await take(minutes(19));
    // From here on, an hour apart.
    await expect(take(minutes(60))).rejects.toMatchObject({ statusCode: 429 });
    await take(minutes(80));
    // A day after the first send the count starts over.
    await take(minutes(24 * 60) + 1000);
    await take(minutes(24 * 60) + 2000);
  });

  test('one requester using up a recipient does not block another requester or recipient', async () => {
    const now = new Date();
    await takeSendSlot(database.db, 'sms', scope, '+972501234567', now);
    await takeSendSlot(database.db, 'sms', scope, '+972501234567', now);
    await expect(takeSendSlot(database.db, 'sms', scope, '+972501234567', now)).rejects.toBeInstanceOf(AppError);

    await takeSendSlot(database.db, 'sms', 'ip:198.51.100.1', '+972501234567', now);
    await takeSendSlot(database.db, 'sms', scope, '+972507654321', now);
  });

  test('there is a ceiling on all SMS per minute, whoever asks', async () => {
    const now = new Date();
    for (let i = 0; i < GLOBAL_SENDS_PER_MINUTE.sms; i += 1) {
      await takeSendSlot(database.db, 'sms', `ip:10.0.0.${i}`, `+97250000${String(i).padStart(4, '0')}`, now);
    }
    await expect(takeSendSlot(database.db, 'sms', 'ip:10.9.9.9', '+972509999999', now)).rejects.toMatchObject({
      statusCode: 429,
    });
    // Email has its own ceiling, and the SMS one reopens after a minute.
    await takeSendSlot(database.db, 'email', 'ip:10.9.9.9', to, now);
    await takeSendSlot(database.db, 'sms', 'ip:10.9.9.9', '+972509999999', at(now, minutes(1) + 1000));
  });

  test('a failed send gives its slot back; the table stores no address or number', async () => {
    const mailer = { send: vi.fn().mockRejectedValueOnce(new AppError(502, 'EMAIL_SEND_FAILED', 'down')) };
    const sms = { send: vi.fn() };
    const delivery = createDelivery({ db: database.db, mailer, sms, canReceiveMail: async () => true });
    const message = { to, subject: 's', text: 't', html: 'h' };

    await expect(delivery.email(scope, message)).rejects.toMatchObject({ statusCode: 502 });
    await delivery.email(scope, message);
    await delivery.email(scope, message);
    await expect(delivery.email(scope, message)).rejects.toMatchObject({ statusCode: 429 });
    expect(mailer.send).toHaveBeenCalledTimes(3);

    const rows = await database.db.select().from(throttles);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.key).toMatch(/^[0-9a-f]{64}$/);
  });

  test('mail to a domain that cannot receive it is refused before anything is sent', async () => {
    const mailer = { send: vi.fn() };
    const delivery = createDelivery({
      db: database.db,
      mailer,
      sms: { send: vi.fn() },
      canReceiveMail: createMailDomainCheck(),
    });
    for (const address of ['a@example.com', 'a@site.test', 'a@localhost', 'a@nodots']) {
      await expect(delivery.email(scope, { to: address, subject: 's', text: 't', html: 'h' })).rejects.toMatchObject({
        statusCode: 400,
        code: 'EMAIL_UNDELIVERABLE',
      });
    }
    expect(mailer.send).not.toHaveBeenCalled();
    expect(await database.db.select().from(throttles)).toHaveLength(0);
  });
});

describe('cleanup', () => {
  test('lapsed sign-ups, dead sessions, old codes and spent counters are removed; live ones stay', async () => {
    const now = new Date();
    const lapsed = await makeUser(database.db, {
      isEmailVerified: false,
      isPhoneVerified: false,
      unverifiedExpiresAt: at(now, -1000),
    });
    const pending = await makeUser(database.db, { isEmailVerified: false, unverifiedExpiresAt: at(now, minutes(60)) });
    const member = await makeUser(database.db);

    await issueCode(database.db, {
      userId: lapsed.id,
      purpose: 'phone_verify',
      target: '+972501234567',
      secret: SECRET,
    });
    await issueCode(database.db, { userId: member.id, purpose: 'email_change', target: 'x@mail.test', secret: SECRET });
    await issueCode(database.db, {
      userId: pending.id,
      purpose: 'email_verify',
      secret: SECRET,
      now: at(now, -minutes(25 * 60)),
    });
    await createSession(database.db, lapsed);
    const live = await createSession(database.db, member);
    await createSession(database.db, member, {}, at(now, -SESSION_ABSOLUTE_MS - 1000));
    await createSession(database.db, member, {}, at(now, -SESSION_IDLE_MS - 1000));
    await takeSendSlot(database.db, 'email', 'ip:1.1.1.1', 'old@mail.test', at(now, -minutes(25 * 60)));
    await takeSendSlot(database.db, 'email', 'ip:1.1.1.1', 'new@mail.test', now);

    expect(await deleteLapsedAccounts(database.db, now)).toBe(1);
    await deleteExpiredSessions(database.db, now);
    await deleteStaleCodes(database.db, now);
    await deleteExpiredThrottles(database.db, now);

    expect((await database.db.select().from(users)).map((u) => u.id).sort()).toEqual([pending.id, member.id].sort());
    // The lapsed account's code and session went with it; the day-old code is gone too.
    const codes = await database.db.select().from(verificationCodes);
    expect(codes.map((c) => c.purpose)).toEqual(['email_change']);
    const left = await database.db.select().from(sessions);
    expect(left).toHaveLength(1);
    expect((await resolveSession(database.db, live.token))!.user.id).toBe(member.id);
    // Global counter for the current minute + the recent recipient.
    expect(await database.db.select().from(throttles)).toHaveLength(2);
  });

  test('the scheduler runs tasks, skips overlapping runs, survives failures and stops cleanly', async () => {
    let slowRuns = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let failing = 0;
    const stop = startScheduler(
      [
        { name: 'slow', everyMs: 5, run: async () => void ((slowRuns += 1), await gate) },
        {
          name: 'failing',
          everyMs: 5,
          run: async () => {
            failing += 1;
            throw new Error('boom');
          },
        },
      ],
      log
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(slowRuns).toBe(1);
    expect(failing).toBeGreaterThan(2);
    expect(log.error).toHaveBeenCalled();

    release();
    await stop();
    const after = failing;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(failing).toBe(after);
  });
});

describe('message texts', () => {
  test('each language gets its own text, direction and the code', () => {
    const he = codeEmail('verify_email', 'he', 'a@mail.test', '123456');
    expect(he.subject).toBe('אימות כתובת האימייל');
    expect(he.html).toContain('dir="rtl"');
    expect(he.html).toContain('<strong>123456</strong>');
    expect(codeEmail('password_reset', 'en', 'a@mail.test', '123456').html).toContain('dir="ltr"');
    expect(noticeEmail('email_changed', 'ar', 'a@mail.test').text).not.toMatch(/\d{6}/);
    expect(smsText('login_otp', 'ar', '654321')).toContain('654321');
  });
});

describe('provider adapters', () => {
  const message = { to: 'a@mail.test', subject: 'Subject', text: 'Text 123456', html: '<p>Text</p>' };

  test('email goes to SendGrid with the key in the header and the configured sender', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    const env = testEnv({
      SENDGRID_API_KEY: 'SG.test-key',
      EMAIL_FROM_EMAIL: 'no-reply@site.test',
      EMAIL_REPLY_TO: 'help@site.test',
    });
    await createMailer(env, log, fetchMock).send(message);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(init.headers.authorization).toBe('Bearer SG.test-key');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      personalizations: [{ to: [{ email: 'a@mail.test' }] }],
      from: { email: 'no-reply@site.test' },
      reply_to: { email: 'help@site.test' },
      subject: 'Subject',
    });
    expect(init.body).not.toContain('SG.test-key');
  });

  test('a provider refusal or outage becomes a 502 that says nothing about the provider', async () => {
    const env = testEnv({ SENDGRID_API_KEY: 'SG.test-key' });
    const refused = vi
      .fn()
      .mockResolvedValue(new Response('{"errors":[{"message":"bad key SG.test-key"}]}', { status: 401 }));
    await expect(createMailer(env, log, refused).send(message)).rejects.toMatchObject({
      statusCode: 502,
      message: 'Email could not be sent. Please try again.',
    });
    const down = vi.fn().mockRejectedValue(new Error('ECONNRESET'));
    await expect(createMailer(env, log, down).send(message)).rejects.toMatchObject({ statusCode: 502 });
  });

  test('SMS goes to Twilio as a form post with basic auth', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 201 }));
    const env = testEnv({
      TWILIO_ACCOUNT_SID: 'ACtest',
      TWILIO_AUTH_TOKEN: 'token',
      TWILIO_FROM_NUMBER: '+15550001111',
    });
    await createSmsSender(env, log, fetchMock).send({ to: '+972501234567', body: 'Code 123456' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json');
    expect(init.headers.authorization).toBe(`Basic ${Buffer.from('ACtest:token').toString('base64')}`);
    expect(Object.fromEntries(init.body)).toEqual({ To: '+972501234567', From: '+15550001111', Body: 'Code 123456' });

    const refused = vi.fn().mockResolvedValue(new Response('{}', { status: 400 }));
    await expect(createSmsSender(env, log, refused).send({ to: '+972501234567', body: 'x' })).rejects.toMatchObject({
      statusCode: 502,
    });
  });

  test('without a provider nothing is sent and the message is only logged', async () => {
    const fetchMock = vi.fn();
    await createMailer(testEnv(), log, fetchMock).send(message);
    await createSmsSender(testEnv(), log, fetchMock).send({ to: '+972501234567', body: 'x' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(2);
  });
});

describe('configuration', () => {
  const base = { DATABASE_URL: 'x', AUTH_SECRET: SECRET };

  test('a short or missing AUTH_SECRET stops the server from starting', () => {
    expect(() => loadEnv({ DATABASE_URL: 'x' })).toThrow(/AUTH_SECRET/);
    expect(() => loadEnv({ DATABASE_URL: 'x', AUTH_SECRET: 'too-short' })).toThrow(/AUTH_SECRET/);
  });

  test('production refuses to start without real email and SMS providers', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/SENDGRID_API_KEY[\s\S]*TWILIO_ACCOUNT_SID/);
    const production = { ...base, ...PRODUCTION_SETTINGS, CLIENT_URL: 'https://app.example.test' };
    expect(loadEnv(production).RUN_JOBS).toBe(true);
  });

  test('production refuses settings that are only safe on a developer machine', () => {
    const production = { ...base, ...PRODUCTION_SETTINGS, CLIENT_URL: 'https://app.example.test' };
    const refused = (patch: NodeJS.ProcessEnv, what: RegExp) =>
      expect(() => loadEnv({ ...production, ...patch }), JSON.stringify(patch)).toThrow(what);
    // The secret from the example file, or one that is a few characters repeated.
    refused({ AUTH_SECRET: 'change-me-change-me-change-me-change-me' }, /AUTH_SECRET/);
    refused({ AUTH_SECRET: 'abcabcabcabcabcabcabcabcabcabcabcabc' }, /AUTH_SECRET/);
    // The site's address: https, and not this machine.
    refused({ CLIENT_URL: 'http://app.example.test' }, /CLIENT_URL/);
    refused({ CLIENT_URL: 'https://localhost:3000' }, /CLIENT_URL/);
    refused({ CLIENT_URL: 'https://app.example.test, http://127.0.0.1:3000' }, /CLIENT_URL/);
    refused({ CLIENT_URL: 'https://app.example.test/path' }, /CLIENT_URL/);
    refused({ ADMIN_2FA_REQUIRED: 'false' }, /ADMIN_2FA_REQUIRED/);
    refused({ TURNSTILE_SECRET_KEY: '' }, /TURNSTILE_SECRET_KEY/);
    refused({ PAYMENT_PROVIDER: 'sandbox' }, /PAYMENT_PROVIDER/);
    // None of it is asked for outside production.
    expect(loadEnv({ ...base, CLIENT_URL: 'http://localhost:3000', ADMIN_2FA_REQUIRED: 'false' }).NODE_ENV).toBe(
      'development'
    );
  });

  test('SameSite=None is only accepted where the cookie is Secure', () => {
    expect(() => loadEnv({ ...base, SESSION_COOKIE_SAMESITE: 'none' })).toThrow(/SESSION_COOKIE_SAMESITE/);
    expect(loadEnv({ ...base, RUN_JOBS: 'false' }).RUN_JOBS).toBe(false);
  });
});
