import { describe, it, expect } from 'vitest';
import { callToolValidated, describeCall, makeFetchStub, registeredTools, resultJson } from './harness.js';

const ITEM = '019a3b2c-1d2e-7f00-8a00-0000000000dd';

/**
 * A budget item's kind (expense_type, type) and whether it rolls over can't change once it
 * has history: the API refuses the change, 409 BUDGET_ITEM_DEFINITION_LOCKED. The tool says so
 * up front, hands the refusal to the model as it is, once, and passes on what the API says
 * about a starting-balance change it filed in another period.
 */
describe('update_budget_item and an item with history', () => {
  it('says in its description, and on each field, that they are fixed once the item has history', () => {
    const tool = registeredTools(makeFetchStub().fetchImpl).get('update_budget_item')!;
    expect(tool.config.description).toContain('BUDGET_ITEM_DEFINITION_LOCKED');
    expect(tool.config.description).toMatch(/Don’t retry/);
    const fields = tool.config.inputSchema.shape as Record<string, { description?: string }>;
    for (const field of ['expense_type', 'type', 'rollover']) {
      expect(fields[field]?.description, field).toContain('BUDGET_ITEM_DEFINITION_LOCKED');
    }
    expect(fields.rollover_starting_balance?.description).toContain('starting_balance_correction');
  });

  it.each([[{ rollover: true }], [{ expense_type: 'Income' }], [{ type: 'Envelope', rollover: true }]])(
    'answers the refusal of %j with its code, reason and fields, after one request',
    async (change) => {
      const stub = makeFetchStub({
        status: 409,
        body: {
          error: 'Groceries can’t change its kind any more',
          code: 'BUDGET_ITEM_DEFINITION_LOCKED',
          message: 'Groceries has transactions or budget history, so whether it rolls over can’t change: that would change what past months show. Make a new budget item for the new way, and archive this one when it is no longer needed.',
          fields: Object.keys(change),
        },
      });
      const result = await callToolValidated(stub.fetchImpl, 'update_budget_item', { uuid: ITEM, ...change });
      expect(result.isError).toBe(true);
      expect(resultJson(result)).toMatchObject({
        status: 409,
        code: 'BUDGET_ITEM_DEFINITION_LOCKED',
        message: { untrusted: expect.stringContaining('has transactions or budget history') },
        body: { fields: Object.keys(change) },
      });
      expect(stub.calls).toHaveLength(1);
      expect(describeCall(stub.calls[0]!)).toMatchObject({ method: 'PUT', path: `/api/budgets/items/${ITEM}`, body: change });
    },
  );

  it('passes on where a starting-balance change was filed when its month is closed', async () => {
    const correction = {
      amount: '150.00', closed_period_name: 'June 2031', closed_period_uuid: ITEM, filed_in_period_name: 'December 2031', filed_in_period_uuid: ITEM,
    };
    const stub = makeFetchStub({ status: 200, body: { uuid: ITEM, name: 'Gifts', definition_locked: true, starting_balance_correction: correction } });
    const result = await callToolValidated(stub.fetchImpl, 'update_budget_item', { uuid: ITEM, rollover_starting_balance: '250' });
    expect(result.isError).toBeFalsy();
    expect(resultJson(result)).toMatchObject({ definition_locked: true, starting_balance_correction: correction });
    expect(describeCall(stub.calls[0]!)).toMatchObject({ body: { rollover_starting_balance: 250 } });
  });
});
