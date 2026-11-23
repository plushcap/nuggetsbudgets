import { describe, it, expect } from 'vitest';
import { bothSidesRefusal, savingsMoveItemKindRefusal } from '../savingsMoves';

/** A refusal as the API helpers reject with it: its code, and the body on `response.data`. */
const refusal = (code: string, body: Record<string, unknown> = {}) =>
  Object.assign(new Error('The other side of this savings move is already filed under a budget item…'), {
    status: 409,
    code,
    response: { data: { code, ...body } },
  });

describe('bothSidesRefusal', () => {
  it('words a refusal of both sides of one savings move, both in the request', () => {
    expect(bothSidesRefusal(refusal('SAVINGS_MOVE_ONE_SIDE', { transaction_uuid: 'a', other_transaction_uuid: 'b' }), ['a', 'b', 'c'])).toMatch(
      /^Both sides of a savings move are among these transactions/,
    );
  });

  it('leaves the server’s words for a side whose other side was filed before', () => {
    expect(bothSidesRefusal(refusal('SAVINGS_MOVE_ONE_SIDE', { transaction_uuid: 'a', other_transaction_uuid: 'z' }), ['a', 'b'])).toBeNull();
  });

  it('leaves any other error alone', () => {
    expect(bothSidesRefusal(refusal('BUDGET_PERIOD_CLOSED', { transaction_uuid: 'a', other_transaction_uuid: 'b' }), ['a', 'b'])).toBeNull();
    expect(bothSidesRefusal(new Error('network'), ['a'])).toBeNull();
  });
});

describe('savingsMoveItemKindRefusal', () => {
  it('words a transfer line refused on the page’s own side', () => {
    expect(savingsMoveItemKindRefusal(refusal('SAVINGS_MOVE_ITEM_KIND', { field: 'budget_item_id', transaction_uuid: 'a' }), 'a')).toBe(
      'A savings move counts in the budget under an income or an expense line. A transfer line counts in none of its totals: choose another budget item, or none.',
    );
  });

  it('words a pair not made a savings move while its other side is under a transfer line', () => {
    expect(savingsMoveItemKindRefusal(refusal('SAVINGS_MOVE_ITEM_KIND', { field: 'budget_item_id', transaction_uuid: 'b' }), 'a')).toMatch(
      /^The other side of this pair is filed under a transfer line/,
    );
  });

  it('leaves any other error alone', () => {
    expect(savingsMoveItemKindRefusal(refusal('SAVINGS_MOVE_ONE_SIDE', { transaction_uuid: 'a' }), 'a')).toBeNull();
    expect(savingsMoveItemKindRefusal(new Error('network'), 'a')).toBeNull();
  });
});
