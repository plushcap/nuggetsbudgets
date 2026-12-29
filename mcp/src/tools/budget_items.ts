import { z } from 'zod';
import { BUDGET_PRIORITIES, CATEGORY_DESIGNATIONS, CATEGORY_MAX_LEVELS, budgetItemStatus, calendarDay } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { defineTools, definedFields } from './helpers.js';

/**
 * Nuggets separates "categories" (a taxonomy with icons, four levels deep, that budget items
 * and transactions fall in) from "budget items" (the envelope rows you spend against). Both
 * are exposed so an agent can curate either without recreating functionality.
 *
 * Budget-item fields are documented in detail (allowed values + the envelope /
 * event-sourced budget model) so an agent can create well-formed items without
 * guessing. The backend create/update accept these fields verbatim (snake_case)
 * and validation is loose, so the descriptions here are the agent's source of
 * truth for conventional values.
 */

/** Said on each field an item's history fixes (the backend's definitionLock.ts). */
const DEFINITION_LOCK_NOTE =
  'On update it can’t change once the item has history (`definition_locked: true` in `list_budget_items`: a ' +
  'transaction, money moved or a starting balance, or a planned amount in more than one period or in a past or ' +
  'closed one); a change is then refused with 409 BUDGET_ITEM_DEFINITION_LOCKED. ' +
  'Sending the value it already has is fine.';

// Field set shared by create + update. Values pass straight through to the
// backend as the request body, so keys stay snake_case.
const budgetItemFields = {
  description: z
    .string()
    .optional()
    .describe('User-facing description shown in the UI. Distinct from `instructions` (which is AI-facing).'),
  expense_type: z
    .enum(['Income', 'Expense'])
    .optional()
    .describe(
      "The item's top-level kind: 'Income' (money in, e.g. a paycheck) or 'Expense' (money out). " +
        'A "bill" is an Expense with `isbill: true` plus the recurring_* fields. Set this — it drives ' +
        'how the item is grouped and budgeted. ' + DEFINITION_LOCK_NOTE,
    ),
  type: z
    .string()
    .optional()
    .describe(
      "Grouping/behavior label for the row. Common values: 'Monthly' (budgeted every period), " +
        "'Envelope' (accumulates a balance across periods — pair with rollover), " +
        "'Fixed'. ('Non-Monthly' is legacy.) For income items this is typically the income label. " +
        'A savings goal is not a budget item: list_goals and get_goal read goals. ' +
        DEFINITION_LOCK_NOTE,
    ),
  subtype: z
    .string()
    .optional()
    .describe(
      "Sub-grouping under `type`. Expenses: 'Flexible' (variable spend) or 'Fixed' (set amount); " +
        "bills use 'Fixed' or 'Recurring Payments'. Income: 'Paycheck' or 'Fixed'.",
    ),
  priority: z
    .enum(BUDGET_PRIORITIES)
    .optional()
    .describe("How important the item is: 'Essential' (needs) or 'Optional' (wants)."),
  rollover: z
    .boolean()
    .optional()
    .describe(
      'Envelope behavior: when true, the unspent (or overspent) balance carries forward into the next ' +
        'period instead of resetting. Use for sinking funds / envelopes, for bills paid less often than monthly, and for a ' +
        'monthly bill whose amount varies, saved in an envelope. ' +
        DEFINITION_LOCK_NOTE,
    ),
  isbill: z
    .boolean()
    .optional()
    .describe('Marks an Expense as a bill (a recurring obligation). Pair with the recurring_* fields below.'),
  recurring_payment: z.boolean().optional().describe('Whether this item represents a recurring payment.'),
  recurring_payment_frequency: z
    .coerce
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Interval in MONTHS between payments, at least 1: 1 = monthly, 3 = quarterly, 6 = semi-annual, 12 = annual.'),
  recurring_payment_amount: z
    .coerce
    .number()
    .optional()
    .describe('The amount due each time the bill is paid (the full payment, not the per-month set-aside).'),
  // A real day (the route refuses a timestamp), or null to clear it, as the route takes.
  recurring_next_payment_date: calendarDay
    .nullable()
    .optional()
    .describe(
      'The bill’s first due date, YYYY-MM-DD, where its schedule starts: it is due then and every recurring_payment_frequency ' +
        'months after, on the same day of the month. Not moved after a payment, so one in the past is normal. Give the day the ' +
        'money is taken: a payment is matched only within 10 days of a due date. null clears it. list_bill_due_dates shows what is due.',
    ),
  default_budget_amount: z
    .coerce
    .number()
    .optional()
    .describe(
      'Default amount to budget for this item each period (a template/seed). NOTE: actual per-period ' +
        'budgeted/actual/remaining are event-sourced and computed per period — they are NOT stored on the ' +
        'item. This only sets the default a new period starts from.',
    ),
  rollover_target_amount: z
    .coerce
    .number()
    .optional()
    .describe('For envelopes: the target balance to accumulate (e.g. a sinking fund).'),
  rollover_target_date: z
    .string()
    .nullable()
    .optional()
    .describe(
      'For envelopes: the date to reach rollover_target_amount by, ISO 8601 (YYYY-MM-DD). The app checks ' +
        'the monthly amount covers what is left over the months until then. null clears it.',
    ),
  rollover_starting_balance: z
    .coerce
    .number()
    .optional()
    .describe(
      'Opening balance for a rollover envelope: the whole balance it starts with. On create this records a ' +
        'starting-balance event in the period of rollover_starting_balance_date (the current period when none); ' +
        'an update records the change. Only applied when `rollover` is true, and needs a budget period to exist. ' +
        'When the period the starting balance is in (or one after it) is closed, the change is filed in the current ' +
        'open period instead, and the answer says so in `starting_balance_correction` (amount, closed_period_name, ' +
        'filed_in_period_name): tell the user where it went. With no open period to take it: 409 NO_OPEN_BUDGET_PERIOD.',
    ),
  rollover_starting_balance_date: z
    .string()
    .optional()
    .describe('Date the starting balance applies from, ISO 8601 (YYYY-MM-DD).'),
  category_id: z
    .coerce
    .number()
    .int()
    .optional()
    .describe('Numeric id of its category, at any level (use `list_categories` to resolve names → ids). Its transactions are in this category unless a person or a category rule gives them another.'),
  merchant_id: z
    .coerce
    .number()
    .int()
    .optional()
    .describe('Numeric id of an associated merchant (use `list_merchants` to resolve names → ids).'),
  color: z.string().optional().describe('Hex color for the item, e.g. "#3B82F6".'),
  icon: z
    .string()
    .optional()
    .describe('Icon name as a canonical PascalCase Lucide name, e.g. "Wallet", "PiggyBank", "Car".'),
  instructions: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Free-form context for AI agents. Distinct from the user-facing `description`; the agent reads this ' +
        'when working with the budget item (e.g. classification hints, rules of thumb). Pass null to clear.',
    ),
};

