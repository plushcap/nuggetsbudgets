import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  callTool,
  callToolValidated,
  describeCall,
  inputSchemaOf,
  makeFetchStub,
  registeredTools,
  type CapturedCall,
  type RegisteredTool,
  type StubResponse,
} from './harness.js';
import { ALL_TOOLS as DEFINED_TOOLS } from '../src/tools/index.js';
import { AGENT_RUN, CHAT_CONVERSATION, CHAT_INBOX } from './chatFixture.js';

/**
 * Every registered MCP tool, table-driven: the request(s) each one sends (verb,
 * path, query and body), and how its input schema treats the ids and amounts it takes.
 *
 * A tool with no entry in CASES fails "covers every registered tool", so a new tool ships
 * with its test. For each case the tests check that:
 *  - the handler sends exactly the listed requests, in order;
 *  - the same arguments pass the tool's input schema (the SDK's parse) unchanged;
 *  - every number the schema takes still works sent as a string, as models often send one;
 *  - every decimal it takes as a number or text (an amount, a price, a share count) arrives
 *    at the backend as the text sent, unchanged, so the backend reads it exactly;
 *  - every uuid the schema takes refuses a path in its place (`../admin/...`);
 *  - an id that ends up in a URL goes there as one encoded segment, even past the schema;
 *  - every request is to one of the routes the tool lists (its `routes`, which decide what a
 *    token reaches and at what level), and every route it lists is one some case sends.
 */

const U = (n: number) => `019a3b2c-1d2e-7f00-8a00-${n.toString(16).padStart(12, '0')}`;
const ACCOUNT = U(1);
const ACCOUNT2 = U(2);
const SECURITY = U(3);
const SECURITY2 = U(4);
const LOT = U(5);
const TXN = U(6);
const MERCHANT = U(7);
const MERCHANT2 = U(8);
const RULE = U(9);
const ITEM = U(10);
const ITEM2 = U(21);
const PERIOD = U(11);
const TAG = U(12);
const TAG2 = U(13);
const GOAL = U(14);
const LOAN = U(71);
const DUE_DATE = U(72);
const THREAD = U(15);
const CATEGORY = U(16);
const PARENT_CATEGORY = U(22);
const PERSON = U(17);
const PLAN = U(18);
const SCENARIO = U(19);
const FLOW = U(20);
const DATE = '2026-07-01';
const PAYCHECK = U(23);
const EMPLOYER = U(24);
const PAYCHECK_CATEGORY = U(25);
const TXN2 = U(26);
const PAYCHECK_GROUP = U(27);
const PAYCHECK_CATEGORY2 = U(28);
const PAYCHECK_CATEGORY3 = U(29);
const PAYCHECK_CATEGORY4 = U(30);
const PERIOD_ITEM = U(31);
const TAG_RULE = U(32);
const TAG_RULE2 = U(33);
const EXPENSE_CATEGORY = U(34);
const PAYCHECK_RULE = U(35);
const W2 = U(36);
const GRANT = U(37);
const VEST = U(38);
const STORE = U(80);
const ORDER = U(81);
const CHARGE = U(82);
const ORDER_ITEM = U(83);
const FILING = U(901);
const ACTIVITY_TYPE = U(902);
const TAX_PAYMENT = U(902);
const TAX_FORM = U(903);
const DOCUMENT = U(40);
const DOCUMENT2 = U(41);
const FOLDER = U(42);

/** A tag rule's conditions with a leaf of each kind a transactions rule takes, two groups deep. */
const TRANSACTION_CONDITIONS = {
  field: 'group',
  match: 'all',
  conditions: [
    { field: 'merchant', uuids: [MERCHANT, MERCHANT2] },
    { field: 'account', not: true, uuids: [ACCOUNT] },
    { field: 'amount', direction: 'spending', min: 10, max: 250 },
    {
      field: 'group',
      match: 'any',
      conditions: [
        { field: 'description', method: 'contains', text: 'EXAMPLE COFFEE' },
        { field: 'description', method: 'regex', text: '^SQ \\*BEAN', not: true },
      ],
    },
  ],
};
/** A budget_items rule's conditions, nested as deep as a rule may be (three groups, the top one counted). */
const BUDGET_ITEM_CONDITIONS = {
  field: 'group',
  match: 'any',
  conditions: [
    { field: 'category', uuids: [CATEGORY, PARENT_CATEGORY], subcategories: false },
    {
      field: 'group',
      not: true,
      conditions: [
        { field: 'budget_item', uuids: [ITEM] },
        { field: 'group', match: 'any', conditions: [{ field: 'budget_item', uuids: [ITEM2] }] },
      ],
    },
  ],
};
/** Conditions with one leaf, for the cases the tool refuses before reading them. */
const ONE_LEAF_CONDITIONS = { field: 'group', conditions: [{ field: 'merchant', uuids: [MERCHANT] }] };
/** Conditions the tools' schema refuses before any request. */
const BAD_CONDITIONS: Record<string, unknown>[] = [
  // A group four deep.
  { conditions: { field: 'group', conditions: [{ field: 'group', conditions: [{ field: 'group', conditions: [{ field: 'group', conditions: [{ field: 'merchant', uuids: [MERCHANT] }] }] }] }] } },
  // The top is a group, and isn't negated (the API would store it un-negated).
  { conditions: { field: 'merchant', uuids: [MERCHANT] } },
  { conditions: { field: 'group', not: true, conditions: [{ field: 'merchant', uuids: [MERCHANT] }] } },
  // A group with nothing in it, a leaf naming nothing, a field there isn't.
  { conditions: { field: 'group', conditions: [] } },
  { conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [] }] } },
  { conditions: { field: 'group', conditions: [{ field: 'payee', uuids: [MERCHANT] }] } },
  // A path for a uuid, a signed bound, a method there isn't, no text.
  { conditions: { field: 'group', conditions: [{ field: 'account', uuids: ['../admin/users'] }] } },
  { conditions: { field: 'group', conditions: [{ field: 'amount', direction: 'spending', min: -5 }] } },
  { conditions: { field: 'group', conditions: [{ field: 'amount', max: 'ten' }] } },
  // A bound the API refuses: signed, three decimals, eleven digits.
  { conditions: { field: 'group', conditions: [{ field: 'amount', min: '-5' }] } },
  { conditions: { field: 'group', conditions: [{ field: 'amount', max: '1.234' }] } },
  { conditions: { field: 'group', conditions: [{ field: 'amount', max: 10.555 }] } },
  { conditions: { field: 'group', conditions: [{ field: 'amount', max: '12345678901' }] } },
  { conditions: { field: 'group', conditions: [{ field: 'description', method: 'like', text: 'X' }] } },
  { conditions: { field: 'group', conditions: [{ field: 'description', method: 'exact', text: '  ' }] } },
  { conditions: { field: 'group', match: 'some', conditions: [{ field: 'merchant', uuids: [MERCHANT] }] } },
];

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
interface Expected {
  method: Method;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}
interface ToolCase {
  /** What the case shows, when a tool has several. */
  label?: string;
  args: Record<string, unknown>;
  /** The requests the tool sends, in order. */
  calls: Expected[];
  /** What the stubbed API answers each call (default `{ ok: true }`). */
  responses?: StubResponse[];
  /** The tool refuses these arguments itself: its result is an error matching this. */
  error?: RegExp;
  /** Changes to `args` the input schema must refuse, before any request. */
  rejects?: Record<string, unknown>[];
}

const get = (path: string, query?: Record<string, string>): Expected => ({ method: 'GET', path, ...(query ? { query } : {}) });
const send = (method: Method, path: string, body?: unknown): Expected => ({ method, path, ...(body !== undefined ? { body } : {}) });

