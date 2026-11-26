import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { readActiveRules, settleBudgetItems, settleTransactions } from './engine.js';
import { lockTagRulesShared } from './locks.js';
import { taggableType } from '@nuggets/shared';

const logger = createLogger({ service: 'TagRuleQueue' });

/** Queue rows taken at a time. */
const TAKE = 5000;

/**
 * Settles tag_rule_queue: the transactions and budget items written in this transaction
 * whose tags the rules must look at again (the triggers note them). withTenant runs it just
 * before COMMIT, when the queue has rows, so a write's tags are right when it commits, whatever
 * path wrote it. A row another transaction holds is skipped (it settles its own); one left
 * committed (a write outside the server) is settled here too.
 *
 * It takes the tenant's tag rule lock shared first, as every change of the rules takes it
 * whole: a settle reads the rules a change committed (it waits for one under way), and a change's
 * run over the tenant sees the writes settled before it (it waits for them). With no rule on it
 * still settles what is queued: a rule a delete turned off (tag_rules_named_row_deleted) queues
 * what it gave, whose auto tags and categories go.
 *
 * Settling writes only taggings, which note nothing, so the queue empties.
 */
export async function runTagRuleQueue(): Promise<void> {
  await lockTagRulesShared();
  let rules: Awaited<ReturnType<typeof readActiveRules>> | null = null;
  for (;;) {
    const taken = await sql<{ taggable_type: string; taggable_id: number }>`
      DELETE FROM tag_rule_queue q
       WHERE q.id IN (SELECT id FROM tag_rule_queue ORDER BY id LIMIT ${TAKE} FOR UPDATE SKIP LOCKED)
      RETURNING q.taggable_type, q.taggable_id
    `.execute(getDb());
    if (taken.rows.length === 0) return;
    rules ??= await readActiveRules();
    const transactionIds = taken.rows.filter((row) => row.taggable_type === taggableType.enum.transaction).map((row) => row.taggable_id);
    const budgetItemIds = taken.rows.filter((row) => row.taggable_type === taggableType.enum.budget_item).map((row) => row.taggable_id);
    const fromItems = await settleBudgetItems(budgetItemIds, rules);
    const fromTransactions = await settleTransactions(transactionIds, rules);
    const changed = fromItems.added + fromItems.removed + fromItems.rewritten + fromTransactions.added + fromTransactions.removed + fromTransactions.rewritten;
    if (changed > 0 || taken.rows.length >= TAKE) {
      logger.debug({ transactions: transactionIds.length, budgetItems: budgetItemIds.length, changed }, 'Tag rules settled');
    }
  }
}

/**
 * Notes the transactions `ids` in tag_rule_queue, for the rules to look at again before COMMIT:
 * for a write the queue triggers don't see (a category set or taken off, one deleted).
 */
export async function queueTransactions(ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  await sql`
    INSERT INTO tag_rule_queue (taggable_type, taggable_id)
    SELECT ${taggableType.enum.transaction}, id FROM unnest(${[...new Set(ids)]}::int[]) AS id
    ON CONFLICT ON CONSTRAINT tag_rule_queue_key DO NOTHING
  `.execute(getDb());
}
