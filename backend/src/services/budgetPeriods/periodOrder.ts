import { sql } from 'kysely';
import { EARLIER_PERIOD_OPEN_CODE, LATER_PERIOD_CLOSED_CODE, PERIOD_BEFORE_CLOSED_CODE } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { isLockConflict } from '../transactions/locks.js';
import { BudgetPeriodError } from './BudgetPeriodError.js';

/**
 * The order budget periods are closed in: oldest first, and reopened newest first, so a
 * ledger's closed periods are always the first ones of its timeline (every period, archived
 * or not, by start date) and no period that can still be written comes before a closed one.
 *
 * An envelope's balance runs on from month to month (calculate_remaining_for_period_item sums
 * the events and spending of every period that starts no later), so a write in an open month
 * before a closed one would change the closed one's figures. Three things keep the order:
 *
 *   - closing is refused while an earlier period is open (409 EARLIER_PERIOD_OPEN);
 *   - reopening is refused while a later period is closed (409 LATER_PERIOD_CLOSED);
 *   - a period isn't created before a closed one (409 PERIOD_BEFORE_CLOSED): a new period
 *     is open.
 *
 * Archiving and restoring leave a period where it is in the order, open or closed; a closed
 * period can't be deleted, and deleting an open one leaves the closed ones first.
 *
 * Each of the three takes {@link lockPeriodOrder} before it reads which periods are closed,
 * so two of them never decide from the same reading (two closes, a close and a reopen, a
 * close and a period created before it).
 */

const logger = createLogger({ service: 'BudgetPeriodOrder' });

/** pg_advisory_xact_lock's class for the order of a ledger's closed periods ('BPOR'). */
const PERIOD_ORDER_LOCK_CLASS = 0x42504f52;

/** The code of the 409 a close answers while an earlier period is open. */
export const EARLIER_PERIOD_OPEN = EARLIER_PERIOD_OPEN_CODE;
/** The code of the 409 a reopen answers while a later period is closed. */
export const LATER_PERIOD_CLOSED = LATER_PERIOD_CLOSED_CODE;
/** The code of the 409 creating a period answers when a later period is closed. */
export const PERIOD_BEFORE_CLOSED = PERIOD_BEFORE_CLOSED_CODE;

/** A period as an order refusal names it, with its month for a link to it. */
export interface OrderedPeriod {
  uuid: string;
  name: string;
  year: number;
  month_number: number;
}

/** A period's place in the order: by first day, then by id. */
interface Place {
  id: number;
  start_date: string;
}

/**
 * The ledger's lock on the order of its closed periods, held to the end of the transaction:
 * closing, reopening and creating a period take it, alone, before any period's row. Nothing
 * else does (a write to a period locks that period's row, closedPeriods.ts), so it is only
 * ever waited for by another of the three. A wait past the lock timeout is a 409 to try again.
 */
