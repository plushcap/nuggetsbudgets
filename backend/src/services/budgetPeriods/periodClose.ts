import { sql } from 'kysely';
import { amountCents, centsAmount, envelopeReconciliation, transactionReviewStatus, transactionType, budgetExpenseType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { createLogger } from '../../utils/logger.js';
import { zeroBalanceAudit } from '../accounts/AccountQueries.js';
import { tenantMoneyText } from '../tenantMoneyFormat.js';
import { isLockConflict } from '../transactions/locks.js';
import { BudgetPeriodError, budgetPeriodNotFound } from './BudgetPeriodError.js';
import { arrivedInClosedPeriod } from './closedPeriods.js';
import { budgetPeriodItems, envelopeBalanceThroughPeriod } from './BudgetPeriodReads.js';
import {
  closedPeriodsAfter, closeFirstLine, earlierPeriodOpen, laterPeriodClosed, lockPeriodOrder, openPeriodsBefore, reopenFirstLine,
  type OrderedPeriod,
} from './periodOrder.js';

/**
 * Closing a budget period, and reopening one.
 *
 * A period is closed while `closed_at` is set. A member closes it once every close-out step
 * is done ({@link closeOutChecks}: the one definition of "done", which the Close-out page
 * shows and {@link closePeriod} enforces), its last day has passed and every earlier period
 * is closed; an admin reopens it, the newest closed one first (periodOrder.ts has the order
 * and why). An admin may also close every earlier period as it is, without its checks
 * ({@link closeEarlierPeriods}). What a closed period refuses is closedPeriods.ts.
 *
 * Who and when: `closed_at` / `closed_by` while it is closed, `reopened_at` / `reopened_by`
 * for the last reopening (kept through a later close), and a log line for each.
 */

const logger = createLogger({ service: 'BudgetPeriodClose' });

/** One close-out check: whether it is finished, and the line the page shows under its name. */
export interface CloseOutCheck {
  key: 'statement' | 'accounts' | 'envelopes';
  title: string;
  complete: boolean;
  note: string;
}

/** A period as the close-out reads it. */
interface PeriodRow {
  id: number;
  uuid: string;
  name: string;
  start_date: string;
  end_date: string;
  closed_at: Date | null;
  closed_unchecked: boolean;
  reopened_at: Date | null;
  closed_by_name: string | null;
  reopened_by_name: string | null;
}

export interface CloseOutStatus {
  period: {
    uuid: string;
    name: string;
    start_date: string;
    end_date: string;
    closed_at: Date | null;
    closed_by_name: string | null;
    /** Whether it was closed as it was, without its checks ({@link closeEarlierPeriods}). */
    closed_unchecked: boolean;
    reopened_at: Date | null;
    reopened_by_name: string | null;
  };
  /** Whether the period is closed (read-only). */
  closed: boolean;
  /** The checks, in the page's order. */
  steps: CloseOutCheck[];
  /** Whether every check is finished. */
  steps_complete: boolean;
  /** Whether the period's last day has passed (the household's today is after it). */
  ended: boolean;
  /** Whether it can be closed now: open, ended, every check finished, every earlier period closed. */
  can_close: boolean;
  /**
   * Why it can't be closed, one line each, written for people; empty when it can, or is closed.
   * The order's line ("Close October 2026 first…") comes first, and `close_first` names its period.
   */
  blockers: string[];
  /** The earliest open period before this one, which is closed first; null when there is none, or this one is closed. */
  close_first: OrderedPeriod | null;
  /** How many periods before this one are open. */
  earlier_open: number;
  /**
   * How many of them {@link closeEarlierPeriods} would close: the open ones before this one
   * whose last day has passed, from the oldest up to the first that hasn't ended.
   */
  earlier_closable: number;
  /** The newest closed period after this one, which is reopened first; null when there is none, or this one is open. */
  reopen_first: OrderedPeriod | null;
  /** Why a closed period can't be reopened yet, in a line; null when it can be, or is open. */
  reopen_blocker: string | null;
}

/** What {@link closeEarlierPeriods} answers: the chosen period's status, and the periods it closed, oldest first. */
export interface CloseEarlierResult extends CloseOutStatus {
  closed_periods: { uuid: string; name: string }[];
}

const orderedPeriod = (period: OrderedPeriod): OrderedPeriod =>
  ({ uuid: period.uuid, name: period.name, year: period.year, month_number: period.month_number });

/** The open periods before `period` that have ended, oldest first, up to the first that hasn't. */
function closableRun<T extends { ended: boolean }>(earlier: readonly T[]): T[] {
  const stop = earlier.findIndex((candidate) => !candidate.ended);
  return stop === -1 ? [...earlier] : earlier.slice(0, stop);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const personName = (alias: string) =>
  sql<string | null>`NULLIF(TRIM(COALESCE(${sql.ref(`${alias}.first_name`)}, '') || ' ' || COALESCE(${sql.ref(`${alias}.last_name`)}, '')), '')`;

/**
 * The period `uuid` names, with who closed and reopened it, or a 404. `lock` takes its row
 * FOR UPDATE first (a wait past the lock timeout is a 409 to try again): what a close or a
 * reopen holds while it decides, so the writes of closedPeriods.ts wait for it or are waited for.
 */
async function periodRow(uuid: string, lock: boolean): Promise<PeriodRow> {
  if (lock) {
    try {
      await getDb().selectFrom('budget_period').select('id').where('uuid', '=', uuid).forUpdate().execute();
    } catch (err) {
      if (!isLockConflict(err)) throw err;
      logger.warn({ err }, 'Could not lock the budget period in time; nothing changed');
      throw new BudgetPeriodError(409, 'RECORD_BUSY', 'Changes to this budget period were being saved at the same time, so nothing changed. Try again.');
    }
  }
  const row = await getDb()
    .selectFrom('budget_period as bp')
    .leftJoin('users as closer', 'closer.id', 'bp.closed_by')
    .leftJoin('users as reopener', 'reopener.id', 'bp.reopened_by')
    .select([
      'bp.id', 'bp.uuid', 'bp.name', 'bp.start_date', 'bp.end_date', 'bp.closed_at', 'bp.closed_unchecked', 'bp.reopened_at',
      personName('closer').as('closed_by_name'),
      personName('reopener').as('reopened_by_name'),
    ])
    .where('bp.uuid', '=', uuid)
    .executeTakeFirst();
  if (!row) throw budgetPeriodNotFound();
  return row;
}

/**
 * How many of the period's transactions still need review: the ones filed under it, and the
 * ones of its days filed under no period (splits and opening balances aside), which closing
 * would leave behind as the Home page's warning.
 */
async function needsReviewCount(period: Pick<PeriodRow, 'id' | 'start_date' | 'end_date'>): Promise<number> {
  const { rows } = await sql<{ count: string }>`
    SELECT COUNT(*) AS count
      FROM transactions t
     WHERE t.review_status = ${sql.lit(transactionReviewStatus.enum['needs review'])}
       AND (t.budget_period_id = ${period.id}
            OR (t.budget_period_id IS NULL
                AND t.parent_transaction_id IS NULL
                AND t.type IS DISTINCT FROM ${sql.lit(transactionType.enum['starting balance'])}
                AND t.transaction_date BETWEEN ${period.start_date}::date AND ${period.end_date}::date))
  `.execute(getDb());
  return Number(rows[0]?.count ?? 0);
}

/**
 * The close-out checks of a period, each from the ledger's own figures (the ones the
 * Close-out page shows beside them):
 *
 *   1. Review statement: the period has budget items, none overspent (a monthly expense or
 *      an envelope with less than nothing left, to the cent), and no transaction of the
 *      period still needs review;
 *   2. Balance accounts: every zero-balance account's transactions of the period add up to 0;
 *   3. Reconcile envelopes: the envelope accounts hold what the envelopes say, to the cent
 *      (nothing to reconcile without an envelope account or envelopes).
 */
async function closeOutChecks(period: Pick<PeriodRow, 'id' | 'uuid' | 'start_date' | 'end_date'>): Promise<CloseOutCheck[]> {
  const items = (await budgetPeriodItems(period.uuid)) as {
    type: string | null;
    expense_type: string | null;
    calculated_budget: string | null;
    calculated_actual: string | null;
    calculated_remaining: string | null;
  }[];
  const overspent = items.filter((item) =>
    amountCents(item.calculated_remaining) < 0
    && ((item.type === 'Monthly' && item.expense_type === budgetExpenseType.enum.Expense) || item.type === 'Envelope')).length;
  const toReview = await needsReviewCount(period);
  const statement: CloseOutCheck = { key: 'statement', title: 'Review statement', complete: true, note: 'Nothing overspent' };
  if (items.length === 0) {
    Object.assign(statement, { complete: false, note: 'No budget items this period' });
  } else if (overspent > 0 || toReview > 0) {
    const notes = [
      overspent > 0 ? plural(overspent, 'item overspent', 'items overspent') : null,
      toReview > 0 ? plural(toReview, 'transaction to review', 'transactions to review') : null,
    ].filter((note): note is string => note !== null);
    Object.assign(statement, { complete: false, note: notes.join(', ') });
  }

  const { accounts } = await zeroBalanceAudit(period.uuid);
  const balanced = accounts.filter((account) => account.is_balanced).length;
  const balance: CloseOutCheck = accounts.length === 0
    ? { key: 'accounts', title: 'Balance accounts', complete: true, note: 'No zero-balance accounts' }
    : { key: 'accounts', title: 'Balance accounts', complete: balanced === accounts.length, note: `${balanced} of ${accounts.length} balanced` };

  const envelopeAccounts = (await envelopeBalanceThroughPeriod(period.uuid)).accounts;
  const reconciliation = envelopeReconciliation(
    items.map((item) => ({
      type: item.type ?? '',
      calculated_budget: centsAmount(amountCents(item.calculated_budget)),
      calculated_actual: centsAmount(amountCents(item.calculated_actual)),
      calculated_remaining: centsAmount(amountCents(item.calculated_remaining)),
    })),
    envelopeAccounts.map((account) => ({
      uuid: account.uuid, name: '', icon: null, is_envelope_account: true, calculated_balance: account.balance,
    })),
  );
  const variance = reconciliation?.variance ?? null;
  const reconcile: CloseOutCheck = !variance
    ? { key: 'envelopes', title: 'Reconcile envelopes', complete: true, note: envelopeAccounts.length > 0 ? 'Nothing to reconcile' : 'No envelope account' }
    : variance.status === 'balanced'
      ? { key: 'envelopes', title: 'Reconcile envelopes', complete: true, note: 'Balanced' }
      : { key: 'envelopes', title: 'Reconcile envelopes', complete: false, note: `${await tenantMoneyText(Math.abs(variance.amount))} variance` };

  return [statement, balance, reconcile];
}

/**
 * The period's status, from its checks (`steps` when the caller has just worked them out) and
 * its place in the order: the earlier periods still open, or, for a closed one, the later
 * ones still closed.
 */
async function statusOf(period: PeriodRow, steps?: CloseOutCheck[]): Promise<CloseOutStatus> {
  steps ??= await closeOutChecks(period);
  const closed = period.closed_at !== null;
  const ended = period.end_date < await appToday();
  const stepsComplete = steps.every((step) => step.complete);
  // A closed period has no open one before it (periodOrder.ts), so only an open one asks.
  const earlier = closed ? [] : await openPeriodsBefore(period);
  const [closeFirst] = earlier;
  const [reopenFirst] = closed ? await closedPeriodsAfter(period) : [];
  const blockers = closed ? [] : [
    ...(closeFirst ? [closeFirstLine(closeFirst)] : []),
    ...steps.filter((step) => !step.complete).map((step) => `${step.title}: ${step.note}`),
    ...(ended ? [] : [`${period.name} hasn't ended yet: it can be closed once its last day has passed.`]),
  ];
  return {
    period: {
      uuid: period.uuid,
      name: period.name,
      start_date: period.start_date,
      end_date: period.end_date,
      closed_at: period.closed_at,
      closed_by_name: period.closed_by_name,
      closed_unchecked: closed && period.closed_unchecked,
      reopened_at: period.reopened_at,
      reopened_by_name: period.reopened_by_name,
    },
    closed,
    steps,
    steps_complete: stepsComplete,
    ended,
    can_close: !closed && ended && stepsComplete && !closeFirst,
    blockers,
    close_first: closeFirst ? orderedPeriod(closeFirst) : null,
    earlier_open: earlier.length,
    earlier_closable: closableRun(earlier).length,
    reopen_first: reopenFirst ? orderedPeriod(reopenFirst) : null,
    reopen_blocker: reopenFirst ? reopenFirstLine(reopenFirst) : null,
  };
}

/** GET /api/budget-periods/:uuid/close-out: the period's close-out checks and whether it can be closed. */
export async function closeOutStatus(uuid: string): Promise<CloseOutStatus> {
  return statusOf(await periodRow(uuid, false));
}

/**
 * Close the period `uuid` names (POST /api/budget-periods/:uuid/close). Refused, nothing
 * changed, while an earlier period is open (409 EARLIER_PERIOD_OPEN, naming the one to close
 * first: `close_first`), its last day hasn't passed (409 BUDGET_PERIOD_NOT_ENDED) or a
 * close-out check isn't finished (409 CLOSE_OUT_INCOMPLETE, with the unfinished
 * `unmet_steps`). One already closed stays as it is (it keeps who closed it, and when).
 *
 * The ledger's order lock first, so no other close, reopen or new period decides beside this
 * one; then the period's row, so the checks count every write that was under way.
 */
export async function closePeriod(uuid: string, userId: number): Promise<CloseOutStatus> {
  await lockPeriodOrder('nothing was closed');
  const period = await periodRow(uuid, true);
  if (period.closed_at !== null) return statusOf(period);
  const earlier = await openPeriodsBefore(period);
  const [closeFirst] = earlier;
  if (closeFirst) throw earlierPeriodOpen(period.name, closeFirst, earlier);
  const status = await statusOf(period);
  if (!status.ended) {
    throw new BudgetPeriodError(
      409,
      'BUDGET_PERIOD_NOT_ENDED',
      `${period.name} hasn't ended yet: it can be closed once its last day has passed.`,
      { end_date: period.end_date },
    );
  }
  const unmet = status.steps.filter((step) => !step.complete);
  if (unmet.length > 0) {
    throw new BudgetPeriodError(
      409,
      'CLOSE_OUT_INCOMPLETE',
      `${period.name} can't be closed yet. ${unmet.map((step) => `${step.title}: ${step.note}`).join('. ')}.`,
      { unmet_steps: unmet },
      { heading: `${period.name} can't be closed yet` },
    );
  }
  await getDb()
    .updateTable('budget_period')
    .set({ closed_at: sql<Date>`CURRENT_TIMESTAMP`, closed_by: userId, closed_unchecked: false })
    .where('id', '=', period.id)
    .execute();
  logger.info({ periodId: period.id, closedBy: userId }, 'Budget period closed');
  // The checks are the ones just made, under the period's lock.
  return statusOf(await periodRow(uuid, false), status.steps);
}

/**
 * Close every period before the one `uuid` names as it is (POST
 * /api/budget-periods/:uuid/close-earlier, admins only): the open periods that start before
 * it and have ended, oldest first, up to the first that hasn't ended (a month still running
 * stays open, and so does everything after it). Their close-out checks are NOT made, which is
 * the point: a ledger that never closed a month needn't repair each one before it can close
 * this one. Each is marked `closed_unchecked`, with who and when as any close. The period
 * named is not closed: closing it makes its own checks. Archived periods are periods like the
 * others. With nothing to close, nothing changes.
 *
 * The order lock first, as a close; then the rows of the periods it closes FOR UPDATE, in id
 * order (the order a write share-locks several periods in, closedAmong), so it waits for the
 * writes under way in them. One deleted meanwhile is left out.
 */
export async function closeEarlierPeriods(uuid: string, userId: number): Promise<CloseEarlierResult> {
  await lockPeriodOrder('nothing was closed');
  const period = await periodRow(uuid, false);
  const run = period.closed_at !== null ? [] : closableRun(await openPeriodsBefore(period));
  let closedPeriods: { uuid: string; name: string }[] = [];
  if (run.length > 0) {
    const ids = run.map((earlier) => earlier.id);
    try {
      await getDb().selectFrom('budget_period').select('id').where('id', 'in', ids).orderBy('id').forUpdate().execute();
    } catch (err) {
      if (!isLockConflict(err)) throw err;
      logger.warn({ err }, 'Could not lock the earlier budget periods in time; nothing closed');
      throw new BudgetPeriodError(409, 'RECORD_BUSY', 'Changes to one of these budget periods were being saved at the same time, so nothing was closed. Try again.');
    }
    const closed = await getDb()
      .updateTable('budget_period')
      .set({ closed_at: sql<Date>`CURRENT_TIMESTAMP`, closed_by: userId, closed_unchecked: true })
      .where('id', 'in', ids)
      .where('closed_at', 'is', null)
      .returning(['id', 'uuid', 'name', 'start_date'])
      .execute();
    closed.sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : a.id - b.id));
    closedPeriods = closed.map((row) => ({ uuid: row.uuid, name: row.name }));
    logger.info({ periodIds: closed.map((row) => row.id), closedBy: userId, before: period.id }, 'Earlier budget periods closed without their checks');
  }
  return { ...(await statusOf(await periodRow(uuid, false))), closed_periods: closedPeriods };
}

