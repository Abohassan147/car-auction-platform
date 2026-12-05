/**
 * The fee schedule form of the admin dashboard, without the rendering: turning what
 * the server sends into editable strings and back, and checking the strings against
 * the rules the server applies (api/src/modules/money/settings.ts).
 *
 * The form keeps the "anything above" deposit tier apart from the others
 * (`openDeposit`), so a schedule without it, or with two of them, cannot be built.
 * Rates are edited as percents ("1.5") and stored as basis points (150); the
 * conversion works on the digits, never on floating point numbers.
 */

/** Largest amount of shekels the server accepts (its MAX_BID_AMOUNT). */
export const MAX_AMOUNT = 10_000_000;
export const MAX_RATE_BPS = 2_000;
export const MAX_VAT_BPS = 5_000;
/** Deposit tiers, the open-ended one included. */
export const MAX_TIERS = 12;
export const MAX_PLANS = 6;
export const MAX_DEAL_DAYS = 60;
export const MAX_SECOND_CHANCE_HOURS = 336;
export const MAX_FEATURED_PER_MONTH = 100;
export const MAX_PLAN_ID_LENGTH = 40;
export const MAX_PLAN_NAME_LENGTH = 60;

const PLAN_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WHOLE = /^\d{1,15}$/;
const PERCENT = /^(\d{1,6})(?:\.(\d{1,2}))?$/;
const error = (name) => `admin.money.errors.${name}`;

let rowCounter = 0;
/** A key for a row React can hold on to while rows are added, removed and sorted. */
const rowKey = () => `row-${++rowCounter}`;

const text = (value) => String(value ?? '').trim();

/**
 * A percent as typed ("1.5", "17", "0.05") in basis points, or null when it is not a
 * non-negative number with at most two decimals.
 * @param {string} value
 * @returns {number|null}
 */
export function percentToBps(value) {
  const match = PERCENT.exec(text(value));
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}

/**
 * Basis points as the shortest percent string: 150 → "1.5", 1700 → "17", 5 → "0.05".
 * @param {number} bps
 * @returns {string}
 */