export async function lockPeriodOrder(nothingDone: string): Promise<void> {
  try {
    await sql`SELECT pg_advisory_xact_lock(${PERIOD_ORDER_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
  } catch (err) {
    if (!isLockConflict(err)) throw err;
    logger.warn({ err }, 'Could not take the budget period order lock in time');
    throw new BudgetPeriodError(409, 'RECORD_BUSY', `Another budget period was being closed, reopened or created at the same time, so ${nothingDone}. Try again.`);
  }
}

/** The open periods before `period`, oldest first, each with whether its last day has passed. */
export async function openPeriodsBefore(period: Place): Promise<(OrderedPeriod & { id: number; ended: boolean })[]> {
  const { rows } = await sql<OrderedPeriod & { id: number; ended: boolean }>`
    SELECT bp.id, bp.uuid, bp.name, bp.year, bp.month_number, bp.end_date < app_today() AS ended
      FROM budget_period bp
     WHERE bp.closed_at IS NULL
       AND (bp.start_date, bp.id) < (${period.start_date}::date, ${period.id}::int)
     ORDER BY bp.start_date, bp.id
  `.execute(getDb());
  return rows;
}

/** The closed periods after `period`, newest first. */
export async function closedPeriodsAfter(period: Place): Promise<OrderedPeriod[]> {
  const { rows } = await sql<OrderedPeriod>`
    SELECT bp.uuid, bp.name, bp.year, bp.month_number
      FROM budget_period bp
     WHERE bp.closed_at IS NOT NULL
       AND (bp.start_date, bp.id) > (${period.start_date}::date, ${period.id}::int)
     ORDER BY bp.start_date DESC, bp.id DESC
  `.execute(getDb());
  return rows;
}

const named = (period: OrderedPeriod): OrderedPeriod =>
  ({ uuid: period.uuid, name: period.name, year: period.year, month_number: period.month_number });

/** Why a period with an earlier open one can't be closed, in a line. */
export const closeFirstLine = (first: Pick<OrderedPeriod, 'name'>): string =>
  `Close ${first.name} first: budget periods are closed in order, oldest first.`;

/** Why a period with a later closed one can't be reopened, in a line. */
export const reopenFirstLine = (first: Pick<OrderedPeriod, 'name'>): string =>
  `Reopen ${first.name} first: budget periods are reopened newest first.`;

/** Closing `name` while `earlier` (oldest first) are open: 409 EARLIER_PERIOD_OPEN, naming the one to close first. */
export const earlierPeriodOpen = (name: string, firstOpen: OrderedPeriod, earlier: readonly OrderedPeriod[]): BudgetPeriodError => {
  const first = named(firstOpen);
  return new BudgetPeriodError(
    409,
    EARLIER_PERIOD_OPEN,
    `${name} can't be closed yet. ${closeFirstLine(first)}`,
    { close_first: first, earlier_open: earlier.map(named) },
    { heading: `${name} can't be closed yet` },
  );
};

/** Reopening `name` while `later` (newest first) are closed: 409 LATER_PERIOD_CLOSED, naming the one to reopen first. */
export const laterPeriodClosed = (name: string, newestClosed: OrderedPeriod, later: readonly OrderedPeriod[]): BudgetPeriodError => {
  const first = named(newestClosed);
  return new BudgetPeriodError(
    409,
    LATER_PERIOD_CLOSED,
    `${name} can't be reopened yet. ${reopenFirstLine(first)}`,
    { reopen_first: first, later_closed: later.map(named) },
    { heading: `${name} can't be reopened yet` },
  );
};

/**
 * Refuse (409 PERIOD_BEFORE_CLOSED) creating the period of `year`/`month` while a period that
 * starts after its first day is closed: the new one would be an open period before a closed
 * one. The answer names the closed periods after it, newest first: reopening them, in that
 * order, makes room. Called under {@link lockPeriodOrder}.
 */
export async function refusePeriodBeforeClosed(year: number, month: number): Promise<void> {
  const { rows: later } = await sql<OrderedPeriod>`
    SELECT bp.uuid, bp.name, bp.year, bp.month_number
      FROM budget_period bp
     WHERE bp.closed_at IS NOT NULL
       AND bp.start_date > make_date(${year}::int, ${month}::int, 1)
     ORDER BY bp.start_date DESC, bp.id DESC
  `.execute(getDb());
  const newest = later[0];
  const oldest = later[later.length - 1];
  if (!newest || !oldest) return;
  const which = later.length === 1 ? `${newest.name} is closed` : `${oldest.name} to ${newest.name} are closed`;
  throw new BudgetPeriodError(
    409,
    PERIOD_BEFORE_CLOSED,
    `${which}, so a budget period can't be added before ${later.length === 1 ? 'it' : 'them'}: an earlier month's budget would change ` +
      `${later.length === 1 ? 'its' : 'their'} figures. An admin can reopen ${later.length === 1 ? 'it' : 'them, newest first,'} from Close-out, then create this period.`,
    { reopen_first: named(newest), later_closed: later.map(named) },
    { heading: "A budget period can't be added before a closed one" },
  );
}
