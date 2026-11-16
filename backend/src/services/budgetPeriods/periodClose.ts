import { sql } from 'kysely';
import { transactionReviewStatus, type CloseOutStatement } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { createLogger } from '../../utils/logger.js';
import { isLockConflict } from '../transactions/locks.js';
import { BudgetPeriodError, budgetPeriodNotFound } from './BudgetPeriodError.js';
import { arrivedInClosedPeriod } from './closedPeriods.js';
import {
  changesSinceClose, closeOutFigures, deleteStatement, saveStatements, savedStatement,
  type CloseOutCheck, type CloseOutFigures,
} from './closeStatement.js';
import {
  closedPeriodsAfter, closeFirstLine, earlierPeriodOpen, laterPeriodClosed, lockPeriodOrder, openPeriodsBefore, reopenFirstLine,
  type OrderedPeriod,
} from './periodOrder.js';
import { addRowsForActiveItems, lockRowsForReopen } from './periodRows.js';

/**
 * Closing a budget period, and reopening one.
 *
 * A period is closed while `closed_at` is set. A member closes it once every close-out step
 * is done ({@link closeOutFigures} in closeStatement.ts: the one definition of "done", which the Close-out page
 * shows and {@link closePeriod} enforces), its last day has passed and every earlier period
 * is closed; an admin reopens it, the newest closed one first (periodOrder.ts has the order
 * and why). An admin may also close every earlier period as it is, without its checks
 * ({@link closeEarlierPeriods}). What a closed period refuses is closedPeriods.ts.
 *
 * Who and when: `closed_at` / `closed_by` while it is closed, `reopened_at` / `reopened_by`
 * for the last reopening (kept through a later close), and a log line for each.
 *
 * What it showed: a close (either kind) saves the period's close-out statement in its own
 * transaction, under its locks (closeStatement.ts), and a closed period's status answers that
 * copy, with what has changed since; a reopen deletes it.
 */

const logger = createLogger({ service: 'BudgetPeriodClose' });

export type { CloseOutCheck } from './closeStatement.js';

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
  /** The statement saved by its current close (its row's closed_at is the period's), as stored; null without one. */
  saved_statement: unknown;
  saved_statement_id: number | null;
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
  /** The checks, in the page's order: for a closed period with a saved statement, as they stood at the close. */
  steps: CloseOutCheck[];
  /** Whether every check is finished. */
  steps_complete: boolean;
  /** A closed period's statement as it stood at the close; null while open, or for one closed before statements were kept. */
  statement: CloseOutStatement | null;
  /** For a closed period with a saved statement: what has changed since, a line each, and the checks as they stand. */
  since_close: { lines: string[]; steps: CloseOutCheck[] } | null;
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
    // In the same query as closed_at, so the two are one snapshot: read apart, a reopen committed
    // between them answered "closed, with no statement".
    .leftJoin('budget_period_close_statements as s', (join) =>
      join.onRef('s.budget_period_id', '=', 'bp.id').onRef('s.closed_at', '=', 'bp.closed_at'))
    .select([
      'bp.id', 'bp.uuid', 'bp.name', 'bp.start_date', 'bp.end_date', 'bp.closed_at', 'bp.closed_unchecked', 'bp.reopened_at',
      personName('closer').as('closed_by_name'),
      personName('reopener').as('reopened_by_name'),
      's.statement as saved_statement',
      's.id as saved_statement_id',
    ])
    .where('bp.uuid', '=', uuid)
    .executeTakeFirst();
  if (!row) throw budgetPeriodNotFound();
  return row;
}

/**
 * The period's status, from its figures (`figures` when the caller has just worked them out) and
 * its place in the order: the earlier periods still open, or, for a closed one, the later
 * ones still closed. A closed period with a saved statement answers it, its checks as they
 * stood at the close, and what differs today (`since_close`).
 */
async function statusOf(period: PeriodRow, figures?: CloseOutFigures): Promise<CloseOutStatus> {
  figures ??= await closeOutFigures(period);
  const closed = period.closed_at !== null;
  const saved = closed ? savedStatement(period) : null;
  const steps = saved ? saved.steps : figures.steps;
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
    statement: saved,
    since_close: saved ? { lines: await changesSinceClose(period.name, saved, figures.statement), steps: figures.steps } : null,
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
  const figures = await closeOutFigures(period);
  const status = await statusOf(period, figures);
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
  // What the page showed, as the checks just made found it, under the period's lock.
  await saveStatements([{ periodId: period.id, statement: figures.statement }]);
  logger.info({ periodId: period.id, closedBy: userId }, 'Budget period closed');
  return statusOf(await periodRow(uuid, false), figures);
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
    let locked: { id: number; uuid: string; start_date: string; end_date: string }[];
    try {
      locked = await getDb()
        .selectFrom('budget_period')
        .select(['id', 'uuid', 'start_date', 'end_date'])
        .where('id', 'in', ids)
        .orderBy('id')
        .forUpdate()
        .execute();
    } catch (err) {
      if (!isLockConflict(err)) throw err;
      logger.warn({ err }, 'Could not lock the earlier budget periods in time; nothing closed');
      throw new BudgetPeriodError(409, 'RECORD_BUSY', 'Changes to one of these budget periods were being saved at the same time, so nothing was closed. Try again.');
    }
    // Each one's statement as it stands, under its lock: its checks are saved, not enforced.
    const statements = new Map<number, CloseOutStatement>();
    for (const row of locked) statements.set(row.id, (await closeOutFigures(row)).statement);
    const closed = await getDb()
      .updateTable('budget_period')
      .set({ closed_at: sql<Date>`CURRENT_TIMESTAMP`, closed_by: userId, closed_unchecked: true })
      .where('id', 'in', locked.map((row) => row.id))
      .where('closed_at', 'is', null)
      .returning(['id', 'uuid', 'name', 'start_date'])
      .execute();
    await saveStatements(closed.flatMap((row) => {
      const statement = statements.get(row.id);
      return statement ? [{ periodId: row.id, statement }] : [];
    }));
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
  await lockRowsForReopen();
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
    // The statement was the close's: closing it again saves its own.
    await deleteStatement(period.id);
    await addRowsForActiveItems(period.id);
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