const CASES: Record<string, ToolCase[]> = {
  // ------------------------------------------------------------------- tasks
  list_tasks: [
    {
      label: 'assigned to someone, or unassigned',
      args: { assignedTo: 3, includeUnassigned: true, page: 2, limit: 10 },
      calls: [get('/api/transactions/paginated', { tasks: 'true', page: '2', limit: '10', assigned_to_or_unassigned: '3' })],
      rejects: [{ page: 0 }, { limit: 201 }, { assignedTo: 1.5 }, { assignedTo: 0 }, { assignedTo: -3 }],
    },
    {
      label: 'assigned to someone',
      args: { assignedTo: 3 },
      calls: [get('/api/transactions/paginated', { tasks: 'true', page: '1', limit: '25', assigned_to: '3' })],
    },
  ],
  accept_task: [
    {
      args: { uuid: TXN, budgetItemId: 7, budgetPeriodId: 3, merchantId: 4, notes: 'n' },
      calls: [send('PUT', `/api/transactions/${TXN}`, { budget_item_id: 7, review_status: 'reviewed', budget_period_id: 3, merchant_id: 4, notes: 'n' })],
      rejects: [{ budgetItemId: undefined }, { budgetItemId: 'seven' }],
    },
  ],

  // ------------------------------------------------------------ transactions
  list_transactions: [
    {
      args: {
        search: 'coffee', dateFrom: '2026-01-01', dateTo: '2026-01-31', accountUuid: ACCOUNT, merchantUuid: MERCHANT,
        merchantId: 5, budgetItemUuid: ITEM, budgetItemId: 8, budgetPeriodId: 9, reviewStatus: 'reviewed',
        type: 'expense', assignedTo: 2, page: 3, limit: 50,
      },
      calls: [get('/api/transactions/paginated', {
        search: 'coffee', date_from: '2026-01-01', date_to: '2026-01-31', account_uuid: ACCOUNT, merchant_uuid: MERCHANT,
        merchant_id: '5', budget_item_uuid: ITEM, budget_item_id: '8', budget_period_id: '9', review_status: 'reviewed',
        type: 'expense', assigned_to: '2', page: '3', limit: '50',
      })],
      // A date is a calendar day: the backend answers a timestamp, or another format, 400.
      // An id is a positive whole number.
      rejects: [
        { dateFrom: '2026-01-01T00:00:00Z' }, { dateTo: '2026-01-31T23:59:59.999Z' }, { dateFrom: '01/31/2026' }, { dateTo: '2026-1-31' },
        { merchantId: 0 }, { budgetItemId: -1 }, { budgetPeriodId: 0 }, { assignedTo: -2 }, { merchantId: 1.5 },
      ],
    },
    {
      label: 'what may be dividends',
      args: { taxType: 'unsure' },
      calls: [get('/api/transactions/paginated', { tax_type: 'unsure', page: '1', limit: '25' })],
      rejects: [{ taxType: 'wages' }],
    },
    {
      label: 'an activity type',
      args: { activity: 'fee' },
      calls: [get('/api/transactions/paginated', { activity: 'fee', page: '1', limit: '25' })],
    },
    {
      label: 'the savings moves',
      args: { type: 'savings move' },
      calls: [get('/api/transactions/paginated', { type: 'savings move', page: '1', limit: '25' })],
    },
  ],
  get_transaction: [{ args: { uuid: TXN }, calls: [get(`/api/transactions/${TXN}`)] }],
  set_transaction_category: [
    {
      label: 'a person’s category',
      args: { uuid: TXN, categoryUuid: CATEGORY },
      calls: [send('PUT', `/api/transactions/${TXN}/category`, { category_uuid: CATEGORY })],
      // null is how the rules get it back: it is never left out.
      rejects: [{ categoryUuid: undefined }, { uuid: undefined }, { categoryUuid: 'groceries' }],
    },
    {
      label: 'back to the rules and the budget item',
      args: { uuid: TXN, categoryUuid: null },
      calls: [send('PUT', `/api/transactions/${TXN}/category`, { category_uuid: null })],
    },
  ],
  classify_transaction: [
    {
      args: { uuid: TXN, budgetItemId: 8, budgetPeriodId: 9, merchantId: 5, tagUuids: [TAG] },
      calls: [
        send('PUT', `/api/transactions/${TXN}`, { budget_item_id: 8, budget_period_id: 9, merchant_id: 5 }),
        send('POST', `/api/transactions/${TXN}/tags/${TAG}`),
        get(`/api/transactions/${TXN}`),
      ],
    },
  ],
  update_transaction: [
    {
      args: {
        uuid: TXN, description: 'd', amount: -12.5, transactionDate: '2026-02-01', notes: 'n', assignedTo: 2,
        externalTransactionId: 'ext-1', externalLink: 'https://example.com/order/1',
      },
      calls: [send('PUT', `/api/transactions/${TXN}`, {
        description: 'd', amount: -12.5, transaction_date: '2026-02-01', notes: 'n', assigned_to: 2,
        external_transaction_id: 'ext-1', external_link: 'https://example.com/order/1',
      })],
      rejects: [{ amount: 'twelve' }, { externalLink: 'not a url' }],
    },
  ],
  create_transaction: [
    {
      args: {
        accountUuid: ACCOUNT, amount: 42.5, transactionDate: DATE, type: 'expense', description: 'd', merchantUuid: MERCHANT,
        budgetItemUuid: ITEM, budgetPeriodUuid: PERIOD, tagUuids: [TAG], reviewStatus: 'reviewed', status: 'pending',
        externalTransactionId: 'stmt:1',
      },
      calls: [send('POST', '/api/transactions', {
        account_uuid: ACCOUNT, amount: 42.5, transaction_date: DATE, type: 'expense', description: 'd', merchant_uuid: MERCHANT,
        budget_item_uuid: ITEM, budget_period_uuid: PERIOD, review_status: 'reviewed', status: 'pending',
        external_transaction_id: 'stmt:1', tag_uuids: [TAG],
      })],
      // A savings move is a pair: create_transfer makes it.
      rejects: [{ amount: undefined }, { type: 'withdrawal' }, { type: 'savings move' }],
    },
  ],
  create_transactions: [
    {
      args: {
        transactions: [{
          accountUuid: ACCOUNT, amount: 12.34, transactionDate: DATE, type: 'expense', description: 'Coffee', merchantUuid: MERCHANT,
          budgetItemUuid: ITEM, budgetPeriodUuid: PERIOD, externalTransactionId: 'l1', reviewStatus: 'reviewed', status: 'cleared',
        }],
        dryRun: true,
      },
      calls: [send('POST', '/api/transactions/bulk', {
        transactions: [{
          account_uuid: ACCOUNT, amount: 12.34, transaction_date: DATE, type: 'expense', description: 'Coffee', merchant_uuid: MERCHANT,
          budget_item_uuid: ITEM, budget_period_uuid: PERIOD, external_transaction_id: 'l1', review_status: 'reviewed', status: 'cleared',
        }],
        dry_run: true,
      })],
      rejects: [
        { transactions: [] },
        { transactions: [{ accountUuid: ACCOUNT, amount: 12.34, transactionDate: DATE, type: 'savings move' }] },
      ],
    },
  ],
  split_transaction: [
    {
      args: {
        uuid: TXN,
        splits: [
          { amount: -30, description: 'Groceries', budgetItemUuid: ITEM, budgetPeriodUuid: PERIOD, tagUuids: [TAG] },
          { uuid: TXN2, amount: -20.5, categoryUuid: CATEGORY },
          { uuid: U(37), amount: -4, budgetItemUuid: null, tagUuids: [], categoryUuid: null },
        ],
      },
      calls: [send('POST', `/api/transactions/${TXN}/split`, {
        splits: [
          { amount: -30, description: 'Groceries', budget_item_uuid: ITEM, budget_period_uuid: PERIOD, tag_uuids: [TAG] },
          { uuid: TXN2, amount: -20.5, category_uuid: CATEGORY },
          { uuid: U(37), amount: -4, budget_item_uuid: null, tag_uuids: [], category_uuid: null },
        ],
      })],
      rejects: [{ splits: [{ amount: -50 }] }, { splits: [{ amount: 'lots' }, { amount: -1 }] }],
    },
    {
      args: { uuid: TXN, splits: [{ amount: -30 }, { amount: -20 }], unlinkBills: true },
      calls: [send('POST', `/api/transactions/${TXN}/split`, { splits: [{ amount: -30 }, { amount: -20 }], unlink_bills: true })],
    },
  ],
  delete_transaction: [{ args: { uuid: TXN }, calls: [send('DELETE', `/api/transactions/${TXN}`)] }],
  bulk_classify: [
    {
      args: { uuids: [TXN], budgetItemId: 8, budgetPeriodId: 9, merchantId: 5, reviewStatus: 'reviewed' },
      calls: [send('PUT', '/api/transactions/bulk', {
        transactionUuids: [TXN],
        updates: { budget_item_id: 8, budget_period_id: 9, merchant_id: 5, review_status: 'reviewed' },
      })],
      rejects: [{ uuids: [] }],
    },
  ],

  // --------------------------------------------------------------- merchants
  list_merchants: [
    {
      args: { page: 2, limit: 30, search: 'kro', lite: true },
      calls: [get('/api/merchants/paginated', { page: '2', limit: '30', search: 'kro', fields: 'lite' })],
      rejects: [{ limit: 101 }],
    },
  ],
  search_merchants: [{ args: { q: 'kro' }, calls: [get('/api/merchants/search', { q: 'kro' })] }],
  get_merchant: [{ args: { uuid: MERCHANT }, calls: [get(`/api/merchants/${MERCHANT}`)] }],
  create_merchant: [
    {
      args: { name: 'Local Coffee', website: 'https://example.com', accountId: 'acct-1', notes: 'n', instructions: 'i' },
      calls: [send('POST', '/api/merchants', {
        name: 'Local Coffee', merchant_website: 'https://example.com', merchant_accountid: 'acct-1', notes: 'n', instructions: 'i',
      })],
    },
  ],
  update_merchant: [
    {
      label: 'merges the change into the merchant as it is',
      args: { uuid: MERCHANT, name: 'New', notes: 'n2' },
      responses: [
        { name: 'Old', merchant_website: 'https://w', merchant_accountid: null, merchant_image: '/img.png', notes: 'old', instructions: 'keep' },
        { ok: true },
      ],
      calls: [
        get(`/api/merchants/${MERCHANT}`),
        send('PUT', `/api/merchants/${MERCHANT}`, {
          name: 'New', merchant_website: 'https://w', merchant_accountid: null, merchant_image: '/img.png', notes: 'n2',
          instructions: 'keep',
        }),
      ],
    },
  ],
  list_merchant_rules: [{ args: { uuid: MERCHANT }, calls: [get(`/api/merchants/${MERCHANT}/rules`)] }],
  create_merchant_rule: [
    {
      args: { uuid: MERCHANT, method: 'contains', matchingText: 'EXAMPLE GROCER' },
      calls: [send('POST', `/api/merchants/${MERCHANT}/rules`, { method: 'contains', matching_text: 'EXAMPLE GROCER' })],
      rejects: [{ method: 'merchant_exact' }, { matchingText: '' }],
    },
  ],
  update_merchant_rule: [
    {
      args: { ruleUuid: RULE, method: 'exact', matchingText: 'EXAMPLE GROCER ' + '#' + '123' },
      calls: [send('PUT', `/api/merchants/rules/${RULE}`, { method: 'exact', matching_text: 'EXAMPLE GROCER ' + '#' + '123' })],
    },
  ],
  delete_merchant_rule: [{ args: { ruleUuid: RULE }, calls: [send('DELETE', `/api/merchants/rules/${RULE}`)] }],
  test_merchant_rules: [{ args: { uuid: MERCHANT }, calls: [send('POST', `/api/merchants/${MERCHANT}/test-rules`)] }],
  apply_merchant_rules: [
    {
      args: { uuid: MERCHANT, transactionIds: [101, 102] },
      calls: [send('POST', `/api/merchants/${MERCHANT}/apply-rules`, { transactionIds: [101, 102] })],
    },
  ],
  merge_merchants: [
    {
      args: { sourceUuid: MERCHANT, targetUuid: MERCHANT2 },
      calls: [send('POST', `/api/merchants/${MERCHANT}/merge`, { targetMerchantUuid: MERCHANT2 })],
    },
    { label: 'refuses to merge a merchant into itself', args: { sourceUuid: MERCHANT, targetUuid: MERCHANT }, calls: [], error: /must differ/ },
  ],

  // ------------------------------------------------- budget items, categories
  list_budget_items: [{ args: { includeArchived: true }, responses: [[]], calls: [get('/api/budgets/items')] }],
  create_budget_item: [
    {
      args: {
        name: 'Groceries', expense_type: 'Expense', type: 'Monthly', subtype: 'Flexible', priority: 'Optional',
        default_budget_amount: 400, rollover: true, category_id: 3, merchant_id: 5, recurring_payment_frequency: 6,
        recurring_payment_amount: 600, rollover_target_amount: 1000, rollover_starting_balance: 50,
      },
      calls: [send('POST', '/api/budgets/items', {
        name: 'Groceries', expense_type: 'Expense', type: 'Monthly', subtype: 'Flexible', priority: 'Optional',
        default_budget_amount: 400, rollover: true, category_id: 3, merchant_id: 5, recurring_payment_frequency: 6,
        recurring_payment_amount: 600, rollover_target_amount: 1000, rollover_starting_balance: 50,
      })],
      rejects: [{ name: '' }, { expense_type: 'Transfer' }, { recurring_payment_frequency: 1.5 }],
    },
  ],
  update_budget_item: [
    {
      args: {
        uuid: ITEM, name: 'Food', default_budget_amount: 450, category_id: 3, merchant_id: 5, recurring_payment_frequency: 12,
        recurring_payment_amount: 100, rollover_target_amount: 900, rollover_starting_balance: 25, rollover_target_date: null,
        instructions: null,
      },
      calls: [send('PUT', `/api/budgets/items/${ITEM}`, {
        name: 'Food', default_budget_amount: 450, category_id: 3, merchant_id: 5, recurring_payment_frequency: 12,
        recurring_payment_amount: 100, rollover_target_amount: 900, rollover_starting_balance: 25, rollover_target_date: null,
        instructions: null,
      })],
    },
    // A calendarDay alone refused null, so the tool could no longer clear the date.
    {
      args: { uuid: ITEM, recurring_next_payment_date: null },
      calls: [send('PUT', `/api/budgets/items/${ITEM}`, { recurring_next_payment_date: null })],
    },
    {
      args: { uuid: ITEM, recurring_next_payment_date: '2026-12-01' },
      calls: [send('PUT', `/api/budgets/items/${ITEM}`, { recurring_next_payment_date: '2026-12-01' })],
      rejects: [{ recurring_next_payment_date: '2026-02-30' }],
    },
  ],
  list_categories: [{ args: {}, calls: [get('/api/categories')] }],
  create_category: [
    {
      args: { name: 'Food', icon: 'Utensils', description: 'd', notes: 'n' },
      calls: [send('POST', '/api/categories', { name: 'Food', icon: 'Utensils', description: 'd', notes: 'n' })],
      rejects: [{ icon: undefined }],
    },
    {
      args: { name: 'Groceries', icon: 'Utensils', parentUuid: CATEGORY },
      calls: [send('POST', '/api/categories', { name: 'Groceries', icon: 'Utensils', parent_uuid: CATEGORY })],
      rejects: [{ parentUuid: 'not-a-uuid' }],
    },
    {
      label: 'a top-level income category whose money goes to an expense one',
      args: { name: 'Interest', icon: 'Percent', designation: 'income', goesToUuid: EXPENSE_CATEGORY },
      calls: [send('POST', '/api/categories', { name: 'Interest', icon: 'Percent', designation: 'income', goes_to_uuid: EXPENSE_CATEGORY })],
      rejects: [{ designation: 'Income' }, { designation: 'savings' }, { goesToUuid: 'savings' }],
    },
    {
      label: 'left out of the money flow, going nowhere',
      args: { name: 'Transfers', icon: 'Shuffle', designation: 'other', goesToUuid: null },
      calls: [send('POST', '/api/categories', { name: 'Transfers', icon: 'Shuffle', designation: 'other', goes_to_uuid: null })],
    },
  ],
  update_category: [
    {
      args: { uuid: CATEGORY, name: 'Food', icon: 'Utensils', notes: 'n' },
      calls: [send('PUT', `/api/categories/${CATEGORY}`, { name: 'Food', icon: 'Utensils', notes: 'n' })],
    },
    {
      args: { uuid: CATEGORY, name: 'Groceries', icon: 'Utensils', parentUuid: PARENT_CATEGORY },
      calls: [send('PUT', `/api/categories/${CATEGORY}`, { name: 'Groceries', icon: 'Utensils', parent_uuid: PARENT_CATEGORY })],
    },
    {
      args: { uuid: CATEGORY, name: 'Groceries', icon: 'Utensils', parentUuid: null },
      calls: [send('PUT', `/api/categories/${CATEGORY}`, { name: 'Groceries', icon: 'Utensils', parent_uuid: null })],
    },
    {
      label: 'to the top level, on the income side, its money going to an expense category',
      args: { uuid: CATEGORY, name: 'Interest', icon: 'Percent', parentUuid: null, designation: 'income', goesToUuid: EXPENSE_CATEGORY },
      calls: [send('PUT', `/api/categories/${CATEGORY}`, {
        name: 'Interest', icon: 'Percent', parent_uuid: null, designation: 'income', goes_to_uuid: EXPENSE_CATEGORY,
      })],
      rejects: [{ designation: 'savings' }, { goesToUuid: 'none' }],
    },
    {
      label: 'its "goes to" cleared',
      args: { uuid: CATEGORY, name: 'Interest', icon: 'Percent', goesToUuid: null },
      calls: [send('PUT', `/api/categories/${CATEGORY}`, { name: 'Interest', icon: 'Percent', goes_to_uuid: null })],
    },
  ],

  // ----------------------------------------------------------- budget periods
  list_budget_periods: [
    { args: {}, calls: [get('/api/budget-periods/management')] },
    { args: { openOnly: true }, calls: [get('/api/budget-periods/management', { open: 'true' })] },
    { args: { openOnly: false }, calls: [get('/api/budget-periods/management')] },
  ],
  get_budget_period_summary: [{ args: { uuid: PERIOD }, calls: [get(`/api/budgets/periods/${PERIOD}/summary`)] }],
  list_budget_period_items: [{ args: { uuid: PERIOD }, calls: [get(`/api/budgets/periods/${PERIOD}/items`)] }],
  set_budget_period_item_budget: [
    {
      args: { periodItemUuid: PERIOD_ITEM, amount: 400, description: 'Raised for the holidays' },
      calls: [send('PUT', `/api/budgets/period-items/${PERIOD_ITEM}/budget`, { amount: 400, description: 'Raised for the holidays' })],
      // What the route's own body schema refuses: no amount, text that isn't a decimal number
      // (Number() would read '1e2' as 100 and '0x10' as 16), and more than DECIMAL(12,2) holds.
      rejects: [
        { amount: undefined }, { amount: 'twelve' }, { amount: '1e2' }, { amount: '0x10' }, { amount: '' }, { amount: true },
        { amount: '10000000000' }, { amount: 1e10 }, { periodItemUuid: undefined }, { description: 5 },
      ],
    },
    {
      label: 'decimal text, sent on as it came',
      args: { periodItemUuid: PERIOD_ITEM, amount: '1234.10' },
      calls: [send('PUT', `/api/budgets/period-items/${PERIOD_ITEM}/budget`, { amount: '1234.10' })],
    },
    {
      label: 'no note',
      args: { periodItemUuid: PERIOD_ITEM, amount: 0, description: null },
      calls: [send('PUT', `/api/budgets/period-items/${PERIOD_ITEM}/budget`, { amount: 0, description: null })],
    },
    {
      label: 'more than 2 decimals: sent unrounded, and the backend refuses it',
      args: { periodItemUuid: PERIOD_ITEM, amount: '12.345' },
      calls: [send('PUT', `/api/budgets/period-items/${PERIOD_ITEM}/budget`, { amount: '12.345' })],
      responses: [{ status: 400, body: { error: 'Amount must be a number with at most 2 decimal places', code: 'INVALID_AMOUNT' } }],
      error: /INVALID_AMOUNT/,
    },
  ],

  // ----------------------------------------------------------------- accounts
  list_accounts: [{ args: {}, calls: [get('/api/accounts')] }],
  get_account: [{ args: { uuid: ACCOUNT }, calls: [get(`/api/accounts/${ACCOUNT}`)] }],
  get_account_balance: [{ args: { uuid: ACCOUNT }, calls: [get(`/api/accounts/${ACCOUNT}/balance`)] }],
  get_account_allocation: [{ args: { uuid: ACCOUNT }, calls: [get(`/api/accounts/${ACCOUNT}/allocation`)] }],
  get_account_balance_history: [
    {
      args: { uuid: ACCOUNT, limit: 12 },
      calls: [get(`/api/accounts/${ACCOUNT}/balance-history`, { limit: '12' })],
      rejects: [{ limit: 0 }, { limit: 501 }],
    },
  ],
  set_account_instructions: [
    {
      args: { uuid: ACCOUNT, instructions: 'Advisor goal 123' },
      calls: [send('PUT', `/api/accounts/${ACCOUNT}/instructions`, { instructions: 'Advisor goal 123' })],
    },
    { label: 'clears them', args: { uuid: ACCOUNT, instructions: null }, calls: [send('PUT', `/api/accounts/${ACCOUNT}/instructions`, { instructions: null })] },
  ],
  set_account_statement_download: [
    {
      args: { uuid: ACCOUNT, statementsUrl: 'https://bank.example/statements', statementInstructions: '1. Sign in\n2. Documents' },
      calls: [send('PUT', `/api/accounts/${ACCOUNT}/statements`, { statements_url: 'https://bank.example/statements', statement_instructions: '1. Sign in\n2. Documents' })],
      rejects: [{ statementInstructions: 'x'.repeat(20_001) }],
    },
    { label: 'leaves out what is not given, and clears', args: { uuid: ACCOUNT, statementInstructions: null }, calls: [send('PUT', `/api/accounts/${ACCOUNT}/statements`, { statement_instructions: null })] },
  ],
  create_account: [
    {
      args: {
        name: 'Savings', category: 'Asset', accountType: 'savings', accountGroup: 'cash', initialBalance: 1000.5, notes: 'n',
        instructions: 'i', icon: 'PiggyBank',
      },
      calls: [send('POST', '/api/accounts', {
        name: 'Savings', account_type: 'savings', type: 'Asset', account_group: 'cash', initial_balance: 1000.5, notes: 'n',
        instructions: 'i', icon: 'PiggyBank',
      })],
      rejects: [{ accountType: 'brokerage' }, { initialBalance: 'a lot' }],
    },
  ],
  adjust_account_balance: [
    {
      args: { uuid: ACCOUNT, targetBalance: -250.75 },
      calls: [send('POST', `/api/accounts/${ACCOUNT}/adjust-balance`, { targetBalance: -250.75 })],
      rejects: [{ targetBalance: undefined }, { targetBalance: 'zero' }],
    },
  ],

  // -------------------------------------------------------------------- goals
  list_goals: [{ args: {}, calls: [get('/api/goals')] }],
  get_goal: [{ args: { uuid: GOAL }, calls: [get(`/api/goals/${GOAL}`)] }],
  get_goal_progress_history: [
    { args: { uuid: GOAL }, calls: [get(`/api/goals/${GOAL}/progress-history`)] },
    {
      args: { uuid: GOAL, startDate: '2026-01-01', endDate: DATE },
      calls: [get(`/api/goals/${GOAL}/progress-history`, { start_date: '2026-01-01', end_date: DATE })],
      rejects: [{ startDate: '01/01/2026' }, { endDate: '2026-01-01T00:00:00Z' }],
    },
  ],
  get_goal_balance_history: [{ args: { uuid: GOAL }, calls: [get(`/api/goals/${GOAL}/balance-history`)] }],

  // -------------------------------------------------------------------- bills
  list_bill_due_dates: [
    { args: {}, calls: [get('/api/bills')] },
    { args: { month: '2026-12' }, calls: [get('/api/bills', { month: '2026-12' })], rejects: [{ month: '2026-13' }, { month: DATE }] },
  ],
  resolve_bill_due_date: [
    {
      args: { uuid: DUE_DATE, resolution: 'skipped', note: 'Wrong date' },
      calls: [send('PUT', `/api/bills/occurrences/${DUE_DATE}/resolution`, { resolution: 'skipped', note: 'Wrong date' })],
      rejects: [{ resolution: 'paid' }, { resolution: undefined }],
    },
    {
      args: { uuid: DUE_DATE, resolution: 'paid_manually', paidDate: DATE, paidAmount: 88.5 },
      calls: [send('PUT', `/api/bills/occurrences/${DUE_DATE}/resolution`, { resolution: 'paid_manually', paid_date: DATE, paid_amount: 88.5 })],
      rejects: [{ paidDate: '07/01/2026' }],
    },
    { args: { uuid: DUE_DATE, resolution: null }, calls: [send('PUT', `/api/bills/occurrences/${DUE_DATE}/resolution`, { resolution: null })] },
  ],

  // -------------------------------------------------------------------- loans
  list_loans: [{ args: {}, calls: [get('/api/loans')] }],
  get_loan: [{ args: { uuid: LOAN }, calls: [get(`/api/loans/${LOAN}`)] }],
  list_loan_payments: [
    { args: { uuid: LOAN }, calls: [get(`/api/loans/${LOAN}/payments`)] },
    { args: { uuid: LOAN, limit: 12 }, calls: [get(`/api/loans/${LOAN}/payments`, { limit: '12' })], rejects: [{ limit: 0 }, { limit: 'all' }] },
  ],
  try_loan_payments: [
    { args: { uuid: LOAN }, calls: [get(`/api/loans/${LOAN}/what-if`)] },
    {
      args: {
        uuid: LOAN, monthlyPayment: 2272.62, oneTimeAmount: 5000, oneTimeDate: DATE, yearlyAmount: 1000, yearlyMonth: 4,
        payoffDate: '2040-06-01', refinanceRate: 5.25, refinanceMonths: 240, refinanceCosts: 4200,
      },
      calls: [get(`/api/loans/${LOAN}/what-if`, {
        monthly_payment: '2272.62', one_time_amount: '5000', one_time_date: DATE, yearly_amount: '1000', yearly_month: '4',
        payoff_date: '2040-06-01', refinance_rate: '5.25', refinance_months: '240', refinance_costs: '4200',
      })],
      rejects: [{ yearlyMonth: 13 }, { payoffDate: 'June 2040' }, { refinanceRate: 101 }],
    },
  ],
  compare_loan_payoff_orders: [
    { args: {}, calls: [get('/api/loans/payoff-order')] },
    { args: { extraMonthly: 200 }, calls: [get('/api/loans/payoff-order', { extra_monthly: '200' })], rejects: [{ extraMonthly: 'some' }] },
  ],

  // --------------------------------------------------------------------- tags
  list_tags: [{ args: {}, calls: [get('/api/tags')] }],
  get_tag: [{ args: { uuid: TAG }, calls: [get(`/api/tags/${TAG}`)] }],
  create_tag: [
    {
      args: { name: 'Trips', color: '#3B82F6', icon: 'Plane', description: 'd', parentId: 4, sortOrder: 2, isActive: true },
      calls: [send('POST', '/api/tags', { name: 'Trips', color: '#3B82F6', icon: 'Plane', description: 'd', parent_id: 4, sort_order: 2, is_active: true })],
      rejects: [{ name: '' }, { parentId: 'parent' }],
    },
  ],
  update_tag: [
    {
      label: 'merges the change into the tag as it is',
      args: { uuid: TAG, name: 'Travel', parentId: null, sortOrder: 3 },
      responses: [
        { name: 'Trips', color: '#111111', icon: 'Plane', description: 'old', parent_id: 4, sort_order: 1, is_active: true },
        { ok: true },
      ],
      calls: [
        get(`/api/tags/${TAG}`),
        send('PUT', `/api/tags/${TAG}`, { name: 'Travel', color: '#111111', icon: 'Plane', description: 'old', parent_id: null, sort_order: 3, is_active: true }),
      ],
    },
  ],
  list_transaction_tags: [{ args: { transactionUuid: TXN }, calls: [get(`/api/tags/transaction/${TXN}`)] }],
  add_tag_to_transaction: [{ args: { transactionUuid: TXN, tagUuid: TAG }, calls: [send('POST', `/api/transactions/${TXN}/tags/${TAG}`)] }],
  remove_tag_from_transaction: [{ args: { transactionUuid: TXN, tagUuid: TAG }, calls: [send('DELETE', `/api/transactions/${TXN}/tags/${TAG}`)] }],
  list_report_roots: [{ args: {}, calls: [get('/api/tags/report-roots')] }],
  set_tag_report_root: [
    {
      args: { uuid: TAG, isReportRoot: true, reportFlowMeasure: 'actual' },
      calls: [send('PUT', `/api/tags/${TAG}/report-root`, { is_report_root: true, report_flow_measure: 'actual' })],
    },
  ],
  list_budget_item_tags: [{ args: { budgetItemUuid: ITEM }, calls: [get(`/api/tags/budget-items/${ITEM}/tags`)] }],
  add_tag_to_budget_item: [
    {
      args: { budgetItemUuid: ITEM, tagId: 12 },
      calls: [send('POST', `/api/tags/budget-items/${ITEM}/tags`, { tag_id: 12 })],
      rejects: [{ tagId: 1.5 }],
    },
  ],
  remove_tag_from_budget_item: [
    {
      args: { budgetItemUuid: ITEM, tagId: 12 },
      calls: [send('DELETE', `/api/tags/budget-items/${ITEM}/tags/12`)],
      rejects: [{ tagId: '12/../../..' }],
    },
  ],

  // ---------------------------------------------------------------- tag rules
  list_tag_rules: [
    { label: 'every rule', args: {}, calls: [get('/api/tag-rules')] },
    {
      label: 'the rules naming rows, giving a tag',
      args: { accountUuid: ACCOUNT, merchantUuid: MERCHANT, budgetItemUuid: ITEM, categoryUuid: CATEGORY, tagUuid: TAG, gives: 'tag' },
      calls: [get('/api/tag-rules', { account_uuid: ACCOUNT, merchant_uuid: MERCHANT, budget_item_uuid: ITEM, category_uuid: CATEGORY, tag_uuid: TAG, gives: 'tag' })],
      rejects: [{ gives: 'tags' }, { gives: 'both' }],
    },
    { label: 'the category rules', args: { gives: 'category' }, calls: [get('/api/tag-rules', { gives: 'category' })] },
  ],
  get_tag_rule: [{ args: { uuid: TAG_RULE }, calls: [get(`/api/tag-rules/${TAG_RULE}`)] }],
  test_tag_rule: [
    {
      label: 'a transactions rule, the default',
      args: { conditions: TRANSACTION_CONDITIONS },
      calls: [send('POST', '/api/tag-rules/test', { conditions: TRANSACTION_CONDITIONS })],
      rejects: [...BAD_CONDITIONS, { conditions: undefined }, { appliesTo: 'accounts' }],
    },
    {
      label: 'a budget_items rule',
      args: { appliesTo: 'budget_items', conditions: BUDGET_ITEM_CONDITIONS },
      calls: [send('POST', '/api/tag-rules/test', { applies_to: 'budget_items', conditions: BUDGET_ITEM_CONDITIONS })],
    },
  ],
  create_tag_rule: [
    {
      label: 'every field',
      args: { name: 'Coffee', tagUuid: TAG, appliesTo: 'transactions', mode: 'one_way', isActive: false, conditions: TRANSACTION_CONDITIONS },
      calls: [send('POST', '/api/tag-rules', {
        name: 'Coffee', tag_uuid: TAG, applies_to: 'transactions', mode: 'one_way', is_active: false, conditions: TRANSACTION_CONDITIONS,
      })],
      rejects: [...BAD_CONDITIONS, { name: '' }, { name: 'x'.repeat(101) }, { tagUuid: 'coffee' }, { mode: 'both_ways' }, { isActive: 'no' }],
    },
    {
      label: 'the server’s defaults for the rest',
      args: { name: 'Groceries', tagUuid: TAG, conditions: BUDGET_ITEM_CONDITIONS },
      calls: [send('POST', '/api/tag-rules', { name: 'Groceries', tag_uuid: TAG, conditions: BUDGET_ITEM_CONDITIONS })],
    },
    {
      label: 'a category rule',
      args: { name: 'Coffee shops', categoryUuid: CATEGORY, appliesTo: 'transactions', mode: 'two_way', conditions: TRANSACTION_CONDITIONS },
      calls: [send('POST', '/api/tag-rules', {
        name: 'Coffee shops', category_uuid: CATEGORY, applies_to: 'transactions', mode: 'two_way', conditions: TRANSACTION_CONDITIONS,
      })],
      rejects: [{ categoryUuid: 'coffee' }],
    },
    {
      label: 'a category rule, the server’s defaults for the rest, no tag sent as null',
      args: { name: 'Coffee shops', categoryUuid: CATEGORY, tagUuid: null, conditions: TRANSACTION_CONDITIONS },
      calls: [send('POST', '/api/tag-rules', { name: 'Coffee shops', category_uuid: CATEGORY, conditions: TRANSACTION_CONDITIONS })],
    },
    {
      label: 'refuses a rule whose tag and category are both null',
      args: { name: 'Coffee', tagUuid: null, categoryUuid: null, conditions: ONE_LEAF_CONDITIONS },
      calls: [],
      error: /tagUuid or categoryUuid/,
    },
    {
      label: 'refuses a rule giving neither a tag nor a category',
      args: { name: 'Coffee', conditions: ONE_LEAF_CONDITIONS },
      calls: [],
      error: /tagUuid or categoryUuid/,
    },
    {
      label: 'refuses a rule giving a tag and a category',
      args: { name: 'Coffee', tagUuid: TAG, categoryUuid: CATEGORY, conditions: ONE_LEAF_CONDITIONS },
      calls: [],
      error: /tagUuid or categoryUuid/,
    },
    {
      label: 'refuses a category rule for budget items',
      args: { name: 'Coffee', categoryUuid: CATEGORY, appliesTo: 'budget_items', conditions: BUDGET_ITEM_CONDITIONS },
      calls: [],
      error: /applies to transactions/,
    },
  ],
  update_tag_rule: [
    {
      args: { uuid: TAG_RULE, name: 'Coffee out', tagUuid: TAG2, appliesTo: 'budget_items', mode: 'two_way', isActive: true, conditions: BUDGET_ITEM_CONDITIONS },
      calls: [send('PUT', `/api/tag-rules/${TAG_RULE}`, {
        name: 'Coffee out', tag_uuid: TAG2, applies_to: 'budget_items', mode: 'two_way', is_active: true, conditions: BUDGET_ITEM_CONDITIONS,
      })],
      // The whole rule: nothing is left to a default it didn't have.
      rejects: [...BAD_CONDITIONS, { appliesTo: undefined }, { mode: undefined }, { isActive: undefined }, { name: undefined }],
    },
    {
      label: 'a category rule, as get_tag_rule reads it (tag: null)',
      args: { uuid: TAG_RULE, name: 'Coffee shops', tagUuid: null, categoryUuid: CATEGORY, appliesTo: 'transactions', mode: 'one_way', isActive: true, conditions: TRANSACTION_CONDITIONS },
      calls: [send('PUT', `/api/tag-rules/${TAG_RULE}`, {
        name: 'Coffee shops', category_uuid: CATEGORY, applies_to: 'transactions', mode: 'one_way', is_active: true, conditions: TRANSACTION_CONDITIONS,
      })],
    },
    {
      label: 'refuses a rule giving neither a tag nor a category',
      args: { uuid: TAG_RULE, name: 'Coffee', appliesTo: 'transactions', mode: 'two_way', isActive: true, conditions: ONE_LEAF_CONDITIONS },
      calls: [],
      error: /tagUuid or categoryUuid/,
    },
    {
      label: 'refuses a rule giving a tag and a category',
      args: { uuid: TAG_RULE, name: 'Coffee', tagUuid: TAG, categoryUuid: CATEGORY, appliesTo: 'transactions', mode: 'two_way', isActive: true, conditions: ONE_LEAF_CONDITIONS },
      calls: [],
      error: /tagUuid or categoryUuid/,
    },
    {
      label: 'refuses a category rule for budget items',
      args: { uuid: TAG_RULE, name: 'Coffee', categoryUuid: CATEGORY, appliesTo: 'budget_items', mode: 'two_way', isActive: true, conditions: BUDGET_ITEM_CONDITIONS },
      calls: [],
      error: /applies to transactions/,
    },
  ],
  delete_tag_rule: [{ args: { uuid: TAG_RULE }, calls: [send('DELETE', `/api/tag-rules/${TAG_RULE}`)] }],
  review_category_rule: [
    { args: { uuid: TAG_RULE }, calls: [get(`/api/tag-rules/${TAG_RULE}/category-review`)], rejects: [{ uuid: undefined }] },
  ],
  assign_category_rule_matches: [
    {
      args: { uuid: TAG_RULE, transactionUuids: [TXN, TXN2] },
      calls: [send('POST', `/api/tag-rules/${TAG_RULE}/assign-category`, { uuids: [TXN, TXN2] })],
      rejects: [
        { transactionUuids: [] },
        { transactionUuids: undefined },
        { transactionUuids: [TXN, TXN] },
        { transactionUuids: [TXN, TXN.toUpperCase()] },
        { transactionUuids: Array.from({ length: 201 }, (_, n) => U(1000 + n)) },
        { transactionUuids: TXN },
      ],
    },
  ],
  reorder_tag_rules: [
    {
      args: { uuids: [TAG_RULE2, TAG_RULE] },
      calls: [send('PUT', '/api/tag-rules/order', { uuids: [TAG_RULE2, TAG_RULE] })],
      rejects: [{ uuids: undefined }, { uuids: [TAG_RULE, 'rule-2'] }],
    },
    {
      args: { uuids: [TAG_RULE2, TAG_RULE], gives: 'category' },
      calls: [send('PUT', '/api/tag-rules/order', { uuids: [TAG_RULE2, TAG_RULE], gives: 'category' })],
      rejects: [{ uuids: [TAG_RULE], gives: 'merchant' }],
    },
  ],

  // ---------------------------------------------------- budget matching rules
  list_budget_matching_rules: [
    { args: { budgetItemUuid: ITEM }, calls: [get('/api/budgets/item-matching-rules', { budget_item_uuid: ITEM })] },
  ],
  create_budget_matching_rule: [
    {
      label: 'a text rule',
      args: { budgetItemUuid: ITEM, method: 'contains', matchingText: 'SAMPLE WHSE', amountMin: -500, amountMax: -10, priority: 50, notes: 'n' },
      calls: [send('POST', '/api/budgets/item-matching-rules', {
        budget_item_uuid: ITEM, method: 'contains', matching_text: 'SAMPLE WHSE', amount_min: -500, amount_max: -10, priority: 50, notes: 'n',
      })],
    },
    {
      label: 'a merchant rule',
      args: { budgetItemUuid: ITEM, method: 'merchant_exact', merchantUuid: MERCHANT },
      calls: [send('POST', '/api/budgets/item-matching-rules', { budget_item_uuid: ITEM, merchant_uuid: MERCHANT, method: 'merchant_exact' })],
    },
    { label: 'a merchant rule needs the merchant', args: { budgetItemUuid: ITEM, method: 'merchant_exact' }, calls: [], error: /merchantUuid is required/ },
    { label: 'a text rule needs the text', args: { budgetItemUuid: ITEM, method: 'regex', matchingText: '  ' }, calls: [], error: /matchingText is required/ },
  ],
  update_budget_matching_rule: [
    {
      label: 'merges the change into the rule as it is',
      args: { ruleUuid: RULE, matchingText: 'SAMPLE WHSE 9', amountMax: -5, priority: 10 },
      responses: [
        [{ uuid: RULE, budget_item_id: 8, merchant_id: 5, method: 'contains', matching_text: 'SAMPLE WHSE', amount_min: null, amount_max: null, priority: 100, is_active: true, notes: null }],
        { ok: true },
      ],
      calls: [
        get('/api/budgets/item-matching-rules'),
        send('PUT', `/api/budgets/item-matching-rules/${RULE}`, {
          method: 'contains', matching_text: 'SAMPLE WHSE 9', amount_min: null, amount_max: -5, priority: 10, is_active: true, notes: null,
          budget_item_id: 8, merchant_id: 5,
        }),
      ],
    },
    {
      label: 'moves it to another budget item and merchant',
      args: {
        ruleUuid: RULE, budgetItemUuid: ITEM, merchantUuid: MERCHANT, method: 'regex', matchingText: '^A', amountMin: -100,
        amountMax: -1, priority: 5, isActive: false, notes: 'x',
      },
      responses: [[{ uuid: RULE, budget_item_id: 8, merchant_id: null, method: 'contains', matching_text: 'A', amount_min: null, amount_max: null, priority: 100, is_active: true, notes: null }], { ok: true }],
      calls: [
        get('/api/budgets/item-matching-rules'),
        send('PUT', `/api/budgets/item-matching-rules/${RULE}`, {
          method: 'regex', matching_text: '^A', amount_min: -100, amount_max: -1, priority: 5, is_active: false, notes: 'x',
          budget_item_uuid: ITEM, merchant_uuid: MERCHANT,
        }),
      ],
    },
    {
      // The list answers inactive rules too (is_active false), so one can be found
      // and switched on again, keeping its 0 bound.
      label: 'switches an inactive rule on again',
      args: { ruleUuid: RULE, isActive: true },
      responses: [
        [{ uuid: RULE, budget_item_id: 8, merchant_id: null, method: 'contains', matching_text: 'REFUND', amount_min: '0.00', amount_max: null, priority: 100, is_active: false, notes: null }],
        { ok: true },
      ],
      calls: [
        get('/api/budgets/item-matching-rules'),
        send('PUT', `/api/budgets/item-matching-rules/${RULE}`, {
          method: 'contains', matching_text: 'REFUND', amount_min: '0.00', amount_max: null, priority: 100, is_active: true, notes: null,
          budget_item_id: 8,
        }),
      ],
    },
    {
      label: 'says so when the rule is not there',
      args: { ruleUuid: RULE, priority: 1 },
      responses: [[]],
      calls: [get('/api/budgets/item-matching-rules')],
      error: /not found/,
    },
  ],
  delete_budget_matching_rule: [{ args: { ruleUuid: RULE }, calls: [send('DELETE', `/api/budgets/item-matching-rules/${RULE}`)] }],

  // ---------------------------------------------------------------- transfers
  create_transfer: [
    {
      args: {
        sourceAccountUuid: ACCOUNT, destinationAccountUuid: ACCOUNT2, amount: 250, transactionDate: DATE, type: 'payment',
        description: 'Card payment', budgetPeriodUuid: PERIOD,
      },
      calls: [send('POST', '/api/transfer', {
        source_account_uuid: ACCOUNT, destination_account_uuid: ACCOUNT2, amount: 250, transaction_date: DATE, type: 'payment',
        description: 'Card payment', budget_period_uuid: PERIOD,
      })],
      rejects: [{ amount: 0 }, { amount: -250 }, { type: 'withdrawal' }],
    },
    {
      label: 'refuses a transfer from an account to itself',
      args: { sourceAccountUuid: ACCOUNT, destinationAccountUuid: ACCOUNT, amount: 1, transactionDate: DATE, type: 'transfer' },
      calls: [],
      error: /must differ/,
    },
    {
      label: 'a savings move filed on the source side',
      args: {
        sourceAccountUuid: ACCOUNT, destinationAccountUuid: ACCOUNT2, amount: 500, transactionDate: DATE, type: 'savings move',
        budgetPeriodUuid: PERIOD, fromBudgetItemUuid: ITEM,
      },
      calls: [send('POST', '/api/transfer', {
        source_account_uuid: ACCOUNT, destination_account_uuid: ACCOUNT2, amount: 500, transaction_date: DATE, type: 'savings move',
        budget_period_uuid: PERIOD, from_budget_item_uuid: ITEM,
      })],
    },
    {
      label: 'a savings move filed on the destination side',
      args: {
        sourceAccountUuid: ACCOUNT2, destinationAccountUuid: ACCOUNT, amount: 2000, transactionDate: DATE, type: 'savings move',
        budgetPeriodUuid: PERIOD, toBudgetItemUuid: ITEM2,
      },
      calls: [send('POST', '/api/transfer', {
        source_account_uuid: ACCOUNT2, destination_account_uuid: ACCOUNT, amount: 2000, transaction_date: DATE, type: 'savings move',
        budget_period_uuid: PERIOD, to_budget_item_uuid: ITEM2,
      })],
    },
    {
      label: 'a savings move with no budget item',
      args: { sourceAccountUuid: ACCOUNT, destinationAccountUuid: ACCOUNT2, amount: 75, transactionDate: DATE, type: 'savings move' },
      calls: [send('POST', '/api/transfer', {
        source_account_uuid: ACCOUNT, destination_account_uuid: ACCOUNT2, amount: 75, transaction_date: DATE, type: 'savings move',
      })],
    },
    {
      label: 'refuses a budget item on both sides of a savings move',
      args: {
        sourceAccountUuid: ACCOUNT, destinationAccountUuid: ACCOUNT2, amount: 500, transactionDate: DATE, type: 'savings move',
        fromBudgetItemUuid: ITEM, toBudgetItemUuid: ITEM2,
      },
      calls: [],
      error: /one side at most/,
    },
    {
      label: 'refuses a budget item on a transfer',
      args: { sourceAccountUuid: ACCOUNT, destinationAccountUuid: ACCOUNT2, amount: 500, transactionDate: DATE, type: 'transfer', toBudgetItemUuid: ITEM },
      calls: [],
      error: /Only a savings move/,
    },
  ],

  // -------------------------------------------------------------- securities
  list_securities: [{ args: { includeInactive: true }, calls: [get('/api/investments/securities', { include_inactive: 'true' })] }],
  get_security: [{ args: { uuid: SECURITY }, calls: [get(`/api/investments/securities/${SECURITY}`)] }],
  create_security: [
    {
      args: {
        ticker: 'STKIDX', name: 'Sample Total Market', securityType: 'etf', exchange: 'NYSE', currency: 'USD', isActive: true, isCustom: false,
        isPassThrough: true, trackUnderlyingHoldings: false, expenseRatioPercentage: 0.03, qualifiedDividendPercent: 95, notes: 'n',
      },
      calls: [send('POST', '/api/investments/securities', {
        ticker: 'STKIDX', name: 'Sample Total Market', security_type: 'etf', exchange: 'NYSE', currency: 'USD', is_active: true, is_custom: false,
        is_pass_through: true, track_underlying_holdings: false, expense_ratio_percentage: 0.03, qualified_dividend_percent: 95, notes: 'n',
      })],
      rejects: [{ securityType: 'warrant' }],
    },
  ],
  update_security: [
    {
      label: 'how much of a fund’s dividends are qualified, and not known after all',
      args: { uuid: SECURITY, qualifiedDividendPercent: '92.5' },
      calls: [send('PUT', `/api/investments/securities/${SECURITY}`, { qualified_dividend_percent: '92.5' })],
    },
    { label: 'its qualified part unknown', args: { uuid: SECURITY, qualifiedDividendPercent: null }, calls: [send('PUT', `/api/investments/securities/${SECURITY}`, { qualified_dividend_percent: null })] },
    {
      args: { uuid: SECURITY, ticker: 'STKIDX', expenseRatioPercentage: 0.04, isActive: false },
      calls: [send('PUT', `/api/investments/securities/${SECURITY}`, { ticker: 'STKIDX', is_active: false, expense_ratio_percentage: 0.04 })],
    },
  ],
  list_unused_securities: [
    {
      args: { search: 'AAP', customOnly: true, limit: 100 },
      calls: [get('/api/investments/securities/cleanup/unused', { search: 'AAP', custom_only: 'true', limit: '100' })],
    },
  ],
  delete_securities: [
    {
      args: { uuids: [SECURITY, SECURITY2] },
      calls: [send('POST', '/api/investments/securities/bulk-delete', { uuids: [SECURITY, SECURITY2] })],
      rejects: [{ uuids: [] }],
    },
  ],
  get_security_price_history: [{ args: { uuid: SECURITY }, calls: [get(`/api/investments/securities/${SECURITY}/prices`)] }],
  update_security_price: [
    {
      args: { securityUuid: SECURITY, priceDate: DATE, close: 250.5, adjustedClose: 250.1, volume: 1000, source: 'manual' },
      calls: [send('POST', '/api/investments/prices', {
        security_uuid: SECURITY, price_date: DATE, close: 250.5, adjusted_close: 250.1, volume: 1000, source: 'manual',
      })],
      rejects: [{ close: undefined }],
    },
  ],
  update_security_prices_bulk: [
    {
      args: { prices: [{ securityUuid: SECURITY, priceDate: DATE, close: 100, adjustedClose: 99.5, volume: 10, source: 's' }] },
      calls: [send('POST', '/api/investments/prices/bulk', {
        prices: [{ security_uuid: SECURITY, price_date: DATE, close: 100, adjusted_close: 99.5, volume: 10, source: 's' }],
      })],
      rejects: [{ prices: [] }],
    },
  ],

  // ------------------------------------------------------------------ events
  record_buy_event: [
    {
      args: {
        accountUuid: ACCOUNT, securityUuid: SECURITY, eventDate: DATE, shares: 10, pricePerShare: 250, fees: 1.5,
        acquisitionMethod: 'purchase', source: 's', description: 'd', externalReference: 'x', dataQuality: 'imputed_basis', isCovered: false, dryRun: true,
        adjustedForSplits: true,
      },
      calls: [send('POST', '/api/investments/events/buy', {
        account_uuid: ACCOUNT, security_uuid: SECURITY, event_date: DATE, shares: 10, price_per_share: 250, fees: 1.5,
        acquisition_method: 'purchase', source: 's', description: 'd', external_reference: 'x', data_quality: 'imputed_basis', is_covered: false,
        adjusted_for_splits: true, dry_run: true,
      })],
      rejects: [{ shares: undefined }, { dataQuality: 'guessed' }, { isCovered: 'maybe' }, { adjustedForSplits: 'maybe' }],
    },
    {
      // Text reaches the backend as sent, which reads it exactly and refuses a share count
      // with more than 6 places; coerced, it arrived as 12.34.
      label: 'decimal text, sent on unchanged',
      args: { accountUuid: ACCOUNT, securityUuid: SECURITY, eventDate: DATE, shares: '12.3400000000000001', pricePerShare: '250.1000', fees: '1.50' },
      calls: [send('POST', '/api/investments/events/buy', {
        account_uuid: ACCOUNT, security_uuid: SECURITY, event_date: DATE, shares: '12.3400000000000001', price_per_share: '250.1000', fees: '1.50',
      })],
    },
  ],
  record_sell_event: [
    {
      args: {
        accountUuid: ACCOUNT, securityUuid: SECURITY, eventDate: DATE, shares: 5, pricePerShare: 260, fees: 1, method: 'specific_id',
        specificLots: [{ lotUuid: LOT, shares: 5 }], source: 's', description: 'd', externalReference: 'x', adjustedForSplits: true, dryRun: false,
      },
      calls: [send('POST', '/api/investments/events/sell', {
        account_uuid: ACCOUNT, security_uuid: SECURITY, event_date: DATE, shares: 5, price_per_share: 260, fees: 1, method: 'specific_id',
        specific_lots: [{ lot_uuid: LOT, shares: 5 }], source: 's', description: 'd', external_reference: 'x', adjusted_for_splits: true, dry_run: false,
      })],
      rejects: [{ method: 'random' }],
    },
  ],
  record_dividend_event: [
    {
      args: {
        accountUuid: ACCOUNT, securityUuid: SECURITY, eventDate: DATE, totalAmount: 42.5, amountPerShare: 0.5, exDate: '2026-06-20',
        recordDate: '2026-06-22', payDate: DATE, isQualified: true, reinvest: true, pricePerShare: 55.25,
        reinvestIntoSecurityUuid: SECURITY2, source: 's', externalReference: 'x', adjustedForSplits: true, dryRun: true,
      },
      calls: [send('POST', '/api/investments/events/dividend', {
        account_uuid: ACCOUNT, security_uuid: SECURITY, event_date: DATE, total_amount: 42.5, amount_per_share: 0.5, ex_date: '2026-06-20',
        record_date: '2026-06-22', pay_date: DATE, is_qualified: true, reinvest: true, price_per_share: 55.25,
        reinvest_into_security_uuid: SECURITY2, source: 's', external_reference: 'x', adjusted_for_splits: true, dry_run: true,
      })],
      rejects: [{ totalAmount: undefined }],
    },
  ],
  record_fee_event: [
    {
      args: {
        accountUuid: ACCOUNT, securityUuid: SECURITY, feeType: 'advisory', amount: 3.5, eventDate: DATE, description: 'd',
        externalReference: 'advisor:fee:2026-07',
      },
      calls: [send('POST', '/api/investments/events/fee', {
        account_uuid: ACCOUNT, fee_type: 'advisory', amount: 3.5, event_date: DATE, security_uuid: SECURITY, description: 'd',
        external_reference: 'advisor:fee:2026-07',
      })],
      rejects: [{ feeType: 'tip' }, { amount: undefined }],
    },
  ],
  list_holding_events: [
    {
      args: { accountUuid: ACCOUNT, securityUuid: SECURITY, eventType: 'buy', startDate: '2026-01-01', endDate: DATE, page: 2, limit: 50 },
      calls: [get('/api/investments/events', {
        account: ACCOUNT, security: SECURITY, event_type: 'buy', start_date: '2026-01-01', end_date: DATE, page: '2', limit: '50',
      })],
      rejects: [{ limit: 201 }],
    },
  ],

  // --------------------------------------------------------- holdings, lots
  list_holdings: [{ args: { accountUuid: ACCOUNT }, calls: [get('/api/investments/holdings', { account: ACCOUNT })] }],
  get_holding_lots: [
    {
      args: { securityUuid: SECURITY, accountUuid: ACCOUNT },
      calls: [get(`/api/investments/holdings/${SECURITY}/lots`, { account: ACCOUNT })],
    },
  ],
  set_cost_basis_method: [
    {
      args: { accountUuid: ACCOUNT, securityUuid: SECURITY, method: 'hifo', dripEnabled: true },
      calls: [send('POST', '/api/investments/cost-basis-method', { account_uuid: ACCOUNT, method: 'hifo', security_uuid: SECURITY, drip_enabled: true })],
      rejects: [{ method: 'best' }],
    },
  ],
  set_lot_covered: [
    {
      args: { lotUuid: LOT, isCovered: false },
      calls: [send('PATCH', `/api/investments/lots/${LOT}`, { is_covered: false })],
      rejects: [{ isCovered: 'no' }, { isCovered: undefined }],
    },
  ],
  batch_import_lots: [
    {
      args: {
        lots: [{
          account_uuid: ACCOUNT, security_uuid: SECURITY, acquisition_date: '2020-01-02', shares: 10, total_cost_basis: 500,
          acquisition_method: 'transfer_in', data_quality: 'imputed_basis', holding_period_start: '2019-12-01', external_reference: 'x',
          is_covered: false, adjusted_for_splits: true,
        }],
        dryRun: true,
      },
      calls: [send('POST', '/api/investments/lots/batch-import', {
        lots: [{
          account_uuid: ACCOUNT, security_uuid: SECURITY, acquisition_date: '2020-01-02', shares: 10, total_cost_basis: 500,
          acquisition_method: 'transfer_in', data_quality: 'imputed_basis', holding_period_start: '2019-12-01', external_reference: 'x',
          is_covered: false, adjusted_for_splits: true,
        }],
        dry_run: true,
      })],
      rejects: [
        { lots: [] },
        { lots: [{ account_uuid: ACCOUNT, security_uuid: SECURITY, acquisition_date: '2020-01-02', shares: -1, total_cost_basis: 500 }] },
      ],
    },
  ],

  // ------------------------------------------------------- corporate actions
  record_split_event: [
    {
      args: { securityUuid: SECURITY, actionDate: DATE, numerator: 4, denominator: 1, reverse: false, dryRun: true },
      calls: [send('POST', '/api/investments/corporate-actions/split', {
        security_uuid: SECURITY, action_date: DATE, numerator: 4, denominator: 1, reverse: false, dry_run: true,
      })],
      rejects: [{ numerator: 0 }, { denominator: -1 }],
    },
    {
      label: 'a reverse split, for real by default',
      args: { securityUuid: SECURITY, actionDate: DATE, numerator: 1, denominator: 10, reverse: true },
      calls: [send('POST', '/api/investments/corporate-actions/split', {
        security_uuid: SECURITY, action_date: DATE, numerator: 1, denominator: 10, reverse: true, dry_run: false,
      })],
    },
  ],
  record_return_of_capital_event: [
    {
      args: { securityUuid: SECURITY, actionDate: DATE, amountPerShare: 0.25, dryRun: true },
      calls: [send('POST', '/api/investments/corporate-actions/return-of-capital', {
        security_uuid: SECURITY, action_date: DATE, amount_per_share: 0.25, dry_run: true,
      })],
      rejects: [{ amountPerShare: 0 }],
    },
  ],
  record_spinoff_event: [
    {
      args: { sourceSecurityUuid: SECURITY, newSecurityUuid: SECURITY2, actionDate: DATE, allocationFraction: 0.2, shareRatio: 0.5, dryRun: true },
      calls: [send('POST', '/api/investments/corporate-actions/spinoff', {
        source_security_uuid: SECURITY, new_security_uuid: SECURITY2, action_date: DATE, allocation_fraction: 0.2, share_ratio: 0.5, dry_run: true,
      })],
      rejects: [{ allocationFraction: 1.5 }, { shareRatio: 0 }],
    },
  ],
  record_merger_event: [
    {
      label: 'for cash',
      args: { type: 'cash', securityUuid: SECURITY, actionDate: DATE, cashPerShare: 50 },
      calls: [send('POST', '/api/investments/corporate-actions/merger-cash', {
        security_uuid: SECURITY, action_date: DATE, cash_per_share: 50, dry_run: false,
      })],
      rejects: [{ type: 'barter' }],
    },
    {
      label: 'for stock',
      args: { type: 'stock', securityUuid: SECURITY, actionDate: DATE, acquirerSecurityUuid: SECURITY2, exchangeRatio: 1.5, dryRun: true },
      calls: [send('POST', '/api/investments/corporate-actions/merger-stock', {
        security_uuid: SECURITY, acquirer_security_uuid: SECURITY2, action_date: DATE, exchange_ratio: 1.5, dry_run: true,
      })],
    },
  ],

  // ----------------------------------------------------------------- reports
  get_unrealized_gain_loss: [
    { args: { accountUuid: ACCOUNT }, calls: [get('/api/investments/reports/unrealized-gain-loss', { account: ACCOUNT })] },
  ],
  get_realized_gain_loss: [
    {
      args: { startDate: '2026-01-01', endDate: DATE, accountUuid: ACCOUNT },
      calls: [get('/api/investments/reports/realized-gain-loss', { start_date: '2026-01-01', end_date: DATE, account: ACCOUNT })],
    },
  ],
  get_data_freshness_report: [
    { args: { minHoldingValue: 100 }, calls: [get('/api/investments/reports/data-freshness', { min_holding_value: '100' })] },
  ],
  get_fees_summary: [
    {
      args: { startDate: '2026-01-01', endDate: DATE, accountUuid: ACCOUNT },
      calls: [get('/api/investments/reports/fees', { start_date: '2026-01-01', end_date: DATE, account: ACCOUNT })],
    },
  ],
  get_total_cost_of_ownership: [
    { args: { accountUuid: ACCOUNT }, calls: [get('/api/investments/reports/cost-of-ownership', { account: ACCOUNT })] },
  ],
  preview_sell_tax_impact: [
    {
      args: {
        accountUuid: ACCOUNT, securityUuid: SECURITY, shares: 10, date: DATE, method: 'fifo', pricePerShare: 100, shortTermRate: 0.24,
        longTermRate: 0.15,
      },
      calls: [get('/api/investments/reports/sell-tax-impact', {
        account: ACCOUNT, security: SECURITY, shares: '10', date: DATE, method: 'fifo', price: '100', st_rate: '0.24', lt_rate: '0.15',
      })],
      rejects: [{ shares: 0 }],
    },
  ],
  find_tax_loss_harvest_candidates: [
    {
      args: { accountUuid: ACCOUNT, minLoss: 100 },
      calls: [get('/api/investments/reports/tax-loss-harvest', { account: ACCOUNT, min_loss: '100' })],
      // Coerced, 1e2 and 0x10 reached the backend as 100 and 16.
      rejects: [{ minLoss: '1e2' }, { minLoss: '0x10' }, { minLoss: 'lots' }],
    },
    {
      // Sent as given, for the backend to read in cents; coerced, it arrived as 99.5.
      label: 'decimal text, sent on unchanged',
      args: { minLoss: '99.50' },
      calls: [get('/api/investments/reports/tax-loss-harvest', { min_loss: '99.50' })],
    },
  ],
  suggest_lot_selection: [
    {
      args: { accountUuid: ACCOUNT, securityUuid: SECURITY, objective: 'minimize_gain', date: DATE, pricePerShare: 99.5 },
      calls: [get('/api/investments/reports/lot-suggestions', { account: ACCOUNT, security: SECURITY, objective: 'minimize_gain', date: DATE, price: '99.5' })],
      rejects: [{ objective: 'maximize_gain' }, { date: '2026-02-30' }],
    },
  ],
  get_concentration_risk: [{ args: { thresholdPct: 15 }, calls: [get('/api/investments/reports/concentration', { threshold: '15' })] }],
  get_wash_sale_report: [
    {
      args: { startDate: '2026-01-01', endDate: DATE },
      calls: [get('/api/investments/reports/wash-sales', { start_date: '2026-01-01', end_date: DATE })],
    },
  ],
  get_reconciliation_status: [{ args: {}, calls: [get('/api/investments/reports/reconciliation')] }],
  get_securities_needing_data: [
    { args: { category: 'composition' }, calls: [get('/api/investments/reports/securities-needing-data', { category: 'composition' })] },
    { label: 'prices by default', args: {}, calls: [get('/api/investments/reports/securities-needing-data', { category: 'price' })] },
  ],
  get_price_history_gaps: [
    {
      args: { securityUuid: SECURITY, thresholdDays: 7 },
      calls: [get(`/api/investments/securities/${SECURITY}/price-gaps`, { threshold_days: '7' })],
      rejects: [{ thresholdDays: 0 }],
    },
  ],
  get_portfolio_performance: [
    {
      args: { accountUuid: ACCOUNT, startDate: '2026-01-01', endDate: DATE },
      calls: [get('/api/investments/reports/performance', { account: ACCOUNT, start_date: '2026-01-01', end_date: DATE })],
    },
  ],
  get_dividend_history: [
    {
      args: { startDate: '2026-01-01', endDate: DATE, accountUuid: ACCOUNT },
      calls: [get('/api/investments/reports/dividend-history', { start_date: '2026-01-01', end_date: DATE, account: ACCOUNT })],
    },
  ],
  get_portfolio_value_series: [
    {
      args: { startDate: '2026-01-01', limit: 90 },
      calls: [get('/api/investments/reports/value-series', { start_date: '2026-01-01', limit: '90' })],
      rejects: [{ limit: 0 }, { limit: 1.5 }],
    },
  ],

  // ------------------------------------------------------- funds, look-through
  update_fund_composition: [
    {
      args: { securityUuid: SECURITY, snapshotDate: DATE, dimensions: { asset_class: [{ dimension_value: 'Domestic Stock', weight_percentage: 100 }] } },
      calls: [send('POST', '/api/investments/compositions', {
        security_uuid: SECURITY, snapshot_date: DATE, dimensions: { asset_class: [{ dimension_value: 'Domestic Stock', weight_percentage: 100 }] },
        source: 'mcp_manual',
      })],
      rejects: [{ dimensions: { asset_class: [] } }],
    },
  ],
  update_expense_ratio: [
    {
      args: { securityUuid: SECURITY, expenseRatioPercentage: 0.03 },
      calls: [send('POST', '/api/investments/expense-ratio', { security_uuid: SECURITY, expense_ratio_percentage: 0.03 })],
      rejects: [{ expenseRatioPercentage: 'low' }],
    },
  ],
  get_fund_composition: [{ args: { securityUuid: SECURITY }, calls: [get(`/api/investments/securities/${SECURITY}/composition`)] }],
  get_lookthrough_allocation: [
    { args: { dimension: 'sector', accountUuid: ACCOUNT }, calls: [get('/api/investments/reports/lookthrough', { dimension: 'sector', account: ACCOUNT })] },
    { label: 'by asset class by default', args: {}, calls: [get('/api/investments/reports/lookthrough', { dimension: 'asset_class' })] },
  ],
  update_underlying_holdings: [
    {
      args: {
        securityUuid: SECURITY, snapshotDate: DATE, source: 'issuer',
        holdings: [{ underlying_ticker: 'ACMEC', underlying_name: 'Acme Corp', weight_percentage: 7, shares: 12 }],
      },
      calls: [send('POST', '/api/investments/underlying-holdings', {
        security_uuid: SECURITY, snapshot_date: DATE, source: 'issuer',
        holdings: [{ underlying_ticker: 'ACMEC', underlying_name: 'Acme Corp', weight_percentage: 7, shares: 12 }],
      })],
      rejects: [{ holdings: [] }, { holdings: [{ underlying_ticker: '', weight_percentage: 1 }] }],
    },
  ],
  set_underlying_holdings_tracking: [
    {
      args: { securityUuid: SECURITY, trackUnderlyingHoldings: false },
      calls: [send('POST', '/api/investments/underlying-tracking', { security_uuid: SECURITY, track_underlying_holdings: false })],
    },
  ],
  get_underlying_holdings: [{ args: { securityUuid: SECURITY }, calls: [get(`/api/investments/securities/${SECURITY}/underlying-holdings`)] }],
  find_underlying_exposure: [
    { args: { accountUuid: ACCOUNT }, calls: [get('/api/investments/reports/underlying-exposure', { account: ACCOUNT })] },
  ],

  // ------------------------------------------------------------------ Skills
  list_skills: [{ args: {}, calls: [] }],
  get_skill: [{ args: { name: 'classify-transactions' }, calls: [], rejects: [{ name: '../server' }, { name: 'no-such-skill' }] }],

  // -------------------------------------------------------------- Agent Chat
  get_agent_guide: [{ args: {}, responses: [CHAT_INBOX], calls: [get('/api/conversations/inbox')] }],
  get_chat_inbox: [{ args: {}, responses: [CHAT_INBOX], calls: [get('/api/conversations/inbox')] }],
  list_conversations: [
    {
      args: { view: 'all', recordType: 'transaction', recordUuid: TXN, withUuid: PERSON, search: 'Costco', page: 2, limit: 10 },
      responses: [{ conversations: [], total: 0 }],
      calls: [get('/api/conversations', { view: 'all', record_type: 'transaction', record_uuid: TXN, with: PERSON, search: 'Costco', page: '2', limit: '10' })],
      rejects: [{ view: 'mine' }, { recordType: 'tag' }, { limit: 0 }],
    },
  ],
  get_conversation: [{ args: { uuid: THREAD }, responses: [CHAT_CONVERSATION], calls: [get(`/api/conversations/${THREAD}`)] }],
  start_conversation: [
    {
      args: {
        topic: 'Costco order', body: '@Josh Kay Household or Groceries?', kind: 'question', links: [{ type: 'transaction', uuid: TXN }], idempotencyKey: 'run-1',
        cards: [{
          title: 'Costco order', subtitle: '112-1', date: DATE, url: 'https://costco.example/112-1', fields: [{ label: 'Shipped to', value: 'Home' }],
          items: [{ name: 'Paper towels', quantity: 2, amount: 21.99, note: 'Household?', transactionUuid: TXN2 }], totals: [{ label: 'Total', amount: 47.2 }],
        }],
      },
      responses: [CHAT_CONVERSATION],
      calls: [send('POST', '/api/conversations', {
        topic: 'Costco order', body: '@Josh Kay Household or Groceries?', kind: 'question', links: [{ type: 'transaction', uuid: TXN }], idempotency_key: 'run-1',
        cards: [{
          title: 'Costco order', subtitle: '112-1', date: DATE, url: 'https://costco.example/112-1', fields: [{ label: 'Shipped to', value: 'Home' }],
          items: [{ name: 'Paper towels', quantity: 2, amount: 21.99, note: 'Household?', transaction_uuid: TXN2 }], totals: [{ label: 'Total', amount: 47.2 }],
        }],
      })],
      rejects: [{ body: '' }, { kind: 'rant' }, { kind: 'summary' }],
    },
  ],
  reply_to_conversation: [
    {
      args: { uuid: THREAD, body: 'Done.', seenSeq: 4 },
      responses: [CHAT_CONVERSATION],
      calls: [send('POST', `/api/conversations/${THREAD}/messages`, { body: 'Done.', seen_seq: 4 })],
    },
  ],
  react_to_message: [
    {
      args: { uuid: THREAD, messageUuid: U(72), emoji: '👍', remove: true },
      responses: [CHAT_CONVERSATION],
      calls: [send('POST', `/api/conversations/${THREAD}/reactions`, { message_uuid: U(72), emoji: '👍', remove: true })],
    },
  ],
  mark_conversation_handled: [
    { args: { uuid: THREAD, seenSeq: 4 }, responses: [CHAT_CONVERSATION], calls: [send('POST', `/api/conversations/${THREAD}/handled`, { seen_seq: 4 })] },
  ],
  close_conversation: [
    { args: { uuid: THREAD, seenSeq: 4 }, responses: [CHAT_CONVERSATION], calls: [send('PUT', `/api/conversations/${THREAD}/closed`, { closed: true, seen_seq: 4 })] },
    { label: 'opened again', args: { uuid: THREAD, reopen: true }, responses: [CHAT_CONVERSATION], calls: [send('PUT', `/api/conversations/${THREAD}/closed`, { closed: false })] },
  ],
  log_run: [
    {
      args: {
        title: 'Daily classification', summary: 'Filed 1 of 2 new transactions.', records: [{ type: 'transaction', uuid: TXN, note: 'No receipt' }], conversationUuids: [THREAD],
        leftAlone: 'One pending charge.', worthKnowing: 'The gas bill is due Friday.', idempotencyKey: 'daily-2026-12-23',
      },
      responses: [AGENT_RUN],
      calls: [send('POST', '/api/agent-runs', {
        title: 'Daily classification', summary: 'Filed 1 of 2 new transactions.', records: [{ type: 'transaction', uuid: TXN, note: 'No receipt' }], conversations: [THREAD],
        left_alone: 'One pending charge.', worth_knowing: 'The gas bill is due Friday.', idempotency_key: 'daily-2026-12-23',
      })],
      rejects: [{ title: '' }, { records: [{ type: 'tag', uuid: TXN }] }],
    },
  ],
  list_runs: [
    {
      args: { openQuestions: true, recordType: 'transaction', recordUuid: TXN, page: 2, limit: 10 },
      responses: [{ runs: [], total: 0 }],
      calls: [get('/api/agent-runs', { open_questions: 'true', record_type: 'transaction', record_uuid: TXN, page: '2', limit: '10' })],
      rejects: [{ recordType: 'tag' }, { limit: 0 }],
    },
  ],
  get_run: [{ args: { uuid: THREAD }, responses: [AGENT_RUN], calls: [get(`/api/agent-runs/${THREAD}`)] }],

  // ----------------------------------------------------------- notifications
  get_notification_rules: [{ args: {}, calls: [get('/api/notifications/rules')] }],
  get_general_settings: [{ args: {}, calls: [get('/api/settings/general')] }],
  set_notification_rules: [
    {
      args: {
        rules: [
          { key: 'large_purchase', label: 'Large', enabled: true, sendBy: 'both', kind: 'transaction', audience: 'everyone', when: { fact: 'size', gte: 500 } },
          { key: 'weekly_digest', label: 'The week', enabled: false, sendBy: 'email', kind: 'digest', weekday: 7, hour: 18 },
        ],
      },
      calls: [send('PUT', '/api/notifications/rules', {
        rules: [
          { key: 'large_purchase', label: 'Large', enabled: true, sendBy: 'both', kind: 'transaction', audience: 'everyone', when: { fact: 'size', gte: 500 } },
          { key: 'weekly_digest', label: 'The week', enabled: false, sendBy: 'email', kind: 'digest', weekday: 7, hour: 18 },
        ],
      })],
      rejects: [{ rules: [{ key: 'x', label: 'X', enabled: true, kind: 'digest', weekday: 8, hour: 18 }] }],
    },
  ],
  get_my_notification_preferences: [{ args: {}, calls: [get('/api/notifications/preferences')] }],
  set_my_notification_preferences: [
    {
      args: { rules: [{ rule: 'over_budget', email: true, push: false }] },
      calls: [send('PUT', '/api/notifications/preferences', { rules: [{ rule: 'over_budget', email: true, push: false }] })],
      rejects: [{ rules: [] }],
    },
  ],

  // -------------------------------------------------------------- retirement
  list_household_people: [{ args: {}, calls: [get('/api/household-people')] }],
  create_household_person: [
    {
      args: { name: 'Alex', birth_date: '1980-05-01', relationship: 'self', sex: 'female', user_id: 3, sort_order: 1 },
      calls: [send('POST', '/api/household-people', { name: 'Alex', birth_date: '1980-05-01', relationship: 'self', sex: 'female', user_id: 3, sort_order: 1 })],
      rejects: [{ name: '' }, { relationship: 'cousin' }, { user_id: 0 }],
    },
  ],
  update_household_person: [
    {
      args: { uuid: PERSON, name: 'Sam', birth_date: '1982-02-03', relationship: 'spouse', sex: null, user_id: null, sort_order: 2 },
      calls: [send('PUT', `/api/household-people/${PERSON}`, { name: 'Sam', birth_date: '1982-02-03', relationship: 'spouse', sex: null, user_id: null, sort_order: 2 })],
    },
    {
      label: 'a former spouse, and a child still in high school',
      args: { uuid: PERSON, in_high_school: false, former_spouse: { benefit_at_fra: 2400.5, birth_date: '1960-01-15', marriage_years: 12, divorce_date: '2010-04-01', death_date: null } },
      calls: [send('PUT', `/api/household-people/${PERSON}`, { in_high_school: false, former_spouse: { benefit_at_fra: 2400.5, birth_date: '1960-01-15', marriage_years: 12, divorce_date: '2010-04-01', death_date: null } })],
      rejects: [{ former_spouse: { benefit_at_fra: 1, birth_date: '1960-01-15', marriage_years: 101 } }],
    },
    { label: 'the former spouse removed', args: { uuid: PERSON, former_spouse: null }, calls: [send('PUT', `/api/household-people/${PERSON}`, { former_spouse: null })] },
  ],
  delete_household_person: [{ args: { uuid: PERSON }, calls: [send('DELETE', `/api/household-people/${PERSON}`)] }],
  upload_social_security_statement: [
    {
      args: { uuid: PERSON, xml: '<osss:OnlineSocialSecurityStatementData/>' },
      calls: [send('POST', `/api/household-people/${PERSON}/social-security-statement`, { xml: '<osss:OnlineSocialSecurityStatementData/>' })],
      rejects: [{ xml: '' }, { xml: undefined }, { xml: 'x'.repeat(1024 * 1024 + 1) }],
    },
  ],
  get_social_security_statement: [{ args: { uuid: PERSON }, calls: [get(`/api/household-people/${PERSON}/social-security-statement`)] }],
  delete_social_security_statement: [{ args: { uuid: PERSON }, calls: [send('DELETE', `/api/household-people/${PERSON}/social-security-statement`)] }],
  list_retirement_plans: [{ args: {}, calls: [get('/api/retirement/plans')] }],
  create_retirement_plan: [
    { label: 'the base plan', args: { name: 'Our plan', notes: 'n' }, calls: [send('POST', '/api/retirement/plans', { name: 'Our plan', notes: 'n' })] },
    {
      label: 'a scenario',
      args: { name: 'Retire early', parent_plan_uuid: PLAN },
      calls: [send('POST', '/api/retirement/plans', { name: 'Retire early', parent_plan_uuid: PLAN })],
      rejects: [{ name: '' }],
    },
    {
      label: 'a duplicate of a scenario',
      args: { name: 'Copy', parent_plan_uuid: PLAN, copy_from_plan_uuid: SCENARIO },
      calls: [send('POST', '/api/retirement/plans', { name: 'Copy', parent_plan_uuid: PLAN, copy_from_plan_uuid: SCENARIO })],
      rejects: [{ copy_from_plan_uuid: 'not-a-uuid' }],
    },
  ],
  update_retirement_plan: [
    {
      label: 'merges the settings sent over the stored ones, as of when it read them',
      args: { uuid: SCENARIO, name: 'Later', settings: { ss_cut: { percent: 30 }, spending_curve: 'smile' } },
      responses: [
        {
          base: { uuid: PLAN, settings: { inflation_percent: 2.4 }, updated_at: '2026-11-17T10:00:00.000Z' },
          scenarios: [{ uuid: SCENARIO, settings: { ss_cut: { enabled: true }, inflation_percent: 3 }, updated_at: '2026-11-17T11:30:00.123Z' }],
        },
        { ok: true },
      ],
      calls: [
        get('/api/retirement/plans'),
        send('PUT', `/api/retirement/plans/${SCENARIO}`, {
          name: 'Later',
          settings: { ss_cut: { enabled: true, percent: 30 }, inflation_percent: 3, spending_curve: 'smile' },
          if_updated_at: '2026-11-17T11:30:00.123Z',
        }),
      ],
    },
    {
      label: 'replaces them',
      args: { uuid: SCENARIO, settings: { inflation_percent: 3 }, settings_mode: 'replace' },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}`, { settings: { inflation_percent: 3 } })],
    },
    {
      label: 'the tax mode, a state rate and the gains share',
      args: { uuid: SCENARIO, settings: { tax_mode: 'flat', state_tax_percent: 4.5, taxable_gains_share_percent: 40 }, settings_mode: 'replace' },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}`, { settings: { tax_mode: 'flat', state_tax_percent: 4.5, taxable_gains_share_percent: 40 } })],
    },
    {
      label: 'name and notes alone',
      args: { uuid: PLAN, notes: null },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}`, { notes: null })],
    },
    {
      label: 'a plan that is not there',
      args: { uuid: PLAN, settings: { inflation_percent: 3 } },
      responses: [{ base: null, scenarios: [] }],
      calls: [get('/api/retirement/plans')],
      error: /No retirement plan/,
    },
  ],
  delete_retirement_plan: [{ args: { uuid: SCENARIO }, calls: [send('DELETE', `/api/retirement/scenarios/${SCENARIO}`)] }],
  get_retirement_plan_model: [{ args: { uuid: SCENARIO }, calls: [get(`/api/retirement/plans/${SCENARIO}/model`)] }],
  get_retirement_claiming_suggestions: [{ args: { uuid: PLAN }, calls: [get(`/api/retirement/plans/${PLAN}/claiming`)] }],
  get_retirement_projection: [
    { args: { uuid: PLAN }, calls: [get(`/api/retirement/plans/${PLAN}/projection`)] },
    { label: 'every year', args: { uuid: PLAN, detail: 'years' }, calls: [get(`/api/retirement/plans/${PLAN}/projection`, { detail: 'years' })], rejects: [{ detail: 'all' }] },
    {
      label: 'with the market simulation',
      args: { uuid: PLAN, simulate: true, paths: 500, seed: 42 },
      calls: [get(`/api/retirement/plans/${PLAN}/projection`, { simulate: 'true', paths: '500', seed: '42' })],
      rejects: [{ paths: 99 }, { paths: 2001 }, { seed: 0 }, { paths: 150.5 }],
    },
  ],
  set_retirement_plan_person: [
    {
      args: {
        plan_uuid: PLAN, person_uuid: PERSON, retirement_age_months: 798, annual_salary: 95000.5, salary_growth_percent: 1.25,
        ss_benefit_at_fra: 2400, ss_claim_age_months: 804, planning_age_years: 95, in_plan: false,
      },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/people/${PERSON}`, {
        in_plan: false, retirement_age_months: 798, annual_salary: 95000.5, salary_growth_percent: 1.25, ss_benefit_at_fra: 2400, ss_claim_age_months: 804, planning_age_years: 95,
      })],
      rejects: [{ ss_claim_age_months: 700 }, { ss_claim_age_months: 841 }, { planning_age_years: 49 }, { retirement_age_months: 66.5 }],
    },
    {
      label: 'already retired, no Social Security',
      args: { plan_uuid: SCENARIO, person_uuid: PERSON, retirement_age_months: null, ss_benefit_at_fra: null, ss_claim_age_months: null },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/people/${PERSON}`, { retirement_age_months: null, ss_benefit_at_fra: null, ss_claim_age_months: null })],
    },
    {
      label: 'a scenario of an early death',
      args: { plan_uuid: SCENARIO, person_uuid: PERSON, death_age_years: 72 },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/people/${PERSON}`, { death_age_years: 72 })],
      rejects: [{ death_age_years: 121 }, { death_age_years: 72.5 }],
    },
    {
      label: 'a benefit in payment and the plan’s healthcare for them',
      args: { plan_uuid: PLAN, person_uuid: PERSON, ss_benefit_in_payment: 1850.25, healthcare_included: true, healthcare_pre65_monthly: 910, healthcare_medicare_monthly: null },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/people/${PERSON}`, { ss_benefit_in_payment: 1850.25, healthcare_included: true, healthcare_pre65_monthly: 910, healthcare_medicare_monthly: null })],
      rejects: [{ healthcare_pre65_monthly: 'lots' }],
    },
    {
      label: 'the death age back to the planning age',
      args: { plan_uuid: SCENARIO, person_uuid: PERSON, death_age_years: null },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/people/${PERSON}`, { death_age_years: null })],
    },
    {
      label: 'a survivor claim age and the dates the figures were set',
      args: { plan_uuid: PLAN, person_uuid: PERSON, ss_survivor_claim_age_months: 720, salary_as_of: '2026-05-01', ss_benefit_as_of: null, healthcare_cover_until_age: 25 },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/people/${PERSON}`, { ss_survivor_claim_age_months: 720, salary_as_of: '2026-05-01', ss_benefit_as_of: null, healthcare_cover_until_age: 25 })],
      rejects: [{ ss_survivor_claim_age_months: 719 }, { ss_survivor_claim_age_months: 841 }, { salary_as_of: '2026-13-01' }, { healthcare_cover_until_age: 31 }, { healthcare_cover_until_age: -1 }],
    },
  ],
  reset_retirement_plan_person: [
    { args: { plan_uuid: SCENARIO, person_uuid: PERSON }, calls: [send('DELETE', `/api/retirement/plans/${SCENARIO}/people/${PERSON}`)] },
    {
      label: 'some fields back to the base',
      args: { plan_uuid: SCENARIO, person_uuid: PERSON, fields: ['in_plan', 'annual_salary'] },
      calls: [{ method: 'DELETE', path: `/api/retirement/plans/${SCENARIO}/people/${PERSON}`, query: { fields: 'in_plan,annual_salary' } }],
      // Fields that name nothing never become a reset of the whole row (no fields sent).
      rejects: [{ fields: [] }, { fields: ['  '] }, { fields: ' , ' }, { fields: '' }],
    },
    {
      label: 'fields as one text',
      args: { plan_uuid: SCENARIO, person_uuid: PERSON, fields: 'retirement_age_months, planning_age_years' },
      calls: [{ method: 'DELETE', path: `/api/retirement/plans/${SCENARIO}/people/${PERSON}`, query: { fields: 'retirement_age_months,planning_age_years' } }],
    },
    { label: 'a field the row doesn’t have', args: { plan_uuid: SCENARIO, person_uuid: PERSON, fields: ['salary'] }, calls: [], error: /not a field of this row/ },
  ],
  set_retirement_account_settings: [
    {
      args: {
        plan_uuid: PLAN, account_uuid: ACCOUNT, included: true, annual_contribution: 23000, annual_employer_contribution: 4500.25,
        contribution_split: { traditional: 60, roth: 40 }, employer_contribution_treatment: 'roth', expected_return_percent: 5.5,
      },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/accounts/${ACCOUNT}`, {
        included: true, annual_contribution: 23000, annual_employer_contribution: 4500.25, contribution_split: { traditional: 60, roth: 40 },
        employer_contribution_treatment: 'roth', expected_return_percent: 5.5,
      })],
      rejects: [
        { employer_contribution_treatment: 'hsa' },
        { contribution_split: { roth: 50, bitcoin: 50 } },
        { contribution_split: { traditional: null, roth: 100 } },
        { contribution_split: { traditional: '', roth: 100 } },
        { contribution_split: { traditional: false, roth: 100 } },
        { contribution_split: { traditional: [], roth: 100 } },
        // The mix moved to the account: refused, not dropped.
        { stock_percent: 60 },
        { bond_percent: null },
        { cash_percent: '10' },
      ],
    },
    {
      label: 'after-tax money, converted to Roth, and a contribution split of one part',
      args: { plan_uuid: PLAN, account_uuid: ACCOUNT, annual_after_tax_contribution: 40300, after_tax_to_roth: true, contribution_split: { roth: 100 } },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/accounts/${ACCOUNT}`, { annual_after_tax_contribution: 40300, after_tax_to_roth: true, contribution_split: { roth: 100 } })],
      rejects: [{ after_tax_to_roth: 'perhaps' }],
    },
    {
      label: 'the day the contributions were set',
      args: { plan_uuid: PLAN, account_uuid: ACCOUNT, contributions_as_of: '2026-01-15' },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/accounts/${ACCOUNT}`, { contributions_as_of: '2026-01-15' })],
      rejects: [{ contributions_as_of: 'last year' }],
    },
    {
      label: 'a percent of salary and a match',
      args: { plan_uuid: PLAN, account_uuid: ACCOUNT, contribution_percent: 8, employer_match_percent: 50, employer_match_limit_percent: 6 },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/accounts/${ACCOUNT}`, { contribution_percent: 8, employer_match_percent: 50, employer_match_limit_percent: 6 })],
    },
    {
      label: 'back to the account split and the return set',
      args: { plan_uuid: SCENARIO, account_uuid: ACCOUNT, contribution_split: null, expected_return_percent: null },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/accounts/${ACCOUNT}`, { contribution_split: null, expected_return_percent: null })],
    },
  ],
  reset_retirement_account_settings: [
    { args: { plan_uuid: SCENARIO, account_uuid: ACCOUNT }, calls: [send('DELETE', `/api/retirement/plans/${SCENARIO}/accounts/${ACCOUNT}`)] },
    {
      label: 'some fields back to the base',
      args: { plan_uuid: SCENARIO, account_uuid: ACCOUNT, fields: ['included'] },
      calls: [{ method: 'DELETE', path: `/api/retirement/plans/${SCENARIO}/accounts/${ACCOUNT}`, query: { fields: 'included' } }],
    },
  ],
  set_account_retirement_facts: [
    {
      label: 'a mixed account',
      args: { account_uuid: ACCOUNT, tax_treatment: 'mixed', owner_person_id: 4, tax_split: { traditional: 55, roth: 35, taxable: 10 }, tax_split_as_of: '2026-09-30' },
      calls: [send('PUT', `/api/accounts/${ACCOUNT}/retirement`, {
        tax_treatment: 'mixed', owner_person_id: 4, tax_split: { traditional: 55, roth: 35, taxable: 10 }, tax_split_as_of: '2026-09-30',
      })],
      rejects: [
        { tax_treatment: 'bitcoin' },
        { owner_person_id: 0 },
        { tax_split: { traditional: 55, roth: 35, taxable: null } },
        { tax_split: { traditional: 55, roth: 45, taxable: '' } },
        { tax_split: { traditional: 55, roth: 45, taxable: true } },
      ],
    },
    {
      label: 'off mixed, the split cleared with it',
      args: { account_uuid: ACCOUNT, tax_treatment: 'roth', tax_split: null, tax_split_as_of: null, owner_person_id: null },
      calls: [send('PUT', `/api/accounts/${ACCOUNT}/retirement`, { tax_treatment: 'roth', tax_split: null, tax_split_as_of: null, owner_person_id: null })],
    },
    {
      label: 'the mix from a statement, the look-through off',
      args: { account_uuid: ACCOUNT, asset_mix: { stock: 62.5, bond: 32.5, cash: 5 }, asset_mix_as_of: '2026-10-31', use_look_through: false },
      calls: [send('PUT', `/api/accounts/${ACCOUNT}/retirement`, { asset_mix: { stock: 62.5, bond: 32.5, cash: 5 }, asset_mix_as_of: '2026-10-31', use_look_through: false })],
      rejects: [
        { asset_mix: { stock: 60, bond: 40 } },
        { asset_mix: { stock: 60, bond: 30, cash: 10, gold: 0 } },
        { asset_mix_as_of: '31/10/2026' },
        // A part is a number or decimal text: never null, '', a boolean or an array read as 0.
        { asset_mix: { stock: 100, bond: null, cash: 0 } },
        { asset_mix: { stock: 100, bond: '', cash: 0 } },
        { asset_mix: { stock: 100, bond: false, cash: 0 } },
        { asset_mix: { stock: 100, bond: [], cash: 0 } },
        { asset_mix: { stock: '100%', bond: 0, cash: 0 } },
      ],
    },
    {
      label: 'the look-through on, the mix cleared',
      args: { account_uuid: ACCOUNT, use_look_through: true, asset_mix: null, asset_mix_as_of: null },
      calls: [send('PUT', `/api/accounts/${ACCOUNT}/retirement`, { use_look_through: true, asset_mix: null, asset_mix_as_of: null })],
    },
  ],
  set_retirement_spending_fate: [
    {
      label: 'changes at a person’s age',
      args: {
        plan_uuid: PLAN, budget_item_uuid: ITEM, fate: 'changes', amount_basis: 'custom', custom_monthly_amount: 450.5, change_percent: -30,
        milestone_kind: 'person_age', milestone_person_id: 4, milestone_age_years: 70, milestone_date: null, inflation_class: 'healthcare', follows_curve: false,
      },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/spending/${ITEM}`, {
        fate: 'changes', amount_basis: 'custom', custom_monthly_amount: 450.5, change_percent: -30, milestone_kind: 'person_age',
        milestone_person_id: 4, milestone_age_years: 70, milestone_date: null, inflation_class: 'healthcare', follows_curve: false,
      })],
      rejects: [{ fate: 'vanishes' }, { milestone_age_years: 121 }],
    },
    {
      label: 'ends when a loan is paid off, its one-offs counted',
      args: { plan_uuid: PLAN, budget_item_uuid: ITEM, fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: ACCOUNT, include_one_offs: true },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/spending/${ITEM}`, { fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: ACCOUNT, include_one_offs: true })],
      rejects: [{ milestone_kind: 'payday' }],
    },
    {
      label: 'ends on a date',
      args: { plan_uuid: SCENARIO, budget_item_uuid: ITEM, fate: 'ends', milestone_kind: 'date', milestone_date: '2040-01-01' },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/spending/${ITEM}`, { fate: 'ends', milestone_kind: 'date', milestone_date: '2040-01-01' })],
    },
  ],
  reset_retirement_spending_fate: [
    { args: { plan_uuid: SCENARIO, budget_item_uuid: ITEM }, calls: [send('DELETE', `/api/retirement/plans/${SCENARIO}/spending/${ITEM}`)] },
    {
      label: 'some fields back to the base, the loan by its API name',
      args: { plan_uuid: SCENARIO, budget_item_uuid: ITEM, fields: ['milestone_account_uuid', 'inflation_class'] },
      calls: [{ method: 'DELETE', path: `/api/retirement/plans/${SCENARIO}/spending/${ITEM}`, query: { fields: 'milestone_account_uuid,inflation_class' } }],
    },
  ],
  set_retirement_spending_fates: [
    {
      label: 'one fate for two items',
      args: {
        plan_uuid: PLAN, budget_item_uuids: [ITEM, ITEM2], fate: 'changes', change_percent: -25.5, milestone_kind: 'person_age',
        milestone_person_id: 4, milestone_age_years: 70, inflation_class: 'healthcare', follows_curve: true,
      },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/spending`, {
        budget_item_uuids: [ITEM, ITEM2], fate: 'changes', change_percent: -25.5, milestone_kind: 'person_age',
        milestone_person_id: 4, milestone_age_years: 70, inflation_class: 'healthcare', follows_curve: true,
      })],
      rejects: [{ budget_item_uuids: [] }, { fate: 'vanishes' }],
    },
    {
      label: 'a custom amount in a scenario',
      args: { plan_uuid: SCENARIO, budget_item_uuids: [ITEM], amount_basis: 'custom', custom_monthly_amount: 120 },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/spending`, { budget_item_uuids: [ITEM], amount_basis: 'custom', custom_monthly_amount: 120 })],
    },
    {
      label: 'two items that end when a loan is paid off',
      args: { plan_uuid: PLAN, budget_item_uuids: [ITEM, ITEM2], fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: ACCOUNT },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/spending`, { budget_item_uuids: [ITEM, ITEM2], fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: ACCOUNT })],
    },
  ],
  reset_retirement_spending_fates: [
    {
      args: { plan_uuid: SCENARIO, budget_item_uuids: [ITEM, ITEM2] },
      calls: [send('POST', `/api/retirement/plans/${SCENARIO}/spending/reset`, { budget_item_uuids: [ITEM, ITEM2] })],
      rejects: [{ budget_item_uuids: [] }],
    },
  ],
  list_retirement_cash_flows: [{ args: { plan_uuid: PLAN }, calls: [get(`/api/retirement/plans/${PLAN}/cash-flows`)] }],
  create_retirement_cash_flow: [
    {
      label: 'a pension from an age',
      args: {
        plan_uuid: PLAN, name: 'Pension', direction: 'income', kind: 'pension', amount: 1800.5, frequency: 'monthly', every_n_years: null,
        start_kind: 'person_age', start_person_id: 4, start_age_years: 65, start_date: null,
        end_kind: 'date', end_person_id: null, end_age_years: null, end_date: '2060-12-31',
        inflation_class: 'none', cola_percent: 1.5, essential: true, owner_person_id: 4, taxable: true,
      },
      calls: [send('POST', `/api/retirement/plans/${PLAN}/cash-flows`, {
        name: 'Pension', direction: 'income', kind: 'pension', amount: 1800.5, frequency: 'monthly', every_n_years: null,
        start_kind: 'person_age', start_person_id: 4, start_age_years: 65, start_date: null,
        end_kind: 'date', end_person_id: null, end_age_years: null, end_date: '2060-12-31',
        inflation_class: 'none', cola_percent: 1.5, essential: true, owner_person_id: 4, taxable: true,
      })],
      rejects: [{ direction: 'sideways' }, { every_n_years: 0 }, { start_person_id: -1 }],
    },
    {
      label: 'a joint-and-survivor pension',
      args: { plan_uuid: PLAN, name: 'Joint pension', direction: 'income', kind: 'pension', amount: 1200, frequency: 'monthly', owner_person_id: 4, survivor_percent: 50 },
      calls: [send('POST', `/api/retirement/plans/${PLAN}/cash-flows`, {
        name: 'Joint pension', direction: 'income', kind: 'pension', amount: 1200, frequency: 'monthly', owner_person_id: 4, survivor_percent: 50,
      })],
    },
    {
      label: 'a scenario that leaves a base flow out',
      args: { plan_uuid: SCENARIO, overrides_cash_flow_id: 12, excluded: true },
      calls: [send('POST', `/api/retirement/plans/${SCENARIO}/cash-flows`, { overrides_cash_flow_id: 12, excluded: true })],
    },
    {
      label: 'a roof every 20 years from a date',
      args: { plan_uuid: PLAN, name: 'Roof', direction: 'expense', kind: 'expense', amount: '15000', frequency: 'once', every_n_years: 20, start_kind: 'date', start_date: '2030-06-01', end_kind: 'never' },
      calls: [send('POST', `/api/retirement/plans/${PLAN}/cash-flows`, {
        name: 'Roof', direction: 'expense', kind: 'expense', amount: '15000', frequency: 'once', every_n_years: 20, start_kind: 'date', start_date: '2030-06-01', end_kind: 'never',
      })],
    },
  ],
  update_retirement_cash_flow: [
    {
      args: { plan_uuid: SCENARIO, cash_flow_uuid: FLOW, amount: 2000, end_kind: 'retirement', end_person_id: 5, end_age_years: null, excluded: false },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/cash-flows/${FLOW}`, { amount: 2000, end_kind: 'retirement', end_person_id: 5, end_age_years: null, excluded: false })],
    },
    {
      label: 'from an age, every 5 years, with a raise',
      args: { plan_uuid: PLAN, cash_flow_uuid: FLOW, frequency: 'annual', every_n_years: 5, start_kind: 'person_age', start_person_id: 4, start_age_years: 60, cola_percent: 2, owner_person_id: 4 },
      calls: [send('PUT', `/api/retirement/plans/${PLAN}/cash-flows/${FLOW}`, {
        frequency: 'annual', every_n_years: 5, start_kind: 'person_age', start_person_id: 4, start_age_years: 60, cola_percent: 2, owner_person_id: 4,
      })],
    },
    {
      label: 'a survivor share in a scenario',
      args: { plan_uuid: SCENARIO, cash_flow_uuid: FLOW, survivor_percent: '66.67' },
      calls: [send('PUT', `/api/retirement/plans/${SCENARIO}/cash-flows/${FLOW}`, { survivor_percent: '66.67' })],
    },
  ],
  delete_retirement_cash_flow: [
    { args: { plan_uuid: SCENARIO, cash_flow_uuid: FLOW }, calls: [send('DELETE', `/api/retirement/plans/${SCENARIO}/cash-flows/${FLOW}`)] },
    {
      label: 'some fields of a change back to the base flow',
      args: { plan_uuid: SCENARIO, cash_flow_uuid: FLOW, fields: ['amount', 'start_kind'] },
      calls: [{ method: 'DELETE', path: `/api/retirement/plans/${SCENARIO}/cash-flows/${FLOW}`, query: { fields: 'amount,start_kind' } }],
    },
  ],
  // ---------------------------------------------------------------- paychecks
  list_paychecks: [
    { args: {}, calls: [get('/api/paychecks')] },
    {
      label: 'a person’s from an employer, unlinked, a page',
      args: { personUuid: PERSON, employerUuid: EMPLOYER, from: '2026-01-01', to: DATE, unlinked: true, page: 2, limit: 50 },
      calls: [get('/api/paychecks', { person: PERSON, employer: EMPLOYER, from: '2026-01-01', to: DATE, unlinked: 'true', page: '2', limit: '50' })],
      rejects: [{ limit: 201 }, { from: 'January' }],
    },
  ],
  get_paycheck: [{ args: { uuid: PAYCHECK }, calls: [get(`/api/paychecks/${PAYCHECK}`)] }],
  get_paycheck_summary: [
    { args: {}, calls: [get('/api/paychecks/summary')] },
    {
      label: 'by year, for a person and an employer',
      args: { period: 'year', personUuid: PERSON, employerUuid: EMPLOYER, from: '2024-01-01', to: DATE },
      calls: [get('/api/paychecks/summary', { period: 'year', person: PERSON, employer: EMPLOYER, from: '2024-01-01', to: DATE })],
      rejects: [{ period: 'week' }],
    },
  ],
  list_paycheck_categories: [{ args: {}, calls: [get('/api/paycheck-categories')] }],
  create_paycheck_group: [
    {
      args: { name: 'Stipends', effect: 'adds_to_gross' },
      calls: [send('POST', '/api/paycheck-categories', { name: 'Stipends', effect: 'adds_to_gross' })],
      rejects: [{ effect: 'earnings' }, { name: '' }],
    },
  ],
  create_paycheck_category: [
    {
      label: 'with its treatment and what it counts as',
      args: { name: 'Pension', group_uuid: PAYCHECK_GROUP, tax_treatment: 'pre_tax', counts_as: 'pretax_retirement_deferral' },
      calls: [send('POST', '/api/paycheck-categories', { name: 'Pension', group_uuid: PAYCHECK_GROUP, tax_treatment: 'pre_tax', counts_as: 'pretax_retirement_deferral' })],
      rejects: [{ tax_treatment: 'roth' }, { counts_as: 'pension' }],
    },
    {
      label: 'counting as nothing',
      args: { name: 'Ohio', group_uuid: PAYCHECK_GROUP, tax_treatment: null, counts_as: null },
      calls: [send('POST', '/api/paycheck-categories', { name: 'Ohio', group_uuid: PAYCHECK_GROUP, tax_treatment: null, counts_as: null })],
    },
  ],
  update_paycheck_group: [
    {
      args: { uuid: PAYCHECK_GROUP, name: 'Pay', effect: 'adds_to_gross' },
      calls: [send('PUT', `/api/paycheck-categories/${PAYCHECK_GROUP}`, { name: 'Pay', effect: 'adds_to_gross' })],
      rejects: [{ effect: 'deductions' }],
    },
  ],
  update_paycheck_category: [
    {
      label: 'moved to another group, counting as nothing',
      args: { uuid: PAYCHECK_CATEGORY, group_uuid: PAYCHECK_GROUP, counts_as: null },
      calls: [send('PUT', `/api/paycheck-categories/${PAYCHECK_CATEGORY}`, { group_uuid: PAYCHECK_GROUP, counts_as: null })],
    },
    {
      label: 'renamed, with a treatment',
      args: { uuid: PAYCHECK_CATEGORY, name: 'Anthem PPO', tax_treatment: 'pre_tax', counts_as: 'health_premium' },
      calls: [send('PUT', `/api/paycheck-categories/${PAYCHECK_CATEGORY}`, { name: 'Anthem PPO', tax_treatment: 'pre_tax', counts_as: 'health_premium' })],
    },
  ],
  delete_paycheck_category: [{ args: { uuid: PAYCHECK_CATEGORY }, calls: [send('DELETE', `/api/paycheck-categories/${PAYCHECK_CATEGORY}`)] }],
  merge_paycheck_categories: [
    {
      args: { uuid: PAYCHECK_CATEGORY, into_uuid: PAYCHECK_CATEGORY2 },
      calls: [send('POST', `/api/paycheck-categories/${PAYCHECK_CATEGORY}/merge`, { into_uuid: PAYCHECK_CATEGORY2 })],
    },
  ],
  reorder_paycheck_categories: [
    {
      args: { uuids: [PAYCHECK_CATEGORY2, PAYCHECK_CATEGORY] },
      calls: [send('PUT', '/api/paycheck-categories/order', { uuids: [PAYCHECK_CATEGORY2, PAYCHECK_CATEGORY] })],
      rejects: [{ uuids: [] }],
    },
  ],
  restore_paycheck_category_defaults: [{ args: {}, calls: [send('POST', '/api/paycheck-categories/restore-defaults', {})] }],
  list_employers: [
    { args: {}, calls: [get('/api/employers')] },
    { label: 'the archived ones too', args: { includeArchived: true }, calls: [get('/api/employers', { include_archived: 'true' })] },
  ],
  create_employer: [
    {
      args: { name: 'Acme Corp', notes: 'Biweekly' },
      calls: [send('POST', '/api/employers', { name: 'Acme Corp', notes: 'Biweekly' })],
      rejects: [{ name: '' }],
    },
    {
      label: 'with its EIN, from a W-2',
      args: { name: 'Acme Corp', ein: '12-3456789' },
      calls: [send('POST', '/api/employers', { name: 'Acme Corp', ein: '12-3456789' })],
      rejects: [{ ein: '12-3456789-0' }],
    },
  ],
  update_employer: [
    {
      label: 'sets its EIN from a W-2',
      args: { uuid: EMPLOYER, ein: '12-3456789' },
      calls: [send('PUT', `/api/employers/${EMPLOYER}`, { ein: '12-3456789' })],
      rejects: [{ uuid: EMPLOYER, ein: '12-3456789-0' }, { uuid: EMPLOYER, name: '' }],
    },
    {
      label: 'renames it and clears its EIN',
      args: { uuid: EMPLOYER, name: 'Acme Payroll', ein: null },
      calls: [send('PUT', `/api/employers/${EMPLOYER}`, { name: 'Acme Payroll', ein: null })],
    },
  ],
  list_paycheck_category_rules: [
    { args: {}, calls: [get('/api/paycheck-category-rules')] },
    { label: 'an employer’s', args: { employerUuid: EMPLOYER }, calls: [get('/api/paycheck-category-rules', { employer: EMPLOYER })] },
  ],
  create_paycheck_category_rule: [
    {
      args: { employer_uuid: EMPLOYER, description: 'MED PRETAX', category_uuid: PAYCHECK_CATEGORY },
      calls: [send('POST', '/api/paycheck-category-rules', { employer_uuid: EMPLOYER, description: 'MED PRETAX', category_uuid: PAYCHECK_CATEGORY })],
      rejects: [{ category_uuid: undefined }],
    },
  ],
  update_paycheck_category_rule: [
    {
      args: { uuid: PAYCHECK_RULE, category_uuid: PAYCHECK_CATEGORY2 },
      calls: [send('PUT', `/api/paycheck-category-rules/${PAYCHECK_RULE}`, { category_uuid: PAYCHECK_CATEGORY2 })],
      rejects: [{ category_uuid: undefined }],
    },
  ],
  delete_paycheck_category_rule: [{ args: { uuid: PAYCHECK_RULE }, calls: [send('DELETE', `/api/paycheck-category-rules/${PAYCHECK_RULE}`)] }],
  create_paychecks: [
    {
      args: {
        paychecks: [
          {
            person_uuid: PERSON,
            employer_uuid: EMPLOYER,
            pay_date: '2026-06-15',
            period_start: '2026-06-01',
            period_end: '2026-06-14',
            sequence: 1,
            gross_pay: '3000.00',
            net_pay: 2150.5,
            line_items: [
              { category_uuid: PAYCHECK_CATEGORY2, description: 'REGULAR', amount: '3000.00', ytd_amount: '36000.00', hours: '80.00', rate: '37.5000' },
              { category_uuid: PAYCHECK_CATEGORY3, description: 'FED WH', amount: '-450.00' },
              { category_uuid: PAYCHECK_CATEGORY, description: 'MED PRETAX', amount: -399.5 },
              { category_uuid: PAYCHECK_CATEGORY4, description: 'ER MATCH', amount: '120.00' },
            ],
            deposit_transaction_uuids: [TXN, TXN2],
          },
        ],
      },
      calls: [
        send('POST', '/api/paychecks/bulk', {
          paychecks: [
            {
              person_uuid: PERSON,
              employer_uuid: EMPLOYER,
              pay_date: '2026-06-15',
              period_start: '2026-06-01',
              period_end: '2026-06-14',
              sequence: 1,
              gross_pay: '3000.00',
              net_pay: 2150.5,
              line_items: [
                { category_uuid: PAYCHECK_CATEGORY2, description: 'REGULAR', amount: '3000.00', ytd_amount: '36000.00', hours: '80.00', rate: '37.5000' },
                { category_uuid: PAYCHECK_CATEGORY3, description: 'FED WH', amount: '-450.00' },
                { category_uuid: PAYCHECK_CATEGORY, description: 'MED PRETAX', amount: -399.5 },
                { category_uuid: PAYCHECK_CATEGORY4, description: 'ER MATCH', amount: '120.00' },
              ],
              deposit_transaction_uuids: [TXN, TXN2],
            },
          ],
        }),
      ],
      rejects: [{ paychecks: [] }],
    },
  ],
  update_paycheck: [
    {
      args: {
        uuid: PAYCHECK, person_uuid: PERSON, employer_uuid: EMPLOYER, pay_date: '2026-06-15', sequence: 2, gross_pay: '500.00', net_pay: '400.00', notes: null,
        line_items: [{ category_uuid: PAYCHECK_CATEGORY2, description: 'BONUS', amount: '500.00' }, { category_uuid: PAYCHECK_CATEGORY3, description: 'FED WH', amount: '-100.00' }],
      },
      calls: [send('PUT', `/api/paychecks/${PAYCHECK}`, {
        person_uuid: PERSON, employer_uuid: EMPLOYER, pay_date: '2026-06-15', sequence: 2, gross_pay: '500.00', net_pay: '400.00', notes: null,
        line_items: [{ category_uuid: PAYCHECK_CATEGORY2, description: 'BONUS', amount: '500.00' }, { category_uuid: PAYCHECK_CATEGORY3, description: 'FED WH', amount: '-100.00' }],
      })],
      rejects: [{ sequence: 0 }, { sequence: 100 }, { pay_date: '2026-02-30' }, { line_items: [] }],
    },
    {
      label: 'without a sequence: the paycheck keeps its own',
      args: { uuid: PAYCHECK, person_uuid: PERSON, employer_uuid: EMPLOYER, pay_date: '2026-06-15', gross_pay: 500, net_pay: 500, line_items: [{ category_uuid: PAYCHECK_CATEGORY2, amount: 500 }] },
      calls: [send('PUT', `/api/paychecks/${PAYCHECK}`, { person_uuid: PERSON, employer_uuid: EMPLOYER, pay_date: '2026-06-15', gross_pay: 500, net_pay: 500, line_items: [{ category_uuid: PAYCHECK_CATEGORY2, amount: 500 }] })],
    },
  ],
  add_paycheck_line_items: [
    {
      args: { uuid: PAYCHECK, line_items: [{ category_uuid: PAYCHECK_CATEGORY, description: 'DENTAL', amount: '-12.34' }], gross_pay: '3000.00', net_pay: '2138.16' },
      calls: [send('POST', `/api/paychecks/${PAYCHECK}/line-items`, { line_items: [{ category_uuid: PAYCHECK_CATEGORY, description: 'DENTAL', amount: '-12.34' }], gross_pay: '3000.00', net_pay: '2138.16' })],
    },
  ],
  replace_paycheck_line_items: [
    {
      args: { uuid: PAYCHECK, line_items: [{ category_uuid: PAYCHECK_CATEGORY2, amount: 1000 }], gross_pay: 1000, net_pay: 1000 },
      calls: [send('PUT', `/api/paychecks/${PAYCHECK}/line-items`, { line_items: [{ category_uuid: PAYCHECK_CATEGORY2, amount: 1000 }], gross_pay: 1000, net_pay: 1000 })],
      rejects: [{ line_items: [{ amount: 1000 }] }],
    },
  ],
  link_paycheck_deposits: [
    { args: { uuid: PAYCHECK, transactionUuids: [TXN, TXN2] }, calls: [send('PUT', `/api/paychecks/${PAYCHECK}/deposits`, { transaction_uuids: [TXN, TXN2] })] },
    { label: 'unlinks them all', args: { uuid: PAYCHECK, transactionUuids: [] }, calls: [send('PUT', `/api/paychecks/${PAYCHECK}/deposits`, { transaction_uuids: [] })] },
  ],
  delete_paycheck: [{ args: { uuid: PAYCHECK }, calls: [send('DELETE', `/api/paychecks/${PAYCHECK}`)] }],
  attach_paycheck_document: [
    {
      args: { uuid: PAYCHECK, file_name: 'stub-2026-06-15.pdf', content_base64: 'JVBERi0xLjQK', notes: 'June 15' },
      calls: [send('POST', `/api/paychecks/${PAYCHECK}/attachments/base64`, { file_name: 'stub-2026-06-15.pdf', content_base64: 'JVBERi0xLjQK', notes: 'June 15' })],
      rejects: [{ content_base64: '' }, { file_name: '' }],
    },
  ],
  // ---------------------------------------------------------------- W-2s
  // ---------------------------------------------------------------- Store orders
  list_stores: [{ args: {}, calls: [get('/api/stores')] }],
  create_store: [
    { args: { name: 'Shop', order_link: 'https://shop.example/{order_number}', merchant_uuids: [MERCHANT] }, calls: [send('POST', '/api/stores', { name: 'Shop', order_link: 'https://shop.example/{order_number}', merchant_uuids: [MERCHANT] })] },
  ],
  update_store: [{ args: { uuid: STORE, order_link: null, merchant_uuids: [MERCHANT] }, calls: [send('PUT', `/api/stores/${STORE}`, { order_link: null, merchant_uuids: [MERCHANT] })] }],
  import_orders: [
    {
      args: {
        store_uuid: STORE,
        orders: [
          {
            order_number: 'A-1',
            order_date: '2026-03-02',
            person: 'Alex',
            status_text: 'Delivered',
            total: '21.50',
            items: [{ name: 'Tea', quantity: 2, line_total: '20.00' }],
            charges: [{ charge_date: '2026-03-03', amount: '-21.50', payment_method: 'Visa ****1234' }],
          },
        ],
      },
      calls: [
        send('POST', '/api/store-orders/import', {
          store_uuid: STORE,
          orders: [
            {
              order_number: 'A-1',
              order_date: '2026-03-02',
              person: 'Alex',
              status_text: 'Delivered',
              total: '21.50',
              items: [{ name: 'Tea', quantity: 2, line_total: '20.00' }],
              charges: [{ charge_date: '2026-03-03', amount: '-21.50', payment_method: 'Visa ****1234' }],
            },
          ],
        }),
      ],
      rejects: [{ orders: [] }, { orders: [{ order_number: '' }] }],
    },
  ],
  list_orders: [
    { args: {}, calls: [get('/api/store-orders')] },
    {
      label: 'filtered',
      args: { store: STORE, person: PERSON, status: 'delivered', date_from: '2026-03-01', date_to: '2026-03-31', search: 'tea', view: 'needs_transaction', page: 2, limit: 20 },
      calls: [get('/api/store-orders', { store: STORE, person: PERSON, status: 'delivered', date_from: '2026-03-01', date_to: '2026-03-31', search: 'tea', view: 'needs_transaction', page: '2', limit: '20' })],
      rejects: [{ limit: 101 }, { view: 'some' }],
    },
  ],
  get_order: [{ args: { uuid: ORDER }, calls: [get(`/api/store-orders/${ORDER}`)] }],
  get_transaction_order: [{ args: { transaction_uuid: TXN }, calls: [get(`/api/store-orders/transaction/${TXN}`)] }],
  list_transactions_without_order: [{ args: { store: STORE, page: 1, limit: 10 }, calls: [get('/api/store-orders/missing', { store: STORE, page: '1', limit: '10' })] }],
  list_order_charge_candidates: [{ args: { charge_uuid: CHARGE }, calls: [get(`/api/store-orders/charges/${CHARGE}/candidates`)] }],
  link_order_charge: [
    { args: { charge_uuid: CHARGE, transaction_uuid: TXN }, calls: [send('PATCH', `/api/store-orders/charges/${CHARGE}`, { transaction_uuid: TXN })] },
    { label: 'unlinked', args: { charge_uuid: CHARGE, transaction_uuid: null }, calls: [send('PATCH', `/api/store-orders/charges/${CHARGE}`, { transaction_uuid: null })] },
    { label: 'paid elsewhere', args: { charge_uuid: CHARGE, paid_elsewhere: true }, calls: [send('PATCH', `/api/store-orders/charges/${CHARGE}`, { paid_elsewhere: true })] },
  ],
  set_order_item_budget_items: [
    { args: { uuid: ORDER, items: [{ item_uuid: ORDER_ITEM, budget_item_uuid: null }] }, calls: [send('PUT', `/api/store-orders/${ORDER}/item-budgets`, { items: [{ item_uuid: ORDER_ITEM, budget_item_uuid: null }] })] },
  ],
  split_transaction_by_order: [
    {
      args: { charge_uuid: CHARGE, items: [{ item_uuid: ORDER_ITEM, budget_item_uuid: ITEM }], replace: true },
      calls: [send('POST', `/api/store-orders/charges/${CHARGE}/split`, { items: [{ item_uuid: ORDER_ITEM, budget_item_uuid: ITEM }], replace: true })],
      rejects: [{ items: [] }],
    },
  ],
  list_payment_cards: [{ args: {}, calls: [get('/api/store-orders/cards')] }],
  set_payment_card: [
    { args: { ending: '1234', kept: 'account', account_uuid: ACCOUNT }, calls: [send('PUT', '/api/store-orders/cards', { ending: '1234', kept: 'account', account_uuid: ACCOUNT })], rejects: [{ ending: '12345' }, { kept: 'maybe' }] },
  ],
  list_stock_grants: [{ args: {}, calls: [get('/api/stock-grants')] }],
  get_stock_grant: [{ args: { uuid: GRANT }, calls: [get(`/api/stock-grants/${GRANT}`)] }],
  create_stock_grant: [
    {
      args: { person_uuid: PERSON, employer_uuid: EMPLOYER, security_uuid: SECURITY, grant_date: '2025-05-15', shares: '100', vests: [{ vest_date: '2026-05-15', shares: '5.5', price_per_share: '101.2345', shares_withheld: '2' }] },
      calls: [
        send('POST', '/api/stock-grants', {
          person_uuid: PERSON,
          employer_uuid: EMPLOYER,
          security_uuid: SECURITY,
          grant_date: '2025-05-15',
          shares: '100',
          vests: [{ vest_date: '2026-05-15', shares: '5.5', price_per_share: '101.2345', shares_withheld: '2' }],
        }),
      ],
    },
  ],
  update_stock_grant: [
    {
      args: { uuid: GRANT, person_uuid: PERSON, employer_uuid: EMPLOYER, security_uuid: SECURITY, grant_date: '2025-05-15', grant_number: 'G-7', shares: '100', vests: [{ uuid: VEST, vest_date: '2026-05-15', shares: '50' }] },
      calls: [
        send('PUT', `/api/stock-grants/${GRANT}`, {
          person_uuid: PERSON,
          employer_uuid: EMPLOYER,
          security_uuid: SECURITY,
          grant_date: '2025-05-15',
          grant_number: 'G-7',
          shares: '100',
          vests: [{ uuid: VEST, vest_date: '2026-05-15', shares: '50' }],
        }),
      ],
    },
  ],
  record_stock_vest: [
    { args: { uuid: VEST, price_per_share: '101.2345', shares_withheld: '2', paycheck_uuid: null, holding_event_uuid: DOCUMENT2 }, calls: [send('PATCH', `/api/stock-vests/${VEST}`, { price_per_share: '101.2345', shares_withheld: '2', paycheck_uuid: null, holding_event_uuid: DOCUMENT2 })] },
  ],
  set_stock_grant_last_day: [
    { args: { person_uuid: PERSON, employer_uuid: EMPLOYER, last_day: '2027-01-31' }, calls: [send('POST', '/api/stock-grants/last-day', { person_uuid: PERSON, employer_uuid: EMPLOYER, last_day: '2027-01-31' })] },
  ],
  attach_stock_grant_document: [
    {
      args: { kind: 'grant', uuid: GRANT, file_name: 'agreement.pdf', content_base64: 'JVBERi0xLjQK' },
      calls: [send('POST', `/api/stock-grants/${GRANT}/attachments/base64`, { file_name: 'agreement.pdf', content_base64: 'JVBERi0xLjQK' })],
    },
    {
      label: 'on a vest',
      args: { kind: 'vest', uuid: VEST, file_name: 'vest.pdf', content_base64: 'JVBERi0xLjQK' },
      calls: [send('POST', `/api/stock-vests/${VEST}/attachments/base64`, { file_name: 'vest.pdf', content_base64: 'JVBERi0xLjQK' })],
    },
  ],
  list_tax_filings: [{ args: {}, calls: [get('/api/tax-filings')] }],
  get_tax_filing: [{ args: { uuid: FILING }, calls: [get(`/api/tax-filings/${FILING}`)] }],
  create_tax_filing: [
    {
      args: { tax_year: 2026, filing_status: 'single', person_uuid: PERSON, state: 'SC', state_rate_percent: 6, filers_65: 1, children: 1, amounts: { charitable_gifts: '1200.50', long_term_gains: '-300' } },
      calls: [send('POST', '/api/tax-filings', { tax_year: 2026, filing_status: 'single', person_uuid: PERSON, state: 'SC', state_rate_percent: 6, filers_65: 1, children: 1, amounts: { charitable_gifts: '1200.50', long_term_gains: '-300' } })],
      rejects: [{ filing_status: 'head_of_household' }],
    },
  ],
  update_tax_filing: [
    {
      args: { uuid: FILING, filing_status: 'single', person_uuid: PERSON, state: 'GA', state_rate_percent: 5.19, filers_65: 1, children: 2, amounts: {} },
      calls: [send('PUT', `/api/tax-filings/${FILING}`, { filing_status: 'single', person_uuid: PERSON, state: 'GA', state_rate_percent: 5.19, filers_65: 1, children: 2, amounts: {} })],
    },
  ],
  record_tax_return: [
    {
      args: { uuid: FILING, jurisdiction: 'federal', status: 'filed', filed_on: '2027-03-02', adjusted_gross_income: '150600', taxable_income: '118400', total_tax: '13950', total_payments: '18000', refund: '-90', effective_tax_rate_percent: '9.12' },
      calls: [send('PUT', `/api/tax-filings/${FILING}/returns/federal`, { status: 'filed', filed_on: '2027-03-02', adjusted_gross_income: '150600', taxable_income: '118400', total_tax: '13950', total_payments: '18000', refund: '-90', effective_tax_rate_percent: '9.12' })],
      rejects: [{ uuid: FILING, jurisdiction: 'federal', status: 'filed', effective_tax_rate_percent: '' }],
    },
    { label: 'a state’s extension', args: { uuid: FILING, jurisdiction: 'state', status: 'extension' }, calls: [send('PUT', `/api/tax-filings/${FILING}/returns/state`, { status: 'extension' })] },
    { label: 'not filed after all', args: { uuid: FILING, jurisdiction: 'federal', status: null }, calls: [send('DELETE', `/api/tax-filings/${FILING}/returns/federal`)] },
    { label: 'the state’s either', args: { uuid: FILING, jurisdiction: 'state', status: null }, calls: [send('DELETE', `/api/tax-filings/${FILING}/returns/state`)] },
  ],
  list_activity_types: [{ args: {}, calls: [get('/api/activity-types')] }],
  rename_activity_kind: [
    { args: { kind: 'fee', name: 'Bank charge' }, calls: [send('PUT', '/api/activity-types/kinds', { kind: 'fee', name: 'Bank charge' })], rejects: [{ kind: '../tags', name: 'x' }] },
    { label: 'its own name again', args: { kind: 'fee', name: null }, calls: [send('PUT', '/api/activity-types/kinds', { kind: 'fee', name: null })] },
  ],
  create_activity_type: [{ args: { kind: 'plan_fee', name: 'Loan setup fee' }, calls: [send('POST', '/api/activity-types', { kind: 'plan_fee', name: 'Loan setup fee' })], rejects: [{ kind: 'realized_gain', name: 'x' }] }],
  rename_activity_type: [{ args: { uuid: ACTIVITY_TYPE, name: 'Loan fee' }, calls: [send('PUT', `/api/activity-types/${ACTIVITY_TYPE}`, { name: 'Loan fee' })] }],
  delete_activity_type: [{ args: { uuid: ACTIVITY_TYPE }, calls: [send('DELETE', `/api/activity-types/${ACTIVITY_TYPE}`)] }],
  set_transaction_activity: [
    {
      args: { uuid: TXN, kind: 'contribution', typeUuid: ACTIVITY_TYPE, source: 'employer_match', amount: '125.50', sameWording: true },
      calls: [send('PUT', `/api/transactions/${TXN}/activity`, { kind: 'contribution', type_uuid: ACTIVITY_TYPE, source: 'employer_match', amount: '125.50', same_wording: true })],
      rejects: [{ uuid: TXN, kind: 'realized_gain' }],
    },
    { label: 'the answer taken back', args: { uuid: TXN, kind: null }, calls: [send('PUT', `/api/transactions/${TXN}/activity`, { kind: null })] },
  ],
  get_investment_activity_report: [
    { args: { startDate: '2026-01-01', endDate: '2026-12-31', accountUuid: ACCOUNT }, calls: [get('/api/investments/reports/activity', { start_date: '2026-01-01', end_date: '2026-12-31', account: ACCOUNT })] },
  ],
  import_investment_activity: [
    {
      args: { accountUuid: ACCOUNT, rows: [{ date: DATE, kind: 'contribution', source: 'pre_tax', investment: 'Made-up Target 2050', shares: '1.25', amount: '100.00', description: 'Contribution' }], keepBalance: false, dryRun: true },
      calls: [
        send('POST', '/api/investments/activity/import', {
          account_uuid: ACCOUNT,
          rows: [{ date: DATE, kind: 'contribution', source: 'pre_tax', investment: 'Made-up Target 2050', shares: '1.25', amount: '100.00', description: 'Contribution' }],
          keep_balance: false,
          dry_run: true,
        }),
      ],
      rejects: [{ accountUuid: ACCOUNT, rows: [] }],
    },
  ],
  get_dividend_year: [{ args: { year: 2026 }, calls: [get('/api/dividends/2026')], rejects: [{ year: 1969 }, { year: 2101 }] }],
  set_transaction_tax_type: [
    {
      args: { uuid: TXN, taxType: 'dividend', securityUuid: SECURITY },
      calls: [send('PUT', `/api/transactions/${TXN}/tax-type`, { tax_type: 'dividend', security_uuid: SECURITY })],
      // null takes the answer back: it is never left out.
      rejects: [{ taxType: undefined }, { taxType: 'wages' }],
    },
    { label: 'not for taxes', args: { uuid: TXN, taxType: 'none' }, calls: [send('PUT', `/api/transactions/${TXN}/tax-type`, { tax_type: 'none' })] },
    { label: 'the answer taken back', args: { uuid: TXN, taxType: null }, calls: [send('PUT', `/api/transactions/${TXN}/tax-type`, { tax_type: null })] },
    { label: 'the name forgotten', args: { uuid: TXN, taxType: 'dividend', securityUuid: null }, calls: [send('PUT', `/api/transactions/${TXN}/tax-type`, { tax_type: 'dividend', security_uuid: null })] },
  ],
  record_dividend_statement: [
    {
      args: { year: 2026, accountUuid: ACCOUNT, ordinaryDividends: '410.25', qualifiedDividends: '300.10', capitalGainDistributions: '12.00' },
      calls: [send('PUT', `/api/dividends/2026/statements/${ACCOUNT}`, { ordinary_dividends: '410.25', qualified_dividends: '300.10', capital_gain_distributions: '12.00' })],
    },
    {
      label: 'no capital gain distributions',
      args: { year: 2026, accountUuid: ACCOUNT, ordinaryDividends: '410.25', qualifiedDividends: '0' },
      calls: [send('PUT', `/api/dividends/2026/statements/${ACCOUNT}`, { ordinary_dividends: '410.25', qualified_dividends: '0' })],
    },
  ],
  delete_dividend_statement: [{ args: { year: 2026, accountUuid: ACCOUNT }, calls: [send('DELETE', `/api/dividends/2026/statements/${ACCOUNT}`)] }],
  list_tax_payment_candidates: [{ args: { uuid: FILING }, calls: [get(`/api/tax-filings/${FILING}/payment-candidates`)] }],
  record_tax_payment: [
    {
      args: { uuid: FILING, jurisdiction: 'federal', kind: 'estimated', paid_on: '2026-09-15', amount: '750', transaction_uuid: TXN },
      calls: [send('POST', `/api/tax-filings/${FILING}/payments`, { jurisdiction: 'federal', kind: 'estimated', paid_on: '2026-09-15', amount: '750', transaction_uuid: TXN })],
    },
    {
      label: 'changes one',
      args: { uuid: FILING, payment_uuid: TAX_PAYMENT, jurisdiction: 'state', kind: 'refund', paid_on: '2027-04-20', amount: '80' },
      calls: [send('PUT', `/api/tax-filings/${FILING}/payments/${TAX_PAYMENT}`, { jurisdiction: 'state', kind: 'refund', paid_on: '2027-04-20', amount: '80' })],
    },
  ],
  mark_tax_form: [
    { args: { uuid: FILING, form: '1099-INT', account_uuid: ACCOUNT, status: 'received' }, calls: [send('PUT', `/api/tax-filings/${FILING}/forms`, { form: '1099-INT', account_uuid: ACCOUNT, status: 'received' })] },
    {
      label: 'one added by hand',
      args: { uuid: FILING, form_uuid: TAX_FORM, form: '1098', issuer: 'Hometown Bank', status: 'not_needed' },
      calls: [send('PUT', `/api/tax-filings/${FILING}/forms`, { uuid: TAX_FORM, form: '1098', issuer: 'Hometown Bank', status: 'not_needed' })],
    },
  ],
  remove_tax_form: [{ args: { uuid: FILING, form_uuid: TAX_FORM }, calls: [send('DELETE', `/api/tax-filings/${FILING}/forms/${TAX_FORM}`)] }],
  attach_tax_filing_document: [
    {
      args: { uuid: FILING, file_name: 'return.pdf', content_base64: 'JVBERi0xLjQK' },
      calls: [send('POST', `/api/tax-filings/${FILING}/attachments/base64`, { file_name: 'return.pdf', content_base64: 'JVBERi0xLjQK' })],
    },
  ],
  delete_tax_filing: [
    { args: { uuid: FILING }, calls: [send('DELETE', `/api/tax-filings/${FILING}`)] },
    { label: 'one payment', args: { uuid: FILING, payment_uuid: TAX_PAYMENT }, calls: [send('DELETE', `/api/tax-filings/${FILING}/payments/${TAX_PAYMENT}`)] },
  ],
  delete_stock_grant: [{ args: { uuid: GRANT }, calls: [send('DELETE', `/api/stock-grants/${GRANT}`)] }],
  list_w2s: [
    { args: {}, calls: [get('/api/w2s')] },
    {
      label: 'a person’s from an employer, a range of years, a page',
      args: { personUuid: PERSON, employerUuid: EMPLOYER, fromYear: 2023, toYear: 2025, page: 2, limit: 20 },
      calls: [get('/api/w2s', { person: PERSON, employer: EMPLOYER, from_year: '2023', to_year: '2025', page: '2', limit: '20' })],
      rejects: [{ fromYear: 1969 }, { toYear: 2101 }, { limit: 201 }],
    },
    { label: 'one year', args: { year: 2025 }, calls: [get('/api/w2s', { year: '2025' })] },
  ],
  get_w2: [{ args: { uuid: W2 }, calls: [get(`/api/w2s/${W2}`)] }],
  create_w2: [
    {
      args: {
        person_uuid: PERSON,
        employer_uuid: EMPLOYER,
        tax_year: 2025,
        employer_ein: '12-3456789',
        wages: '85000.00',
        federal_income_tax: '9100.25',
        social_security_wages: 92000,
        social_security_tax: '5704.00',
        medicare_wages: '92000.00',
        medicare_tax: '1334.00',
        social_security_tips: '0.00',
        allocated_tips: 12.5,
        dependent_care_benefits: '5000.00',
        nonqualified_plans: '0',
        retirement_plan: true,
        notes: 'From the portal',
        lines: [
          { box: 'box_12', code: 'D', amount: '7000.00' },
          { box: 'box_12', code: 'DD', amount: 6400.5 },
          { box: 'box_14', label: 'CASDI', amount: '1012.00' },
          { box: 'state_local', state: 'CA', employer_state_id: '123-4567-8', state_wages: '85000.00', state_income_tax: '4100.00' },
          { box: 'state_local', locality: 'SF CITY', local_wages: '85000.00', local_income_tax: '120.00' },
        ],
      },
      calls: [
        send('POST', '/api/w2s', {
          person_uuid: PERSON,
          employer_uuid: EMPLOYER,
          tax_year: 2025,
          employer_ein: '12-3456789',
          wages: '85000.00',
          federal_income_tax: '9100.25',
          social_security_wages: 92000,
          social_security_tax: '5704.00',
          medicare_wages: '92000.00',
          medicare_tax: '1334.00',
          social_security_tips: '0.00',
          allocated_tips: 12.5,
          dependent_care_benefits: '5000.00',
          nonqualified_plans: '0',
          retirement_plan: true,
          notes: 'From the portal',
          lines: [
            { box: 'box_12', code: 'D', amount: '7000.00' },
            { box: 'box_12', code: 'DD', amount: 6400.5 },
            { box: 'box_14', label: 'CASDI', amount: '1012.00' },
            { box: 'state_local', state: 'CA', employer_state_id: '123-4567-8', state_wages: '85000.00', state_income_tax: '4100.00' },
            { box: 'state_local', locality: 'SF CITY', local_wages: '85000.00', local_income_tax: '120.00' },
          ],
        }),
      ],
      rejects: [
        { tax_year: 1969 },
        { tax_year: 2101 },
        { sequence: 0 },
        { lines: [{ box: 'box_12', code: 'X', amount: 1 }] },
        { lines: [{ box: 'box_13', amount: 1 }] },
        { wages: 'lots' },
      ],
    },
    {
      label: 'a second W-2 from the employer for the year',
      args: { person_uuid: PERSON, employer_uuid: EMPLOYER, tax_year: 2025, sequence: 2, lines: [{ box: 'box_12', code: 'W', amount: '1500.00' }] },
      calls: [send('POST', '/api/w2s', { person_uuid: PERSON, employer_uuid: EMPLOYER, tax_year: 2025, sequence: 2, lines: [{ box: 'box_12', code: 'W', amount: '1500.00' }] })],
    },
  ],
  update_w2: [
    {
      label: 'a W-2c’s figures, replacing the W-2’s',
      args: { uuid: W2, person_uuid: PERSON, employer_uuid: EMPLOYER, tax_year: 2025, corrected: true, wages: '86000.00', lines: [{ box: 'box_14', label: 'UNION DUES', amount: '480.00' }] },
      calls: [send('PUT', `/api/w2s/${W2}`, { person_uuid: PERSON, employer_uuid: EMPLOYER, tax_year: 2025, corrected: true, wages: '86000.00', lines: [{ box: 'box_14', label: 'UNION DUES', amount: '480.00' }] })],
      rejects: [{ sequence: 100 }, { lines: [{ box: 'box_14', amount: '1.00' }] }],
    },
    {
      label: 'every box, as a second W-2 of the year',
      args: {
        uuid: W2, person_uuid: PERSON, employer_uuid: EMPLOYER, tax_year: 2024, sequence: 2, employer_ein: null, corrected: false,
        wages: '1.00', federal_income_tax: '2.00', social_security_wages: '3.00', social_security_tax: '4.00', medicare_wages: '5.00', medicare_tax: 6,
        social_security_tips: '7.00', allocated_tips: '8.00', dependent_care_benefits: '10.00', nonqualified_plans: 11.25,
        statutory_employee: true, retirement_plan: false, third_party_sick_pay: true, notes: null, lines: [],
      },
      calls: [send('PUT', `/api/w2s/${W2}`, {
        person_uuid: PERSON, employer_uuid: EMPLOYER, tax_year: 2024, sequence: 2, employer_ein: null, corrected: false,
        wages: '1.00', federal_income_tax: '2.00', social_security_wages: '3.00', social_security_tax: '4.00', medicare_wages: '5.00', medicare_tax: 6,
        social_security_tips: '7.00', allocated_tips: '8.00', dependent_care_benefits: '10.00', nonqualified_plans: 11.25,
        statutory_employee: true, retirement_plan: false, third_party_sick_pay: true, notes: null, lines: [],
      })],
    },
  ],
  delete_w2: [{ args: { uuid: W2 }, calls: [send('DELETE', `/api/w2s/${W2}`)] }],
  attach_w2_document: [
    {
      args: { uuid: W2, file_name: 'w2-2025.pdf', content_base64: 'JVBERi0xLjQK', notes: 'From the portal' },
      calls: [send('POST', `/api/w2s/${W2}/attachments/base64`, { file_name: 'w2-2025.pdf', content_base64: 'JVBERi0xLjQK', notes: 'From the portal' })],
      rejects: [{ content_base64: '' }, { file_name: '' }],
    },
  ],
  // ---------------------------------------------------------------- documents
  list_document_folders: [{ args: {}, calls: [get('/api/documents/folders')] }],
  list_documents: [
    { args: {}, calls: [get('/api/documents')] },
    {
      label: 'a folder’s, by name, not yet linked, a page',
      args: { folderUuid: FOLDER, search: 'stub', linked: false, page: 2, limit: 100 },
      calls: [get('/api/documents', { folder: FOLDER, search: 'stub', linked: 'false', page: '2', limit: '100' })],
      rejects: [{ limit: 201 }, { folderUuid: 'top' }],
    },
    { label: 'the top’s', args: { folderUuid: 'none' }, calls: [get('/api/documents', { folder: 'none' })] },
    {
      label: 'one record’s',
      args: { kind: 'paycheck', recordUuid: PAYCHECK },
      calls: [get('/api/documents', { kind: 'paycheck', record: PAYCHECK })],
      rejects: [{ kind: 'invoice' }],
    },
  ],
  get_document: [{ args: { uuid: DOCUMENT }, calls: [get(`/api/documents/${DOCUMENT}`)] }],
  read_document: [{ args: { uuid: DOCUMENT }, calls: [get(`/api/documents/${DOCUMENT}/content`)] }],
  link_document: [
    {
      args: { uuid: DOCUMENT, kind: 'paycheck', record_uuid: PAYCHECK },
      calls: [send('POST', `/api/documents/${DOCUMENT}/links`, { kind: 'paycheck', record_uuid: PAYCHECK })],
      rejects: [{ kind: 'invoice' }],
    },
  ],
  unlink_document: [
    {
      args: { uuid: DOCUMENT, record_uuid: TXN },
      calls: [send('DELETE', `/api/documents/${DOCUMENT}/links/${TXN}`)],
    },
  ],
  file_documents: [
    {
      args: { document_uuids: [DOCUMENT, DOCUMENT2], folder_uuid: FOLDER },
      calls: [send('POST', '/api/documents/move', { document_uuids: [DOCUMENT, DOCUMENT2], folder_uuid: FOLDER })],
      rejects: [{ document_uuids: [] }],
    },
    {
      label: 'to the top',
      args: { document_uuids: [DOCUMENT], folder_uuid: null },
      calls: [send('POST', '/api/documents/move', { document_uuids: [DOCUMENT], folder_uuid: null })],
    },
  ],
  update_document: [
    {
      args: { uuid: DOCUMENT, name: 'Paystub 2016-01-15', notes: null, folder_uuid: FOLDER },
      calls: [send('PATCH', `/api/documents/${DOCUMENT}`, { name: 'Paystub 2016-01-15', notes: null, folder_uuid: FOLDER })],
      rejects: [{ name: '' }],
    },
  ],
  add_document: [
    {
      args: { file_name: 'stub-2016-01-15.pdf', content_base64: 'JVBERi0xLjQK', folder_uuid: FOLDER },
      calls: [send('POST', '/api/documents/base64', { file_name: 'stub-2016-01-15.pdf', content_base64: 'JVBERi0xLjQK', folder_uuid: FOLDER })],
      rejects: [{ content_base64: '' }, { file_name: '' }],
    },
  ],
  create_document_folder: [
    {
      args: { name: 'Pay stubs 2016', parent_uuid: FOLDER },
      calls: [send('POST', '/api/documents/folders', { name: 'Pay stubs 2016', parent_uuid: FOLDER })],
      rejects: [{ name: '' }],
    },
  ],
  update_document_folder: [
    {
      args: { uuid: FOLDER, name: '2016', parent_uuid: null, position: 2 },
      calls: [send('PATCH', `/api/documents/folders/${FOLDER}`, { name: '2016', parent_uuid: null, position: 2 })],
      rejects: [{ name: '' }, { position: -1 }],
    },
  ],
  delete_empty_document_folder: [{ args: { uuid: FOLDER }, calls: [{ method: 'DELETE', path: `/api/documents/folders/${FOLDER}` }] }],
  // ---------------------------------------------------------------- pay years
  list_pay_years: [
    { args: {}, calls: [get('/api/pay-years')] },
    { label: 'one person’s', args: { personUuid: PERSON }, calls: [get('/api/pay-years', { person: PERSON })] },
  ],
  get_pay_year: [
    {
      args: { personUuid: PERSON, year: 2025 },
      calls: [get(`/api/pay-years/${PERSON}/2025`)],
      rejects: [{ year: 1969 }, { year: 2101 }, { year: 2025.5 }],
    },
  ],
  estimate_social_security_benefit: [
    { label: 'every claim age', args: { birth_date: '1960-06-15', benefit_at_fra: 2400 }, calls: [] },
    { label: 'one claim age', args: { birth_date: '1960-06-15', benefit_at_fra: '2400.50', claim_age_months: 744 }, calls: [], rejects: [{ claim_age_months: 743 }] },
    { label: 'an amount with too many decimals', args: { birth_date: '1960-06-15', benefit_at_fra: '2400.505' }, calls: [], error: /at most 2 decimals/ },
  ],
  // The API's answer for this request (ToolContext.access), with no request of its own.
  get_token_access: [{ args: {}, calls: [] }],
};

// ---------------------------------------------------------------------------------
// Walking a tool's arguments alongside its input schema (as JSON Schema, the form
// tools/list publishes), to find the numbers and uuids in them.

type JsonSchema = {
  type?: string | string[];
  format?: string;
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
};
/** `decimal`: a number the schema also takes as text, which the tool sends on as it came. */
type Position = { path: (string | number)[]; kind: 'number' | 'decimal' | 'uuid' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const jsonSchemaOf = (tool: RegisteredTool) => z.toJSONSchema(inputSchemaOf(tool), { io: 'input' }) as JsonSchema;

const typeOf = (value: unknown) =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? 'number' : typeof value;

function admits(schema: JsonSchema, value: unknown): boolean {
  const types = schema.type === undefined ? undefined : ([] as string[]).concat(schema.type);
  if (types && !types.some((t) => t === typeOf(value) || (t === 'integer' && typeof value === 'number'))) return false;
  if (schema.const !== undefined && schema.const !== value) return false;
  if (schema.properties && value && typeof value === 'object') {
    for (const [key, prop] of Object.entries(schema.properties)) {
      const fixed = prop.const ?? (prop.enum?.length === 1 ? prop.enum[0] : undefined);
      if (fixed !== undefined && (value as Record<string, unknown>)[key] !== fixed) return false;
    }
  }
  return true;
}

function positions(schema: JsonSchema | undefined, value: unknown, path: (string | number)[] = []): Position[] {
  if (!schema) return [];
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches) {
    const found = positions(branches.find((b) => admits(b, value)), value, path);
    const takesText = branches.some((b) => ([] as string[]).concat(b.type ?? []).includes('string'));
    return takesText ? found.map((p) => (p.kind === 'number' ? { ...p, kind: 'decimal' as const } : p)) : found;
  }
  const types = ([] as string[]).concat(schema.type ?? []);
  if (typeof value === 'number' && (types.includes('number') || types.includes('integer'))) {
    return [{ path, kind: types.includes('string') ? 'decimal' : 'number' }];
  }
  // A uuid by its schema, or by its value: an id argument the schema takes as any string
  // is one the checks below must see (and fail).
  if (typeof value === 'string' && (schema.format === 'uuid' || (types.includes('string') && UUID.test(value)))) {
    return [{ path, kind: 'uuid' }];
  }
  if (Array.isArray(value) && schema.items) return value.flatMap((item, i) => positions(schema.items, item, [...path, i]));
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    return Object.entries(value).flatMap(([key, field]) => positions(schema.properties![key], field, [...path, key]));
  }
  return [];
}

/** `value` with every string `replace` maps replaced, at any depth. */
function mapStrings(value: unknown, replace: (s: string) => unknown): unknown {
  if (typeof value === 'string') return replace(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, replace));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, replace)]));
  return value;
}

/** Where a case's arguments hold a calendar day (YYYY-MM-DD), at any depth. */
function dayPositions(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => dayPositions(v, [...path, i]));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => dayPositions(v, [...path, k]));
  return [];
}

/**
 * What a date a tool writes may not be: a timestamp, another format, a day that
 * doesn't exist, a year outside @nuggets/shared's calendarDay (1800 to 2999), nothing.
 */
const NOT_DAYS = ['2026-07-01T00:00:00Z', '07/01/2026', '2026-7-1', '2026-02-30', '1799-12-31', '3000-01-01', ''];

function withValueAt(args: Record<string, unknown>, path: (string | number)[], replace: (old: unknown) => unknown) {
  const copy = structuredClone(args);
  let at: Record<string | number, unknown> = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  const last = path[path.length - 1];
  at[last] = replace(at[last]);
  return copy;
}

/** The top-level arguments a tool takes that are ids or amounts: numbers or uuids, or lists of them. */
function idAndAmountArguments(schema: JsonSchema): string[] {
  const isIdOrAmount = (s: JsonSchema | undefined): boolean => {
    if (!s) return false;
    if (s.anyOf ?? s.oneOf) return (s.anyOf ?? s.oneOf)!.some(isIdOrAmount);
    const types = ([] as string[]).concat(s.type ?? []);
    if (types.includes('number') || types.includes('integer') || s.format === 'uuid') return true;
    return types.includes('array') && isIdOrAmount(s.items);
  };
  return Object.entries(schema.properties ?? {})
    .filter(([, s]) => isIdOrAmount(s))
    .map(([key]) => key);
}

// ---------------------------------------------------------------------------------

async function run(toolCase: ToolCase, name: string, args: Record<string, unknown>, validated: boolean) {
  const responses = toolCase.responses ?? [];
  const stub = makeFetchStub((_call: CapturedCall, i: number) => (i < responses.length ? responses[i] : { ok: true }));
  const result = validated ? await callToolValidated(stub.fetchImpl, name, args) : await callTool(stub.fetchImpl, name, args);
  return { result, calls: stub.calls };
}

const expectedCalls = (toolCase: ToolCase) =>
  toolCase.calls.map((c) => ({ method: c.method, path: c.path, query: c.query ?? {}, body: c.body }));

const ALL_TOOLS = registeredTools(makeFetchStub().fetchImpl);
const ROUTES = new Map(DEFINED_TOOLS.map((tool) => [tool.name, tool.routes]));

/** A `:param` segment as the API's token check matches it (backend middleware/tokenAccess.ts): a uuid or a whole number. */
const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;

/** The route of `routes` a request is to, matched as the API's token check matches it, or undefined. */
function routeOf(routes: readonly string[], method: string, path: string): string | undefined {
  const segments = path.toLowerCase().split('/').slice(1);
  return routes.find((route) => {
    const [routeMethod, routePath = ''] = route.split(' ');
    const parts = routePath.toLowerCase().split('/').slice(1);
    return (
      routeMethod === method &&
      parts.length === segments.length &&
      parts.every((part, i) => (part.startsWith(':') ? ID_SEGMENT.test(segments[i] ?? '') : part === segments[i]))
    );
  });
}
const TRAVERSAL = '../admin/users/019a3b2c-1d2e-7f00-8a00-0000000000ff/deployment-admin';
const SLASHED = `${U(0xfe)}/rules`;

describe('MCP tool coverage', () => {
  it('covers every registered tool', () => {
    expect(Object.keys(CASES).sort()).toEqual([...ALL_TOOLS.keys()].sort());
  });

  it('sends a request to every route a tool lists, and lists each once', async () => {
    const unsent: string[] = [];
    for (const [name, cases] of Object.entries(CASES)) {
      const routes = ROUTES.get(name) ?? [];
      expect(new Set(routes).size, `${name} lists a route twice`).toBe(routes.length);
      const sent = new Set<string>();
      for (const toolCase of cases) {
        const { calls } = await run(toolCase, name, toolCase.args, false);
        for (const call of calls.map(describeCall)) sent.add(routeOf(routes, call.method, call.path) ?? '');
      }
      unsent.push(...routes.filter((route) => !sent.has(route)).map((route) => `${name}: ${route}`));
    }
    expect(unsent).toEqual([]);
  });

  it('exercises every id and amount argument a tool takes', () => {
    const missing: string[] = [];
    for (const [name, tool] of ALL_TOOLS) {
      const given = new Set((CASES[name] ?? []).flatMap((c) => Object.keys(c.args)));
      for (const key of idAndAmountArguments(jsonSchemaOf(tool))) {
        if (!given.has(key)) missing.push(`${name}.${key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

for (const [name, cases] of Object.entries(CASES)) {
  describe(name, () => {
    const tool = ALL_TOOLS.get(name);
    const schema = tool ? jsonSchemaOf(tool) : {};

    for (const toolCase of cases) {
      const label = toolCase.label ? ` (${toolCase.label})` : '';
      const where = positions(schema, toolCase.args);
      const numbers = where.filter((p) => p.kind === 'number');
      const decimals = where.filter((p) => p.kind === 'decimal');
      const uuids = where.filter((p) => p.kind === 'uuid');
      // A tool that writes takes its dates as calendar days; a read tool's filters are its own.
      const days = tool?.config.annotations?.readOnlyHint ? [] : dayPositions(toolCase.args);

      it(`sends ${toolCase.calls.map((c) => `${c.method} ${c.path}`).join(', ') || 'nothing'}${label}`, async () => {
        const { result, calls } = await run(toolCase, name, toolCase.args, false);
        expect(calls.map(describeCall)).toEqual(expectedCalls(toolCase));
        for (const call of calls) expect(call.headers.authorization).toBe('Bearer test-token');
        // A request to a route the tool doesn't list would reach tokens it shouldn't, or none.
        for (const { method, path } of calls.map(describeCall)) {
          expect(routeOf(ROUTES.get(name) ?? [], method, path), `${method} ${path} isn't in ${name}'s routes`).toBeDefined();
        }
        if (toolCase.error) {
          expect(result.isError).toBe(true);
          expect(result.content[0].text).toMatch(toolCase.error);
        } else {
          expect(result.isError, result.content[0]?.text).toBeFalsy();
        }
      });

      it(`takes the same arguments through its input schema${label}`, async () => {
        const { calls } = await run(toolCase, name, toolCase.args, true);
        expect(calls.map(describeCall)).toEqual(expectedCalls(toolCase));
      });

      if (numbers.length > 0) {
        it(`takes its numbers as strings too, as models send them${label}`, async () => {
          let args = toolCase.args;
          for (const { path } of numbers) args = withValueAt(args, path, (n) => String(n));
          const { calls } = await run(toolCase, name, args, true);
          expect(calls.map(describeCall)).toEqual(expectedCalls(toolCase));
        });
      }

      if (decimals.length > 0) {
        it(`sends its decimals sent as text on as that text${label}`, async () => {
          // Each as text no other argument has: its digits, then a run of zeros as long as its place.
          let args = toolCase.args;
          const texts = new Map<string, unknown>();
          decimals.forEach(({ path }, i) => {
            args = withValueAt(args, path, (n) => {
              const text = `${String(n)}${String(n).includes('.') ? '' : '.'}${'0'.repeat(i + 1)}`;
              texts.set(text, n);
              return text;
            });
          });
          const { calls } = await run(toolCase, name, args, true);
          const seen = new Set<string>();
          // A query takes the number as text: the case lists it as String(n).
          const asSent = calls.map(describeCall).map((c) => ({
            ...c,
            query: mapStrings(c.query, (s) => (texts.has(s) ? (seen.add(s), String(texts.get(s))) : s)),
            body: mapStrings(c.body, (s) => (texts.has(s) ? (seen.add(s), texts.get(s)) : s)),
          }));
          // The same requests, with every one of those texts in its body as it was sent.
          expect(asSent).toEqual(expectedCalls(toolCase));
          expect([...seen].sort()).toEqual([...texts.keys()].sort());
        });
      }

      if (uuids.length > 0) {
        it(`refuses a path in place of each uuid, before any request${label}`, async () => {
          for (const { path } of uuids) {
            const { fetchImpl, calls } = makeFetchStub();
            await expect(callToolValidated(fetchImpl, name, withValueAt(toolCase.args, path, () => TRAVERSAL)), path.join('.')).rejects.toThrow();
            expect(calls).toHaveLength(0);
          }
        });

        it(`puts an id in a URL only as one encoded segment, even past its schema${label}`, async () => {
          for (const { path } of uuids) {
            // `../admin/…` can't climb out of the tool's route; `<uuid>/rules` can't add a segment.
            for (const value of [TRAVERSAL, SLASHED]) {
              const { calls } = await run(toolCase, name, withValueAt(toolCase.args, path, () => value), false);
              for (const call of calls) {
                const url = new URL(call.url);
                const at = `${path.join('.')} = ${value}: ${call.url}`;
                expect(url.origin, at).toBe('http://test.local');
                expect(url.pathname, at).toMatch(/^\/api\//);
                expect(url.pathname, at).not.toContain('/admin/');
                expect(url.pathname, at).not.toContain(SLASHED);
              }
            }
          }
        });
      }

      if (days.length > 0) {
        it(`refuses a date that isn't a calendar day, before any request${label}`, async () => {
          for (const path of days) {
            for (const notDay of NOT_DAYS) {
              const { fetchImpl, calls } = makeFetchStub();
              const args = withValueAt(toolCase.args, path, () => notDay);
              await expect(callToolValidated(fetchImpl, name, args), `${path.join('.')} = '${notDay}'`).rejects.toThrow();
              expect(calls).toHaveLength(0);
            }
          }
        });
      }

      if (toolCase.rejects) {
        it(`refuses ${toolCase.rejects.map((r) => JSON.stringify(r)).join(', ')}${label}`, async () => {
          for (const change of toolCase.rejects!) {
            const { fetchImpl, calls } = makeFetchStub();
            const args = Object.fromEntries(Object.entries({ ...toolCase.args, ...change }).filter(([, v]) => v !== undefined));
            await expect(callToolValidated(fetchImpl, name, args), JSON.stringify(change)).rejects.toThrow();
            expect(calls).toHaveLength(0);
          }
        });
      }
    }
  });
}
