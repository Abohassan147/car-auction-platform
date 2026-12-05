import { describe, expect, it } from 'vitest';
import {
  bpsToPercent,
  fromForm,
  isDirty,
  newPlanRow,
  newTierRow,
  percentToBps,
  sortTierRows,
  toForm,
  validate,
} from './moneySettingsForm';

const DEFAULTS = {
  enabled: false,
  depositTiers: [
    { upTo: 20000, deposit: 500 },
    { upTo: 50000, deposit: 1000 },
    { upTo: 150000, deposit: 2500 },
    { upTo: null, deposit: 5000 },
  ],
  buyerCommission: { rateBps: 150, min: 250, max: 3000 },
  sellerCommission: { rateBps: 100, min: 150, max: 2000 },
  dealDeadlineDays: 7,
  secondChanceHours: 48,
  vatBps: 1800,
  featuredFee: 99,
  dealerPlans: [
    { id: 'dealer', name: 'Dealer', monthlyFee: 299, sellerCommission: { rateBps: 50, min: 100, max: 1000 }, featuredPerMonth: 3 },
  ],
};

const E = (name) => `admin.money.errors.${name}`;
const form = () => toForm(DEFAULTS);
/** The default form with one dealer plan field replaced. */
const withPlan = (changes) => {
  const next = form();
  next.dealerPlans[0] = { ...next.dealerPlans[0], ...changes };
  return next;
};
/** The default form with a second plan that is valid except for `changes`. */
const withSecondPlan = (changes) => {
  const next = form();
  next.dealerPlans.push({
    ...newPlanRow(),
    id: 'dealer-plus',
    name: 'Dealer Plus',
    monthlyFee: '599',
    sellerCommission: { rate: '0.25', min: '50', max: '500' },
    featuredPerMonth: '10',
    ...changes,
  });
  return next;
};

describe('percent and basis points', () => {
  it('reads a percent without floating point drift', () => {
    expect(percentToBps('1.5')).toBe(150);
    expect(percentToBps('0.5')).toBe(50);
    expect(percentToBps('17')).toBe(1700);
    expect(percentToBps('1.55')).toBe(155);
    expect(percentToBps('0.07')).toBe(7);
    expect(percentToBps('0.29')).toBe(29);
    expect(percentToBps('1.15')).toBe(115);
    expect(percentToBps(' 18 ')).toBe(1800);
    expect(percentToBps('0')).toBe(0);
  });

  it('refuses what is not a percent with at most two decimals', () => {
    for (const bad of ['1.555', '', ' ', '-1', '1,5', '1.', '.5', 'abc', '1e2', '1.5%']) {
      expect(percentToBps(bad)).toBeNull();
    }
  });

  it('writes basis points as the shortest percent', () => {
    expect(bpsToPercent(150)).toBe('1.5');
    expect(bpsToPercent(50)).toBe('0.5');
    expect(bpsToPercent(1700)).toBe('17');
    expect(bpsToPercent(155)).toBe('1.55');
    expect(bpsToPercent(105)).toBe('1.05');
    expect(bpsToPercent(5)).toBe('0.05');
    expect(bpsToPercent(0)).toBe('0');
  });

  it('gives back every rate the server allows', () => {
    for (let bps = 0; bps <= 5000; bps += 1) {
      expect(percentToBps(bpsToPercent(bps))).toBe(bps);
    }
  });
});

