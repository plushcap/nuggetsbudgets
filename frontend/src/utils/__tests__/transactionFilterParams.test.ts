import { describe, it, expect } from 'vitest';
import {
  assigneeFilterParams,
  buildAccountTransactionFilterParams,
  buildTransactionFilterParams,
  parseAssigneeFilter,
  parseUrlFilters,
} from '../transactionFilterParams';
import {
  oneOf,
  pairWord,
  PAIR_TRANSACTION_TYPE_OPTIONS,
  SINGLE_TRANSACTION_TYPE_OPTIONS,
  TRANSACTION_TYPE_OPTIONS,
  transactionTypeSentence,
} from '../vocabularyOptions';
import { TRANSACTION_TYPES, singleTransactionType, transferCreateSchema } from '@nuggets/shared';

// The API compares review_status and type exactly, so a filter sends the list's value.
describe('transaction filters as query parameters', () => {
  it("reads a page URL's review status and type when they are the lists' values", () => {
    const filters = parseUrlFilters(new URLSearchParams('reviewStatus=needs%20review&transactionType=starting%20balance'));
    expect(filters).toEqual({ reviewStatus: 'needs review', transactionType: 'starting balance' });
    expect(parseUrlFilters(new URLSearchParams('reviewStatus=all&transactionType=all'))).toEqual({
      reviewStatus: 'all',
      transactionType: 'all',
    });
  });

  it('drops a review status or type in another spelling, which would match nothing', () => {
    for (const query of [
      'reviewStatus=needs_review',
      'reviewStatus=Needs%20Review',
      'reviewStatus=Reviewed',
      'transactionType=Expense',
      'transactionType=starting_balance',
    ]) {
      expect(parseUrlFilters(new URLSearchParams(query))).toEqual({});
    }
  });

  it("reads an amount bound to the cent its box shows, so the box doesn't put it back", () => {
    expect(parseUrlFilters(new URLSearchParams('amountMin=10.005&amountMax=20.005'))).toMatchObject({ amountMin: 10.01, amountMax: 20.01 });
    expect(parseUrlFilters(new URLSearchParams('amountMin=12.5&amountMax=abc'))).toEqual({ amountMin: 12.5 });
  });

  it('sends the values as they are, and no filter for all', () => {
    expect(buildTransactionFilterParams({ reviewStatus: 'needs review', transactionType: 'balance adjustment' })).toEqual({
      review_status: 'needs review',
      type: 'balance adjustment',
    });
    expect(buildAccountTransactionFilterParams({ reviewStatus: 'flagged', transactionType: 'transfer' })).toEqual({
      review_status: 'flagged',
      type: 'transfer',
    });
    expect(buildTransactionFilterParams({ reviewStatus: 'all', transactionType: 'all' })).toEqual({});
  });
});

// The ledger's list and Tasks filter by account and by whose the transactions are.
describe('the account and assignee filters', () => {
  it("reads an account id and an assignee from a page URL, and drops what isn't one", () => {
    expect(parseUrlFilters(new URLSearchParams('accountId=12&assignee=mine-or-unassigned'))).toEqual({ accountId: 12, assignee: 'mine-or-unassigned' });
    expect(parseUrlFilters(new URLSearchParams('assignee=user:7'))).toEqual({ assignee: 'user:7' });
    expect(parseUrlFilters(new URLSearchParams('accountId=abc&assignee=somebody'))).toEqual({});
    expect(parseAssigneeFilter('user:x')).toBeUndefined();
    expect(parseAssigneeFilter(null)).toBeUndefined();
    expect(parseAssigneeFilter('assigned')).toBe('assigned');
  });

  it("sends each assignee filter under the API's names, for the person signed in", () => {
    expect(assigneeFilterParams('all', 7)).toEqual({});
    expect(assigneeFilterParams(undefined, 7)).toEqual({});
    expect(assigneeFilterParams('mine', 7)).toEqual({ assigned_to: '7' });
    expect(assigneeFilterParams('mine-or-unassigned', 7)).toEqual({ assigned_to_or_unassigned: '7' });
    expect(assigneeFilterParams('assigned', 7)).toEqual({ exclude_unassigned: 'true' });
    expect(assigneeFilterParams('user:9', 7)).toEqual({ assigned_to: '9' });
    // Nobody's: "member 0's or nobody's", and no member is 0.
    expect(assigneeFilterParams('unassigned', 7)).toEqual({ assigned_to_or_unassigned: '0' });
    // Without a person signed in, "mine" filters nothing rather than guess.
    expect(assigneeFilterParams('mine', null)).toEqual({});
  });

  it('adds them to the list request beside the other filters', () => {
    expect(buildTransactionFilterParams({ accountId: 12, assignee: 'mine', search: 'rent' }, 7)).toEqual({
      account_id: '12',
      assigned_to: '7',
      search: 'rent',
    });
    expect(buildTransactionFilterParams({ accountId: null, assignee: 'all' }, 7)).toEqual({});
  });
});

