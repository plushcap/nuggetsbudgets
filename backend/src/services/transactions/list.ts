import { sql, type RawBuilder, type Selectable } from 'kysely';
import { isUuid, type TransactionCategoryResponse, type TransactionFilterQuery } from '@nuggets/shared';
import type { Transactions } from '../../db/schema.generated.js';
import { getDb } from '../../db/withTenant.js';
import { arrivedInClosedPeriod, closedPeriodNamesOfTransactions } from '../budgetPeriods/closedPeriods.js';
// `%term%` for ILIKE, with the term's own %, _ and \ matched as themselves.
import { containsPattern } from '../../utils/likePattern.js';
import { transactionIdByUuid } from './lookup.js';
import { notFound } from './refusal.js';
import { oneRow } from '../../utils/present.js';
import { withFoundFacts, withTransactionFacts } from './facts.js';
import { transactionIdsOfActivity } from '../activity/found.js';
import { transactionIdsOfTaxType } from '../dividends/taxTypes.js';
import { isTask, keepsPeriodOpen } from './tasks.js';
import { orderMatches } from '../storeOrders/chargeSql.js';
import { categoriesOfTransactions } from './categories.js';

/**
 * Reading transactions: the filtered lists (GET /api/transactions and its /paginated
 * page), one transaction with its names, tags and splits, and its attachments.
 */

/**
 * A list's query string, as validateQuery parsed it (transactionListQuerySchema /
 * transactionPageQuerySchema in @nuggets/shared): each filter text, checked, or absent.
 */
export type ListQuery = TransactionFilterQuery;

/** GET /'s query: the shared filters, and its own. */
type ListOnlyQuery = ListQuery & { include_children?: string | undefined; start_date?: string | undefined; end_date?: string | undefined };
/** GET /paginated's query: the shared filters, and the Tasks page's. */
type PageOnlyQuery = ListQuery & {
  exclude_unassigned?: string | undefined;
  assigned_to_or_unassigned?: string | undefined;
  tasks?: string | undefined;
  close_out_period?: string | undefined;
};

// Tag object shape produced by the jsonb_agg aggregations below.
type TagJson = {
  id: number;
  uuid: string | null;
  name: string;
  color: string | null;
  icon: string | null;
};

/** A row of the list queries (GET / and GET /paginated), in the order they select it. */
export interface TransactionListRow {
  id: number;
  uuid: string | null;
  description: string | null;
  amount: string;
  type: string;
  status: string | null;
  review_status: string | null;
  assigned_to: number | null;
  transaction_date: string;
  budget_item_id: number | null;
  budget_period_id: number | null;
  budget_period_item_id: number | null;
  merchant_id: number | null;
  is_split_parent: boolean;
  parent_transaction_id: number | null;
  created_at: Date | null;
  updated_at: Date | null;
  account_name: string | null;
  account_uuid: string | null;
  /** The account's accounts.type ('Asset' or 'Liability'). Not account_type, which the account answers use for accounts.account_type. */
  account_class: string | null;
  budget_item_name: string | null;
  budget_item_uuid: string | null;
  budget_period_name: string | null;
  budget_period_item_name: string | null;
  merchant_name: string | null;
  assigned_user: string | null;
  /** The transaction it is a part of, or null for one that is no split's part. */
  split_of: { uuid: string; amount: number; merchant_name: string | null; description: string | null } | null;
  tags: TagJson[];
}

/** A list row as it is answered: with the closed budget period that locks it, by name (null when none does). */
export type TransactionListItem = TransactionListRow & { closed_period_name: string | null };

/** A row of the paginated list: the list row with its amount as a number. */
export type TransactionPageItem = Omit<TransactionListItem, 'amount'> & { amount: number };

/** One transaction (GET /:uuid): t.* plus joined names and jsonb aggregations. */
export type TransactionDetail = Omit<Selectable<Transactions>, 'transaction_date'> & {
  transaction_date: string; // cast to TEXT in the query
  account_name: string | null;
  account_uuid: string | null;
  /** The account's accounts.type ('Asset' or 'Liability'), as the list rows have it (account_class). */
  account_class: string | null;
  budget_item_name: string | null;
  budget_item_uuid: string | null;
  budget_period_name: string | null;
  budget_period_item_name: string | null;
  merchant_name: string | null;
  assigned_user: string | null;
  parent_transaction_uuid: string | null;
  /** The other side of its pair (a transfer, a payment or a savings move), or null: its uuid, account and budget item. */
  transfer_transaction_uuid: string | null;
  transfer_account_uuid: string | null;
  transfer_account_name: string | null;
  transfer_budget_item_uuid: string | null;
  transfer_budget_item_name: string | null;
  /** The closed budget period that locks it, by name (as the lists say it), or null. */
  closed_period_name: string | null;
  tags: TagJson[];
  split_children: (SplitChildRow & TransactionCategoryResponse)[];
};

