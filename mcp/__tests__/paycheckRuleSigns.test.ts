import { describe, it, expect } from 'vitest';
import { makeFetchStub, registeredTools } from './harness.js';

/**
 * A paycheck category rule matches a line item's description alone. A stub that prints one
 * description twice with opposite signs (imputed income, then its offset) has one rule for both,
 * so the tools that file line items, and the rules tool, say that the other line isn't filed by
 * the rule.
 */
describe('paycheck rules and a description printed twice with opposite signs', () => {
  const tools = registeredTools(makeFetchStub().fetchImpl);

  it.each(['list_paycheck_category_rules', 'create_paychecks', 'update_paycheck', 'add_paycheck_line_items', 'replace_paycheck_line_items'])(
    '%s says a rule fits one of the two lines, and to file the other by what it is or ask',
    (name) => {
      const description = tools.get(name)?.config.description ?? '';
      expect(description).toContain('A rule matches the description alone, never the amount’s sign.');
      expect(description).toMatch(/the rule fits only one of the two lines/);
      expect(description).toMatch(/or ask the user, never by the rule/);
      expect(description).toContain('409 PAYCHECK_TOTALS_MISMATCH');
    },
  );
});
