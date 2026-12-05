/**
 * Pins the response presenters (utils/presenters.js) and the Joi schemas added in the
 * phase-7 refactor: an admin response
 * never carries pending-change state, and every write endpoint strips unknown keys
 * and refuses malformed bodies before the controller runs.
 *
 * Run with: npm test (node --test). No database needed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/car_auction';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { toAdminUser, toChatContact, adminList, ADMIN_USER_FIELDS } = await import('../src/utils/presenters.js');
const { schemas, formatValidationError } = await import('../src/middlewares/validation.js');
const { minimumNextBid, MIN_BID_INCREMENT_RATIO } = await import('../src/constants/auctionPolicy.js');
const { normalizeLanguage } = await import('../src/constants/languages.js');

const fullUser = {
  _id: 'u1',
  name: 'Owner',
  email: 'owner@example.com',
  phone: '+15550000001',
  role: 'user',
  status: 'SUSPENDED',
  statusReason: 'spam',
  provider: 'local',
  isEmailVerified: true,
  isPhoneVerified: undefined,
  preferredLanguage: 'he',
  createdAt: 'c',
  updatedAt: 'u',
  passwordHash: 'secret',
  tokenVersion: 3,
  watchlist: ['a1'],
  emailChange: { newEmail: 'new@example.com', codeHash: 'x' },
  phoneVerification: { phone: '+15550000002', codeHash: 'y' },
  profilePicture: { key: 'profile-pictures/u1/abc', url: 'https://cdn/x' },
};

describe('presenters', () => {
  test('toAdminUser keeps identity and moderation state and drops everything else', () => {
    const out = toAdminUser(fullUser);
    assert.deepEqual(Object.keys(out).sort(), [
      '_id', 'createdAt', 'email', 'isEmailVerified', 'isPhoneVerified', 'name', 'phone',
      'preferredLanguage', 'provider', 'role', 'status', 'statusReason', 'updatedAt',
    ]);
    assert.equal(out.isPhoneVerified, false);
    assert.equal(out.statusReason, 'spam');
    for (const leaked of ['passwordHash', 'tokenVersion', 'watchlist', 'emailChange', 'phoneVerification', 'profilePicture']) {
      assert.equal(leaked in out, false, `${leaked} must not be presented`);
    }
    assert.equal(toAdminUser(null), null);
  });

  test('the admin select projection never requests a pending-change sub-document', () => {
    for (const field of ADMIN_USER_FIELDS.split(' ')) {
      assert.ok(!/emailChange|phoneVerification|phoneLogin|passwordChange|watchlist|profilePicture|tokenVersion/.test(field), field);
    }
  });

  test('toChatContact reveals the phone only once verified', () => {
    assert.equal(toChatContact({ _id: 'u', name: 'n', email: 'e', phone: '+1', isPhoneVerified: false }, null).phone, null);
    assert.equal(toChatContact({ _id: 'u', name: 'n', email: 'e', phone: '+1', isPhoneVerified: true }, 'pic').phone, '+1');
    assert.deepEqual(adminList([1, 2], 40), { items: [1, 2], total: 40 });
  });
});

describe('Joi schemas', () => {
  const valid = (schema, body) => {
    const { error, value } = schema.validate(body, { abortEarly: false, stripUnknown: true });
    assert.equal(error, undefined, error?.message);
    return value;
  };
  const invalid = (schema, body) => {
    const { error } = schema.validate(body, { abortEarly: false, stripUnknown: true });
    assert.ok(error, 'expected a validation error');
    return error;
  };

    test('register normalizes the email, requires every field and strips extras', () => {
    const value = valid(schemas.register, { name: ' Ann ', email: ' Ann@Example.COM ', password: 'Secret12!', phone: '+15550000001', role: 'admin' });
    assert.equal(value.email, 'ann@example.com');
    assert.equal(value.name, 'Ann');
    assert.equal('role' in value, false);
    invalid(schemas.register, { name: 'Ann', email: 'not-an-email', password: 'Secret12!', phone: '+1' });
    invalid(schemas.register, { name: 'Ann', email: 'a@b.co', password: '12345', phone: '+1' });
  });

  test('registration, reset and change share one password policy', () => {
    const weak = ['secret12', 'SECRET12!', 'Secretary!', 'Secret1!'.slice(0, 7)];
    for (const password of weak) {
      const err = invalid(schemas.register, { name: 'Ann', email: 'a@b.co', password, phone: '+15550000001' });
      assert.match(err.details[0].message, /at least 8 characters with upper, lower, number, and symbol/);
      invalid(schemas.passwordReset, { email: 'a@b.co', code: '123456', newPassword: password });
      invalid(schemas.passwordChangeRequest, { currentPassword: 'whatever', newPassword: password });
    }
    valid(schemas.passwordChangeRequest, { currentPassword: 'whatever', newPassword: 'Secret12!' });
    valid(schemas.passwordReset, { email: 'a@b.co', code: '123456', newPassword: 'Secret12!' });
  });

  test('admin bodies only accept the known enum values', () => {
    valid(schemas.adminUpdateUser, { role: 'admin', status: 'BANNED', statusReason: '' });
    invalid(schemas.adminUpdateUser, { role: 'superuser' });
    invalid(schemas.adminUpdateUser, { status: 'banned' });
    assert.deepEqual(valid(schemas.adminSuspendAuction, { isSuspended: true, reason: 'x' }), { isSuspended: true, reason: 'x' });
    invalid(schemas.adminSuspendAuction, { suspended: true });
    invalid(schemas.adminTicketStatus, { status: 'closed' });
    valid(schemas.adminTicketStatus, { status: 'approved' });
  });

  test('ticket and message bodies require their text and validate ids', () => {
    valid(schemas.createTicket, { reason: 'Broken', type: 'other', attachments: ['ticket-attachments/abc', { key: 'ticket-attachments/def' }] });
    invalid(schemas.createTicket, { reason: '   ', type: 'other' });
    invalid(schemas.createTicket, { reason: 'x', type: 'spam' });
    invalid(schemas.createTicket, { reason: 'x', type: 'other', auctionId: 'nope' });
    invalid(schemas.createMessage, { text: '' });
    valid(schemas.createMessage, { text: 'hi', auctionId: '6ad4ec35f44cb5e27755bd13' });
  });

  test('formatValidationError collapses media errors and strips Joi quotes elsewhere', () => {
    const media = schemas.createAuction.validate({ carId: '6ad4ec35f44cb5e27755bd13', startPrice: 10, media: [{ url: 'https://x/y' }] }, { abortEarly: false }).error;
    assert.deepEqual(formatValidationError(media), {
      message: 'Image upload failed. Please try uploading images again.',
      code: 'VALIDATION_MEDIA_KEY_REQUIRED',
    });
    const other = schemas.login.validate({}, { abortEarly: false }).error;
    const formatted = formatValidationError(other);
    assert.equal(formatted.code, 'VALIDATION_ERROR');
    assert.equal(formatted.message, 'email is required, password is required');
  });
});

describe('policy constants', () => {
  test('minimumNextBid applies the shared increment ratio, rounded up', () => {
    assert.equal(MIN_BID_INCREMENT_RATIO, 0.02);
    assert.equal(minimumNextBid(1000), 1020);
    assert.equal(minimumNextBid(1001), 1001 + Math.ceil(1001 * 0.02));
    assert.equal(minimumNextBid(undefined), 0);
  });

  test('normalizeLanguage falls back to English', () => {
    assert.equal(normalizeLanguage(' HE '), 'he');
    assert.equal(normalizeLanguage('fr'), 'en');
    assert.equal(normalizeLanguage(undefined), 'en');
  });
});