/**
 * Reopen a closed period (POST /api/budget-periods/:uuid/reopen, admins only): its budget
 * and transactions can change again, and closing it again checks the steps again. Refused
 * while a later period is closed (409 LATER_PERIOD_CLOSED, naming the one to reopen first:
 * `reopen_first`): periods are reopened newest first. One that is open stays as it is.
 */
export async function reopenPeriod(uuid: string, userId: number): Promise<CloseOutStatus> {
  await lockPeriodOrder('nothing was reopened');
  const period = await periodRow(uuid, true);
  if (period.closed_at !== null) {
    const later = await closedPeriodsAfter(period);
    const [reopenFirst] = later;
    if (reopenFirst) throw laterPeriodClosed(period.name, reopenFirst, later);
    await getDb()
      .updateTable('budget_period')
      .set({ closed_at: null, closed_by: null, closed_unchecked: false, reopened_at: sql<Date>`CURRENT_TIMESTAMP`, reopened_by: userId })
      .where('id', '=', period.id)
      .execute();
    logger.info({ periodId: period.id, reopenedBy: userId, closedAt: period.closed_at }, 'Budget period reopened');
  }
  return statusOf(await periodRow(uuid, false));
}

/**
 * How many transactions need review that came into a closed month after it was closed
 * ({@link arrivedInClosedPeriod}): what a bank sync brought in for one, or changed in one. The
 * Home page warns about them; the list filter `closed_period` (list.ts) picks the same rows.
 */
export async function closedPeriodReviewCount(): Promise<number> {
  const { rows } = await sql<{ count: string }>`
    SELECT COUNT(*) AS count
      FROM transactions t
     WHERE t.review_status = ${sql.lit(transactionReviewStatus.enum['needs review'])}
       AND ${arrivedInClosedPeriod('t')}
  `.execute(getDb());
  return Number(rows[0]?.count ?? 0);
}