/** A split as the detail's query reads it: its columns, its budget item's names and its tags. */
type SplitChildRow = {
  id: number;
  uuid: string | null;
  amount: number | null;
  description: string | null;
  type: string;
  status: string | null;
  review_status: string | null;
  transaction_date: string;
  budget_item_id: number | null;
  budget_period_id: number | null;
  budget_period_item_id: number | null;
  budget_item_name: string | null;
  budget_item_uuid: string | null;
  /** The split's own tags (without them, the split editor would show none). */
  tags: TagJson[];
};

const NO_CATEGORY: TransactionCategoryResponse = { category_uuid: null, category_name: null, category_source: null, category_rule_name: null };

/**
 * The id of the row of `table` with this uuid, as SQL: NULL for a malformed uuid (or
 * none), so a filter on it matches nothing instead of failing the query.
 */
function idByUuid(table: 'merchants' | 'budget_items' | 'accounts', uuid: unknown) {
  return isUuid(uuid)
    ? sql`(SELECT x.id FROM ${sql.table(table)} x WHERE x.uuid = ${uuid})`
    : sql`NULL`;
}

/**
 * The filters GET / and GET /paginated share, as `AND …` fragments over `t` alone.
 * A filter on a joined name or uuid is a match on t's foreign key, so the
 * page can be chosen, in order, from transactions before anything is joined or
 * any tag aggregated, and the count needs no join at all.
 *
 * The search matches what the joined names did: the description, the account's,
 * the budget item's, the period item's budget item's or the merchant's name, and the number
 * and the products of the store order it paid for. Under
 * RLS a trigram index can't serve ILIKE (texticlike isn't leakproof, so Postgres
 * won't run it below the tenant policy), so each name arm is a hashed lookup of
 * the few matching ids rather than a join of every row.
 *
 * The description, the one column of the large table, is matched with
 * `strpos(lower(…), lower(term)) > 0` rather than ILIKE: ILIKE on a multibyte
 * database lowercases both sides and matches the pattern (Postgres's like.c), so the two
 * answer the same, `%`, `_` and `\` in the term included (strpos has no wildcards to
 * escape), but strpos skips the pattern matcher: the count of a 50,000-row ledger, under
 * RLS, took about a fifth less time. transactionSearch.db.test.ts checks they agree.
 */
