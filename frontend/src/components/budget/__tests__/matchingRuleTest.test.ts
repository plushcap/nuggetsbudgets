import { describe, it, expect } from 'vitest';
import { budgetItemMatchingRuleListResponseSchema } from '@nuggets/shared';
import { matchingRule, type MatchingRuleWire } from '../../../test/fixtures';
import { describeRule, testMatchingRules } from '../matchingRuleTest';

/**
 * The rules pages' test panel tries a sample as an import's rule step would (the server's
 * BudgetItemMatcher): these pin the order and the conditions it shares with it.
 */

const rules = (...wire: MatchingRuleWire[]) => budgetItemMatchingRuleListResponseSchema.parse(wire);
const sample = (description: string, amount: number | null = 10, merchantId: number | null = null) => ({ description, amount, merchantId });

describe('testMatchingRules', () => {
  it('matches text ignoring case, by each method', () => {
    const list = rules(
      matchingRule({ id: 1, method: 'exact', matching_text: 'corner shop' }),
      matchingRule({ id: 2, method: 'starts_with', matching_text: 'POS' }),
      matchingRule({ id: 3, method: 'ends_with', matching_text: 'NO 12' }),
      matchingRule({ id: 4, method: 'contains', matching_text: 'bakery' }),
      matchingRule({ id: 5, method: 'regex', matching_text: '^ach\\s+\\d+' }),
    );
    // The regex rule's pattern runs off the page's thread; its verdict is passed in.
    const winner = (text: string, regex?: boolean) =>
      testMatchingRules(list, sample(text), new Set(), regex === undefined ? undefined : new Map([[5, regex]])).winner?.id ?? null;
    expect(winner('CORNER SHOP')).toBe(1);
    expect(winner('Corner Shop Two')).toBeNull();
    expect(winner('pos debit 1')).toBe(2);
    expect(winner('STORE NO 12')).toBe(3);
    expect(winner('THE BAKERY CO')).toBe(4);
    expect(winner('ACH 4471 PAYROLL', true)).toBe(5);
    expect(winner('ACH 4471 PAYROLL', false)).toBeNull();
  });

  it('takes the lowest priority number first, then the oldest rule', () => {
    const list = rules(
      matchingRule({ id: 1, matching_text: 'SHOP', priority: 50, created_at: '2026-03-01T00:00:00.000Z' }),
      matchingRule({ id: 2, matching_text: 'SHOP', priority: 10, created_at: '2026-04-01T00:00:00.000Z' }),
      matchingRule({ id: 3, matching_text: 'SHOP', priority: 10, created_at: '2026-02-01T00:00:00.000Z' }),
    );
    const result = testMatchingRules(list, sample('THE SHOP'));
    expect(result.winner?.id).toBe(3);
    expect(result.others.map((rule) => rule.id)).toEqual([2, 1]);
  });

  it('leaves out paused rules, rules of archived items and rules whose range excludes the amount', () => {
    const list = rules(
      matchingRule({ id: 1, matching_text: 'SHOP', is_active: false }),
      matchingRule({ id: 2, matching_text: 'SHOP', budget_item_id: 8 }),
      matchingRule({ id: 3, matching_text: 'SHOP', amount_min: '20.00', amount_max: '80.00' }),
      matchingRule({ id: 4, matching_text: 'SHOP', priority: 900 }),
    );
    const archived = new Set([8]);
    expect(testMatchingRules(list, sample('SHOP', 10), archived).winner?.id).toBe(4);
    expect(testMatchingRules(list, sample('SHOP', 20), archived).winner?.id).toBe(3);
    expect(testMatchingRules(list, sample('SHOP', 80.01), archived).winner?.id).toBe(4);
  });

  it('reports a rule with a range apart when the sample has no amount', () => {
    const list = rules(matchingRule({ id: 1, matching_text: 'SHOP', amount_max: '80.00' }), matchingRule({ id: 2, matching_text: 'OTHER' }));
    const result = testMatchingRules(list, sample('SHOP', null));
    expect(result.winner).toBeNull();
    expect(result.needAmount.map((rule) => rule.id)).toEqual([1]);
  });

  it("runs a merchant's rules only for that merchant, and before the general ones", () => {
    const list = rules(
      matchingRule({ id: 1, matching_text: 'SHOP', priority: 1 }),
      matchingRule({ id: 2, method: 'merchant_exact', matching_text: null, merchant_id: 7, merchant_name: 'Sample Mart', priority: 500 }),
      matchingRule({ id: 3, matching_text: 'ZZZ', merchant_id: 7, merchant_name: 'Sample Mart' }),
    );
    expect(testMatchingRules(list, sample('THE SHOP')).winner?.id).toBe(1);
    const withMerchant = testMatchingRules(list, sample('THE SHOP', 10, 7));
    expect(withMerchant.winner?.id).toBe(2);
    expect(withMerchant.others.map((rule) => rule.id)).toEqual([1]);
    expect(testMatchingRules(list, sample('THE SHOP', 10, 99)).winner?.id).toBe(1);
  });

  it('never runs a regex itself: a rule without a verdict, or with none to give, is reported as not tested', () => {
    const list = rules(matchingRule({ id: 1, method: 'regex', matching_text: '(a+)+$' }), matchingRule({ id: 2, method: 'regex', matching_text: 'a' }));
    const result = testMatchingRules(list, sample('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!'), new Set(), new Map([[1, null]]));
    expect(result.winner).toBeNull();
    expect(result.untested.map((rule) => rule.id).sort()).toEqual([1, 2]);
  });
});

describe('describeRule', () => {
  it('says the method with its text or its merchant', () => {
    expect(describeRule({ method: 'contains', matching_text: 'SHOP', merchant_name: null })).toBe('Description contains “SHOP”');
    expect(describeRule({ method: 'merchant_exact', matching_text: null, merchant_name: 'Sample Mart' })).toBe('Merchant is Sample Mart');
  });
});
