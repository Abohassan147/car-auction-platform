/**
 * Table-driven run of the verification-code state machine over every pending-code
 * field the seven handlers use: email
 * verification, phone verification, phone login, email change, password change and
 * password reset all go through consumePendingCode with one of these records, so one
 * table pins the behaviour for all of them.
 *
 * Run with: npm test (node --test). No database needed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDocument as fakeUser } from '../test-utils/fakeDocument.js';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/car_auction';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { issueCode, consumePendingCode, CODE_EXPIRED_MESSAGE, MAX_ATTEMPTS_MESSAGE } = await import('../src/services/verificationCodes.js');
const { MAX_CODE_ATTEMPTS, CODE_EXPIRATION_MINUTES } = await import('../src/constants/verificationPolicy.js');

/** The record fields the handlers store codes under, and how each one treats expiry. */
const FLOWS = [
  { handler: 'verifyEmail', field: 'emailVerification', options: {} },
  { handler: 'verifyPhone', field: 'phoneVerification', options: { clearOnExpiry: false } },
  { handler: 'verifyPhoneLogin', field: 'phoneLogin', options: { expiredMessage: 'Login code expired. Request a new code.' } },
  { handler: 'verifyEmailChange', field: 'emailChange', options: {} },
  { handler: 'verifyPasswordChange', field: 'passwordChange', options: {} },
  { handler: 'resetPassword', field: 'passwordChange', options: {} },
  { handler: 'verifyPhoneNumber', field: 'phoneVerification', options: {} },
];

const inOneMinute = () => new Date(Date.now() + 60_000);

for (const flow of FLOWS) {
  describe(`${flow.handler} (${flow.field})`, () => {
    test('issues a code that expires after the policy window', async () => {
      const { code, record } = await issueCode();
      assert.match(code, /^\d{6}$/);
      const minutes = (record.expiresAt.getTime() - Date.now()) / 60_000;
      assert.ok(minutes > CODE_EXPIRATION_MINUTES - 0.1 && minutes <= CODE_EXPIRATION_MINUTES);
    });

    test('the right code is accepted exactly as stored and saves nothing', async () => {
      const { code, record } = await issueCode();
      const user = fakeUser({ [flow.field]: { ...record, expiresAt: inOneMinute() } });
      const pending = await consumePendingCode(user, flow.field, code, flow.options);
      assert.equal(pending.codeHash, record.codeHash);
      assert.equal(user.saves, 0);
    });

    test(`wrong codes count down from ${MAX_CODE_ATTEMPTS} and the last one locks the code with 429`, async () => {
      const { record } = await issueCode();
      const user = fakeUser({ [flow.field]: { ...record, expiresAt: inOneMinute() } });
      for (let attempt = 1; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
        await assert.rejects(
          () => consumePendingCode(user, flow.field, '000000', flow.options),
          (err) => err.status === 400 && err.message === `Invalid verification code. ${MAX_CODE_ATTEMPTS - attempt} attempt(s) remaining.`
        );
        assert.equal(user.get(`${flow.field}.attempts`), attempt);
      }
      await assert.rejects(() => consumePendingCode(user, flow.field, '000000', flow.options), (err) => err.status === 429 && err.message === MAX_ATTEMPTS_MESSAGE);
      assert.equal(user.saves, MAX_CODE_ATTEMPTS);
    });

    test('once locked, even the right code is refused until a new one is issued', async () => {
      const { code, record } = await issueCode();
      const user = fakeUser({ [flow.field]: { ...record, expiresAt: inOneMinute(), attempts: MAX_CODE_ATTEMPTS } });
      await assert.rejects(() => consumePendingCode(user, flow.field, code, flow.options), (err) => err.status === 429);
    });

    test('an expired code answers 410 and is cleared unless the flow keeps it', async () => {
      const { code, record } = await issueCode();
      const user = fakeUser({ [flow.field]: { ...record, expiresAt: new Date(Date.now() - 1000) } });
      const expectedMessage = flow.options.expiredMessage || CODE_EXPIRED_MESSAGE;
      await assert.rejects(
        () => consumePendingCode(user, flow.field, code, flow.options),
        (err) => err.status === 410 && err.message === expectedMessage
      );
      if (flow.options.clearOnExpiry === false) {
        assert.ok(user.get(`${flow.field}.codeHash`), 'record kept so a resend still knows the pending value');
        assert.equal(user.saves, 0);
      } else {
        assert.equal(user.get(flow.field), undefined);
        assert.equal(user.saves, 1);
      }
    });
  });
}
