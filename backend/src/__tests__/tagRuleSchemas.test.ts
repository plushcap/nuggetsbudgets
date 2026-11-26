import { describe, it, expect } from 'vitest';
import { TAG_RULE_MAX_LEAVES, tagRuleWriteSchema } from '@nuggets/shared';

/**
 * The tag rule body (@nuggets/shared tagRules.ts), which the pages and the MCP tools build: its
 * defaults, and what tagRuleConditionsProblem refuses.
 */
const TAG = '0190a000-0009-7000-8000-000000000001';
const MERCHANT = '0190a000-0003-7000-8000-000000000002';
const parse = (rule: Record<string, unknown>) => tagRuleWriteSchema.safeParse({ name: 'A rule', tag_uuid: TAG, ...rule });
const leaf = { field: 'merchant', uuids: [MERCHANT] };
const message = (rule: Record<string, unknown>) => {
  const result = parse(rule);
  return result.success ? null : result.error.issues.map((issue) => issue.message).join('; ');
};

describe('the tag rule body', () => {
  it('fills in the defaults: transactions, two-way, on, all, and no negation', () => {
    const result = parse({ conditions: { field: 'group', conditions: [leaf] } });
    expect(result.success && result.data).toEqual({
      name: 'A rule',
      tag_uuid: TAG,
      applies_to: 'transactions',
      mode: 'two_way',
      is_active: true,
      conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [MERCHANT], subcategories: true }] },
    });
  });

  it('reads amount bounds as dollars with two decimals, and refuses a negative or a third decimal', () => {
    const result = parse({ conditions: { field: 'group', conditions: [{ field: 'amount', direction: 'spending', min: 5, max: '10.5' }] } });
    expect(result.success && result.data.conditions.conditions[0]).toEqual({ field: 'amount', not: false, direction: 'spending', min: '5.00', max: '10.50' });
    expect(message({ conditions: { field: 'group', conditions: [{ field: 'amount', min: '-1' }] } })).toMatch(/not negative/);
    expect(message({ conditions: { field: 'group', conditions: [{ field: 'amount', min: '1.005' }] } })).toMatch(/two decimals/);
    expect(message({ conditions: { field: 'group', conditions: [{ field: 'amount', direction: 'spending', min: '10', max: '5' }] } })).toMatch(/more than the largest/);
    expect(message({ conditions: { field: 'group', conditions: [{ field: 'amount' }] } })).toMatch(/direction or a bound/);
  });

  it('refuses a budget_items rule that compares anything but budget items and categories', () => {
    expect(message({ applies_to: 'budget_items', conditions: { field: 'group', conditions: [leaf] } })).toMatch(/only budget items and categories/);
    expect(message({ applies_to: 'budget_items', conditions: { field: 'group', conditions: [{ field: 'category', uuids: [MERCHANT] }] } })).toBeNull();
  });

  it('refuses groups nested too deep, too many conditions, an empty group, and a regex the server will not run', () => {
    const deep = { field: 'group', conditions: [{ field: 'group', conditions: [{ field: 'group', conditions: [{ field: 'group', conditions: [leaf] }] }] }] };
    expect(message({ conditions: deep })).toMatch(/nested at most 3/);
    // Far deeper is refused the same way, before the recursive schema reads it (it overflowed the stack).
    let deeper: Record<string, unknown> = leaf;
    for (let i = 0; i < 5000; i++) deeper = { field: 'group', conditions: [deeper] };
    expect(message({ conditions: deeper })).toMatch(/nested at most 3/);
    expect(message({ conditions: { field: 'group', conditions: Array.from({ length: TAG_RULE_MAX_LEAVES + 1 }, () => leaf) } })).toMatch(/at most 50 conditions/);
    expect(message({ conditions: { field: 'group', conditions: [] } })).toMatch(/at least one condition/);
    expect(message({ conditions: { field: 'group', conditions: [{ field: 'description', method: 'regex', text: '(a+)+$' }] } })).not.toBeNull();
    expect(message({ conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: '   ' }] } })).toMatch(/text to look for/);
  });
});
