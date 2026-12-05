import { formatMoney } from './formatMoney';

/**
 * Turning the fee schedule the server sends (GET /fees) into what a page prints.
 * Free of React and of translations, so the rules can be tested on their own. No
 * amount is ever written into a translation: every figure on screen comes from here.
 */

/**
 * A rate in basis points as a percentage: 150 -> "1.5%".
 * @param {number} rateBps
 * @returns {string} Empty when the value is not a number.
 */
export function formatRate(rateBps) {
  const value = Number(rateBps);
  if (rateBps === null || rateBps === undefined || !Number.isFinite(value)) return '';
  return `${(value / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

/**
 * Whether a commission rule charges anything at all.
 * @param {{rateBps: number, min: number}|null|undefined} rule
 * @returns {boolean}
 */
export function hasCommission(rule) {
  return Boolean(rule) && (Number(rule.rateBps) > 0 || Number(rule.min) > 0);
}

/**
 * The values the commission sentences (money.terms.buyerCommission and
 * money.terms.sellerCommission) are filled with.
 * @param {{rateBps: number, min: number, max: number}} rule
 * @returns {{rate: string, min: string, max: string}}
 */
export function commissionParams(rule) {
  const min = Number(rule?.min) || 0;
  // The server never charges less than the minimum, whatever the maximum says.
  const max = Math.max(Number(rule?.max) || 0, min);
  return { rate: formatRate(rule?.rateBps ?? 0), min: formatMoney(min), max: formatMoney(max) };
}

/**
 * The deposit tiers as the rows of a table, cheapest cars first.
 *
 * - `upTo`: cars priced up to `price`.
 * - `above`: cars priced above `price` (the limit of the row before it).
 * - `any`: the only tier there is, whatever the price.
 *
 * A schedule without an open-ended tier still charges its last deposit for dearer
 * cars (as the server does), so that row is added.
 *
 * @param {Array<{upTo: number|null, deposit: number}>} tiers
 * @returns {Array<{kind: 'upTo'|'above'|'any', price: number|null, deposit: number}>}
 */
export function depositRows(tiers) {
  const usable = (Array.isArray(tiers) ? tiers : []).filter(
    (tier) => tier && Number.isFinite(Number(tier.deposit)) && (tier.upTo === null || Number.isFinite(Number(tier.upTo)))
  );
  const limited = usable
    .filter((tier) => tier.upTo !== null)
    .map((tier) => ({ price: Number(tier.upTo), deposit: Number(tier.deposit) }))
    .sort((a, b) => a.price - b.price);
  const open = usable.find((tier) => tier.upTo === null);

  if (limited.length === 0) return open ? [{ kind: 'any', price: null, deposit: Number(open.deposit) }] : [];

  const last = limited[limited.length - 1];
  return [
    ...limited.map((tier) => ({ kind: 'upTo', ...tier })),
    { kind: 'above', price: last.price, deposit: open ? Number(open.deposit) : last.deposit },
  ];
}
