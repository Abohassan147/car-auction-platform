import { getErrorCode, getErrorMessage } from './errorHandler';

/** Refusals about cards, deposits and fees that have their own wording. */
const TRANSLATED = [
  'DEPOSIT_REQUIRED',
  'PAYMENT_METHOD_REQUIRED',
  'OUTSTANDING_FEES',
  'CARD_DECLINED',
  'INSUFFICIENT_FUNDS',
  'INVALID_CARD',
  'INVALID_SETUP_TOKEN',
  'PAYMENTS_UNAVAILABLE',
  'CARD_IN_USE',
  'TOO_MANY_CARDS',
  'DEPOSIT_IN_PROGRESS',
  'OFFER_CLOSED',
  'DEAL_NOT_OPEN',
  'ALREADY_CONFIRMED',
  'ALREADY_FEATURED',
  'FEATURE_NOT_AVAILABLE',
];

/** Refusals the user fixes on the payments page: a card to add or change, a fee to pay. */
const FIXED_IN_BILLING = ['PAYMENT_METHOD_REQUIRED', 'OUTSTANDING_FEES', 'CARD_DECLINED', 'INSUFFICIENT_FUNDS'];

/**
 * The message for a failed money or deal request, in the user's language when the
 * server's code is one we word ourselves, else the server's own message.
 * @param {*} err
 * @param {Function} t
 * @param {string} [fallback]
 * @returns {string}
 */
export function moneyErrorMessage(err, t, fallback) {
  const code = getErrorCode(err);
  if (code && TRANSLATED.includes(code)) return t(`money.errors.${code}`);
  return getErrorMessage(err, fallback);
}

/**
 * True when the way out of this refusal is on the payments page.
 * @param {*} err
 * @returns {boolean}
 */
export function needsBillingPage(err) {
  return FIXED_IN_BILLING.includes(getErrorCode(err));
}
