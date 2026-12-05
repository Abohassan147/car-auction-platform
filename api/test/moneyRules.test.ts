/**
 * The money rules on their own: what a deposit and a commission come to, how stored
 * settings are read, what the stand-in payment provider accepts, and who hears about a
 * deal.
 */
import { describe, expect, test } from 'vitest';
import {
  DEFAULT_MONEY_SETTINGS,
  commissionFor,
  dealDeadline,
  depositFor,
  secondChanceDeadline,
  vatPartOf,
} from '@shared';
import { mergeMoneySettings, moneySettingsSchema } from '../src/modules/money/settings.ts';
import { toMessages } from '../src/realtime/events.ts';
import {
  PaymentError,
  SANDBOX_CARDS,
  createSandboxProvider,
  sandboxCardToken,
  sandboxHoldRef,
} from '../src/services/payments.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
const { depositTiers, buyerCommission, sellerCommission } = DEFAULT_MONEY_SETTINGS;

describe('deposit', () => {
  test('follows the price of the car, by tiers', () => {
    expect(depositFor(1, depositTiers)).toBe(50_000);
    expect(depositFor(20_000, depositTiers)).toBe(50_000);
    expect(depositFor(20_001, depositTiers)).toBe(100_000);
    expect(depositFor(50_000, depositTiers)).toBe(100_000);
    expect(depositFor(150_000, depositTiers)).toBe(250_000);
    expect(depositFor(150_001, depositTiers)).toBe(500_000);
    expect(depositFor(9_000_000, depositTiers)).toBe(500_000);
  });

  test('does not depend on the order the tiers are stored in', () => {
    const shuffled = [depositTiers[3]!, depositTiers[0]!, depositTiers[2]!, depositTiers[1]!];
    expect(depositFor(30_000, shuffled)).toBe(100_000);
    expect(depositFor(999_999, shuffled)).toBe(500_000);
  });

  test('a single tier is a flat deposit', () => {
    expect(depositFor(5, [{ upTo: null, deposit: 750 }])).toBe(75_000);
    expect(depositFor(500_000, [{ upTo: null, deposit: 750 }])).toBe(75_000);
  });
});

describe('commission', () => {
  test('a percentage of the price, in whole shekels rounded up', () => {
    // 1.5% of 30,000 is 450.
    expect(commissionFor(3_000_000, buyerCommission)).toBe(45_000);
    // 1.5% of 30,010 is 450.15, charged as 451.
    expect(commissionFor(3_001_000, buyerCommission)).toBe(45_100);
    expect(commissionFor(3_000_000, sellerCommission)).toBe(30_000);
  });

  test('never under the minimum nor over the maximum', () => {
    expect(commissionFor(100_000, buyerCommission)).toBe(25_000);
    expect(commissionFor(25_000_000, buyerCommission)).toBe(300_000);
    expect(commissionFor(100_000, sellerCommission)).toBe(15_000);
    expect(commissionFor(900_000_000, sellerCommission)).toBe(200_000);
  });

  test('a rule of zeros charges nothing', () => {
    expect(commissionFor(3_000_000, { rateBps: 0, min: 0, max: 0 })).toBe(0);
    // A flat fee: no percentage, a minimum.
    expect(commissionFor(3_000_000, { rateBps: 0, min: 100, max: 100 })).toBe(10_000);
  });
});

describe('VAT and deadlines', () => {
  test('the VAT inside an amount that includes it', () => {
    // 118 including 18% is 100 + 18.
    expect(vatPartOf(11_800, 1_800)).toBe(1_800);
    expect(vatPartOf(45_000, 1_800)).toBe(6_864);
    expect(vatPartOf(45_000, 0)).toBe(0);
  });

  test('a deal has days, an offer has hours', () => {
    const from = new Date('2026-01-01T10:00:00Z');
    expect(dealDeadline(from, { dealDeadlineDays: 7 }).toISOString()).toBe('2026-01-08T10:00:00.000Z');
    expect(secondChanceDeadline(from, { secondChanceHours: 48 }).toISOString()).toBe('2026-01-03T10:00:00.000Z');
  });
});