describe('toForm and fromForm', () => {
  it('turns numbers into strings and rates into percents', () => {
    const made = form();
    expect(made.enabled).toBe(false);
    expect(made.tiers.map(({ upTo, deposit }) => ({ upTo, deposit }))).toEqual([
      { upTo: '20000', deposit: '500' },
      { upTo: '50000', deposit: '1000' },
      { upTo: '150000', deposit: '2500' },
    ]);
    expect(made.openDeposit).toBe('5000');
    expect(made.buyerCommission).toEqual({ rate: '1.5', min: '250', max: '3000' });
    expect(made.sellerCommission).toEqual({ rate: '1', min: '150', max: '2000' });
    expect(made.vat).toBe('18');
    expect(made.dealerPlans[0].sellerCommission.rate).toBe('0.5');
  });

  it('gives back the default schedule after a round trip', () => {
    expect(fromForm(form())).toEqual(DEFAULTS);
  });

  it('sorts the tiers and always ends with exactly one open-ended tier', () => {
    const shuffled = {
      ...DEFAULTS,
      depositTiers: [DEFAULTS.depositTiers[3], DEFAULTS.depositTiers[2], DEFAULTS.depositTiers[0], DEFAULTS.depositTiers[1]],
    };
    expect(fromForm(toForm(shuffled))).toEqual(DEFAULTS);

    const none = form();
    none.tiers = [];
    expect(fromForm(none).depositTiers).toEqual([{ upTo: null, deposit: 5000 }]);

    const added = form();
    added.tiers.push({ ...newTierRow(), upTo: '10000', deposit: '300' });
    const tiers = fromForm(added).depositTiers;
    expect(tiers.map((tier) => tier.upTo)).toEqual([10000, 20000, 50000, 150000, null]);
    expect(tiers.filter((tier) => tier.upTo === null)).toHaveLength(1);
  });

  it('keeps unfinished tier rows after the sorted ones', () => {
    const rows = sortTierRows([
      { upTo: '', deposit: '1' },
      { upTo: '300', deposit: '2' },
      { upTo: 'x', deposit: '3' },
      { upTo: '100', deposit: '4' },
    ]);
    expect(rows.map((row) => row.deposit)).toEqual(['4', '2', '1', '3']);
  });

  it('trims the name and the id of a plan', () => {
    expect(fromForm(withPlan({ id: ' dealer ', name: '  Dealer  ' })).dealerPlans[0]).toMatchObject({ id: 'dealer', name: 'Dealer' });
  });
});

