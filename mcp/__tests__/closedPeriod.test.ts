import { describe, it, expect } from 'vitest';
import { SERVER_INSTRUCTIONS } from '../src/server.js';
import { callTool, callToolValidated, describeCall, makeFetchStub, resultJson } from './harness.js';

const TX = '019a3b2c-1d2e-7f00-8a00-0000000000aa';
const PERIOD = '019a3b2c-1d2e-7f00-8a00-0000000000bb';
const ACCOUNT = '019a3b2c-1d2e-7f00-8a00-0000000000cc';
const PERIOD_ITEM = '019a3b2c-1d2e-7f00-8a00-0000000000dd';

/** The API's answer to a write that touches a closed budget period. */
const CLOSED = {
  status: 409,
  body: {
    error: 'October 2031 is closed',
    code: 'BUDGET_PERIOD_CLOSED',
    message: "October 2031 is closed, so its budget and its transactions can't be changed. An admin can reopen it from Close-out.",
    budget_period_uuid: PERIOD,
    budget_period_name: 'October 2031',
  },
};

/**
 * A closed budget period is read-only, and the API refuses a write that touches one (409
 * BUDGET_PERIOD_CLOSED). The tools hand that refusal to the model as it is, with its code and
 * its reason, once: no tool retries it or picks another period.
 */
describe('A closed budget period', () => {
  it.each([
    ['accept_task', { uuid: TX, budgetItemId: 7, budgetPeriodId: 3 }],
    ['classify_transaction', { uuid: TX, budgetItemId: 7, budgetPeriodId: 3 }],
    ['bulk_classify', { uuids: [TX], budgetPeriodId: 3 }],
    ['update_transaction', { uuid: TX, amount: 12.5 }],
    ['create_transaction', { accountUuid: ACCOUNT, amount: 12.5, transactionDate: '2031-10-05', type: 'expense', budgetPeriodUuid: PERIOD }],
    ['split_transaction', { uuid: TX, splits: [{ amount: -5, budgetPeriodUuid: PERIOD }, { amount: -7.5 }] }],
    ['delete_transaction', { uuid: TX }],
    ['create_transfer', { sourceAccountUuid: ACCOUNT, destinationAccountUuid: TX, amount: 5, transactionDate: '2031-10-05', type: 'transfer', budgetPeriodUuid: PERIOD }],
    ['set_budget_period_item_budget', { periodItemUuid: PERIOD_ITEM, amount: '400.00' }],
  ] as const)('%s answers the refusal with its code and reason, after one request', async (tool, args) => {
    const stub = makeFetchStub(CLOSED);
    const result = await callToolValidated(stub.fetchImpl, tool, args as Record<string, unknown>);
    expect(result.isError).toBe(true);
    expect(resultJson(result)).toMatchObject({
      status: 409,
      code: 'BUDGET_PERIOD_CLOSED',
      message: { untrusted: expect.stringContaining('October 2031 is closed') },
      // A period's name is the household's text: marked, as the message that repeats it.
      body: { budget_period_uuid: PERIOD, budget_period_name: { untrusted: 'October 2031' } },
    });
    // One request: the tool doesn't try again, or try anything else.
    expect(stub.calls).toHaveLength(1);
  });

  it('list_budget_periods asks for only the open periods with openOnly', async () => {
    const stub = makeFetchStub({ status: 200, body: { periods: [], stats: {} } });
    await callTool(stub.fetchImpl, 'list_budget_periods', { openOnly: true });
    expect(describeCall(stub.calls[0]!)).toMatchObject({ method: 'GET', path: '/api/budget-periods/management' });
    expect(stub.calls[0]!.url).toContain('open=true');
  });

  it('is in the server instructions: no retry, leave it for a person', () => {
    expect(SERVER_INSTRUCTIONS).toContain('BUDGET_PERIOD_CLOSED');
    expect(SERVER_INSTRUCTIONS).toMatch(/don’t retry/);
    expect(SERVER_INSTRUCTIONS).toContain('openOnly');
  });
});
