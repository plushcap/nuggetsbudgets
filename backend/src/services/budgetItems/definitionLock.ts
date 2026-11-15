import { sql, type RawBuilder } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { budgetItemKindDifferences, type BudgetItemKind } from '@nuggets/shared';
import { DomainError } from '../domainErrors.js';

/**
 * A budget item's definition is fixed once it has history.
 *
 * The budget figures are computed live from the item's current row: whether it rolls over
 * (calculate_remaining_for_period_item sums an envelope's every period so far, a monthly
 * item's own), whether it is income (which turns the sign of what is left), and its type
 * (the Budget page's sections and envelope totals, and the close-out checks, go by Monthly /
 * Envelope / Goal). Changing one of them would restate every past month, closed ones included,
 * so the change is refused once the item has been used: 409 BUDGET_ITEM_DEFINITION_LOCKED.
 * A new item is made for the new way, and this one archived.
 *
 * "Has history" is one definition, {@link definitionLockedSql}, which the edit refuses by
 * and the items' answers carry (`definition_locked`), so the pages disable the controls by
 * the server's word, not their own guess.
 */

/** The code of the 409 a change to a locked item's definition answers. */
export const BUDGET_ITEM_DEFINITION_LOCKED = 'BUDGET_ITEM_DEFINITION_LOCKED';

/** The fields of a budget item that its history fixes. */
export const DEFINITION_FIELDS = ['expense_type', 'type', 'rollover'] as const;
export type DefinitionField = (typeof DEFINITION_FIELDS)[number];

const FIELD_WORDS: Record<DefinitionField, string> = {
  expense_type: 'whether it is income or an expense',
  type: 'its type',
  rollover: 'whether it rolls over',
};

/** A change to the definition of an item that has history: 409 BUDGET_ITEM_DEFINITION_LOCKED, naming the fields. */
export class BudgetItemDefinitionLockedError extends DomainError {
  constructor(name: string, fields: readonly DefinitionField[]) {
    const what = fields.map((field) => FIELD_WORDS[field]).join(' and ');
    super(
      409,
      BUDGET_ITEM_DEFINITION_LOCKED,
      `${name} has transactions or budget history, so ${what} can’t change: that would change what past months show. ` +
        'Make a new budget item for the new way, and archive this one when it is no longer needed.',
      { fields: [...fields] },
      { heading: `${name} can’t change its kind any more` },
    );
  }
}

/** The code of the 409 a merge of two items of different kinds answers. */
export const BUDGET_ITEM_KIND_MISMATCH = 'BUDGET_ITEM_KIND_MISMATCH';

type KindOf = { name: string } & BudgetItemKind;

const typeWord = (value: string | null | undefined) => (value == null || value === '' ? 'has no type' : `is of type ${value}`);

/** How the two items differ in one field, in words. */
function difference(field: DefinitionField, item: KindOf, into: KindOf): string {
  if (field === 'rollover') {
    return item.rollover === true
      ? `${item.name} rolls over and ${into.name} doesn’t`
      : `${into.name} rolls over and ${item.name} doesn’t`;
  }
  if (field === 'type') return `${item.name} ${typeWord(item.type)} and ${into.name} ${typeWord(into.type)}`;
  const word = (value: string | null | undefined) => (value == null || value === '' ? 'nothing' : value);
  return `${item.name} is filed as ${word(item.expense_type)} and ${into.name} as ${word(into.expense_type)}`;
}

/**
 * A merge of an item into one of another kind: 409 BUDGET_ITEM_KIND_MISMATCH, naming both
 * items and the fields they differ in (`fields`). A merge moves the item's history under
 * the target, where it is counted the target's way (an expense's 200.00 as income, a month's
 * leftover as an envelope's balance), so it is refused always, whether or not either item
 * has history or a period is closed. One kind is the three definition fields holding the
 * same values (`sameBudgetItemKind`, `@nuggets/shared`).
 */