const CREATE_DESCRIPTION = [
  'Create a budget item (an "envelope" you budget and spend against). `name` is required; supply only the',
  'fields you need.',
  '',
  'Model: a budget item is a template. Creating it seeds a row for every existing budget period; the actual',
  'budgeted/actual/remaining for a period are event-sourced and computed per period — never stored on the item.',
  '`default_budget_amount` is just the per-period default.',
  '',
  'Recipes:',
  "• Income (paycheck): expense_type 'Income', type 'Monthly', subtype 'Paycheck', priority 'Essential'.",
  "• Variable expense envelope (e.g. Groceries): expense_type 'Expense', type 'Monthly', subtype 'Flexible',",
  '  default_budget_amount set; rollover true if leftover should carry forward.',
  "• Sinking fund / envelope (e.g. Car Repairs): expense_type 'Expense', type 'Envelope', rollover true,",
  '  rollover_target_amount set.',
  "• Bill (e.g. Insurance every 6 months): expense_type 'Expense', isbill true, subtype 'Fixed',",
  '  recurring_payment true, recurring_payment_amount = full payment, recurring_payment_frequency = 6,',
  '  rollover true (so the monthly set-aside accumulates between payments).',
  "• Monthly bill whose amount varies, evened out by an envelope (e.g. electricity): as a bill, with",
  "  recurring_payment_frequency = 1, type 'Envelope', rollover true and default_budget_amount the level amount",
  '  set aside each month; a high bill takes from the balance and a low one adds to it.',
].join('\n');

