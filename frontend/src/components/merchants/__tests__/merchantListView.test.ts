import { describe, it, expect } from 'vitest';
import { counted, merchantCounts } from '../merchantListView';

describe('a merchant\'s counts', () => {
  it('names one and many, with thousands grouped', () => {
    expect(counted(1, 'rule')).toBe('1 rule');
    expect(counted(0, 'rule')).toBe('0 rules');
    expect(merchantCounts({ transaction_count: 1, rule_count: 3 })).toBe('1 transaction · 3 rules');
    expect(merchantCounts({})).toBe('0 transactions · 0 rules');
    expect(counted(1234, 'transaction')).toBe(`${(1234).toLocaleString()} transactions`);
  });
});