describe('validate', () => {
  it('finds nothing wrong with the default schedule', () => {
    expect(validate(form())).toEqual({});
    expect(validate(form(), { provider: null })).toEqual({});
    expect(validate({ ...form(), enabled: true }, { provider: 'sandbox' })).toEqual({});
  });

  it('refuses switching on without a payment provider', () => {
    expect(validate({ ...form(), enabled: true }, { provider: null })).toEqual({ enabled: E('noProvider') });
  });

  it('refuses a maximum below the minimum', () => {
    const next = form();
    next.buyerCommission = { rate: '1.5', min: '300', max: '299' };
    expect(validate(next)).toEqual({ 'buyerCommission.max': E('maxBelowMin') });
    next.buyerCommission.max = '300';
    expect(validate(next)).toEqual({});
    expect(validate(withPlan({ sellerCommission: { rate: '0.5', min: '100', max: '99' } }))).toEqual({
      'dealerPlans.0.sellerCommission.max': E('maxBelowMin'),
    });
  });

  it('refuses amounts that are not whole shekels', () => {
    for (const bad of ['99.5', '-1', '1,000', 'abc', '1e3']) {
      expect(validate({ ...form(), featuredFee: bad })).toEqual({ featuredFee: E('wholeShekels') });
    }
    expect(validate({ ...form(), featuredFee: '' })).toEqual({ featuredFee: E('required') });
    expect(validate({ ...form(), featuredFee: '0' })).toEqual({});
    expect(validate({ ...form(), featuredFee: '10000000' })).toEqual({});
    expect(validate({ ...form(), featuredFee: '10000001' })).toEqual({ featuredFee: E('amountTooLarge') });

    const next = form();
    next.sellerCommission = { rate: '1', min: '150.5', max: '2000' };
    expect(validate(next)).toEqual({ 'sellerCommission.min': E('wholeShekels') });
  });

  it('wants deposits, price limits and plan fees above zero', () => {
    const next = form();
    next.tiers[0] = { ...next.tiers[0], upTo: '0', deposit: '0' };
    next.openDeposit = '0';
    expect(validate(next)).toEqual({
      'tiers.0.upTo': E('positiveAmount'),
      'tiers.0.deposit': E('positiveAmount'),
      openDeposit: E('positiveAmount'),
    });
    expect(validate(withPlan({ monthlyFee: '0' }))).toEqual({ 'dealerPlans.0.monthlyFee': E('positiveAmount') });
  });

  it('refuses two tiers with the same price limit, a new empty row and too many rows', () => {
    const twice = form();
    twice.tiers[1] = { ...twice.tiers[1], upTo: '20000' };
    expect(validate(twice)).toEqual({ 'tiers.1.upTo': E('duplicateTier') });

    const empty = form();
    empty.tiers.push(newTierRow());
    expect(validate(empty)).toEqual({ 'tiers.3.upTo': E('required'), 'tiers.3.deposit': E('required') });

    const many = form();
    many.tiers = Array.from({ length: 12 }, (_, index) => ({ ...newTierRow(), upTo: String((index + 1) * 1000), deposit: '100' }));
    expect(validate(many)).toEqual({ tiers: E('tooManyTiers') });
    many.tiers.pop();
    expect(validate(many)).toEqual({});
  });

  it('keeps rates within what the server takes', () => {
    const next = form();
    next.buyerCommission.rate = '20';
    expect(validate(next)).toEqual({});
    next.buyerCommission.rate = '20.01';
    expect(validate(next)).toEqual({ 'buyerCommission.rate': E('rateRange') });
    next.buyerCommission.rate = '1.555';
    expect(validate(next)).toEqual({ 'buyerCommission.rate': E('percentFormat') });
    next.buyerCommission.rate = '';
    expect(validate(next)).toEqual({ 'buyerCommission.rate': E('required') });

    expect(validate({ ...form(), vat: '50' })).toEqual({});
    expect(validate({ ...form(), vat: '0' })).toEqual({});
    expect(validate({ ...form(), vat: '50.01' })).toEqual({ vat: E('vatRange') });
    expect(validate({ ...form(), vat: '18.123' })).toEqual({ vat: E('percentFormat') });
  });

  it('keeps the days and the hours in range', () => {
    for (const ok of ['1', '60']) expect(validate({ ...form(), dealDeadlineDays: ok })).toEqual({});
    for (const bad of ['0', '61', '7.5', '-1', 'x']) {
      expect(validate({ ...form(), dealDeadlineDays: bad })).toEqual({ dealDeadlineDays: E('daysRange') });
    }
    for (const ok of ['1', '336']) expect(validate({ ...form(), secondChanceHours: ok })).toEqual({});
    for (const bad of ['0', '337', '1.5']) {
      expect(validate({ ...form(), secondChanceHours: bad })).toEqual({ secondChanceHours: E('hoursRange') });
    }
    expect(validate({ ...form(), dealDeadlineDays: '', secondChanceHours: ' ' })).toEqual({
      dealDeadlineDays: E('required'),
      secondChanceHours: E('required'),
    });
  });

  it('refuses a badly formed plan id', () => {
    for (const bad of ['Dealer', 'dealer plus', 'dealer--plus', '-dealer', 'dealer-', 'dealer_plus', 'סוחר', 'a'.repeat(41)]) {
      expect(validate(withPlan({ id: bad }))).toEqual({ 'dealerPlans.0.id': E('planIdFormat') });
    }
    for (const ok of ['dealer-plus', 'plan2', '2-b-3', 'a'.repeat(40)]) {
      expect(validate(withPlan({ id: ok }))).toEqual({});
    }
    expect(validate(withPlan({ id: '' }))).toEqual({ 'dealerPlans.0.id': E('required') });
  });

  it('refuses two plans with the same id, on both of them', () => {
    expect(validate(withSecondPlan({}))).toEqual({});
    expect(validate(withSecondPlan({ id: 'dealer' }))).toEqual({
      'dealerPlans.0.id': E('planIdDuplicate'),
      'dealerPlans.1.id': E('planIdDuplicate'),
    });
  });

  it('checks the rest of a plan', () => {
    expect(validate(withPlan({ name: '   ' }))).toEqual({ 'dealerPlans.0.name': E('required') });
    expect(validate(withPlan({ name: 'x'.repeat(60) }))).toEqual({});
    expect(validate(withPlan({ name: 'x'.repeat(61) }))).toEqual({ 'dealerPlans.0.name': E('planNameLength') });
    expect(validate(withPlan({ featuredPerMonth: '100' }))).toEqual({});
    for (const bad of ['101', '1.5', '-1']) {
      expect(validate(withPlan({ featuredPerMonth: bad }))).toEqual({ 'dealerPlans.0.featuredPerMonth': E('featuredRange') });
    }
    expect(validate(withPlan({ monthlyFee: '299.90' }))).toEqual({ 'dealerPlans.0.monthlyFee': E('wholeShekels') });
  });

  it('allows no plans at all and at most six', () => {
    expect(validate({ ...form(), dealerPlans: [] })).toEqual({});
    const plans = (count) => ({
      ...form(),
      dealerPlans: Array.from({ length: count }, (_, index) => ({ ...form().dealerPlans[0], id: `plan-${index}` })),
    });
    expect(validate(plans(6))).toEqual({});
    expect(validate(plans(7))).toEqual({ dealerPlans: E('tooManyPlans') });
  });

  it('marks every field of a new empty plan that needs a value', () => {
    const next = { ...form(), dealerPlans: [newPlanRow()] };
    expect(validate(next)).toEqual({
      'dealerPlans.0.id': E('required'),
      'dealerPlans.0.name': E('required'),
      'dealerPlans.0.monthlyFee': E('required'),
      'dealerPlans.0.sellerCommission.rate': E('required'),
      'dealerPlans.0.sellerCommission.min': E('required'),
      'dealerPlans.0.sellerCommission.max': E('required'),
    });
  });
});