export function bpsToPercent(bps) {
  const value = Number(bps);
  if (!Number.isInteger(value) || value < 0) return '';
  const whole = Math.floor(value / 100);
  const rest = value % 100;
  if (rest === 0) return String(whole);
  return `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

/**
 * A whole non-negative number as typed, or null for anything else ("12.5", "-3", "").
 * @param {string} value
 * @returns {number|null}
 */
export function parseWhole(value) {
  const trimmed = text(value);
  return WHOLE.test(trimmed) ? Number(trimmed) : null;
}

const commissionToForm = (rule) => ({
  rate: bpsToPercent(rule?.rateBps),
  min: text(rule?.min),
  max: text(rule?.max),
});

const commissionFromForm = (rule) => ({
  rateBps: percentToBps(rule.rate),
  min: parseWhole(rule.min),
  max: parseWhole(rule.max),
});

/** An empty deposit tier row. */
export const newTierRow = () => ({ key: rowKey(), upTo: '', deposit: '' });

/** An empty dealer plan card. */
export const newPlanRow = () => ({
  key: rowKey(),
  id: '',
  name: '',
  monthlyFee: '',
  sellerCommission: { rate: '', min: '', max: '' },
  featuredPerMonth: '0',
});

/**
 * Tier rows by their price limit, lowest first. Rows whose limit is not a number yet
 * stay at the end, in the order they were in.
 * @param {Array<{upTo: string}>} tiers
 * @returns {Array}
 */
export function sortTierRows(tiers) {
  return tiers
    .map((tier, index) => ({ tier, index, upTo: parseWhole(tier.upTo) }))
    .sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity) || a.index - b.index)
    .map((entry) => entry.tier);
}

/**
 * The schedule the server sent, as form state: every number a string, every rate a
 * percent, the bounded tiers sorted and the open-ended one on its own.
 * @param {object} settings
 * @returns {object}
 */
export function toForm(settings) {
  const tiers = settings?.depositTiers || [];
  const open = tiers.find((tier) => tier.upTo === null);
  return {
    enabled: Boolean(settings?.enabled),
    tiers: sortTierRows(
      tiers
        .filter((tier) => tier.upTo !== null)
        .map((tier) => ({ key: rowKey(), upTo: text(tier.upTo), deposit: text(tier.deposit) }))
    ),
    openDeposit: text(open?.deposit),
    buyerCommission: commissionToForm(settings?.buyerCommission),
    sellerCommission: commissionToForm(settings?.sellerCommission),
    dealDeadlineDays: text(settings?.dealDeadlineDays),
    secondChanceHours: text(settings?.secondChanceHours),
    vat: bpsToPercent(settings?.vatBps),
    featuredFee: text(settings?.featuredFee),
    dealerPlans: (settings?.dealerPlans || []).map((plan) => ({
      key: rowKey(),
      id: text(plan.id),
      name: String(plan.name ?? ''),
      monthlyFee: text(plan.monthlyFee),
      sellerCommission: commissionToForm(plan.sellerCommission),
      featuredPerMonth: text(plan.featuredPerMonth),
    })),
  };
}

/**
 * The form as the object the server takes. A field that does not hold a number comes
 * out as null: run `validate` first, and only send the result when it found nothing.
 * @param {object} form
 * @returns {object}
 */
export function fromForm(form) {
  return {
    enabled: Boolean(form.enabled),
    depositTiers: [
      ...sortTierRows(form.tiers).map((tier) => ({ upTo: parseWhole(tier.upTo), deposit: parseWhole(tier.deposit) })),
      { upTo: null, deposit: parseWhole(form.openDeposit) },
    ],
    buyerCommission: commissionFromForm(form.buyerCommission),
    sellerCommission: commissionFromForm(form.sellerCommission),
    dealDeadlineDays: parseWhole(form.dealDeadlineDays),
    secondChanceHours: parseWhole(form.secondChanceHours),
    vatBps: percentToBps(form.vat),
    featuredFee: parseWhole(form.featuredFee),
    dealerPlans: form.dealerPlans.map((plan) => ({
      id: text(plan.id),
      name: text(plan.name),
      monthlyFee: parseWhole(plan.monthlyFee),
      sellerCommission: commissionFromForm(plan.sellerCommission),
      featuredPerMonth: parseWhole(plan.featuredPerMonth),
    })),
  };
}

/** What is wrong with an amount of shekels, or null. */
function amountError(value, { positive = false } = {}) {
  if (text(value) === '') return error('required');
  const amount = parseWhole(value);
  if (amount === null) return error('wholeShekels');
  if (amount > MAX_AMOUNT) return error('amountTooLarge');
  if (positive && amount === 0) return error('positiveAmount');
  return null;
}

/** What is wrong with a whole number that must lie in a range, or null. */
function rangeError(value, min, max, name) {
  if (text(value) === '') return error('required');
  const number = parseWhole(value);
  return number === null || number < min || number > max ? error(name) : null;
}

/** What is wrong with a percent, or null. */
function percentError(value, maxBps, rangeName) {
  if (text(value) === '') return error('required');
  const bps = percentToBps(value);
  if (bps === null) return error('percentFormat');
  return bps > maxBps ? error(rangeName) : null;
}

function checkCommission(errors, path, rule) {
  const put = (field, found) => {
    if (found) errors[`${path}.${field}`] = found;
  };
  put('rate', percentError(rule.rate, MAX_RATE_BPS, 'rateRange'));
  put('min', amountError(rule.min));
  put('max', amountError(rule.max));
  if (!errors[`${path}.min`] && !errors[`${path}.max`] && parseWhole(rule.max) < parseWhole(rule.min)) {
    errors[`${path}.max`] = error('maxBelowMin');
  }
}

/**
 * Checks the form against the server's rules.
 * Field paths: `enabled`, `tiers`, `tiers.<i>.upTo`, `tiers.<i>.deposit`, `openDeposit`,
 * `buyerCommission.rate|min|max`, `sellerCommission.rate|min|max`, `dealDeadlineDays`,
 * `secondChanceHours`, `vat`, `featuredFee`, `dealerPlans`, and under
 * `dealerPlans.<i>.`: `id`, `name`, `monthlyFee`, `sellerCommission.rate|min|max`,
 * `featuredPerMonth`.
 * @param {object} form
 * @param {{provider?: string|null}} [context] - Pass the provider to also refuse
 *   switching fees on while there is none (`provider: null`).
 * @returns {Object<string, string>} Field path → translation key; empty when valid.
 */
export function validate(form, context = {}) {
  const errors = {};
  const put = (path, found) => {
    if (found) errors[path] = found;
  };

  if (form.enabled && context.provider === null) errors.enabled = error('noProvider');

  if (form.tiers.length + 1 > MAX_TIERS) errors.tiers = error('tooManyTiers');
  const limits = form.tiers.map((tier) => parseWhole(tier.upTo));
  form.tiers.forEach((tier, index) => {
    put(`tiers.${index}.upTo`, amountError(tier.upTo, { positive: true }));
    put(`tiers.${index}.deposit`, amountError(tier.deposit, { positive: true }));
    if (!errors[`tiers.${index}.upTo`] && limits.indexOf(limits[index]) !== index) {
      errors[`tiers.${index}.upTo`] = error('duplicateTier');
    }
  });
  put('openDeposit', amountError(form.openDeposit, { positive: true }));

  checkCommission(errors, 'buyerCommission', form.buyerCommission);
  checkCommission(errors, 'sellerCommission', form.sellerCommission);

  put('dealDeadlineDays', rangeError(form.dealDeadlineDays, 1, MAX_DEAL_DAYS, 'daysRange'));
  put('secondChanceHours', rangeError(form.secondChanceHours, 1, MAX_SECOND_CHANCE_HOURS, 'hoursRange'));
  put('vat', percentError(form.vat, MAX_VAT_BPS, 'vatRange'));
  put('featuredFee', amountError(form.featuredFee));

  if (form.dealerPlans.length > MAX_PLANS) errors.dealerPlans = error('tooManyPlans');
  const ids = form.dealerPlans.map((plan) => text(plan.id));
  form.dealerPlans.forEach((plan, index) => {
    const path = `dealerPlans.${index}`;
    const id = ids[index];
    if (id === '') errors[`${path}.id`] = error('required');
    else if (id.length > MAX_PLAN_ID_LENGTH || !PLAN_ID.test(id)) errors[`${path}.id`] = error('planIdFormat');
    else if (ids.indexOf(id) !== ids.lastIndexOf(id)) errors[`${path}.id`] = error('planIdDuplicate');

    const name = text(plan.name);
    if (name === '') errors[`${path}.name`] = error('required');
    else if (name.length > MAX_PLAN_NAME_LENGTH) errors[`${path}.name`] = error('planNameLength');

    put(`${path}.monthlyFee`, amountError(plan.monthlyFee, { positive: true }));
    checkCommission(errors, `${path}.sellerCommission`, plan.sellerCommission);
    put(`${path}.featuredPerMonth`, rangeError(plan.featuredPerMonth, 0, MAX_FEATURED_PER_MONTH, 'featuredRange'));
  });

  return errors;
}

/**
 * Whether saving the form would change the schedule. "1.50" for 150 basis points or
 * "0500" for 500 shekels is no change; a field that holds no number always is.
 * @param {object} form
 * @param {object} settings - The schedule as the server last sent it.
 * @returns {boolean}
 */
export function isDirty(form, settings) {
  return JSON.stringify(fromForm(form)) !== JSON.stringify(fromForm(toForm(settings)));
}
