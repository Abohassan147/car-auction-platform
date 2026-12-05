/**
 * The payment provider, as the rest of the server sees it, and a stand-in for it.
 *
 * The marketplace does four things with a card: block a deposit on it, take part of a
 * blocked deposit, let a blocked deposit go, and charge a fee. A real provider
 * (Cardcom, Tranzila, PayPlus, Hyp) plugs in by implementing `PaymentProvider`; no
 * other file knows which one is in use.
 *
 * Card numbers never reach this server. The browser gives the card to the provider's
 * own page and gets back a one-time setup token, which `saveCard` trades for a token
 * that can be charged later. The stand-in plays both roles, and accepts nothing but
 * its own test numbers.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type PaymentErrorCode =
  | 'CARD_DECLINED'
  | 'INSUFFICIENT_FUNDS'
  | 'INVALID_CARD'
  | 'INVALID_SETUP_TOKEN'
  | 'HOLD_NOT_FOUND'
  | 'PROVIDER_UNAVAILABLE';

export class PaymentError extends Error {
  readonly code: PaymentErrorCode;
  /** True when trying again later may work (an outage), false when it will not (a refusal). */
  readonly retryable: boolean;

  constructor(code: PaymentErrorCode, message: string) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
    this.retryable = code === 'PROVIDER_UNAVAILABLE';
  }
}

export interface SavedCard {
  /** The provider's reusable reference to the card. */
  token: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

/**
 * Every operation that moves or blocks money takes a `reference`: our own id for it.
 * Asking twice with the same reference must have the effect of asking once, so that a
 * request repeated after a crash or a timeout cannot charge twice.
 */
export interface PaymentProvider {
  readonly name: string;
  /** Trades the one-time token from the provider's card page for a reusable one. */
  saveCard(setupToken: string): Promise<SavedCard>;
  /** Blocks an amount on the card without taking it. */
  hold(input: { cardToken: string; amountAgorot: number; reference: string }): Promise<{ holdRef: string }>;
  /** Takes up to the blocked amount; whatever is not taken is let go. */
  capture(input: { holdRef: string; amountAgorot: number; reference: string }): Promise<{ chargeRef: string }>;
  /** Lets a blocked amount go. Safe to call for a hold that is already gone. */
  release(input: { holdRef: string | null; reference: string }): Promise<void>;
  charge(input: {
    cardToken: string;
    amountAgorot: number;
    reference: string;
    description: string;
  }): Promise<{ chargeRef: string }>;
}

/* ---------- the stand-in ---------- */

type Behaviour = 'ok' | 'decline' | 'nocharge';

/**
 * The only numbers the stand-in accepts. They are made-up test numbers; a real card
 * typed here by mistake is refused and never stored.
 */
export const SANDBOX_CARDS: Record<string, { brand: string; behaviour: Behaviour; note: string }> = {
  '4242424242424242': { brand: 'Visa', behaviour: 'ok', note: 'Always approved' },
  '5555555555554444': { brand: 'Mastercard', behaviour: 'ok', note: 'Always approved' },
  '4000000000000002': { brand: 'Visa', behaviour: 'decline', note: 'Refuses deposits and charges' },
  '4000000000009995': { brand: 'Visa', behaviour: 'nocharge', note: 'Deposits approved, charges refused' },
};

export interface SandboxCall {
  op: 'saveCard' | 'hold' | 'capture' | 'release' | 'charge';
  reference?: string;
  amountAgorot?: number;
  ok: boolean;
}

export interface SandboxProvider extends PaymentProvider {
  /** What the provider's own card page would do: checks a card and returns a one-time token. */
  tokenize(card: { number: string; expMonth: number; expYear: number }, now?: Date): string;
  /** Every request made so far, for tests. */
  readonly calls: SandboxCall[];
  /** Set to make every request fail the way an unreachable provider does. */
  outage: boolean;
}

const SETUP_TOKEN_TTL_MS = 15 * 60_000;
const short = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 20);

/** A reusable card token of the stand-in, for seeding demo data. */
export function sandboxCardToken(number: keyof typeof SANDBOX_CARDS | string): string {
  const card = SANDBOX_CARDS[number];
  if (!card) throw new Error('Not a sandbox test card');
  return `sbx_card_${card.behaviour}_${number.slice(-4)}_${randomBytes(9).toString('hex')}`;
}

/** The reference the stand-in gives a hold; the same request always gets the same one. */
export function sandboxHoldRef(amountAgorot: number, reference: string): string {
  return `sbx_hold_${amountAgorot}_${short(reference)}`;
}

/**
 * A provider that approves and refuses by card number and keeps nothing: what a hold
 * is worth is written in its reference. For development and tests only.
 */
