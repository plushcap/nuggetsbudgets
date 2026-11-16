import { sql } from 'kysely';
import { budgetItemStatus } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { lockBudgetItemRows } from '../BudgetService.js';
import { isLockConflict } from '../transactions/locks.js';
import { BudgetPeriodError } from './BudgetPeriodError.js';

/**
 * Which periods a budget item has a row in (`budget_period_items`), around closed periods.
 *
 * A closed period's Budget page lists the items it had when it was closed. So a budget item or
 * goal made after the close, or restored after it, gets a row in each open period only: it
 * shows in no closed month (it had no figures there; a row would only add a $0.00 line and
 * raise the month's item count). Its figures are worked out from the event log and the
 * transactions, which a closed period keeps out anyway, so they don't change; an envelope's
 * balance runs on from its first open period as before (calculate_remaining_for_period_item
 * sums the periods by start date, with or without a row in each).
 *
 * The writers that give an item its rows:
 *
 *   - creating an item or a goal, and restoring an archived item: {@link lockedOpenPeriodIds};
 *   - creating a period (create_budget_period_with_items): a new period is open, and never
 *     comes before a closed one (periodOrder.ts);
 *   - reopening a period: {@link addRowsForActiveItems}, for the items made while it was closed;
 *   - a merge gives the target a row wherever the merged item's history goes, closed periods
 *     included: the history moves under the target, and a closed month's totals stay.
 *
 * `closedPeriodWriters.test.ts` lists every file that writes `budget_period_items`.
 */

const logger = createLogger({ service: 'BudgetPeriodRows' });

/**
 * The ledger's open periods (not closed; archived ones count: they are only hidden from the
 * pickers), by id, each locked FOR SHARE to the end of the transaction, the closed-period checks'
 * lock: a close under way (FOR UPDATE) is waited for and then seen, and one that comes after waits
 * for this write and then counts its rows. A lock not granted in time is a 409 RECORD_BUSY
 * (`nothingDone` says what wasn't).
 */
export async function lockedOpenPeriodIds(nothingDone = 'nothing was saved'): Promise<number[]> {
  try {
    const rows = await getDb()
      .selectFrom('budget_period')
      .select(['id', 'closed_at'])
      .orderBy('id')
      .forShare()
      .execute();
    return rows.filter((row) => row.closed_at === null).map((row) => row.id);
  } catch (err) {
    if (!isLockConflict(err)) throw err;
    logger.warn({ err }, 'Could not lock the budget periods in time; nothing saved');
    throw new BudgetPeriodError(409, 'RECORD_BUSY', `The budget periods were being changed at the same time, so ${nothingDone}. Try again.`);
  }
}

/**
 * Give `budgetItemId` a row in each period of `periodIds` it has none in ($0.00 starting, no
 * budget: a row is a place on the Budget page, not money). Answers how many it was given.
 */
export async function addPeriodRows(budgetItemId: number, periodIds: readonly number[]): Promise<number> {
  if (periodIds.length === 0) return 0;
  const { rows } = await sql<{ id: number }>`
    INSERT INTO budget_period_items (budget_period_id, budget_item_id, starting)
    SELECT p, ${budgetItemId}::int, 0 FROM UNNEST(${[...periodIds]}::int[]) AS p
    ON CONFLICT ON CONSTRAINT budget_period_items_budget_period_id_budget_item_id_key DO NOTHING
    RETURNING id
  `.execute(getDb());
  return rows.length;
}

/**
 * For a period being reopened, before the period's own row is locked: the ledger's budget item
 * rows lock ('add', as a new period takes it: an archive or a merge under way finishes first,
 * and its item is then left out), then the items that aren't archived, FOR KEY SHARE in id
 * order, the lock the rows' foreign keys take. Taken after the period's row, an item edit that
 * held its item (FOR UPDATE) and then asked for the period (FOR SHARE, a starting balance dated
 * in it) deadlocked with the reopen; now one waits for the other. {@link addRowsForActiveItems}
 * then gives each a row there. A lock not granted in time is a 409 RECORD_BUSY.
 */
export async function lockRowsForReopen(): Promise<void> {
  await lockBudgetItemRows('add', 'nothing was reopened');
  try {
    await sql`
      SELECT id FROM budget_items
       WHERE COALESCE(status, ${budgetItemStatus.enum.active}) <> ${budgetItemStatus.enum.archived}
       ORDER BY id FOR KEY SHARE
    `.execute(getDb());
  } catch (err) {
    if (!isLockConflict(err)) throw err;
    logger.warn({ err }, 'Could not lock the budget items in time; nothing reopened');
    throw new BudgetPeriodError(409, 'RECORD_BUSY', 'The budget items were being changed at the same time, so nothing was reopened. Try again.');
  }
}

/** A row in `periodId`, once it is open again, for every item that isn't archived and has none there (the ones made or restored while it was closed); no budget comes with it, so the month's plan stays as it was. How many were added. */
export async function addRowsForActiveItems(periodId: number): Promise<number> {
  const { rows } = await sql<{ id: number }>`
    INSERT INTO budget_period_items (budget_period_id, budget_item_id, starting)
    SELECT ${periodId}::int, bi.id, 0
      FROM budget_items bi
     WHERE COALESCE(bi.status, ${budgetItemStatus.enum.active}) <> ${budgetItemStatus.enum.archived}
     ORDER BY bi.id
    ON CONFLICT ON CONSTRAINT budget_period_items_budget_period_id_budget_item_id_key DO NOTHING
    RETURNING id
  `.execute(getDb());
  if (rows.length > 0) logger.info({ periodId, added: rows.length }, 'Gave the reopened period a row for each item made while it was closed');
  return rows.length;
}
