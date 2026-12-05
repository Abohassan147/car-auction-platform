import { describe, expect, it } from 'vitest';
import { groupSecret, isCaptchaFailure, recoveryCodesLow, recoveryCodesText, securityErrorMessage } from './securityHelpers';

const failure = (code, message, extra = {}) => ({ response: { data: { code, message, ...extra } } });
const t = (key) => `t:${key}`;

describe('securityErrorMessage', () => {
  it('words the refusals it knows in the user’s language', () => {
    expect(securityErrorMessage(failure('INVALID_CODE', 'Invalid verification code.'), t)).toBe('t:security.twoFactor.errors.invalidCode');
    expect(securityErrorMessage(failure('CHALLENGE_EXPIRED', 'Sign in again'), t)).toBe('t:security.twoFactor.errors.challengeExpired');
    expect(securityErrorMessage(failure('INVALID_CREDENTIALS', 'Invalid credentials'), t)).toBe('t:security.twoFactor.errors.wrongPassword');
    expect(securityErrorMessage(failure('TWO_FACTOR_ALREADY_ON'), t)).toBe('t:security.twoFactor.errors.alreadyOn');
    expect(securityErrorMessage(failure('TWO_FACTOR_NOT_STARTED'), t)).toBe('t:security.twoFactor.errors.notStarted');
    expect(securityErrorMessage(failure('TWO_FACTOR_OFF'), t)).toBe('t:security.twoFactor.errors.alreadyOff');
    expect(securityErrorMessage(failure('CAPTCHA_FAILED'), t)).toBe('t:security.captcha.failed');
  });

  it('keeps the server’s message for a lock, which says how long it lasts', () => {
    const locked = failure('LOGIN_LOCKED', 'Too many failed login attempts. Please try again in 15 minute(s).', { retryAfter: 900 });
    expect(securityErrorMessage(locked, t, 'fallback')).toBe('Too many failed login attempts. Please try again in 15 minute(s).');
    expect(securityErrorMessage(failure('LOGIN_LOCKED'), t, 'fallback')).toBe('t:security.twoFactor.errors.locked');
  });

  it('keeps the server’s message for everything else, then the fallback', () => {
    expect(securityErrorMessage(failure('ACCOUNT_BANNED', 'Your account is banned.'), t, 'fallback')).toBe('Your account is banned.');
    expect(securityErrorMessage({}, t, 'fallback')).toBe('fallback');
  });
});

describe('isCaptchaFailure', () => {
  it('is true only for the bot check refusal', () => {
    expect(isCaptchaFailure(failure('CAPTCHA_FAILED'))).toBe(true);
    expect(isCaptchaFailure(failure('VALIDATION_ERROR'))).toBe(false);
    expect(isCaptchaFailure(new Error('network'))).toBe(false);
  });
});

describe('groupSecret', () => {
  it('splits the key in groups of four', () => {
    expect(groupSecret('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
    expect(groupSecret('JBSWY3DPEHPK3PXPAB')).toBe('JBSW Y3DP EHPK 3PXP AB');
  });

  it('does not group twice and survives nothing', () => {
    expect(groupSecret('JBSW Y3DP')).toBe('JBSW Y3DP');
    expect(groupSecret('')).toBe('');
    expect(groupSecret(undefined)).toBe('');
  });
});

describe('recovery codes', () => {
  it('puts one code per line for the clipboard', () => {
    expect(recoveryCodesText(['ABCDE-FGHIJ', 'KLMNO-PQRST'])).toBe('ABCDE-FGHIJ\nKLMNO-PQRST');
    expect(recoveryCodesText(undefined)).toBe('');
  });

  it('warns at two or fewer', () => {
    expect(recoveryCodesLow(3)).toBe(false);
    expect(recoveryCodesLow(2)).toBe(true);
    expect(recoveryCodesLow(0)).toBe(true);
  });
});
