/**
 * Behaviour pins for the helpers extracted in the phase-6 de-duplication.
 * The seven inline copies of the
 * "check a verification code" block, the cooldown check, the record factories, the
 * limiter, the public-user payload and the seller/winner resolution now live here,
 * so these tests describe the one behaviour every flow shares.
 *
 * Run with: npm test (node --test). No database needed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { fakeDocument as fakeUser } from '../test-utils/fakeDocument.js';


process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/car_auction';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const {
  issueCode,
  consumePendingCode,
  remainingCooldownSeconds,
  assertResendCooldown,
  sendOrRollback,
  buildCodeEmail,
  CODE_EXPIRED_MESSAGE,
  MAX_ATTEMPTS_MESSAGE,
} = await import('../src/services/verificationCodes.js');
const { MAX_CODE_ATTEMPTS, CODE_EXPIRATION_MINUTES } = await import('../src/constants/verificationPolicy.js');
const { createBackoffLimiter, formatRetryDelay } = await import('../src/utils/backoffLimiter.js');
const { toPublicUser } = await import('../src/utils/publicUser.js');
const { resolveSellerId, resolveAuctionParties } = await import('../src/services/auctionParties.js');
const { stripHtml, toPlainText } = await import('../src/utils/sanitize.js');
const { paginate } = await import('../src/utils/pagination.js');
const { normalizePhoneNumber, isE164 } = await import('../src/utils/phone.js');
const { toObjectId } = await import('../src/utils/objectId.js');


describe('verificationCodes.issueCode', () => {
  test('returns a 6-digit code whose bcrypt hash is stored, with expiry and extras', async () => {
    const { code, record } = await issueCode({ expiresInMinutes: 5, extra: { phone: '+15550000001' } });
    assert.match(code, /^\d{6}$/);
    assert.ok(await bcrypt.compare(code, record.codeHash));
    assert.equal(record.attempts, 0);
    assert.equal(record.phone, '+15550000001');
    const minutesAhead = (record.expiresAt.getTime() - Date.now()) / 60000;
    assert.ok(minutesAhead > 4.9 && minutesAhead <= 5);
  });
});

describe('verificationCodes.consumePendingCode', () => {
  const future = () => new Date(Date.now() + 60_000);

  test('a correct code returns the pending record and saves nothing', async () => {
    const { code, record } = await issueCode();
    const user = fakeUser({ emailVerification: { ...record, expiresAt: future() } });
    const pending = await consumePendingCode(user, 'emailVerification', code);
    assert.equal(pending.codeHash, record.codeHash);
    assert.equal(user.saves, 0);
  });

  test('a wrong code increments attempts, saves, and reports the remaining count', async () => {
    const { record } = await issueCode();
    const user = fakeUser({ phoneLogin: { ...record, expiresAt: future() } });
    await assert.rejects(
      () => consumePendingCode(user, 'phoneLogin', '000000'),
      (err) => err.status === 400 && err.message === `Invalid verification code. ${MAX_CODE_ATTEMPTS - 1} attempt(s) remaining.`
    );
    assert.equal(user.get('phoneLogin.attempts'), 1);
    assert.equal(user.saves, 1);
  });

  test('the attempt that reaches the limit answers 429, and so does every later one', async () => {
    const { record } = await issueCode();
    const user = fakeUser({ passwordChange: { ...record, expiresAt: future(), attempts: MAX_CODE_ATTEMPTS - 1 } });
    await assert.rejects(() => consumePendingCode(user, 'passwordChange', '000000'), (err) => err.status === 429 && err.message === MAX_ATTEMPTS_MESSAGE);
    await assert.rejects(() => consumePendingCode(user, 'passwordChange', '000000'), (err) => err.status === 429);
  });

  test('an expired record is cleared and answers 410, unless clearOnExpiry is false', async () => {
    const { record } = await issueCode();
    const expired = { ...record, expiresAt: new Date(Date.now() - 1000) };

    const cleared = fakeUser({ emailChange: expired });
    await assert.rejects(() => consumePendingCode(cleared, 'emailChange', '123456'), (err) => err.status === 410 && err.message === CODE_EXPIRED_MESSAGE);
    assert.equal(cleared.get('emailChange'), undefined);
    assert.equal(cleared.saves, 1);

    const kept = fakeUser({ phoneVerification: expired });
    await assert.rejects(
      () => consumePendingCode(kept, 'phoneVerification', '123456', { clearOnExpiry: false, expiredMessage: 'Login code expired. Request a new code.' }),
      (err) => err.status === 410 && err.message === 'Login code expired. Request a new code.'
    );
    assert.ok(kept.get('phoneVerification.codeHash'));
    assert.equal(kept.saves, 0);
  });
});

describe('verificationCodes cooldown and rollback', () => {
  test('remainingCooldownSeconds counts down from the last send and is 0 afterwards', () => {
    assert.equal(remainingCooldownSeconds(undefined), 0);
    assert.equal(remainingCooldownSeconds(new Date(Date.now() - 120_000)), 0);
    const remaining = remainingCooldownSeconds(new Date(Date.now() - 10_000));
    assert.ok(remaining >= 49 && remaining <= 50);
    assert.throws(() => assertResendCooldown(new Date()), (err) => err.status === 429 && /Please wait \d+ seconds/.test(err.message));
    assert.doesNotThrow(() => assertResendCooldown(null));
  });

  test('sendOrRollback restores the previous record and saves when the send fails', async () => {
    const user = fakeUser({ phoneVerification: { codeHash: 'new' } });
    await assert.rejects(
      () => sendOrRollback(user, 'phoneVerification', { codeHash: 'old' }, async () => { throw new Error('twilio down'); }),
      /twilio down/
    );
    assert.equal(user.get('phoneVerification.codeHash'), 'old');
    assert.equal(user.saves, 1);
    assert.equal(await sendOrRollback(user, 'phoneVerification', undefined, async () => 'sent'), 'sent');
  });

  test('buildCodeEmail embeds the code and the expiry', () => {
    const mail = buildCodeEmail('Verify your email', '123456');
    assert.equal(mail.subject, 'Verify your email');
    assert.equal(mail.text, `Your verification code is 123456. It expires in ${CODE_EXPIRATION_MINUTES} minutes.`);
    assert.match(mail.html, /<strong>123456<\/strong>/);
  });
});

describe('backoffLimiter', () => {
  const make = () => createBackoffLimiter({
    schedule: [0, 2 * 60_000],
    fallbackMs: 60 * 60_000,
    windowMs: 24 * 60 * 60_000,
    globalMax: 3,
    globalWindowMs: 60_000,
    recipientMessage: (s) => `wait ${formatRetryDelay(s)}`,
    globalMessage: (s) => `global ${s}`,
  });

  test('follows the schedule per (scope, recipient) and resets a key on demand', () => {
    const limiter = make();
    assert.ok(limiter.check('a@x', 'ip:1').allowed);
    assert.ok(limiter.check('a@x', 'ip:1').allowed);
    const blocked = limiter.check('a@x', 'ip:1');
    assert.equal(blocked.allowed, false);
    assert.match(blocked.message, /^wait \dm \d+s$/);
    assert.ok(limiter.check('a@x', 'ip:2').allowed, 'another requester is unaffected');
    limiter.reset('ip:1|a@x');
    assert.ok(limiter.check('a@x', 'ip:1').allowed, 'reset forgets the streak');
  });

  test('the global cap applies across recipients', () => {
    const limiter = make();
    assert.ok(limiter.check('a@x').allowed);
    assert.ok(limiter.check('b@x').allowed);
    assert.ok(limiter.check('c@x').allowed);
    const blocked = limiter.check('d@x');
    assert.equal(blocked.allowed, false);
    assert.match(blocked.message, /^global \d+$/);
    // A global refusal sent nothing, so it must not have advanced d@x's own backoff:
    // once a slot is freed, d@x is allowed at once instead of waiting 2 minutes.
    limiter.reset('a@x');
    assert.ok(limiter.check('d@x').allowed);
  });
});

describe('small shared helpers', () => {
  test('toPublicUser always answers id plus real booleans', () => {
    const out = toPublicUser({ _id: 'u1', name: 'N', email: 'e', role: 'user', status: 'ACTIVE', isEmailVerified: undefined, isPhoneVerified: true }, { profilePicture: 'p' });
    assert.deepEqual(out, { id: 'u1', name: 'N', email: 'e', role: 'user', status: 'ACTIVE', isEmailVerified: false, isPhoneVerified: true, profilePicture: 'p' });
    assert.equal('_id' in out, false);
  });

  test('resolveSellerId falls back through the populated car', () => {
    assert.equal(resolveSellerId({ sellerUserId: 's1' }), 's1');
    assert.equal(resolveSellerId({ carId: { createdBy: { _id: 's2' } } }), 's2');
    assert.equal(resolveSellerId({ carId: { createdBy: 's3' } }), 's3');
    assert.equal(resolveSellerId({}), null);
    assert.equal(resolveSellerId(null), null);
  });

  test('resolveAuctionParties uses the recorded winner without touching the database', async () => {
    const calls = [];
    const out = await resolveAuctionParties({ sellerUserId: 's', winnerUserId: 'w' }, { run: (label, fn) => { calls.push(label); return fn(); } });
    assert.deepEqual(out, { sellerId: 's', winnerId: 'w' });
    assert.deepEqual(calls, []);
  });

  test('stripHtml keeps entities escaped; toPlainText decodes them', () => {
    assert.equal(stripHtml('  <b>Tom</b> & Jerry  '), 'Tom &amp; Jerry');
    assert.equal(toPlainText('  <b>Tom</b> & Jerry  '), 'Tom & Jerry');
    assert.equal(stripHtml(undefined), '');
  });

  test('paginate, phone and objectId helpers', () => {
    assert.deepEqual(paginate([1, 2], 25, { page: 2, limit: 12 }), { items: [1, 2], total: 25, page: 2, pages: 3 });
    assert.equal(normalizePhoneNumber(' +15551234567 '), '+15551234567');
    assert.throws(() => normalizePhoneNumber('0551234567'), (err) => err.status === 400);
    assert.ok(isE164('+15551234567'));
    assert.equal(toObjectId(''), null);
    assert.throws(() => toObjectId('nope', 'Invalid auction id'), (err) => err.status === 400 && err.message === 'Invalid auction id');
    assert.equal(String(toObjectId('6ad4ec35f44cb5e27755bd13')), '6ad4ec35f44cb5e27755bd13');
  });
});
