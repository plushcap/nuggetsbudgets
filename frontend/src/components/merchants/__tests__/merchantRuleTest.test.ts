import { describe, it, expect } from 'vitest';
import { merchantRuleListResponseSchema } from '@nuggets/shared';
import { merchantRule } from '../../../test/fixtures';
import { describeMerchantRule, testMerchantRuleText } from '../merchantRuleTest';

/**
 * The merchant rules page's test panel tries a bank description against one merchant's rules
 * in the import's order (the server's MerchantMatcher): exact, starts with, ends with,
 * contains, the longest text first, then regex rules.
 */

const rules = (...wire: ReturnType<typeof merchantRule>[]) => merchantRuleListResponseSchema.parse(wire);

describe('testMerchantRuleText', () => {
  const list = rules(
    merchantRule({ id: 1, method: 'contains', matching_text: 'MART' }),
    merchantRule({ id: 2, method: 'contains', matching_text: 'SAMPLE MART' }),
    merchantRule({ id: 3, method: 'starts_with', matching_text: 'smpl' }),
    merchantRule({ id: 4, method: 'exact', matching_text: 'sample mart 12' }),
    merchantRule({ id: 5, method: 'regex', matching_text: 'm[a4]rt' }),
    merchantRule({ id: 6, method: 'ends_with', matching_text: 'ANYTOWN' }),
  );

  // The regex rule's pattern runs off the page's thread; its verdict is passed in.
  const regexMatches = new Map([[5, true]]);

  it('ranks an exact rule first, then starts with, ends with, and the longest contains', () => {
    expect(testMerchantRuleText(list, 'Sample Mart 12').winner?.id).toBe(4);
    expect(testMerchantRuleText(list, 'SMPL MART ANYTOWN').winner?.id).toBe(3);
    expect(testMerchantRuleText(list, 'THE SAMPLE MART ANYTOWN').winner?.id).toBe(6);
    expect(testMerchantRuleText(list, 'THE SAMPLE MART 4').winner?.id).toBe(2);
    expect(testMerchantRuleText(list, 'THE SAMPLE MART 4', regexMatches).alsoMatching).toBe(2);
  });

  it('tries a regex rule only after the others', () => {
    expect(testMerchantRuleText(list, 'SUPERM4RT', regexMatches).winner?.id).toBe(5);
    expect(testMerchantRuleText(list, 'SAMPLE MART 12', regexMatches).winner?.id).toBe(4);
    expect(testMerchantRuleText(list, 'CORNER CAFE', new Map([[5, false]]))).toEqual({ winner: null, alsoMatching: 0, untested: 0 });
  });

  it('never runs a regex itself: a rule without a verdict, or with none to give, is counted as not tested', () => {
    const risky = rules(merchantRule({ id: 1, method: 'regex', matching_text: '(a+)+$' }), merchantRule({ id: 2, method: 'regex', matching_text: 'a' }));
    expect(testMerchantRuleText(risky, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!', new Map([[1, null]]))).toEqual({ winner: null, alsoMatching: 0, untested: 2 });
  });

  it('describes a rule in words', () => {
    expect(describeMerchantRule({ method: 'starts_with', matching_text: 'SMPL' })).toBe('Starts with “SMPL”');
  });
});