export async function listFilters(query: ListQuery): Promise<RawBuilder<unknown>[]> {
  const term = query.search ?? null;
  const search = term === null ? null : containsPattern(term);
  return [
    search
      ? sql` AND (
          strpos(lower(t.description), lower(${term})) > 0
          OR t.account_id IN (SELECT a.id FROM accounts a WHERE a.name ILIKE ${search})
          OR t.budget_item_id IN (SELECT bi.id FROM budget_items bi WHERE bi.name ILIKE ${search})
          OR t.budget_period_item_id IN (
            SELECT bpi.id FROM budget_period_items bpi
              JOIN budget_items bi ON bi.id = bpi.budget_item_id
             WHERE bi.name ILIKE ${search})
          OR t.merchant_id IN (SELECT m.id FROM merchants m WHERE m.name ILIKE ${search})
          OR t.id IN (
            SELECT c.transaction_id FROM store_order_charges c JOIN store_orders o ON o.id = c.order_id
             WHERE c.transaction_id IS NOT NULL AND ${orderMatches(search)})
        )`
      : sql``,
    query.review_status && query.review_status !== 'all' ? sql` AND t.review_status = ${query.review_status}` : sql``,
    query.date_from ? sql` AND t.transaction_date >= ${query.date_from}` : sql``,
    query.date_to ? sql` AND t.transaction_date <= ${query.date_to}` : sql``,
    query.type && query.type !== 'all' ? sql` AND t.type = ${query.type}` : sql``,
    query.budget_period_id ? sql` AND t.budget_period_id = ${parseInt(query.budget_period_id, 10)}` : sql``,
    query.budget_item_id ? sql` AND t.budget_item_id = ${parseInt(query.budget_item_id, 10)}` : sql``,
    // The MCP list_transactions tool filters by these; they were ignored, so its
    // merchant and budget item filters answered every transaction.
    query.budget_item_uuid ? sql` AND t.budget_item_id = ${idByUuid('budget_items', query.budget_item_uuid)}` : sql``,
    query.merchant_id ? sql` AND t.merchant_id = ${parseInt(query.merchant_id, 10)}` : sql``,
    query.merchant_uuid ? sql` AND t.merchant_id = ${idByUuid('merchants', query.merchant_uuid)}` : sql``,
    // Amount range filters (using absolute value for comparison)
    query.amount_min ? sql` AND ABS(t.amount) >= ${parseFloat(query.amount_min)}` : sql``,
    query.amount_max ? sql` AND ABS(t.amount) <= ${parseFloat(query.amount_max)}` : sql``,
    query.account_id ? sql` AND t.account_id = ${parseInt(query.account_id, 10)}` : sql``,
    // Account UUID filter (the account detail page); a value that isn't a uuid names no
    // account, so it matches nothing (it was cast, a 500).
    query.account_uuid ? sql` AND t.account_id = ${idByUuid('accounts', query.account_uuid)}` : sql``,
    query.assigned_to ? sql` AND t.assigned_to = ${parseInt(query.assigned_to, 10)}` : sql``,
    // The Home page's warning links here: what needs review in a closed month.
    query.closed_period === 'true' ? sql` AND ${arrivedInClosedPeriod('t')}` : sql``,
    // What a row shows as "Uncategorized": no budget item, and not a split's parent, whose
    // budget items are on its splits.
    query.uncategorized === 'true' ? sql` AND t.budget_item_id IS NULL AND t.is_split_parent IS NOT TRUE` : sql``,
    // Worked out from the investment accounts' transactions, not a column.
    query.tax_type ? sql` AND t.id = ANY (${await transactionIdsOfTaxType(query.tax_type)}::int[])` : sql``,
    query.activity ? sql` AND t.id = ANY (${await transactionIdsOfActivity(query.activity)}::int[])` : sql``,
  ];
}

/**
 * One page of the transaction list, newest first: chosen from transactions alone
 * (idx_transactions_list_order walks it in order), then the names joined and the
 * tags aggregated for its rows only. `id` breaks ties, so a bulk import's
 * rows, which share created_at, page without repeats or gaps.
 */
export function listPage(filters: RawBuilder<unknown>[], limit: number, offset: number) {
  return sql<TransactionListRow>`
    WITH page AS (
      SELECT t.id, t.uuid, t.description, t.amount, t.type, t.status, t.review_status, t.assigned_to,
             t.transaction_date, t.account_id, t.budget_item_id, t.budget_period_id, t.budget_period_item_id,
             t.merchant_id, t.is_split_parent, t.parent_transaction_id, t.created_at, t.updated_at
        FROM transactions t
       WHERE 1=1 ${sql.join(filters, sql``)}
       ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
       LIMIT ${limit} OFFSET ${offset}
    )
    SELECT
      p.id,
      p.uuid,
      p.description,
      p.amount,
      p.type,
      p.status,
      p.review_status,
      p.assigned_to,
      p.transaction_date::TEXT as transaction_date,
      p.budget_item_id,
      p.budget_period_id,
      p.budget_period_item_id,
      p.merchant_id,
      p.is_split_parent,
      p.parent_transaction_id,
      p.created_at,
      p.updated_at,
      a.name as account_name,
      a.uuid as account_uuid,
      a.type as account_class,
      bi.name as budget_item_name,
      bi.uuid as budget_item_uuid,
      bp.name as budget_period_name,
      bi_from_bpi.name as budget_period_item_name,
      m.name as merchant_name,
      u_assigned.first_name || ' ' || u_assigned.last_name as assigned_user,
      CASE WHEN parent_t.id IS NOT NULL THEN jsonb_build_object(
        'uuid', parent_t.uuid,
        'amount', parent_t.amount,
        'merchant_name', parent_m.name,
        'description', parent_t.description
      ) END as split_of,
      COALESCE(
        (SELECT jsonb_agg(
                  DISTINCT jsonb_build_object(
                    'id', tags.id,
                    'uuid', tags.uuid,
                    'name', tags.name,
                    'color', tags.color,
                    'icon', tags.icon
                  )
                )
           FROM taggings
           JOIN tags ON tags.id = taggings.tag_id
          WHERE taggings.taggable_type = 'transaction'
            AND taggings.taggable_id = p.id),
        '[]'::jsonb
      ) as tags
    FROM page p
    LEFT JOIN accounts a ON p.account_id = a.id
    LEFT JOIN budget_items bi ON p.budget_item_id = bi.id
    LEFT JOIN budget_period bp ON p.budget_period_id = bp.id
    LEFT JOIN budget_period_items bpi ON p.budget_period_item_id = bpi.id
    LEFT JOIN budget_items bi_from_bpi ON bpi.budget_item_id = bi_from_bpi.id
    LEFT JOIN merchants m ON p.merchant_id = m.id
    LEFT JOIN users u_assigned ON p.assigned_to = u_assigned.id
    LEFT JOIN transactions parent_t ON p.parent_transaction_id = parent_t.id
    LEFT JOIN merchants parent_m ON parent_t.merchant_id = parent_m.id
    ORDER BY p.transaction_date DESC, p.created_at DESC, p.id DESC
  `;
}