export const BUDGET_ITEM_TOOLS = defineTools((tool) => {
  tool({
    name: 'list_budget_items',
    title: 'List budget items',
    description:
      'Return the budget items (envelope categories) with their configuration. Archived items (status ' +
      "'archived') are left out unless includeArchived is true: they keep their history but take no new " +
      'transactions, so never assign one.',
    inputSchema: {
      includeArchived: z.boolean().optional().describe('Include archived budget items. Defaults to false.'),
    },
    readOnly: true,
    routes: ['GET /api/budgets/items'],
    handler: async ({ includeArchived }, { client }) => {
      const items = await client.get<{ status?: string | null }[]>('/api/budgets/items');
      return includeArchived ? items : items.filter((item) => item.status !== budgetItemStatus.enum.archived);
    },
  });

  tool({
    name: 'create_budget_item',
    title: 'Create budget item',
    description: CREATE_DESCRIPTION,
    inputSchema: { name: z.string().min(1).describe('Display name of the budget item (required).'), ...budgetItemFields },
    destructive: false,
    level: 3,
    routes: ['POST /api/budgets/items'],
    handler: async (args, { client }) => client.post('/api/budgets/items', args),
  });

  tool({
    name: 'update_budget_item',
    title: 'Update budget item',
    description:
      'Update fields on an existing budget item. Only supplied fields change. Useful for setting the AI ' +
      '`instructions` field, retargeting an envelope, or recategorizing. See `create_budget_item` for the ' +
      'envelope / event-sourced budget model and field conventions. An item\'s kind (`expense_type`, `type`) ' +
      'and `rollover` can’t change once it has transactions or budget history (`definition_locked` in ' +
      '`list_budget_items`): the change is refused with 409 BUDGET_ITEM_DEFINITION_LOCKED, since it would restate ' +
      'past months. Don’t retry or work around it: tell the user, who can make a new budget item for the new way ' +
      '(`create_budget_item`) and archive the old one in the app. ' +
      'A changed `recurring_next_payment_date` or `recurring_payment_frequency` drops the bill’s unpaid due dates ahead that the ' +
      'new schedule doesn’t have. Unpaid ones gone by stay, and the answer lists them in `unpaid_due_dates` (uuid, due_date, ' +
      'expected): each may be a payment really missed, so ask the user, and skip it with resolve_bill_due_date only if it was never due.',
    inputSchema: {
      uuid: z.string().uuid().describe('Public uuid of the budget item to update (from `list_budget_items`).'),
      name: z.string().min(1).optional().describe('New display name.'),
      ...budgetItemFields,
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/budgets/items/:uuid'],
    handler: async (args, { client }) => {
      const { uuid, ...updates } = args as { uuid: string } & Record<string, unknown>;
      return client.put(apiPath`/api/budgets/items/${uuid}`, updates);
    },
  });

  // --- Categories (higher-level taxonomy, four levels deep) ---

  tool({
    name: 'list_categories',
    title: 'List budget categories',
    description:
      `Return the ledger’s categories, which its budget items and transactions fall in, ${CATEGORY_MAX_LEVELS} levels deep. Each has ` +
      '`level` (1 at the top), `parent_uuid` (null for a top-level category, else the category it is under), `designation` ' +
      '(a top-level category’s own side of the money flow: expense, income or other, which the money flow leaves out; null ' +
      'below the top level), `side` (the designation it shares with its top-level category), `goes_to_uuid` (for a category ' +
      'on the income side, the expense-side category its money goes to too; null for none) and `budget_item_count` (the ' +
      'budget items in that category itself, not in the ones below it). They come in tree order: each category by name, ' +
      'followed by the ones under it, depth first; a path reads "Top › Next › …". A budget item’s `category_id` may be a ' +
      'category at any level. A transaction is in the category a person gave it (set_transaction_category), else the ' +
      'first matching category rule’s (list_tag_rules with gives: category; a one-way rule’s, once given, stays as a person’s ' +
      'does), else its budget item’s.',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/categories'],
    handler: async (_args, { client }) => client.get('/api/categories'),
  });

  /** Said on create and update: where a category may go. */
  const PARENT_NOTE =
    `Categories go ${CATEGORY_MAX_LEVELS} levels deep, and a category moves with every category below it: a parent that ` +
    'would put any of them deeper is refused (409 CATEGORY_TOO_DEEP), as is the category itself (400 CATEGORY_OWN_PARENT) ' +
    'or a category below it (409 CATEGORY_CYCLE); one that isn’t this ledger’s is 400 INVALID_REFERENCE. A name must be ' +
    'unique among its siblings (the same parent, or the top level; 409 otherwise).';

  /** Said on create and update: a top-level category's designation, and an income category's "goes to". */
  const SIDE_NOTE =
    '`designation` is a top-level category’s alone, its side of the money flow, which every category under it shares: ' +
    'expense (money out), income (money in) or other (left out of the money flow); any number of top-level categories ' +
    'may share one. Sent for a category below the top level it is refused (400 CATEGORY_DESIGNATION_TOP_ONLY). ' +
    '`goesToUuid`: a category on the income side may name another category, on the expense side, that its money goes to ' +
    'too, so the money flow draws its transactions on both sides (interest a savings account earns, going to that ' +
    'saving): its own transactions only, never those of the categories under it. Refused (400 CATEGORY_GOES_TO_INVALID) ' +
    'on any other category, naming a category under itself, or new on a category with categories under it (set it on the ' +
    'category the money is in).';

  const designationArg = z.enum(CATEGORY_DESIGNATIONS);

  /** The API's body: the fields as they are, `parentUuid` as parent_uuid and `goesToUuid` as goes_to_uuid, each only when given. */
  const categoryBody = (args: {
    name: string;
    icon: string;
    description?: string | undefined;
    notes?: string | undefined;
    parentUuid?: string | null | undefined;
    designation?: string | undefined;
    goesToUuid?: string | null | undefined;
  }) => {
    const { parentUuid, goesToUuid, designation, ...rest } = args;
    return { ...rest, ...definedFields(args, { parentUuid: 'parent_uuid', designation: 'designation', goesToUuid: 'goes_to_uuid' }) };
  };

  tool({
    name: 'create_category',
    title: 'Create budget category',
    description:
      'Create a category: top-level (with its `designation`, expense when left out), or under another category with ' +
      `\`parentUuid\`. \`name\` and \`icon\` are both required by the backend. ${PARENT_NOTE} ${SIDE_NOTE}`,
    inputSchema: {
      name: z.string().min(1).max(100),
      icon: z.string().min(1),
      description: z.string().optional(),
      notes: z.string().optional(),
      parentUuid: z.string().uuid().optional().describe('The category to put it under (from `list_categories`); left out, it is top-level.'),
      designation: designationArg.optional().describe('A top-level category’s side of the money flow: expense (the default), income or other. Not with parentUuid.'),
      goesToUuid: z
        .string()
        .uuid()
        .nullable()
        .optional()
        .describe('For a category on the income side: the expense-side category its money goes to too (from `list_categories`); null or left out for none.'),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/categories'],
    handler: async (args, { client }) => client.post('/api/categories', categoryBody(args)),
  });

  tool({
    name: 'update_category',
    title: 'Update budget category',
    description:
      'Update an existing category, or move it. `name` and `icon` are required by the backend even on partial updates; ' +
      'a description or notes not sent are cleared, while a `parentUuid`, `designation` or `goesToUuid` not sent keeps what ' +
      'it has. `parentUuid` moves it with every category below it: another category’s uuid to put it under that one, or ' +
      '`null` to make it top-level (taking the side it had as its designation unless one is sent). A move or a designation ' +
      'that leaves a "goes to" naming the wrong side clears it, on this category and on those naming it. ' +
      `${PARENT_NOTE} ${SIDE_NOTE}`,
    inputSchema: {
      uuid: z.string().uuid(),
      name: z.string().min(1).max(100),
      icon: z.string().min(1),
      description: z.string().optional(),
      notes: z.string().optional(),
      parentUuid: z
        .string()
        .uuid()
        .nullable()
        .optional()
        .describe('Move it, with everything below it, under this category, or with null to the top level; left out, it stays where it is.'),
      designation: designationArg
        .optional()
        .describe('A top-level category’s side of the money flow (also one moved to the top level): expense, income or other; left out, it keeps the one it has.'),
      goesToUuid: z
        .string()
        .uuid()
        .nullable()
        .optional()
        .describe('For a category on the income side: the expense-side category its money goes to too, or null for none; left out, it keeps the one it has.'),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/categories/:uuid'],
    handler: async (args, { client }) => {
      const { uuid, ...fields } = args;
      return client.put(apiPath`/api/categories/${uuid}`, categoryBody(fields));
    },
  });
});
