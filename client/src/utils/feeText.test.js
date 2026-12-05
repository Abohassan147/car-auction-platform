import { describe, expect, it } from 'vitest';
import { commissionParams, depositRows, formatRate, hasCommission } from './feeText';

describe('formatRate', () => {
  it('turns basis points into a percentage', () => {
    expect(formatRate(150)).toBe('1.5%');
    expect(formatRate(100)).toBe('1%');
    expect(formatRate(1800)).toBe('18%');
    expect(formatRate(125)).toBe('1.25%');
    expect(formatRate(0)).toBe('0%');
  });

  it('is empty for what is not a number', () => {
    expect(formatRate(undefined)).toBe('');
    expect(formatRate(null)).toBe('');
    expect(formatRate('abc')).toBe('');
  });
});

describe('hasCommission', () => {
  it('is true when a rate or a minimum is charged', () => {
    expect(hasCommission({ rateBps: 150, min: 250, max: 3000 })).toBe(true);
    expect(hasCommission({ rateBps: 0, min: 100, max: 100 })).toBe(true);
  });

  it('is false when nothing is charged or the rule is missing', () => {
    expect(hasCommission({ rateBps: 0, min: 0, max: 0 })).toBe(false);
    expect(hasCommission(null)).toBe(false);
    expect(hasCommission(undefined)).toBe(false);
  });
});

describe('commissionParams', () => {
  it('formats the rate and the two bounds', () => {
    expect(commissionParams({ rateBps: 150, min: 250, max: 3000 })).toEqual({ rate: '1.5%', min: '₪250', max: '₪3,000' });
  });

  it('never shows a maximum below the minimum', () => {
    expect(commissionParams({ rateBps: 100, min: 500, max: 200 })).toEqual({ rate: '1%', min: '₪500', max: '₪500' });
  });

  it('survives a missing rule', () => {
    expect(commissionParams(undefined)).toEqual({ rate: '0%', min: '₪0', max: '₪0' });
  });
});

describe('depositRows', () => {
  it('orders the tiers by price and names the open-ended one after the last limit', () => {
    const rows = depositRows([
      { upTo: null, deposit: 5000 },
      { upTo: 50000, deposit: 1000 },
      { upTo: 20000, deposit: 500 },
    ]);
    expect(rows).toEqual([
      { kind: 'upTo', price: 20000, deposit: 500 },
      { kind: 'upTo', price: 50000, deposit: 1000 },
      { kind: 'above', price: 50000, deposit: 5000 },
    ]);
  });

  it('shows a single open-ended tier as one deposit for any price', () => {
    expect(depositRows([{ upTo: null, deposit: 800 }])).toEqual([{ kind: 'any', price: null, deposit: 800 }]);
  });

  it('keeps charging the last deposit above the last limit when no tier is open-ended', () => {
    expect(depositRows([{ upTo: 20000, deposit: 500 }, { upTo: 60000, deposit: 1500 }])).toEqual([
      { kind: 'upTo', price: 20000, deposit: 500 },
      { kind: 'upTo', price: 60000, deposit: 1500 },
      { kind: 'above', price: 60000, deposit: 1500 },
    ]);
  });

  it('does not change the list it was given', () => {
    const tiers = [{ upTo: null, deposit: 5000 }, { upTo: 20000, deposit: 500 }];
    depositRows(tiers);
    expect(tiers[0]).toEqual({ upTo: null, deposit: 5000 });
  });

  it('is empty for a missing or unusable schedule', () => {
    expect(depositRows(undefined)).toEqual([]);
    expect(depositRows([])).toEqual([]);
    expect(depositRows([null, { upTo: 'x', deposit: 5 }, { upTo: 100 }])).toEqual([]);
  });
});