/**
 * GET /api/transactions: up to `limit` transactions, newest first, with the shared
 * filters and this list's own. `truncated` when the limit was reached, so the caller
 * can say the list may go on. Every filter is on a column of t, so the page is chosen
 * before anything is joined.
 */
export async function listTransactions(
  query: ListOnlyQuery,
  limit: number,
): Promise<{ rows: TransactionListItem[]; truncated: boolean }> {
  const filters = [
    // CRITICAL: Exclude child transactions from main list (unless explicitly requested)
    // Budget item views need children to show split allocations
    query.include_children !== 'true' ? sql` AND t.parent_transaction_id IS NULL` : sql``,
    // merchant_uuid and budget_item_uuid are among these: a value that isn't a uuid
    // names nothing, so it matches nothing (a second copy here cast it, a 500).
    ...(await listFilters(query)),
    // Date range filters (inclusive). Lets callers fetch only a recent window
    // instead of all history (e.g. the budget item / tag detail pages).
    query.start_date ? sql` AND t.transaction_date >= ${query.start_date}` : sql``,
    query.end_date ? sql` AND t.transaction_date <= ${query.end_date}` : sql``,
  ];
  const result = await listPage(filters, limit, 0).execute(getDb());
  // Which rows a closed period locks: one more query for the whole list, not one a row.
  return { rows: await withTransactionFacts(result.rows), truncated: result.rows.length === limit };
}

/** Whether the paged list is of what waits for a review, where a split's part can be a row of its own. */
const listsTasks = (query: PageOnlyQuery): boolean => query.tasks === 'true' || !!query.close_out_period;

/**
 * Which rows the paged list is of: whole transactions, never a split's children; the tasks
 * (`tasks=true`: {@link isTask}); or what keeps a budget period from closing
 * (`close_out_period`, its uuid: {@link keepsPeriodOpen}, the rows its close-out check counts,
 * so it wins over `tasks`). A uuid that names no period matches nothing.
 */
async function pageRows(query: PageOnlyQuery): Promise<RawBuilder<unknown>> {
  if (query.close_out_period) {
    const period = isUuid(query.close_out_period)
      ? await getDb().selectFrom('budget_period').select(['id', 'start_date', 'end_date']).where('uuid', '=', query.close_out_period).executeTakeFirst()
      : undefined;
    return period ? sql` AND ${keepsPeriodOpen('t', period)}` : sql` AND FALSE`;
  }
  return query.tasks === 'true' ? sql` AND ${isTask('t')}` : sql` AND t.parent_transaction_id IS NULL`;
}

/**
 * The rows of the paged list (GET /paginated, and the neighbours of one of its rows): the ones
 * it is of ({@link pageRows}), the shared filters, and the Tasks page's.
 */
async function pageFilters(query: PageOnlyQuery): Promise<RawBuilder<unknown>[]> {
  return [
    await pageRows(query),
    ...(await listFilters(query)),
    // Exclude unassigned filter (show only assigned tasks)
    query.exclude_unassigned === 'true' ? sql` AND t.assigned_to IS NOT NULL` : sql``,
    // Assigned to user OR unassigned filter (for Tasks page)
    query.assigned_to_or_unassigned
      ? sql` AND (t.assigned_to = ${parseInt(query.assigned_to_or_unassigned, 10)} OR t.assigned_to IS NULL)`
      : sql``,
  ];
}

/**
 * GET /api/transactions/paginated: one page of the ledger's transactions (a split's
 * children only among its tasks), and how many there are. The total comes from transactions
 * alone: the filters need no join.
 */