describe('stored settings', () => {
  test('nothing stored means the defaults, with fees switched off', () => {
    expect(mergeMoneySettings(undefined)).toEqual(DEFAULT_MONEY_SETTINGS);
    expect(mergeMoneySettings('nonsense')).toEqual(DEFAULT_MONEY_SETTINGS);
    expect(DEFAULT_MONEY_SETTINGS.enabled).toBe(false);
  });

  test('a stored value replaces its default; a malformed one is ignored', () => {
    const merged = mergeMoneySettings({
      enabled: true,
      dealDeadlineDays: 10,
      // Not a commission rule.
      buyerCommission: { rateBps: -5 },
      // No open-ended tier.
      depositTiers: [{ upTo: 100, deposit: 5 }],
      featuredFee: 'free',
      unknown: 1,
    });
    expect(merged).toEqual({ ...DEFAULT_MONEY_SETTINGS, enabled: true, dealDeadlineDays: 10 });
  });

  test('what an administrator may save', () => {
    const valid = { ...DEFAULT_MONEY_SETTINGS, enabled: true };
    expect(moneySettingsSchema.safeParse(valid).success).toBe(true);
    const invalid = [
      { ...valid, buyerCommission: { rateBps: 150, min: 500, max: 100 } },
      { ...valid, buyerCommission: { rateBps: 5_000, min: 0, max: 100 } },
      { ...valid, depositTiers: [] },
      { ...valid, depositTiers: [{ upTo: 1000, deposit: 100 }] },
      {
        ...valid,
        depositTiers: [
          { upTo: null, deposit: 100 },
          { upTo: null, deposit: 200 },
        ],
      },
      { ...valid, depositTiers: [{ upTo: null, deposit: 0 }] },
      { ...valid, dealDeadlineDays: 0 },
      { ...valid, secondChanceHours: 0.5 },
      { ...valid, vatBps: -1 },
      { ...valid, featuredFee: 12.5 },
    ];
    for (const settings of invalid) expect(moneySettingsSchema.safeParse(settings).success).toBe(false);
  });
});