describe('isDirty', () => {
  it('is false after a round trip', () => {
    expect(isDirty(form(), DEFAULTS)).toBe(false);
    expect(isDirty(toForm(fromForm(form())), DEFAULTS)).toBe(false);
  });

  it('is false for another spelling of the same numbers', () => {
    const next = form();
    next.buyerCommission.rate = '1.50';
    next.vat = '18.0';
    next.featuredFee = ' 099 ';
    expect(isDirty(next, DEFAULTS)).toBe(false);
  });

  it('is true after any change', () => {
    const changes = [
      (f) => { f.enabled = true; },
      (f) => { f.tiers[0].upTo = '20001'; },
      (f) => { f.tiers[2].deposit = '2501'; },
      (f) => { f.tiers.pop(); },
      (f) => { f.tiers.push({ ...newTierRow(), upTo: '300000', deposit: '4000' }); },
      (f) => { f.tiers.push(newTierRow()); },
      (f) => { f.openDeposit = '6000'; },
      (f) => { f.buyerCommission.rate = '1.51'; },
      (f) => { f.buyerCommission.min = '251'; },
      (f) => { f.buyerCommission.max = '3001'; },
      (f) => { f.sellerCommission.rate = '0.99'; },
      (f) => { f.sellerCommission.min = '0'; },
      (f) => { f.sellerCommission.max = ''; },
      (f) => { f.dealDeadlineDays = '8'; },
      (f) => { f.secondChanceHours = '24'; },
      (f) => { f.vat = '17'; },
      (f) => { f.featuredFee = '0'; },
      (f) => { f.dealerPlans[0].id = 'dealers'; },
      (f) => { f.dealerPlans[0].name = 'Dealers'; },
      (f) => { f.dealerPlans[0].monthlyFee = '300'; },
      (f) => { f.dealerPlans[0].sellerCommission.rate = '0.55'; },
      (f) => { f.dealerPlans[0].sellerCommission.min = '101'; },
      (f) => { f.dealerPlans[0].sellerCommission.max = '999'; },
      (f) => { f.dealerPlans[0].featuredPerMonth = '4'; },
      (f) => { f.dealerPlans.push(newPlanRow()); },
      (f) => { f.dealerPlans = []; },
    ];
    for (const change of changes) {
      const next = form();
      change(next);
      expect(isDirty(next, DEFAULTS), change.toString()).toBe(true);
    }
  });

  it('is true while a field holds something that is not a number', () => {
    expect(isDirty({ ...form(), vat: '18.555' }, DEFAULTS)).toBe(true);
    expect(isDirty({ ...form(), featuredFee: 'abc' }, DEFAULTS)).toBe(true);
  });
});
