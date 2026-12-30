import { z } from 'zod';
import {
  REVIEW_STATUSES,
  TAX_TYPES,
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
  calendarDay,
  queryString,
  singleTransactionType,
  transactionPageQuerySchema,
} from '@nuggets/shared';
import { apiPath } from '../client.js';
import { ACTIVITY_FIELDS } from './investmentActivity.js';
import { TAX_TYPE_FIELDS } from './dividends.js';
import { defineTools, definedFields, type ToolArgs } from './helpers.js';

// The list routes take a calendar day, YYYY-MM-DD, and answer anything else (a timestamp
// such as 2026-01-01T00:00:00Z) 400; ids are positive whole numbers. A date a tool writes is
// @nuggets/shared's calendarDay: a real day, from 1800 to 2999, refused here otherwise.
const filterDay = z.iso.date();
const positiveId = z.coerce.number().int().positive();
/** A new transaction's status: pending or cleared, the two the tools have always offered. */
const createdStatus = z.enum(TRANSACTION_STATUSES).exclude(['reconciled']);

/** What a transaction's answer says of its category (shared's transactionCategoryFields). */
export const CATEGORY_FIELDS =
  'category_uuid and category_name (its path, "Top › Next › …"), category_source (manual: a person gave it with set_transaction_category, or a one-way category rule did; rule: a two-way category rule keeps it; budget_item: no person or rule gave one, so it is its budget item’s category; null with no category) and category_rule_name (the category rule that gave it, else null)';

const transactionFilters = {
  search: z.string().optional().describe('Free-text substring match against description, account, merchant, or budget item name.'),
  dateFrom: filterDay.optional().describe('Inclusive lower bound, a calendar day YYYY-MM-DD (no time).'),
  dateTo: filterDay.optional().describe('Inclusive upper bound, a calendar day YYYY-MM-DD (no time).'),
  accountUuid: z.string().uuid().optional(),
  merchantUuid: z.string().uuid().optional().describe('Preferred. Filter to transactions for this merchant.'),
  merchantId: positiveId.optional().describe('Alternative to merchantUuid if you only have the numeric id.'),
  budgetItemUuid: z.string().uuid().optional().describe('Preferred. Filter to transactions categorised under this budget item.'),
  budgetItemId: positiveId.optional().describe('Alternative to budgetItemUuid if you only have the numeric id.'),
  budgetPeriodId: positiveId.optional(),
  reviewStatus: z.enum(REVIEW_STATUSES).optional(),
  type: z.enum(TRANSACTION_TYPES).optional(),
  taxType: z.enum([...TAX_TYPES, 'unsure']).optional().describe('Only those with this tax type; unsure: those a person has to say are dividends or not.'),
  activity: z.string().optional().describe('Only those in an investment account of this activity type: a kind (contribution, fee, …), one of the household’s own types by uuid (list_activity_types), none (nothing says what it is), or sign (its amount goes the other way than its type does).'),
  assignedTo: positiveId.optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
};

/** The list's query, written and checked with GET /api/transactions/paginated's own schema. */
function buildTxQuery(args: Partial<ToolArgs<typeof transactionFilters>>): string {
  return queryString(transactionPageQuerySchema, {
    search: args.search,
    date_from: args.dateFrom,
    date_to: args.dateTo,
    account_uuid: args.accountUuid,
    merchant_uuid: args.merchantUuid,
    merchant_id: args.merchantId,
    budget_item_uuid: args.budgetItemUuid,
    budget_item_id: args.budgetItemId,
    budget_period_id: args.budgetPeriodId,
    review_status: args.reviewStatus,
    type: args.type,
    tax_type: args.taxType,
    activity: args.activity,
    assigned_to: args.assignedTo,
    page: args.page ?? 1,
    limit: args.limit ?? 25,
  });
}

