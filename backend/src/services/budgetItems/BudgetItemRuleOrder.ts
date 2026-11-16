import { sql } from 'kysely';
import { ruleOrderPriorities } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { present } from '../../utils/present.js';
import { DomainError } from '../domainErrors.js';
import { isLockConflict } from '../transactions/locks.js';
import { BudgetItemMatchingRuleError, BudgetItemMatchingRules } from './BudgetItemMatchingRules.js';

const logger = createLogger({ service: 'BudgetItemRuleOrder' });

/**
 * A budget item's rules put in a new order (the Rules page's drag and its Move up / Move down):
 * the order becomes their priorities.
 *
 * The matcher (BudgetItemMatcher) tries the rules by priority, lowest first, then the oldest,
 * then the lowest id; a merchant's rules before the rules without one. Priority is one number
 * across the ledger, so another item's rules sit between this item's. A reorder keeps the
 * numbers this item's rules already hold and hands them out in the new order (ruleOrderPriorities
 * in @nuggets/shared): the item's rules keep their places among the other items' rules, and
 * only theirs change. Where two of them shared a number (every rule starts at 100), one moves to
 * a free number between the same two of the other items' priorities, so the order no longer
 * rests on which was made first; only where the numbers leave no room does it pass another
 * item's rule. No other rule changes. Priorities so packed that the item's rules can't each have
 * one are a 409 RULE_ORDER_NO_ROOM.
 *
 * The request names every rule of the item, once each. One missing, one that isn't the item's
 * (another item's, another ledger's: under RLS that is no rule at all), or one added or moved
 * since the page loaded is a 409 RULE_ORDER_STALE, and nothing is written. The item's rules
 * are locked first, so a concurrent edit or reorder waits for this one, or this one for it
 * (a later reorder's full list wins). An order the rules already have writes nothing.
 */

const ruleOrderStale = (details: { missing: number; unknown: number }) =>
  new BudgetItemMatchingRuleError(
    409,
    'RULE_ORDER_STALE',
    'The rules changed since this page loaded (one was added, removed or moved to another budget item). Reload them and try again.',
    details,
    { heading: 'The rules changed' },
  );

export class BudgetItemRuleOrder {
  private readonly rules = new BudgetItemMatchingRules();

  /**
   * Give the rules of the budget item `itemUuid` the order `ruleUuids` names (first tried
   * first), and answer the item's rules as the list route does.
   */
  async reorder(itemUuid: string, ruleUuids: readonly string[]) {
    const db = getDb();
    const item = await db.selectFrom('budget_items').select('id').where('uuid', '=', itemUuid).executeTakeFirst();
    if (!item) {
      throw new BudgetItemMatchingRuleError(404, 'NOT_FOUND', 'The specified budget item does not exist', {}, { heading: 'Budget item not found' });
    }

    try {
      // Lock first, then read the order: a rule another request moved or re-prioritised while
      // this one waited is read as that request left it. NO KEY UPDATE, the lock a priority's
      // UPDATE takes: a bank sync holds the rules it matched by KEY SHARE, which this doesn't wait
      // for. In id order, the order every writer of several rules locks them in (the bulk pause,
      // BudgetItemRuleBulk), so two that share rules wait for each other rather than deadlock.
      await sql`SELECT id FROM budget_item_matching_rules WHERE budget_item_id = ${item.id} ORDER BY id FOR NO KEY UPDATE`.execute(db);
    } catch (err) {
      if (!isLockConflict(err)) throw err;
      logger.warn({ err }, 'Could not lock the budget item rules to reorder them');
      throw new DomainError(409, 'RECORD_BUSY', 'These rules were being changed at the same time. Try again.');
    }
    const { rows } = await sql<{ id: number; uuid: string; priority: number | null }>`
      SELECT id, uuid, priority
        FROM budget_item_matching_rules
       WHERE budget_item_id = ${item.id}
       ORDER BY priority ASC NULLS LAST, created_at ASC, id ASC
    `.execute(db);

    const wanted = ruleUuids.map((uuid) => uuid.toLowerCase());
    const held = new Map(rows.map((row) => [row.uuid.toLowerCase(), row]));
    const unknown = wanted.filter((uuid) => !held.has(uuid)).length;
    const named = new Set(wanted);
    const missing = rows.filter((row) => !named.has(row.uuid.toLowerCase())).length;
    if (unknown > 0 || missing > 0 || wanted.length !== rows.length) throw ruleOrderStale({ missing, unknown });

    const unchanged = rows.every((row, i) => row.uuid.toLowerCase() === wanted[i]);
    if (!unchanged) {
      const others = await sql<{ priority: number | null }>`
        SELECT priority FROM budget_item_matching_rules WHERE budget_item_id IS DISTINCT FROM ${item.id}
      `.execute(db);
      let priorities: number[];
      try {
        priorities = ruleOrderPriorities(rows.map((row) => row.priority), others.rows.map((row) => row.priority));
      } catch (err) {
        if (!(err instanceof RangeError)) throw err;
        throw new BudgetItemMatchingRuleError(409, 'RULE_ORDER_NO_ROOM', 'These rules’ priorities leave no room to order them. Give them other priorities in the rule form, then try again.');
      }
      const changes = wanted.flatMap((uuid, i) => {
        const row = present(held.get(uuid), 'the rule');
        const priority = present(priorities[i], 'its priority');
        return row.priority === priority ? [] : [{ id: row.id, priority }];
      });
      if (changes.length > 0) {
        await sql`
          UPDATE budget_item_matching_rules AS r
             SET priority = v.priority
            FROM unnest(${changes.map((c) => c.id)}::int[], ${changes.map((c) => c.priority)}::int[]) AS v(id, priority)
           WHERE r.id = v.id AND r.budget_item_id = ${item.id}
        `.execute(db);
      }
    }
    return this.rules.list({ budgetItemUuid: itemUuid });
  }
}
