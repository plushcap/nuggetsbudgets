import { sql } from 'kysely';
import { budgetExpenseType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, centsToNumber, numericToCents } from '../../utils/money.js';
import { TYPE_CHANGE_SOURCE } from '../BudgetService.js';
import { assertPeriodItemsOpen } from '../budgetPeriods/closedPeriods.js';
import {
  BudgetItemArchiveError, currentPeriodItem, dropOpenBillDueDates, envelopeBalance, remainingCents,
} from './BudgetItemArchiveService.js';
import { tenantMoneyText } from '../tenantMoneyFormat.js';

const logger = createLogger({ service: 'BudgetItemTypeChange' });

/** A period item's budget and spending within its own month (as a monthly item's are counted), in cents. */
async function monthFigures(periodItemId: number): Promise<{ budgetCents: number; actualCents: number }> {
  const { rows } = await sql<{ budget: string | null; actual: string | null }>`
    SELECT calculate_budget_for_period_item(${periodItemId}::int) AS budget,
           calculate_actual_for_period_item(${periodItemId}::int) AS actual
  `.execute(getDb());
  return { budgetCents: numericToCents(rows[0]?.budget), actualCents: numericToCents(rows[0]?.actual) };
}

interface Before {
  id: number;
  name: string;
  rollover: boolean | null;
  isbill: boolean | null;
  expense_type: string | null;
}

interface Changes {
  rollover?: unknown;
  isbill?: unknown;
  expense_type?: unknown;
}

/**
 * Changing what kind of budget item something is (monthly ↔ envelope, expense
 * ↔ bill) without breaking its history. Whether an item rolls over is read
 * live by the budget functions, so flipping it re-reads every past period. Once the
 * item has history the change is refused before this runs (definitionLock.ts,
 * refuseLockedDefinitionChange, which the editor calls first), so what is left here is for
 * an item that has, at most, the plan of one month that hasn't ended:
 *
 * - envelope → monthly would make its balance vanish, so it's refused while
 *   the envelope holds money (transfer it first, as for archiving);
 * - monthly → envelope would turn every past month's leftover or overspend
 *   into the new envelope's balance, so a carry-over event resets it to what
 *   this month had left. That fixes this month and the ones after it; a
 *   period before it, viewed afterwards, shows the running balance as if the
 *   item had always been an envelope (accepted, not stored). With the lock above the
 *   two readings agree for an item that gets this far once a period has started (it has
 *   nothing in a month gone by), so the event is written only where they differ: in a
 *   ledger whose periods are all ahead, where the latest stands for the current one and
 *   the item's one plan is in an earlier one;
 * - bill → not a bill drops its open due dates ahead; past ones stay, and come
 *   back if it becomes a bill again.
 *
 * Call {@link before} ahead of the UPDATE and {@link after} once it's done,
 * inside the same transaction.
 */
export class BudgetItemTypeChange {
  /**
   * The month's budget and spending as a monthly item, in cents, and the row they are on:
   * what it has left is worked out from them once the item is saved, as the kind it then is
   * (an income item's is what came in less the budget, the other way round from an expense's).
   */
  private carry: { periodItemId: number; budgetCents: number; actualCents: number } | null = null;

  private constructor(private readonly item: Before, private readonly changes: Changes) {}

  static async before(item: Before, changes: Changes): Promise<BudgetItemTypeChange> {
    const change = new BudgetItemTypeChange(item, changes);
    if (change.turnsMonthly) {
      const balance = await envelopeBalance(item.id);
      if (balance !== 0) {
        throw new BudgetItemArchiveError(
          `${item.name} holds ${await tenantMoneyText(balance)}. Transfer it to another budget item first; only an empty envelope can become a monthly item.`,
          409,
        );
      }
    }
    if (change.turnsEnvelope) {
      const periodItemId = await currentPeriodItem(item.id);
      if (periodItemId != null) change.carry = { periodItemId, ...await monthFigures(periodItemId) };
    }
    return change;
  }

  private get turnsMonthly(): boolean {
    return this.item.rollover === true && this.changes.rollover === false;
  }

  private get turnsEnvelope(): boolean {
    return this.item.rollover !== true && this.changes.rollover === true;
  }

  private get stopsBeingBill(): boolean {
    return this.item.isbill === true && this.changes.isbill === false;
  }

  async after(userId: number): Promise<void> {
    if (this.carry) {
      // As an envelope its remaining now sums every period so far; one event
      // brings it back to what this month had left as a monthly item. In cents
      // (utils/money.ts); the log line names the item and whether an event was
      // booked, not the amounts.
      const { periodItemId, budgetCents, actualCents } = this.carry;
      const income = (this.changes.expense_type !== undefined ? this.changes.expense_type : this.item.expense_type) === budgetExpenseType.enum.Income;
      const cents = income ? actualCents - budgetCents : budgetCents + actualCents;
      // What the event adds to the envelope's budget: an income item's remaining falls as its budget rises.
      const adjustment = (cents - await remainingCents(periodItemId)) * (income ? -1 : 1);
      if (adjustment !== 0) {
        // The event goes in the current period: not while that one is closed (409 BUDGET_PERIOD_CLOSED).
        await assertPeriodItemsOpen([periodItemId]);
        await getDb().insertInto('budget_period_transactions').values({
          budget_period_item_id: periodItemId,
          budget_item_id: this.item.id,
          type: 'starting_balance',
          transaction_type: adjustment > 0 ? 'add' : 'remove',
          amount: centsToAmount(Math.abs(adjustment)),
          description: `Carried over ${await tenantMoneyText(centsToNumber(cents))} when ${this.item.name} became an envelope`,
          source_system: TYPE_CHANGE_SOURCE,
          user_id: userId,
        }).execute();
      }
      logger.info({ userId, budgetItemId: this.item.id, periodItemId, carriedOver: adjustment !== 0 }, 'Monthly budget item became an envelope');
    }
    if (this.stopsBeingBill) {
      await dropOpenBillDueDates(this.item.id);
      logger.info({ userId, budgetItemId: this.item.id }, 'Budget item is no longer a bill');
    }
  }
}