export const TRANSACTION_TOOLS = defineTools((tool) => {
  tool({
    name: 'list_transactions',
    title: 'List transactions',
    description:
      'Return a paginated list of transactions with optional filters. Use this for general browsing, or to pull all transactions for a given merchant (merchantUuid), budget item (budgetItemUuid), account (accountUuid), or date range. For the classification inbox use list_tasks instead. Each row has its account\'s account_class: Asset or Liability (a liability account takes no income), its category: ' +
      CATEGORY_FIELDS +
      '; and, for one in an investment account, its tax type: ' +
      TAX_TYPE_FIELDS +
      ', and activity: ' +
      ACTIVITY_FIELDS +
      '.',
    inputSchema: transactionFilters,
    readOnly: true,
    routes: ['GET /api/transactions/paginated'],
    handler: async (args, { client }) => {
      return client.get('/api/transactions/paginated', buildTxQuery(args));
    },
  });

  tool({
    name: 'get_transaction',
    title: 'Get transaction',
    description:
      "Fetch a single transaction by UUID, including account, merchant, budget item and tags. A split transaction lists its parts in split_children, each with its own review_status. " +
      "account_class is its account's Asset or Liability (a liability account takes no income: record money paid toward it as a payment). Its category: " +
      CATEGORY_FIELDS +
      '. Its tax type: ' +
      TAX_TYPE_FIELDS +
      ', and activity: ' +
      ACTIVITY_FIELDS +
      '.',
    inputSchema: { uuid: z.string().uuid() },
    readOnly: true,
    routes: ['GET /api/transactions/:uuid'],
    handler: async ({ uuid }, { client }) => {
      return client.get(apiPath`/api/transactions/${uuid}`);
    },
  });

  tool({
    name: 'set_transaction_category',
    title: 'Set a transaction’s category',
    description:
      'Give a transaction a category by hand, or take the one it was given off. categoryUuid (a category at any level, from list_categories) is a person’s category: it stays whatever the category rules say, and wins over every rule and over its budget item’s category. ' +
      'null takes off the category a person or a rule gave it: the category rules decide again before it answers, and with none matching, its budget item’s category stands. ' +
      'Only the category changes: not the budget item, the budget’s figures or the review status. To categorize everything that matches a condition, now and from now on, make a category rule (create_tag_rule with categoryUuid) rather than setting transactions one at a time. ' +
      'Answers the transaction’s category: ' +
      CATEGORY_FIELDS +
      '. A transaction that isn’t there answers 404, a category that isn’t this ledger’s 400 INVALID_REFERENCE. A split transaction takes no category of its own (409 SPLIT_PARENT_CATEGORY): set each split’s, by its uuid (get_transaction lists the splits).',
    inputSchema: {
      uuid: z.string().uuid().describe('The transaction.'),
      categoryUuid: z
        .string()
        .uuid()
        .nullable()
        .describe('The category to give it (list_categories), or null to take off the one a person or a rule gave it.'),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/transactions/:uuid/category'],
    handler: async ({ uuid, categoryUuid }, { client }) =>
      client.put(apiPath`/api/transactions/${uuid}/category`, { category_uuid: categoryUuid }),
  });

  tool({
    name: 'classify_transaction',
    title: 'Classify a transaction',
    description:
      'Update the classification fields on a transaction — budget item, period, merchant — and optionally attach tags, WITHOUT marking it reviewed. Tags are added idempotently (existing tags are kept; use remove_tag_from_transaction to detach). Use accept_task for "classify and accept" in one call. A closed budget period (closed_at set in list_budget_periods) takes no transaction, and a transaction filed under one keeps its amount, date, budget and review status: such a call fails with code BUDGET_PERIOD_CLOSED. Don’t retry; leave it for a person. A side of a savings move takes a budget item only while its other side has none (code SAVINGS_MOVE_ONE_SIDE): don’t retry; tell the user which side is filed.',
    inputSchema: {
      uuid: z.string().uuid(),
      budgetItemId: z.coerce.number().int().nullable().optional(),
      budgetPeriodId: z.coerce.number().int().nullable().optional(),
      merchantId: z.coerce.number().int().nullable().optional(),
      tagUuids: z
        .array(z.string().uuid())
        .optional()
        .describe('Tags to attach to the transaction (idempotent, additive). Existing tags are left in place.'),
    },
    destructive: true,
    level: 2,
    routes: [
      'PUT /api/transactions/:uuid',
      'POST /api/transactions/:uuid/tags/:tagUuid',
      'GET /api/transactions/:uuid',
    ],
    handler: async (args, { client }) => {
      const body = definedFields(args, {
        budgetItemId: 'budget_item_id',
        budgetPeriodId: 'budget_period_id',
        merchantId: 'merchant_id',
      });

      // Classification fields go through PUT; tags are attached via the per-tag
      // endpoint (PUT /:uuid does not accept tags). Skip the PUT for a tags-only call.
      const putResult =
        Object.keys(body).length > 0 ? await client.put(apiPath`/api/transactions/${args.uuid}`, body) : null;

      if (args.tagUuids && args.tagUuids.length > 0) {
        // Idempotent: attaching an already-present tag is a no-op on the backend.
        for (const tagUuid of args.tagUuids) {
          await client.post(apiPath`/api/transactions/${args.uuid}/tags/${tagUuid}`);
        }
        // Re-fetch so the response reflects the freshly attached tags.
        return client.get(apiPath`/api/transactions/${args.uuid}`);
      }

      return putResult ?? client.get(apiPath`/api/transactions/${args.uuid}`);
    },
  });

  tool({
    name: 'update_transaction',
    title: 'Edit transaction fields',
    description:
      'Edit non-classification fields on a transaction (description, amount, date, notes, assignment, and external transaction id/link). Does not mark the transaction reviewed. A split transaction\'s amount (or one split\'s) can\'t be changed here: use split_transaction. Changing the amount of one side of a transfer changes the other side to match. A transaction filed under a closed budget period keeps everything but its notes, assignee and links (code BUDGET_PERIOD_CLOSED): don’t retry.',
    inputSchema: {
      uuid: z.string().uuid(),
      description: z.string().optional(),
      amount: z.coerce
        .number()
        .optional()
        .describe('Same as create_transaction: a magnitude is fine, the backend signs income positive and expenses negative. A side of a transfer keeps its direction. Other types keep the sign given. At most 2 decimal places.'),
      transactionDate: calendarDay.optional().describe('YYYY-MM-DD'),
      notes: z.string().optional(),
      assignedTo: z.coerce.number().int().nullable().optional(),
      externalTransactionId: z
        .string()
        .nullable()
        .optional()
        .describe('Source-system id for this transaction (e.g. an online order number). Pass null to clear.'),
      externalLink: z
        .string()
        .url()
        .nullable()
        .optional()
        .describe('http(s) URL deep-linking to the external transaction. Pass null to clear.'),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/transactions/:uuid'],
    handler: async (args, { client }) =>
      client.put(
        apiPath`/api/transactions/${args.uuid}`,
        definedFields(args, {
          description: 'description',
          amount: 'amount',
          transactionDate: 'transaction_date',
          notes: 'notes',
          assignedTo: 'assigned_to',
          externalTransactionId: 'external_transaction_id',
          externalLink: 'external_link',
        })
      ),
  });

  tool({
    name: 'create_transaction',
    title: 'Create a transaction',
    description:
      'Manually record a new transaction on an account. Required: accountUuid, amount (always positive — the backend will negate it for expenses automatically), transactionDate (YYYY-MM-DD), and type. Optional: description, merchantUuid, budgetItemUuid + budgetPeriodUuid (the backend auto-links the right budget_period_item), tagUuids (attached after insert), reviewStatus (defaults to "needs review" so it appears in the classification inbox). For a transaction that needs to be split across multiple budget items, create it first and then call split_transaction. For statement/CSV backfills of many rows, use create_transactions (bulk, idempotent) instead. A closed budget period takes no transaction (code BUDGET_PERIOD_CLOSED): pick an open one (list_budget_periods with openOnly) or leave the period out; don’t retry with the closed one.',
    inputSchema: {
      accountUuid: z.string().uuid(),
      amount: z.coerce.number().describe('Magnitude of the transaction. For income/expense the backend will sign it correctly; for payment/transfer/balance adjustment the sign is preserved.'),
      transactionDate: calendarDay.describe('YYYY-MM-DD'),
      type: z.enum(singleTransactionType.options).describe('Not "savings move": that is a pair between two accounts, made with create_transfer.'),
      description: z.string().optional().describe('Short description shown in lists and search.'),
      merchantUuid: z.string().uuid().optional(),
      budgetItemUuid: z.string().uuid().optional(),
      budgetPeriodUuid: z.string().uuid().optional().describe('Supply alongside budgetItemUuid so the transaction lands in the right period’s envelope.'),
      tagUuids: z.array(z.string().uuid()).optional().describe('Tags to attach after the transaction is created. Idempotent.'),
      reviewStatus: z.enum(REVIEW_STATUSES).optional().describe('Defaults to "needs review" so the transaction shows up in list_tasks.'),
      status: createdStatus.optional().describe('Defaults to "cleared".'),
      externalTransactionId: z.string().optional().describe('The source system\'s id for this transaction (statement/confirmation line id). Set it when importing so re-imports can be detected (search list_transactions first) and the row traces back to its source.'),
    },
    destructive: false,
    level: 2,
    routes: ['POST /api/transactions'],
    handler: async (args, { client }) =>
      client.post('/api/transactions', {
        account_uuid: args.accountUuid,
        amount: args.amount,
        transaction_date: args.transactionDate,
        type: args.type,
        ...definedFields(args, {
          description: 'description',
          merchantUuid: 'merchant_uuid',
          budgetItemUuid: 'budget_item_uuid',
          budgetPeriodUuid: 'budget_period_uuid',
          reviewStatus: 'review_status',
          status: 'status',
          externalTransactionId: 'external_transaction_id',
        }),
        ...(args.tagUuids && args.tagUuids.length > 0 && { tag_uuids: args.tagUuids }),
      }),
  });

  tool({
    name: 'create_transactions',
    title: 'Bulk-create transactions',
    description:
      'Create up to 500 transactions in one call — the batch path for statement/CSV backfills (the banking counterpart of batch_import_lots). Each row is account-scoped. ' +
      'Rows whose externalTransactionId already exists on that account are skipped, so re-running an import is safe (idempotent); rows with unresolvable account/merchant/budget uuids, or filed under a closed budget period, are reported as failed per-row without aborting the batch. ' +
      'Pass dryRun=true to preview per-row results without persisting — dry-run validates exactly what the real write validates. ' +
      'Returns { total, created, skipped, failed, results: [{index, status, transaction_uuid?, reason?}] }. For a single entry use create_transaction.',
    inputSchema: {
      transactions: z.array(z.object({
        accountUuid: z.string().uuid(),
        amount: z.coerce.number().describe('Magnitude; income/expense are auto-signed by the backend, other types keep the given sign.'),
        transactionDate: calendarDay.describe('YYYY-MM-DD'),
        type: z.enum(singleTransactionType.options),
        description: z.string().optional(),
        merchantUuid: z.string().uuid().optional(),
        budgetItemUuid: z.string().uuid().optional(),
        budgetPeriodUuid: z.string().uuid().optional().describe('Supply alongside budgetItemUuid so the row lands in the right period\'s envelope.'),
        externalTransactionId: z.string().optional().describe('Source-system id (statement line id). Strongly recommended for imports — it is the idempotency key.'),
        reviewStatus: z.enum(REVIEW_STATUSES).optional().describe('Defaults to "needs review".'),
        status: createdStatus.optional().describe('Defaults to "cleared".'),
      })).min(1).max(500),
      dryRun: z.boolean().optional(),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/transactions/bulk'],
    handler: async (args, { client }) => {
      const transactions = args.transactions.map((row) => ({
        account_uuid: row.accountUuid,
        amount: row.amount,
        transaction_date: row.transactionDate,
        type: row.type,
        ...definedFields(row, {
          description: 'description',
          merchantUuid: 'merchant_uuid',
          budgetItemUuid: 'budget_item_uuid',
          budgetPeriodUuid: 'budget_period_uuid',
          externalTransactionId: 'external_transaction_id',
          reviewStatus: 'review_status',
          status: 'status',
        }),
      }));
      return client.post('/api/transactions/bulk', { transactions, dry_run: args.dryRun ?? false });
    },
  });

  tool({
    name: 'split_transaction',
    title: 'Split a transaction across budget items',
    description:
      'Split an existing transaction into 2+ child transactions, each with its own amount, budget item, and optional tags. Children take the parent’s account, merchant, date, type, status, review status and assignee, each time. The split amounts must sum to the parent’s amount exactly, to the cent, with at most 2 decimal places each. To change a transaction that is split already, send all its splits: one sent with its uuid (split_children in get_transaction) is changed in place and keeps the description, budget item, period, category and tags you leave out, with its notes, attachments and links (a bill’s payment, a paycheck’s deposit); one without a uuid is new; a split you leave out is deleted: its notes, attachments and paycheck link move to the parent. If it paid a bill, nothing is saved (409 SPLIT_PAYS_BILL, naming the bill, which would lose the payment): tell the user, and send unlinkBills only once they agree. A side of a transfer (one with a transfer_transaction_id) is not split: the server answers 409 TRANSFER_SPLIT_REFUSED. Nor is one split (a child) split again: 409 SPLIT_OF_SPLIT_REFUSED; split its parent instead. Use this when a single charge covers multiple categories (e.g. a Target run that’s part Groceries, part Household). Each split has its own category (get_transaction lists the splits with theirs), which the money flow counts it under; the split transaction itself takes none (set_transaction_category on it answers 409 SPLIT_PARENT_CATEGORY). A transaction of a closed budget period isn’t split, and no split is filed under one (409 BUDGET_PERIOD_CLOSED): don’t retry.',
    inputSchema: {
      uuid: z.string().uuid().describe('UUID of the parent transaction to split.'),
      splits: z
        .array(
          z.object({
            uuid: z.string().uuid().optional().describe('A split the transaction has now, to change in place. Leave it out for a new split.'),
            amount: z.coerce.number().describe('Signed amount for this child. Must use the same sign convention as the parent (e.g. negative for an expense).'),
            description: z.string().optional().describe('Per-split description; a new split’s defaults to the parent’s description if omitted.'),
            budgetItemUuid: z.string().uuid().nullable().optional().describe('null takes a kept split off its budget item.'),
            budgetPeriodUuid: z.string().uuid().nullable().optional().describe('Pair with budgetItemUuid so the child links to the right budget_period_item.'),
            tagUuids: z.array(z.string().uuid()).optional().describe('All its tags: on a kept split, a tag not listed is taken off.'),
            categoryUuid: z
              .string()
              .uuid()
              .nullable()
              .optional()
              .describe('A category chosen for this split by hand (list_categories): it stays, whatever the category rules say. Left out of a new split, or null, a category rule’s or its budget item’s stands.'),
          })
        )
        .min(2)
        .describe('At least 2 splits. Sum of amounts must equal the parent’s amount exactly.'),
      unlinkBills: z
        .boolean()
        .optional()
        .describe('true only after a 409 SPLIT_PAYS_BILL, once the user agrees that the bill it names loses the payment.'),
    },
    destructive: true,
    level: 2,
    routes: ['POST /api/transactions/:uuid/split'],
    handler: async (args, { client }) => {
      const splits = args.splits.map((s) => ({
        amount: s.amount,
        ...definedFields(s, {
          uuid: 'uuid',
          description: 'description',
          budgetItemUuid: 'budget_item_uuid',
          budgetPeriodUuid: 'budget_period_uuid',
          tagUuids: 'tag_uuids',
          categoryUuid: 'category_uuid',
        }),
      }));
      return client.post(apiPath`/api/transactions/${args.uuid}/split`, { splits, ...definedFields(args, { unlinkBills: 'unlink_bills' }) });
    },
  });

  tool({
    name: 'delete_transaction',
    title: 'Delete a transaction',
    description:
      'Delete a transaction by its uuid, only when the user asked for it; it can’t be undone. ' +
      'Its splits, and the other side of a transfer, payment or savings move, go with it, as do its tags, category, attachments (one that is also on something else, such as a merchant, stays there) and links (a bill’s payment, a paycheck’s deposit). ' +
      'One split isn’t deleted on its own (400): change the splits with split_transaction instead. ' +
      'A transaction filed under a closed budget period, or whose split or other side is, isn’t deleted (409 BUDGET_PERIOD_CLOSED): don’t retry. ' +
      'One a bank sync brought in (is_import in get_transaction) comes back with the next sync while the bank still sends it, and on an account that follows the bank’s balance (import_account_rebalance in get_account), a balance adjustment takes its place once the bank stops sending it: say so before deleting one. ' +
      'Of two copies of one charge, ask the user which to keep: deleting a side of a transfer, payment or savings move deletes its other side too, and once the bank’s copy is deleted, the next sync, while the bank still sends it, links the bank’s row to the copy entered by hand, keeping what was set on it, if that copy has the same amount, is dated from 7 days before the bank copy’s date to 4 days after it, and isn’t reconciled; otherwise the bank’s copy comes back.',
    inputSchema: { uuid: z.string().uuid().describe('The transaction (list_transactions or get_transaction gives it).') },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/transactions/:uuid'],
    handler: async ({ uuid }, { client }) => client.request('DELETE', apiPath`/api/transactions/${uuid}`),
  });

  tool({
    name: 'bulk_classify',
    title: 'Bulk classify transactions',
    description:
      'Apply the same classification updates to multiple transactions at once. Reuses the backend bulk-update endpoint. If one of them is filed under a closed budget period, or the period named is closed, none is changed (code BUDGET_PERIOD_CLOSED): don’t retry with the same set; leave the closed ones for a person. Nor when a budget item would go on a side of a savings move whose other side has one, or on both sides of one (code SAVINGS_MOVE_ONE_SIDE).',
    inputSchema: {
      uuids: z.array(z.string().uuid()).min(1),
      budgetItemId: z.coerce.number().int().nullable().optional(),
      budgetPeriodId: z.coerce.number().int().nullable().optional(),
      merchantId: z.coerce.number().int().nullable().optional(),
      reviewStatus: z.enum(REVIEW_STATUSES).optional(),
    },
    destructive: true,
    level: 2,
    routes: ['PUT /api/transactions/bulk'],
    handler: async (args, { client }) => {
      const updates = definedFields(args, {
        budgetItemId: 'budget_item_id',
        budgetPeriodId: 'budget_period_id',
        merchantId: 'merchant_id',
        reviewStatus: 'review_status',
      });
      return client.put('/api/transactions/bulk', { transactionUuids: args.uuids, updates });
    },
  });
});