export function createSandboxProvider(secret: string): SandboxProvider {
  const sign = (body: string) => createHmac('sha256', secret).update(`sandbox-setup:${body}`).digest('hex');
  const behaviourOf = (cardToken: string): Behaviour => {
    const match = /^sbx_card_(ok|decline|nocharge)_\d{4}_[0-9a-f]+$/.exec(cardToken);
    if (!match) throw new PaymentError('INVALID_CARD', 'Unknown card');
    return match[1] as Behaviour;
  };

  const provider: SandboxProvider = {
    name: 'sandbox',
    calls: [],
    outage: false,

    tokenize(card, now = new Date()) {
      const number = card.number.replace(/[\s-]/g, '');
      const known = SANDBOX_CARDS[number];
      if (!known) {
        throw new PaymentError('INVALID_CARD', 'This is a test payment page. Use one of the test card numbers.');
      }
      const expired =
        card.expYear < now.getFullYear() || (card.expYear === now.getFullYear() && card.expMonth < now.getMonth() + 1);
      if (!Number.isInteger(card.expMonth) || card.expMonth < 1 || card.expMonth > 12 || expired) {
        throw new PaymentError('INVALID_CARD', 'The card has expired');
      }
      const body = Buffer.from(
        JSON.stringify({
          b: known.behaviour,
          n: known.brand,
          l: number.slice(-4),
          m: card.expMonth,
          y: card.expYear,
          x: now.getTime() + SETUP_TOKEN_TTL_MS,
          r: randomBytes(6).toString('hex'),
        })
      ).toString('base64url');
      return `sbx_setup_${body}.${sign(body)}`;
    },

    async saveCard(setupToken) {
      const call: SandboxCall = { op: 'saveCard', ok: false };
      provider.calls.push(call);
      if (provider.outage) throw new PaymentError('PROVIDER_UNAVAILABLE', 'The payment provider is not reachable');
      const [body = '', signature = ''] = setupToken.replace(/^sbx_setup_/, '').split('.');
      const expected = Buffer.from(sign(body));
      const given = Buffer.from(signature);
      if (
        !setupToken.startsWith('sbx_setup_') ||
        given.length !== expected.length ||
        !timingSafeEqual(given, expected)
      ) {
        throw new PaymentError('INVALID_SETUP_TOKEN', 'The card could not be confirmed. Please enter it again.');
      }
      const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
        b: Behaviour;
        n: string;
        l: string;
        m: number;
        y: number;
        x: number;
      };
      if (data.x < Date.now()) {
        throw new PaymentError('INVALID_SETUP_TOKEN', 'The card could not be confirmed. Please enter it again.');
      }
      call.ok = true;
      return {
        token: `sbx_card_${data.b}_${data.l}_${randomBytes(9).toString('hex')}`,
        brand: data.n,
        last4: data.l,
        expMonth: data.m,
        expYear: data.y,
      };
    },

    async hold({ cardToken, amountAgorot, reference }) {
      const call: SandboxCall = { op: 'hold', reference, amountAgorot, ok: false };
      provider.calls.push(call);
      if (provider.outage) throw new PaymentError('PROVIDER_UNAVAILABLE', 'The payment provider is not reachable');
      if (behaviourOf(cardToken) === 'decline') throw new PaymentError('CARD_DECLINED', 'The card was declined');
      call.ok = true;
      return { holdRef: sandboxHoldRef(amountAgorot, reference) };
    },

    async capture({ holdRef, amountAgorot, reference }) {
      const call: SandboxCall = { op: 'capture', reference, amountAgorot, ok: false };
      provider.calls.push(call);
      if (provider.outage) throw new PaymentError('PROVIDER_UNAVAILABLE', 'The payment provider is not reachable');
      const match = /^sbx_hold_(\d+)_[0-9a-f]+$/.exec(holdRef);
      if (!match) throw new PaymentError('HOLD_NOT_FOUND', 'The deposit is no longer held');
      if (amountAgorot <= 0 || amountAgorot > Number(match[1])) {
        throw new PaymentError('CARD_DECLINED', 'More than the deposit cannot be taken from it');
      }
      call.ok = true;
      return { chargeRef: `sbx_cap_${short(reference)}` };
    },

    async release({ reference }) {
      const call: SandboxCall = { op: 'release', reference, ok: false };
      provider.calls.push(call);
      if (provider.outage) throw new PaymentError('PROVIDER_UNAVAILABLE', 'The payment provider is not reachable');
      call.ok = true;
    },

    async charge({ cardToken, amountAgorot, reference }) {
      const call: SandboxCall = { op: 'charge', reference, amountAgorot, ok: false };
      provider.calls.push(call);
      if (provider.outage) throw new PaymentError('PROVIDER_UNAVAILABLE', 'The payment provider is not reachable');
      const behaviour = behaviourOf(cardToken);
      if (behaviour === 'decline') throw new PaymentError('CARD_DECLINED', 'The card was declined');
      if (behaviour === 'nocharge') throw new PaymentError('INSUFFICIENT_FUNDS', 'The card has insufficient funds');
      call.ok = true;
      return { chargeRef: `sbx_chg_${short(reference)}` };
    },
  };
  return provider;
}

/** The provider named by PAYMENT_PROVIDER, or null when the marketplace runs without one. */
export function createPaymentProvider(env: { PAYMENT_PROVIDER: string; AUTH_SECRET: string }): PaymentProvider | null {
  return env.PAYMENT_PROVIDER === 'sandbox' ? createSandboxProvider(env.AUTH_SECRET) : null;
}