export async function listTransactionsPage(
  query: PageOnlyQuery,
  limit: number,
  offset: number,
): Promise<{ transactions: TransactionPageItem[]; total: number }> {
  const filters = await pageFilters(query);

  const countResult = await sql<{ total: string }>`
    SELECT COUNT(*) AS total FROM transactions t WHERE 1=1 ${sql.join(filters, sql``)}
  `.execute(getDb());
  const total = parseInt(oneRow(countResult.rows, 'count(*)').total);

  const page = await listPage(filters, limit, offset).execute(getDb());
  const rows = await withTransactionFacts(page.rows);
  return {
    transactions: rows.map((row) => ({ ...row, amount: parseFloat(row.amount) })),
    total,
  };
}

/**
 * GET /api/transactions/:uuid/neighbours: the rows above (`previous`) and below (`next`) a
 * transaction in the paged list with these filters, by uuid; null at an end, and the whole
 * answer null when there is no such transaction.
 *
 * The place is the transaction's own in the list's order (transaction_date, created_at, id,
 * all descending: listPage's), whether or not it passes the filters: one that has just left
 * the list (marked reviewed, in a list of what needs review) still has the neighbours it had.
 * A split is placed where its parent is, the row the list shows, but in a list of tasks, where
 * it is a row of its own, at its own place. Each neighbour is the first
 * row of the list on that side of the place: a keyset step, so it is the same row whatever
 * page it is on. The three columns are compared as one row value, against the transaction's
 * own row read in the same statement: created_at never passes through a JavaScript Date,
 * which would drop its microseconds and misplace rows written in one millisecond.
 *
 * `position` is how many rows of the list come before the place: the transaction's index in
 * it, or, for one that has left it, the index of the row that took its place. The detail
 * page's Back reads the page to return to from it.
 */
export async function transactionNeighbours(
  uuid: string,
  query: PageOnlyQuery,
): Promise<{ previous: string | null; next: string | null; position: number }> {
  // A value that isn't a uuid names no transaction (cast, it would fail the query: a 500).
  const transactionId = isUuid(uuid) ? await transactionIdByUuid(uuid) : null;
  if (!transactionId) throw notFound('Transaction not found');
  const filters = sql.join(await pageFilters(query), sql``);
  const row = listsTasks(query)
    ? sql`${transactionId}`
    : sql`(SELECT COALESCE(c.parent_transaction_id, c.id) FROM transactions c WHERE c.id = ${transactionId})`;
  const place = sql`(
    SELECT p.transaction_date, p.created_at, p.id
      FROM transactions p
     WHERE p.id = ${row})`;
  const result = await sql<{ previous: string | null; next: string | null; position: string }>`
    SELECT
      (SELECT t.uuid FROM transactions t
        WHERE 1=1 ${filters}
          AND (t.transaction_date, t.created_at, t.id) > ${place}
        ORDER BY t.transaction_date ASC, t.created_at ASC, t.id ASC
        LIMIT 1) AS previous,
      (SELECT t.uuid FROM transactions t
        WHERE 1=1 ${filters}
          AND (t.transaction_date, t.created_at, t.id) < ${place}
        ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
        LIMIT 1) AS next,
      (SELECT COUNT(*) FROM transactions t
        WHERE 1=1 ${filters}
          AND (t.transaction_date, t.created_at, t.id) > ${place}) AS position
  `.execute(getDb());
  const { previous, next, position } = oneRow(result.rows, 'neighbours');
  return { previous, next, position: parseInt(position, 10) };
}

/** {@link getTransactionDetail} for the detail route: a 404 refusal when there is no such transaction. */
export async function transactionDetailOrRefuse(uuid: string): Promise<TransactionDetail> {
  const detail = await getTransactionDetail(uuid);
  if (!detail) throw notFound('Transaction not found');
  return detail;
}

