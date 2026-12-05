import { describe, expect, it } from 'vitest';
import { moneyErrorMessage, needsBillingPage } from './moneyErrors';

const failure = (code, message = 'server words') => ({ response: { data: { code, message } } });
const t = (key) => `t:${key}`;

describe('moneyErrorMessage', () => {
  it('words the refusals it knows in the user’s language', () => {
    expect(moneyErrorMessage(failure('DEPOSIT_REQUIRED'), t)).toBe('t:money.errors.DEPOSIT_REQUIRED');
    expect(moneyErrorMessage(failure('CARD_DECLINED'), t)).toBe('t:money.errors.CARD_DECLINED');
  });

  it('keeps the server’s message for everything else', () => {
    expect(moneyErrorMessage(failure('BID_TOO_LOW', 'Minimum bid is 2100'), t, 'fallback')).toBe('Minimum bid is 2100');
    expect(moneyErrorMessage(failure(undefined, 'Plain message'), t, 'fallback')).toBe('Plain message');
  });

  it('falls back when nothing came with the failure', () => {
    expect(moneyErrorMessage({}, t, 'fallback')).toBe('fallback');
  });
});

describe('needsBillingPage', () => {
  it('is true for what a card or a payment fixes', () => {
    for (const code of ['PAYMENT_METHOD_REQUIRED', 'OUTSTANDING_FEES', 'CARD_DECLINED', 'INSUFFICIENT_FUNDS']) {
      expect(needsBillingPage(failure(code))).toBe(true);
    }
  });

  it('is false for what it does not', () => {
    for (const code of ['DEPOSIT_REQUIRED', 'PAYMENTS_UNAVAILABLE', 'BID_TOO_LOW', undefined]) {
      expect(needsBillingPage(failure(code))).toBe(false);
    }
    expect(needsBillingPage(new Error('network'))).toBe(false);
  });
});
