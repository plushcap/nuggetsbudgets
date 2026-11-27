import { sql } from 'kysely';
import {
  TAG_RULE_REVIEW_LIMIT,
  taggingType,
  type TagRuleAssignCategoryResponse,
  type TagRuleCategoryReview,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { categoriesOfTransactions } from '../transactions/categories.js';
import { lockTransactionsForReference } from '../transactions/locks.js';
import { parseStoredConditions, type StoredGroup } from './conditions.js';
import { lockCategoryRowsOf, matchingNow, transactionsMatching } from './engine.js';
import { lockTagRulesShared } from './locks.js';
import { categoryPaths } from './TagRuleService.js';
import { tagRuleHasProblem, tagRuleNotCategoryRule, tagRuleNotFound } from './TagRuleError.js';

const logger = createLogger({ service: 'CategoryRuleReview' });

/**
 * A category rule's matches against its category: a review of the ones elsewhere, and putting
 * the ones a person chose in its category, as that person's choice. The rule itself never moves
 * them: it doesn't touch a category chosen by hand or given once by a one-way rule, and an
 * earlier rule's match comes first. Both read the saved rule, never a draft.
 */

interface ReviewedRule {
  id: number;
  categoryId: number;
  categoryUuid: string;
  conditions: StoredGroup;
}

/** The saved category rule `uuid`: refused when there is none, it gives a tag, or it names a deleted row. */
async function categoryRule(uuid: string): Promise<ReviewedRule> {
  const row = await getDb()
    .selectFrom('tag_rules as r')
    .leftJoin('categories as c', 'c.id', 'r.category_id')
    .select(['r.id', 'r.category_id', 'c.uuid as category_uuid', 'r.conditions', 'r.problem'])
    .where('r.uuid', '=', uuid)
    .executeTakeFirst();
  if (!row) throw tagRuleNotFound();
  if (row.category_id === null || row.category_uuid === null) throw tagRuleNotCategoryRule();
  if (row.problem !== null) throw tagRuleHasProblem();
  return { id: row.id, categoryId: row.category_id, categoryUuid: row.category_uuid, conditions: parseStoredConditions(row.conditions) };
}

/** A transaction's category now: a person's or a rule's, else its budget item's (none: null). */
const CURRENT_CATEGORY = sql`COALESCE(tc.category_id, bi.category_id)`;

/**
 * What the category rule `uuid` matches now: how many, how many are in its category already,
 * and the latest of the others, each with its category and where that comes from.
 */
export async function reviewCategoryRule(uuid: string): Promise<TagRuleCategoryReview> {
  const rule = await categoryRule(uuid);
  const { transactionIds } = await matchingNow('transactions', rule.conditions);
  const paths = await categoryPaths();
  const category = { uuid: rule.categoryUuid, path: paths.get(rule.categoryId) ?? '' };
  if (transactionIds.length === 0) return { category, matches: 0, in_category: 0, elsewhere: 0, transactions: [] };
  const counted = await sql<{ in_category: string; elsewhere: string }>`
    SELECT count(*) FILTER (WHERE ${CURRENT_CATEGORY} IS NOT DISTINCT FROM ${rule.categoryId})::text AS in_category,
           count(*) FILTER (WHERE ${CURRENT_CATEGORY} IS DISTINCT FROM ${rule.categoryId})::text AS elsewhere
      FROM transactions t
      LEFT JOIN transaction_categories tc ON tc.transaction_id = t.id
      LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
     WHERE t.id = ANY (${transactionIds}::int[])
  `.execute(getDb());
  const listed = await sql<{
    id: number;
    uuid: string;
    transaction_date: string;
    description: string | null;
    amount: string;
    account_name: string | null;
    merchant_name: string | null;
  }>`
    SELECT t.id, t.uuid, t.transaction_date::text AS transaction_date, t.description, t.amount::text AS amount,
           a.name AS account_name, m.name AS merchant_name
      FROM transactions t
      LEFT JOIN transaction_categories tc ON tc.transaction_id = t.id
      LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
      LEFT JOIN accounts a ON a.id = t.account_id
      LEFT JOIN merchants m ON m.id = t.merchant_id
     WHERE t.id = ANY (${transactionIds}::int[]) AND ${CURRENT_CATEGORY} IS DISTINCT FROM ${rule.categoryId}
     ORDER BY t.transaction_date DESC, t.id DESC
     LIMIT ${TAG_RULE_REVIEW_LIMIT}
  `.execute(getDb());
  const categories = await categoriesOfTransactions(listed.rows.map((row) => row.id));
  const counts = counted.rows[0];
  return {
    category,
    matches: transactionIds.length,
    in_category: Number(counts?.in_category ?? 0),
    elsewhere: Number(counts?.elsewhere ?? 0),
    transactions: listed.rows.map(({ id, ...row }) => ({
      ...row,
      category_uuid: null,
      category_name: null,
      category_source: null,
      category_rule_name: null,
      ...categories.get(id),
    })),
  };
}

/**
 * Puts the transactions `uuids` in the category rule `uuid`'s category, as the person `userId`'s
 * choice (it stays, whatever the rules say): each one only while the rule still matches it and it
 * is in another category or none. The others (changed meanwhile, split, deleted) are left.
 *
 * The tag rule lock is taken shared first, as a write's settle does, so the rule can't change
 * while its matches are checked; then the transactions, in id order, FOR KEY SHARE (a delete under
 * way is waited for, and the deleted ones left out), as a person's category is set; then their
 * category rows, in transaction order, as every write of several does (lockCategoryRowsOf).
 */
export async function assignCategoryRuleMatches(uuid: string, uuids: readonly string[], userId: number): Promise<TagRuleAssignCategoryResponse> {
  await lockTagRulesShared();
  const rule = await categoryRule(uuid);
  const locked = await lockTransactionsForReference((eb) => eb('uuid', 'in', uuids.map((each) => each.toLowerCase())));
  // Its category too, as a person's is set (a delete of it waits for the rule lock, which this holds).
  const category = await getDb().selectFrom('categories').select('id').where('id', '=', rule.categoryId).forKeyShare().executeTakeFirst();
  if (!category) throw tagRuleNotFound();
  const matching = await transactionsMatching(rule.conditions, locked);
  let assigned = 0;
  if (matching.length > 0) {
    // Their category rows too, in transaction order, before any is written, as a settle does.
    await lockCategoryRowsOf(matching);
    const written = await sql`
      INSERT INTO transaction_categories (transaction_id, category_id, type, tag_rule_id, user_id)
      SELECT t.id, ${rule.categoryId}, ${taggingType.enum.manual}, NULL, ${userId}
        FROM transactions t
        LEFT JOIN transaction_categories tc ON tc.transaction_id = t.id
        LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
       WHERE t.id = ANY (${matching}::int[]) AND ${CURRENT_CATEGORY} IS DISTINCT FROM ${rule.categoryId}
       ORDER BY t.id
      ON CONFLICT (tenant_id, transaction_id)
      DO UPDATE SET category_id = EXCLUDED.category_id, type = EXCLUDED.type, tag_rule_id = NULL, user_id = EXCLUDED.user_id
    `.execute(getDb());
    assigned = Number(written.numAffectedRows ?? 0);
  }
  logger.info({ tagRuleId: rule.id, categoryId: rule.categoryId, assigned, asked: uuids.length }, 'Category rule matches put in its category');
  return { assigned, skipped: uuids.length - assigned };
}