/** One transaction with its names, tags and splits (each with its own tags), or null when there is none. */
export async function getTransactionDetail(uuid: string): Promise<TransactionDetail | null> {
  const transactionId = await transactionIdByUuid(uuid);
  if (!transactionId) return null;

  // Multi-join select with correlated jsonb_agg subqueries — kept as raw sql
  const result = await sql<Omit<TransactionDetail, 'closed_period_name' | 'split_children'> & { split_children: SplitChildRow[] }>`
    SELECT
      t.*,
      t.transaction_date::TEXT as transaction_date, -- Ensure date is returned as YYYY-MM-DD string
      a.name as account_name,
      a.uuid as account_uuid,
      a.type as account_class,
      bi.name as budget_item_name,
      bi.uuid as budget_item_uuid,
      bp.name as budget_period_name,
      bi_from_bpi.name as budget_period_item_name,
      m.name as merchant_name,
      u_assigned.first_name || ' ' || u_assigned.last_name as assigned_user,
      parent_t.uuid as parent_transaction_uuid,
      -- The other side of its pair (a transfer, a payment or a savings move): a savings move's
      -- side takes a budget item only while this one has none.
      pair_t.uuid as transfer_transaction_uuid,
      pair_a.uuid as transfer_account_uuid,
      pair_a.name as transfer_account_name,
      pair_bi.uuid as transfer_budget_item_uuid,
      pair_bi.name as transfer_budget_item_name,
      COALESCE(
        (SELECT jsonb_agg(
          jsonb_build_object(
            'id', tags.id,
            'uuid', tags.uuid,
            'name', tags.name,
            'color', tags.color,
            'icon', tags.icon
          )
        )
        FROM taggings
        INNER JOIN tags ON taggings.tag_id = tags.id
        WHERE taggings.taggable_type = 'transaction'
          AND taggings.taggable_id = t.id
        ), '[]'::jsonb
      ) as tags,
      COALESCE(
        (SELECT jsonb_agg(
          jsonb_build_object(
            'id', c.id,
            'uuid', c.uuid,
            'amount', c.amount,
            'description', c.description,
            'type', c.type,
            'status', c.status,
            'review_status', c.review_status,
            'transaction_date', c.transaction_date::TEXT,
            'budget_item_id', c.budget_item_id,
            'budget_period_id', c.budget_period_id,
            'budget_period_item_id', c.budget_period_item_id,
            'budget_item_name', bi_child.name,
            'budget_item_uuid', bi_child.uuid,
            'tags', COALESCE(
              (SELECT jsonb_agg(
                jsonb_build_object(
                  'id', child_tag.id,
                  'uuid', child_tag.uuid,
                  'name', child_tag.name,
                  'color', child_tag.color,
                  'icon', child_tag.icon
                ) ORDER BY child_tag.name, child_tag.id
              )
              FROM taggings child_tagging
              INNER JOIN tags child_tag ON child_tagging.tag_id = child_tag.id
              WHERE child_tagging.taggable_type = 'transaction'
                AND child_tagging.taggable_id = c.id
              ), '[]'::jsonb
            )
          ) ORDER BY c.id
        )
        FROM transactions c
        LEFT JOIN budget_items bi_child ON c.budget_item_id = bi_child.id
        WHERE c.parent_transaction_id = t.id
        ), '[]'::jsonb
      ) as split_children
    FROM transactions t
    LEFT JOIN accounts a ON t.account_id = a.id
    LEFT JOIN budget_items bi ON t.budget_item_id = bi.id
    LEFT JOIN budget_period bp ON t.budget_period_id = bp.id
    LEFT JOIN budget_period_items bpi ON t.budget_period_item_id = bpi.id
    LEFT JOIN budget_items bi_from_bpi ON bpi.budget_item_id = bi_from_bpi.id
    LEFT JOIN merchants m ON t.merchant_id = m.id
    LEFT JOIN users u_assigned ON t.assigned_to = u_assigned.id
    LEFT JOIN transactions parent_t ON t.parent_transaction_id = parent_t.id
    LEFT JOIN transactions pair_t ON t.transfer_transaction_id = pair_t.id
    LEFT JOIN accounts pair_a ON pair_t.account_id = pair_a.id
    LEFT JOIN budget_items pair_bi ON pair_t.budget_item_id = pair_bi.id
    WHERE t.id = ${transactionId}
  `.execute(getDb());
  const row = result.rows[0];
  if (!row) return null;
  // The closed period that locks it, as the lists say it: its own, a split's, its parent's or
  // the other side of its transfer's.
  const closedPeriodName = (await closedPeriodNamesOfTransactions([transactionId])).get(transactionId) ?? null;
  const childIds = row.split_children.map((child) => child.id);
  const categories = await categoriesOfTransactions([transactionId, ...childIds]);
  const split_children = row.split_children.map((child) => ({ ...child, ...(categories.get(child.id) ?? NO_CATEGORY) }));
  const [detail] = await withFoundFacts([{ ...row, split_children, closed_period_name: closedPeriodName, ...categories.get(transactionId) }]);
  return detail ?? null;
}