describe('vocabularyOptions', () => {
  it('offers every transaction type once, expense first', () => {
    expect(TRANSACTION_TYPE_OPTIONS[0]).toBe('expense');
    expect([...TRANSACTION_TYPE_OPTIONS].sort()).toEqual([...TRANSACTION_TYPES].sort());
  });

  // A savings move is only ever made as a pair: a transaction on its own is never offered one.
  it('offers a transaction on its own every type but a savings move, in the same order', () => {
    expect(SINGLE_TRANSACTION_TYPE_OPTIONS).toEqual(TRANSACTION_TYPE_OPTIONS.filter((type) => type !== 'savings move'));
    expect([...SINGLE_TRANSACTION_TYPE_OPTIONS].sort()).toEqual([...singleTransactionType.options].sort());
  });

  it('offers a pair the types POST /transfer takes, the plain transfer first', () => {
    expect(PAIR_TRANSACTION_TYPE_OPTIONS).toEqual(['transfer', 'payment', 'savings move']);
    expect([...PAIR_TRANSACTION_TYPE_OPTIONS].sort()).toEqual([...transferCreateSchema.shape.type.options].sort());
  });

  it('says a type in sentence case, and a pair by its kind', () => {
    expect(transactionTypeSentence('savings move')).toBe('Savings move');
    expect(transactionTypeSentence('balance adjustment')).toBe('Balance adjustment');
    expect(['payment', 'savings move', 'transfer', 'expense', null].map(pairWord)).toEqual(['payment', 'savings move', 'transfer', 'transfer', 'transfer']);
  });

  it('oneOf takes only a value of the list', () => {
    expect(oneOf(['a b', 'c'], 'a b')).toBe('a b');
    expect(oneOf(['a b', 'c'], 'a_b')).toBeUndefined();
    expect(oneOf(['a b', 'c'], null)).toBeUndefined();
    expect(oneOf(['a b', 'c'], undefined)).toBeUndefined();
  });
});

describe('the closed-month filter', () => {
  it('asks the API for the transactions of a closed month only when it is set', () => {
    expect(buildTransactionFilterParams({ closedPeriod: true })).toEqual({ closed_period: 'true' });
    expect(buildTransactionFilterParams({ closedPeriod: false })).toEqual({});
    expect(buildTransactionFilterParams({})).toEqual({});
  });

  it("reads it from the address only as 'true'", () => {
    expect(parseUrlFilters(new URLSearchParams('closedPeriod=true'))).toEqual({ closedPeriod: true });
    expect(parseUrlFilters(new URLSearchParams('closedPeriod=1'))).toEqual({});
    expect(parseUrlFilters(new URLSearchParams(''))).toEqual({});
  });
});

describe("a close-out's transactions to review", () => {
  const uuid = '019a3b2c-1d2e-7f00-8a00-000000000001';

  it("asks for the tasks a period's close counts, and reads the period from the address only as a uuid", () => {
    expect(buildTransactionFilterParams({ tasks: true, closeOutPeriod: uuid })).toEqual({ tasks: 'true', close_out_period: uuid });
    expect(buildTransactionFilterParams({ tasks: false })).toEqual({});
    expect(parseUrlFilters(new URLSearchParams(`closeOutPeriod=${uuid}`))).toEqual({ closeOutPeriod: uuid });
    expect(parseUrlFilters(new URLSearchParams('closeOutPeriod=2031-10'))).toEqual({});
  });

  it('never reads the tasks filter from the address: it is the Tasks page itself', () => {
    expect(parseUrlFilters(new URLSearchParams('tasks=true'))).toEqual({});
  });
});

describe('the tax type filter', () => {
  it('sends a type, or what is asked about, and reads only those from the address', () => {
    expect(buildTransactionFilterParams({ taxType: 'dividend' })).toEqual({ tax_type: 'dividend' });
    expect(buildTransactionFilterParams({ taxType: 'all' })).toEqual({});
    expect(parseUrlFilters(new URLSearchParams('taxType=unsure'))).toEqual({ taxType: 'unsure' });
    expect(parseUrlFilters(new URLSearchParams('taxType=wages'))).toEqual({});
  });

  it('asks for an activity type, built in or the ledger’s own, and for what needs a look', () => {
    const own = '0190a000-0096-7000-8000-000000000001';
    expect(buildTransactionFilterParams({ activity: 'contribution' })).toEqual({ activity: 'contribution' });
    expect(buildTransactionFilterParams({ activity: 'all' })).toEqual({});
    for (const activity of ['none', 'sign', 'plan_fee', own]) expect(parseUrlFilters(new URLSearchParams({ activity }))).toEqual({ activity });
    expect(parseUrlFilters(new URLSearchParams('activity=salary'))).toEqual({});
  });
});

describe('the uncategorized filter', () => {
  it('asks the API for what has no budget item only when it is set, and never with a budget item', () => {
    expect(buildTransactionFilterParams({ uncategorized: true })).toEqual({ uncategorized: 'true' });
    expect(buildTransactionFilterParams({ uncategorized: false })).toEqual({});
    expect(buildTransactionFilterParams({})).toEqual({});
    // Nothing has a budget item and none: the item is asked for.
    expect(buildTransactionFilterParams({ uncategorized: true, budgetItemId: 5 })).toEqual({ budget_item_id: '5' });
  });

  it("reads it from the address only as 'true', and not beside a budget item", () => {
    expect(parseUrlFilters(new URLSearchParams('uncategorized=true'))).toEqual({ uncategorized: true });
    expect(parseUrlFilters(new URLSearchParams('uncategorized=1'))).toEqual({});
    expect(parseUrlFilters(new URLSearchParams('uncategorized='))).toEqual({});
    expect(parseUrlFilters(new URLSearchParams('uncategorized=true&budgetItemId=5'))).toEqual({ budgetItemId: 5 });
  });
});
