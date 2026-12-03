import { describe, it, expect } from 'vitest';
import { merchantCounts } from '../merchantListView';

describe('a merchant\'s counts', () => {
  it('names one and many, with thousands grouped', () => {
    expect(merchantCounts({ transaction_count: 1, rule_count: 3 })).toBe('1 transaction · 3 rules');
    expect(merchantCounts({})).toBe('0 transactions · 0 rules');
    expect(merchantCounts({ transaction_count: 1234, rule_count: 1 })).toBe(`${(1234).toLocaleString()} transactions · 1 rule`);
  });
});
