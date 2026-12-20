import { sql } from 'kysely';
import { taggingType, transactionCategorySource, type TransactionCategoryResponse } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { categoryPaths } from '../tagRules/TagRuleService.js';
import { lockCategoryRowsOf } from '../tagRules/engine.js';
import { queueTransactions, runTagRuleQueue } from '../tagRules/queue.js';
import { lockTransactionsForReference } from './locks.js';
import { invalidCategoryReference, notFound, splitParentCategoryRefused } from './refusal.js';

const logger = createLogger({ service: 'TransactionCategories' });

/**
 * A transaction's category: the one a person or a rule gave it (transaction_categories), else
 * its budget item's. The money flow counts each transaction under it; the answers carry it as
 * {@link TransactionCategoryResponse} fields, the category as its path ("Expense › Home").
 */

interface CategoryOfRow {
  id: number;
  is_split_parent: boolean;
  category_id: number | null;
  category_uuid: string | null;
  type: string | null;
  budget_item_category_id: number | null;
  rule_name: string | null;
}

/** No category: a transaction with none, or a split one (its splits have theirs). */
const NONE: TransactionCategoryResponse = { category_uuid: null, category_name: null, category_source: null, category_rule_name: null };

/** The category fields of the transactions `ids`, by id: one query, and one of the category tree. */
export async function categoriesOfTransactions(ids: readonly number[]): Promise<Map<number, TransactionCategoryResponse>> {
  const out = new Map<number, TransactionCategoryResponse>();
  if (ids.length === 0) return out;
  const { rows } = await sql<CategoryOfRow>`
    SELECT t.id, t.is_split_parent, COALESCE(tc.category_id, bi.category_id) AS category_id, c.uuid AS category_uuid,
           tc.type, bi.category_id AS budget_item_category_id, r.name AS rule_name
      FROM transactions t
      LEFT JOIN transaction_categories tc ON tc.transaction_id = t.id
      LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
      LEFT JOIN categories c ON c.id = COALESCE(tc.category_id, bi.category_id)
      LEFT JOIN tag_rules r ON r.id = tc.tag_rule_id
     WHERE t.id = ANY (${[...ids]}::int[])
  `.execute(getDb());
  const paths = rows.some((row) => row.category_id !== null) ? await categoryPaths() : new Map<number, string>();
  for (const row of rows) {
    // A split transaction is in no category: each split is counted in its own. A person's from
    // before the split is kept, for an unsplit, but not answered.
    if (row.is_split_parent) {
      out.set(row.id, NONE);
      continue;
    }
    const source =
      row.type === null
        ? row.budget_item_category_id !== null
          ? transactionCategorySource.enum.budget_item
          : null
        : row.type === taggingType.enum.auto
          ? transactionCategorySource.enum.rule
          : transactionCategorySource.enum.manual;
    out.set(row.id, {
      category_uuid: row.category_uuid,
      category_name: row.category_id === null ? null : (paths.get(row.category_id) ?? null),
      category_source: row.category_uuid === null ? null : source,
      category_rule_name: row.category_uuid === null ? null : row.rule_name,
    });
  }
  return out;
}

/** A list's rows, each with its category fields ({@link categoriesOfTransactions}). */
export async function withCategories<T extends { id: number }>(rows: readonly T[]): Promise<(T & TransactionCategoryResponse)[]> {
  const categories = await categoriesOfTransactions(rows.map((row) => row.id));
  return rows.map((row) => ({ ...row, ...(categories.get(row.id) ?? NONE) }));
}

/**
 * Writes the category a person gave each transaction of `choices` (its id to the category's; the
 * caller has locked both), or with null takes off the one it has, a person's or a rule's: the rules
 * look at it again before the request commits. The rows are locked first, in transaction order
 * (lockCategoryRowsOf).
 */
export async function writeCategoriesByHand(choices: ReadonlyMap<number, number | null>, userId: number | null): Promise<void> {
  const chosen = [...choices].filter((choice): choice is [number, number] => choice[1] !== null).sort(([a], [b]) => a - b);
  const cleared = [...choices].filter(([, categoryId]) => categoryId === null).map(([id]) => id);
  await lockCategoryRowsOf([...choices.keys()]);
  if (chosen.length > 0) {
    await sql`
      INSERT INTO transaction_categories (transaction_id, category_id, type, tag_rule_id, user_id)
      SELECT transaction_id, category_id, ${taggingType.enum.manual}, NULL, ${userId}::int
        FROM unnest(${chosen.map(([id]) => id)}::int[], ${chosen.map(([, categoryId]) => categoryId)}::int[]) AS chosen(transaction_id, category_id)
       ORDER BY transaction_id
      ON CONFLICT (tenant_id, transaction_id)
      DO UPDATE SET category_id = EXCLUDED.category_id, type = EXCLUDED.type, tag_rule_id = NULL, user_id = EXCLUDED.user_id
    `.execute(getDb());
  }
  if (cleared.length > 0) {
    await getDb().deleteFrom('transaction_categories').where('transaction_id', 'in', cleared).execute();
    await queueTransactions(cleared);
  }
}

/**
 * A person gives the transaction `uuid` the category `categoryUuid` (it stays, whatever the
 * rules say), or with null takes theirs (or a rule's) off: the rules decide again before the
 * request commits, and with none that matches, its budget item's category stands. The
 * transaction is locked first (FOR KEY SHARE), as a tag put on it is. A split transaction
 * takes none of its own (409 SPLIT_PARENT_CATEGORY): its splits do. Answers its category.
 */
export async function setTransactionCategory(uuid: string, categoryUuid: string | null, userId: number): Promise<TransactionCategoryResponse> {
  const [transactionId] = await lockTransactionsForReference((eb) => eb('uuid', '=', uuid));
  if (!transactionId) throw notFound('Transaction not found');
  if (categoryUuid !== null) {
    const parent = await getDb().selectFrom('transactions').select('is_split_parent').where('id', '=', transactionId).executeTakeFirst();
    if (parent?.is_split_parent) throw splitParentCategoryRefused();
    const category = await getDb().selectFrom('categories').select('id').where('uuid', '=', categoryUuid).forKeyShare().executeTakeFirst();
    if (!category) throw invalidCategoryReference();
    await writeCategoriesByHand(new Map([[transactionId, category.id]]), userId);
    logger.info({ transactionId, categoryId: category.id }, 'Category set on transaction');
  } else {
    await writeCategoriesByHand(new Map([[transactionId, null]]), userId);
    // The rules look at it again now, so the answer says what they gave (settling again before COMMIT finds nothing).
    await runTagRuleQueue();
    logger.info({ transactionId }, 'Category taken off transaction');
  }
  return (await categoriesOfTransactions([transactionId])).get(transactionId) ?? NONE;
}