describe('the stand-in payment provider', () => {
  const OK = '4242424242424242';
  const DECLINES = '4000000000000002';
  const NO_CHARGE = '4000000000009995';
  const expiry = { expMonth: 12, expYear: new Date().getFullYear() + 2 };

  test('accepts only its own test numbers', async () => {
    const provider = createSandboxProvider(SECRET);
    const card = await provider.saveCard(provider.tokenize({ number: '4242 4242 4242 4242', ...expiry }));
    expect(card).toMatchObject({ brand: 'Visa', last4: '4242', ...expiry });
    // The saved token says nothing of the number beyond its last four digits.
    expect(card.token).not.toContain('42424242');

    for (const number of ['4111111111111111', '4580000000000000', '1234', '']) {
      expect(() => provider.tokenize({ number, ...expiry })).toThrowError(PaymentError);
    }
    expect(Object.keys(SANDBOX_CARDS)).toContain(OK);
  });

  test('refuses an expired card', () => {
    const provider = createSandboxProvider(SECRET);
    const now = new Date('2026-06-15T00:00:00Z');
    expect(() => provider.tokenize({ number: OK, expMonth: 5, expYear: 2026 }, now)).toThrowError('expired');
    expect(() => provider.tokenize({ number: OK, expMonth: 12, expYear: 2025 }, now)).toThrowError('expired');
    expect(() => provider.tokenize({ number: OK, expMonth: 13, expYear: 2030 }, now)).toThrowError('expired');
    expect(provider.tokenize({ number: OK, expMonth: 6, expYear: 2026 }, now)).toMatch(/^sbx_setup_/);
  });

  test('a setup token cannot be made up, altered, or used after it lapsed', async () => {
    const provider = createSandboxProvider(SECRET);
    const token = provider.tokenize({ number: DECLINES, ...expiry });
    const [body, signature] = token.replace('sbx_setup_', '').split('.');
    const approved = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), b: 'ok' })
    ).toString('base64url');

    for (const forged of [
      'sbx_setup_whatever',
      `sbx_setup_${approved}.${signature}`,
      `sbx_setup_${body}.${'0'.repeat(64)}`,
      `other_${body}.${signature}`,
      createSandboxProvider('another-secret-another-secret-another-0').tokenize({ number: OK, ...expiry }),
      provider.tokenize({ number: OK, ...expiry }, new Date(Date.now() - 60 * 60_000)),
    ]) {
      await expect(provider.saveCard(forged)).rejects.toMatchObject({ code: 'INVALID_SETUP_TOKEN' });
    }
    await expect(provider.saveCard(token)).resolves.toMatchObject({ last4: '0002' });
  });

  test('holds, captures within the hold, releases and charges by the card', async () => {
    const provider = createSandboxProvider(SECRET);
    const good = sandboxCardToken(OK);
    const { holdRef } = await provider.hold({ cardToken: good, amountAgorot: 50_000, reference: 'hold-1' });
    expect(holdRef).toBe(sandboxHoldRef(50_000, 'hold-1'));
    // Asking again with the same reference is the same hold, not a second one.
    expect((await provider.hold({ cardToken: good, amountAgorot: 50_000, reference: 'hold-1' })).holdRef).toBe(holdRef);

    await expect(provider.capture({ holdRef, amountAgorot: 50_000, reference: 'fee-1' })).resolves.toBeTruthy();
    await expect(provider.capture({ holdRef, amountAgorot: 50_001, reference: 'fee-2' })).rejects.toMatchObject({
      code: 'CARD_DECLINED',
    });
    await expect(provider.capture({ holdRef: 'gone', amountAgorot: 1, reference: 'fee-3' })).rejects.toMatchObject({
      code: 'HOLD_NOT_FOUND',
      retryable: false,
    });
    await expect(provider.release({ holdRef: null, reference: 'hold-1' })).resolves.toBeUndefined();

    const first = await provider.charge({ cardToken: good, amountAgorot: 100, reference: 'fee-9', description: 'x' });
    const again = await provider.charge({ cardToken: good, amountAgorot: 100, reference: 'fee-9', description: 'x' });
    expect(again.chargeRef).toBe(first.chargeRef);

    const declines = sandboxCardToken(DECLINES);
    await expect(provider.hold({ cardToken: declines, amountAgorot: 1, reference: 'h' })).rejects.toMatchObject({
      code: 'CARD_DECLINED',
    });
    const noCharge = sandboxCardToken(NO_CHARGE);
    await expect(provider.hold({ cardToken: noCharge, amountAgorot: 1, reference: 'h' })).resolves.toBeTruthy();
    await expect(
      provider.charge({ cardToken: noCharge, amountAgorot: 1, reference: 'c', description: 'x' })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS', retryable: false });
    await expect(
      provider.charge({ cardToken: 'tok_from_somewhere_else', amountAgorot: 1, reference: 'c', description: 'x' })
    ).rejects.toMatchObject({ code: 'INVALID_CARD' });
  });

  test('an outage fails everything in a way that is worth retrying, and is recorded', async () => {
    const provider = createSandboxProvider(SECRET);
    provider.outage = true;
    const cardToken = sandboxCardToken(OK);
    const attempts = [
      provider.saveCard(provider.tokenize({ number: OK, ...expiry })),
      provider.hold({ cardToken, amountAgorot: 1, reference: 'a' }),
      provider.capture({ holdRef: sandboxHoldRef(1, 'a'), amountAgorot: 1, reference: 'b' }),
      provider.release({ holdRef: null, reference: 'a' }),
      provider.charge({ cardToken, amountAgorot: 1, reference: 'c', description: 'x' }),
    ];
    for (const attempt of attempts) {
      await expect(attempt).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
    }
    expect(provider.calls.map((call) => call.ok)).toEqual([false, false, false, false, false]);
  });
});

describe('who hears about a deal', () => {
  const payload = { dealId: 'deal-1', auctionId: 'auction-1', buyerUserId: 'buyer', sellerUserId: 'seller' };

  test('the two sides, each in their own room, and nobody else', () => {
    const messages = toMessages('deal.updated', { ...payload, state: 'pending' }, SECRET);
    expect(messages).toEqual([
      { room: 'user:buyer', event: 'me:deal', data: { dealId: 'deal-1', auctionId: 'auction-1', state: 'pending' } },
      { room: 'user:seller', event: 'me:deal', data: { dealId: 'deal-1', auctionId: 'auction-1', state: 'pending' } },
    ]);
    // Neither side's id travels in what is sent.
    expect(JSON.stringify(messages.map((message) => message.data))).not.toMatch(/buyer|seller/);
  });

  test('an unanswered offer is between the marketplace and the bidder it was made to', () => {
    const messages = toMessages('deal.updated', { ...payload, state: 'offered' }, SECRET);
    expect(messages.map((message) => message.room)).toEqual(['user:buyer']);
  });

  test('a malformed event says nothing', () => {
    expect(toMessages('deal.updated', { dealId: 'deal-1' }, SECRET)).toEqual([]);
  });
});
