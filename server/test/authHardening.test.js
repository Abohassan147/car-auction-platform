/**
 * Regression tests for the phase-4 auth hardening:
 * - H5: session tokens carry a version; a bumped version rejects older tokens, and
 *       the middleware never falls back to an email lookup
 * - H6: failed-login lockout is scoped to (account, IP), never the account alone
 * - H7: email/SMS backoff buckets are (requester, recipient), not recipient-only
 * - M1: unverified accounts carry a TTL marker that verification clears
 * - M2: unknown accounts get the same answers as known ones on the public endpoints
 *
 * Run with: npm test (node --test). No database needed — every unit here is pure.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/car_auction';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { config } = await import('../src/config/env.js');
const {
  signSessionToken,
  isTokenVersionCurrent,
  revokeAllSessions,
  currentTokenVersion,
} = await import('../src/utils/sessionToken.js');
const {
  assertLoginAllowed,
  recordLoginFailure,
  clearLoginFailures,
  resetLoginGuard,
  LOGIN_MAX_FAILED_ATTEMPTS,
} = await import('../src/services/loginGuard.js');
const { checkEmailRateLimit } = await import('../src/services/mailer.js');
const { checkSmsRateLimit } = await import('../src/services/sms.js');
const { requireAuth } = await import('../src/middlewares/auth.js');
const User = (await import('../src/models/User.js')).default;

const fakeUser = (overrides = {}) => ({
  _id: { toString: () => '6ad4ec35f44cb5e27755bd13' },
  email: 'owner@example.com',
  role: 'user',
  name: 'Owner',
  ...overrides,
});

describe('H5 — token versioning', () => {
  test('a token signed before revokeAllSessions is no longer current', () => {
    const user = fakeUser();
    const token = signSessionToken(user);
    const payload = jwt.verify(token, config.jwtSecret);
    assert.equal(payload.tv, 0);
    assert.ok(isTokenVersionCurrent(payload, user));

    revokeAllSessions(user);
    assert.equal(currentTokenVersion(user), 1);
    assert.ok(!isTokenVersionCurrent(payload, user));

    const fresh = jwt.verify(signSessionToken(user), config.jwtSecret);
    assert.equal(fresh.tv, 1);
    assert.ok(isTokenVersionCurrent(fresh, user));
  });

  test('legacy tokens without tv match version 0 only', () => {
    assert.ok(isTokenVersionCurrent({ sub: 'x' }, { tokenVersion: 0 }));
    assert.ok(isTokenVersionCurrent({ sub: 'x' }, {}));
    assert.ok(!isTokenVersionCurrent({ sub: 'x' }, { tokenVersion: 3 }));
  });

  test('requireAuth looks the user up by id only, never by the email claim', async () => {
    const calls = [];
    const originalFindById = User.findById;
    const originalFindOne = User.findOne;
    User.findById = (id) => { calls.push(['findById', String(id)]); return Promise.resolve(null); };
    User.findOne = (filter) => { calls.push(['findOne', filter]); return Promise.resolve({ email: 'someone@else' }); };
    try {
      // A syntactically valid ObjectId that resolves to no user, plus a real email claim.
      const token = jwt.sign({ sub: '6ad4ec35f44cb5e27755bd13', email: 'someone@else' }, config.jwtSecret);
      const req = { headers: { authorization: `Bearer ${token}` } };
      const errors = [];
      const next = (err) => errors.push(err);
      await requireAuth[0](req, {}, (err) => { if (err) errors.push(err); });
      await requireAuth[1](req, {}, next);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].status, 401);
      assert.deepEqual(calls.map((c) => c[0]), ['findById']);
      assert.equal(req.user, undefined);
    } finally {
      User.findById = originalFindById;
      User.findOne = originalFindOne;
    }
  });

  test('requireAuth rejects a token whose version is behind the user', async () => {
    const originalFindById = User.findById;
    User.findById = () => Promise.resolve({ _id: 'u', status: 'ACTIVE', tokenVersion: 2 });
    try {
      const token = jwt.sign({ sub: '6ad4ec35f44cb5e27755bd13', tv: 1 }, config.jwtSecret);
      const req = { headers: { authorization: `Bearer ${token}` } };
      await requireAuth[0](req, {}, () => {});
      let error = null;
      await requireAuth[1](req, {}, (err) => { error = err; });
      assert.equal(error?.status, 401);
      assert.equal(req.user, undefined);
    } finally {
      User.findById = originalFindById;
    }
  });
});

describe('H6 — login lockout per (account, IP)', () => {
  beforeEach(() => resetLoginGuard());

  test('five failures from one IP lock that IP only; the owner elsewhere still signs in', () => {
    for (let i = 0; i < LOGIN_MAX_FAILED_ATTEMPTS; i += 1) recordLoginFailure('acct', '203.0.113.9');
    assert.throws(() => assertLoginAllowed('acct', '203.0.113.9'), (err) => err.status === 429);
    assert.doesNotThrow(() => assertLoginAllowed('acct', '198.51.100.4'));
    assert.doesNotThrow(() => assertLoginAllowed('other-acct', '203.0.113.9'));
  });

  test('a successful login clears the streak for that pair', () => {
    for (let i = 0; i < LOGIN_MAX_FAILED_ATTEMPTS - 1; i += 1) recordLoginFailure('acct', '203.0.113.9');
    clearLoginFailures('acct', '203.0.113.9');
    const state = recordLoginFailure('acct', '203.0.113.9');
    assert.equal(state.failedAttempts, 1);
    assert.equal(state.lockUntil, null);
  });
});

describe('H7 — message backoff keyed by requester and recipient', () => {
  test('an attacker exhausting a recipient does not block the owner (email)', () => {
    const victim = `victim-${Date.now()}@example.com`;
    const attacker = checkEmailRateLimit(victim, 'ip:203.0.113.9');
    assert.ok(attacker.allowed);
    assert.equal(attacker.key, `ip:203.0.113.9|${victim}`);
    // Schedule: attempt 2 immediately, attempt 3 only after 2 minutes…
    assert.ok(checkEmailRateLimit(victim, 'ip:203.0.113.9').allowed);
    assert.equal(checkEmailRateLimit(victim, 'ip:203.0.113.9').allowed, false);
    // …but a different requester (the owner, or the owner's own session) still may send.
    assert.ok(checkEmailRateLimit(victim, 'ip:198.51.100.4').allowed);
    assert.ok(checkEmailRateLimit(victim, 'user:owner').allowed);
  });

  test('same for SMS', () => {
    const victim = `+1555${String(Date.now()).slice(-7)}`;
    assert.ok(checkSmsRateLimit(victim, 'ip:203.0.113.9').allowed);
    assert.ok(checkSmsRateLimit(victim, 'ip:203.0.113.9').allowed);
    assert.equal(checkSmsRateLimit(victim, 'ip:203.0.113.9').allowed, false);
    assert.ok(checkSmsRateLimit(victim, 'user:owner').allowed);
  });
});

describe('M1 — unverified accounts expire', () => {
  test('the schema has a TTL index on unverifiedExpiresAt', () => {
    const ttl = User.schema.indexes().find(([fields]) => fields.unverifiedExpiresAt === 1);
    assert.ok(ttl, 'TTL index missing');
    assert.equal(ttl[1].expireAfterSeconds, 0);
  });

  test('the model carries tokenVersion and unverifiedExpiresAt', () => {
    assert.equal(User.schema.path('tokenVersion').instance, 'Number');
    assert.equal(User.schema.path('unverifiedExpiresAt').instance, 'Date');
    assert.equal(User.schema.path('loginProtection.failedAttempts'), undefined);
  });
});

describe('M2 — no user enumeration on public auth endpoints', () => {
  test('unknown accounts answer like known ones', async () => {
    const { register, requestPhoneLogin, verifyPhoneLogin, verifyEmail, verifyPhone, resendPhoneVerification } =
      await import('../src/controllers/authController.js');
    const originalFindOne = User.findOne;
    const originalCreate = User.create;
    // Every lookup misses; a chained .select() must miss too.
    User.findOne = () => ({ select: () => Promise.resolve(null), then: (resolve) => resolve(null) });
    User.create = () => Promise.reject(new Error('must not create'));
    const res = () => {
      const out = { statusCode: 200, body: null };
      out.status = (code) => { out.statusCode = code; return out; };
      out.json = (body) => { out.body = body; return out; };
      return out;
    };
    const req = (body) => ({ body, ip: '203.0.113.9' });
    try {
      const phoneReq = res();
      await requestPhoneLogin(req({ phone: '+15550000001' }), phoneReq);
      assert.match(phoneReq.body.message, /If an account exists/);

      const resend = res();
      await resendPhoneVerification(req({ email: 'nobody@example.com' }), resend);
      assert.match(resend.body.message, /If an account exists/);

      for (const handler of [verifyEmail, verifyPhone]) {
        await assert.rejects(
          () => handler(req({ email: 'nobody@example.com', code: '123456' }), res()),
          (err) => err.status === 400 && err.message === 'Invalid verification code.'
        );
      }
      await assert.rejects(
        () => verifyPhoneLogin(req({ phone: '+15550000001', code: '123456' }), res()),
        (err) => err.status === 400 && err.message === 'Invalid verification code.'
      );

      // Existing email on register: looks exactly like a successful registration.
      User.findOne = () => ({ select: () => Promise.resolve({ email: 'taken@example.com' }), then: (resolve) => resolve({ email: 'taken@example.com' }) });
      const reg = res();
      await register(req({ name: 'X', email: 'taken@example.com', password: 'Secret12!', phone: '+15550000002' }), reg);
      assert.equal(reg.statusCode, 201);
      assert.equal(reg.body.requiresVerification, true);
      assert.equal(reg.body.email, 'taken@example.com');
    } finally {
      User.findOne = originalFindOne;
      User.create = originalCreate;
    }
  });
});