export class BudgetItemKindMismatchError extends DomainError {
  constructor(item: KindOf, into: KindOf) {
    const fields = budgetItemKindDifferences(item, into);
    super(
      409,
      BUDGET_ITEM_KIND_MISMATCH,
      `${item.name} can’t be merged into ${into.name}: ${fields.map((field) => difference(field, item, into)).join(', and ')}. ` +
        `A merge moves ${item.name}’s history under ${into.name}, where it would be counted ${into.name}’s way and change what past months show. ` +
        'Merge it into a budget item of the same kind, or archive it.',
      { fields },
      { heading: `${item.name} and ${into.name} are different kinds of budget item` },
    );
  }
}

/**
 * Whether the budget item `itemId` (an id, or a column of the query this is put in) has
 * history. It has when any of these is so:
 *
 * - a transaction is filed under it (any type, a split included);
 * - money was moved into or out of it (a transfer event), or it has a starting balance (a
 *   starting-balance event, a type change's or a merge's included);
 * - a planned amount (a budget event of more than 0) in more than one period, or in a period
 *   that is closed or has ended (its last day is before the household's today);
 * - a goal counts it, now or before (a link, whatever its days), or it is a goal that counts
 *   an envelope or an account, now or before: as another kind it would no longer be a goal,
 *   and its links and its past readings would be lost.
 *
 * So an item just created, with nothing but the plan of the month it was made in (or of one
 * month ahead), can still be corrected; one that has been used cannot. The event log doesn't
 * say which planned amounts were an item's first, so "more than one period, or a period gone
 * by" stands for "planned again since".
 */
export function definitionLockedSql(itemId: number | RawBuilder<unknown>): RawBuilder<boolean> {
  const id = typeof itemId === 'number' ? sql`${itemId}::int` : itemId;
  return sql<boolean>`(
    EXISTS (SELECT 1 FROM transactions used WHERE used.budget_item_id = ${id})
    OR EXISTS (
         SELECT 1 FROM budget_period_transactions moved
          WHERE moved.budget_item_id = ${id} AND moved.amount <> 0 AND moved.type <> 'budget_update')
    OR EXISTS (
         SELECT 1
           FROM budget_period_transactions planned
           JOIN budget_period_items planned_item ON planned_item.id = planned.budget_period_item_id
           JOIN budget_period planned_period ON planned_period.id = planned_item.budget_period_id
          WHERE planned.budget_item_id = ${id} AND planned.amount <> 0
            AND (planned_period.closed_at IS NOT NULL OR planned_period.end_date < app_today()))
    OR (SELECT COUNT(DISTINCT planned.budget_period_item_id)
          FROM budget_period_transactions planned
         WHERE planned.budget_item_id = ${id} AND planned.amount <> 0) > 1
    OR EXISTS (SELECT 1 FROM goal_budget_items linked WHERE linked.budget_item_id = ${id} OR linked.goal_id = ${id})
    OR EXISTS (SELECT 1 FROM budget_item_accounts counted WHERE counted.budget_item_id = ${id})
  )`;
}

/** Whether the item has history ({@link definitionLockedSql}). */
export async function definitionLocked(itemId: number): Promise<boolean> {
  const { rows } = await sql<{ locked: boolean }>`SELECT ${definitionLockedSql(itemId)} AS locked`.execute(getDb());
  return rows[0]?.locked === true;
}

/**
 * Refuse an update that changes a definition field of an item with history. A field sent
 * with the value the item holds is no change, so a form that sends the whole item still
 * saves. Called under the item's row lock (FOR UPDATE), which a transaction or a budget
 * event written for the item waits on, so the history read here is whole.
 */
export async function refuseLockedDefinitionChange(
  current: { id: number; name: string } & Record<DefinitionField, unknown>,
  updates: Record<string, unknown>,
): Promise<void> {
  const changed = DEFINITION_FIELDS.filter((field) => field in updates && updates[field] !== current[field]);
  if (changed.length === 0) return;
  if (await definitionLocked(current.id)) throw new BudgetItemDefinitionLockedError(current.name, changed);
}
