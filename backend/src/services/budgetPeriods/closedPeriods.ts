import { sql, type RawBuilder } from 'kysely';
import { BUDGET_PERIOD_CLOSED_CODE, transactionType } from '@nuggets/shared';
import { getDb, withSavepoint } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { BudgetPeriodError } from './BudgetPeriodError.js';

/**
 * A closed budget period is read-only: its budget (the events of its period items) and the
 * transactions filed under it don't change until an admin reopens it (periodClose.ts). The
 * rule is enforced here, by the services that write them; the pages only mirror it.
 *
 * Every write that could change a closed month asks one of these first:
 *
 *   - {@link assertPeriodsOpen}: the periods it writes into (a transaction given a period, a
 *     transfer filed under one, a balance moved from one to the next);
 *   - {@link assertPeriodItemsOpen}: the period items whose budget it changes (a planned
 *     amount, money moved between two items, a starting balance);
 *   - {@link assertTransactionsOpen}: the transactions it changes or deletes;
 *   - {@link closedAmong} / {@link openPeriodOrNull}: a write that carries on without the closed
 *     ones instead of refusing (a bank sync, a merchant rule applied to many rows).
 *
 * Each takes the periods' rows FOR SHARE and reads `closed_at` under that lock, held to the
 * end of the write's transaction. Closing takes the row FOR UPDATE before it checks the
 * close-out steps, so it waits for every write under way (and then counts what it wrote), and
 * a write that comes after waits for the close, then finds the period closed. Without the
 * lock a write that read "open" just before the close committed would land in a closed month.
 *
 * The lock order: a period's row comes before its period items' (a period delete takes the
 * row FOR UPDATE, then its items), and after the transactions a write has locked (nothing
 * that holds a period's row waits for a transaction). A wait past the pool's lock_timeout is
 * a 409 to try again.
 *
 * `closedPeriodWriters.test.ts` lists every file that writes transactions or budget events,
 * and fails on one that isn't listed with the check it makes (or why it needs none).
 */

const logger = createLogger({ service: 'ClosedPeriods' });

/** The code of the 409 a write to a closed period answers. */
export const BUDGET_PERIOD_CLOSED = BUDGET_PERIOD_CLOSED_CODE;

/** A closed period, as a refusal names it. */
export interface ClosedPeriod {
  id: number;
  uuid: string;
  name: string;
}

/**
 * A write to a closed period: 409 BUDGET_PERIOD_CLOSED, naming the period. Nothing was
 * saved (the refusal rolls the request back).
 */
export const budgetPeriodClosed = (period: Pick<ClosedPeriod, 'uuid' | 'name'>): BudgetPeriodError =>
  new BudgetPeriodError(
    409,
    BUDGET_PERIOD_CLOSED,
    `${period.name} is closed, so its budget and its transactions can't be changed. An admin can reopen it from Close-out.`,
    { budget_period_uuid: period.uuid, budget_period_name: period.name },
    { heading: `${period.name} is closed` },
  );

/** The period's row was busy (being closed, reopened or deleted) past the lock timeout: 409 RECORD_BUSY. */
const periodBusy = (): BudgetPeriodError =>
  new BudgetPeriodError(409, 'RECORD_BUSY', 'The budget period was being changed at the same time, so nothing was saved. Try again.');

const ids = (values: Iterable<number | null | undefined>): number[] =>
  [...new Set([...values].filter((value): value is number => typeof value === 'number' && Number.isInteger(value)))].sort((a, b) => a - b);

/**
 * Lock the periods `periodIds` name (FOR SHARE, in id order, to the end of the transaction)
 * and answer the closed ones among them, by id. A period that isn't there (deleted, or another
 * ledger's, which RLS hides) is left out. A lock not granted in time is a 409 RECORD_BUSY.
 */
export async function closedAmong(periodIds: Iterable<number | null | undefined>): Promise<Map<number, ClosedPeriod>> {
  const wanted = ids(periodIds);
  const closed = new Map<number, ClosedPeriod>();
  if (wanted.length === 0) return closed;
  const rows = await refuseIfBusy(
    () => getDb().selectFrom('budget_period').select(['id', 'uuid', 'name', 'closed_at']).where('id', 'in', wanted).orderBy('id').forShare().execute(),
    periodBusy(),
    { logger, message: 'Could not lock budget periods in time; nothing saved', fields: { periodIds: wanted } }
  );
  for (const row of rows) if (row.closed_at !== null) closed.set(row.id, { id: row.id, uuid: row.uuid, name: row.name });
  return closed;
}

/** Refuse (409 BUDGET_PERIOD_CLOSED) when one of the periods is closed; they stay locked open until the write commits. */
export async function assertPeriodsOpen(periodIds: Iterable<number | null | undefined>): Promise<void> {
  const [first] = (await closedAmong(periodIds)).values();
  if (first) throw budgetPeriodClosed(first);
}

/**
 * `periodId` when that period is open (locked so until the write commits), else null: for a
 * write that files a row under no period rather than fail (a bank sync, a balance adjustment).
 */
export async function openPeriodOrNull(periodId: number | null | undefined): Promise<number | null> {
  if (periodId == null) return null;
  return (await closedAmong([periodId])).has(periodId) ? null : periodId;
}

/**
 * {@link openPeriodOrNull} for a write that must never fail over a period (a bank sync, the
 * balance adjustment it makes): in a savepoint, so a period busy past the lock timeout (being
 * closed or deleted right now) counts as closed, null, and the caller's transaction goes on.
 */
export async function openPeriodForImport(periodId: number | null | undefined): Promise<number | null> {
  if (periodId == null) return null;
  try {
    return await withSavepoint(() => openPeriodOrNull(periodId));
  } catch (err) {
    if (!(err instanceof BudgetPeriodError) || err.code !== 'RECORD_BUSY') throw err;
    logger.warn({ periodId }, 'Budget period busy; filing the row under no period');
    return null;
  }
}

/** The periods of the period items `periodItemIds` name (read without a lock: an item never changes period). */
export async function periodsOfPeriodItems(periodItemIds: Iterable<number | null | undefined>): Promise<number[]> {
  const wanted = ids(periodItemIds);
  if (wanted.length === 0) return [];
  const rows = await getDb().selectFrom('budget_period_items').select('budget_period_id').where('id', 'in', wanted).execute();
  return ids(rows.map((row) => row.budget_period_id));
}

/**
 * Refuse (409 BUDGET_PERIOD_CLOSED) a change to the budget of period items in a closed
 * period. Called before the items' own rows are locked (the lock order above).
 */
export async function assertPeriodItemsOpen(periodItemIds: Iterable<number | null | undefined>): Promise<void> {
  await assertPeriodsOpen(await periodsOfPeriodItems(periodItemIds));
}

/**
 * The periods a change to the transactions `transactionIds` touches: each one's own, its
 * splits' (a split can be filed under another period than its parent), its parent's, and the
 * other side of its transfer's with that side's splits' (a transfer's two sides change and
 * are deleted together). Read once the write has locked its transactions.
 */
export async function periodsOfTransactions(transactionIds: Iterable<number | null | undefined>): Promise<number[]> {
  const wanted = ids(transactionIds);
  if (wanted.length === 0) return [];
  const { rows } = await sql<{ budget_period_id: number }>`
    ${touchedPeriods(wanted)}
    SELECT DISTINCT budget_period_id FROM touched
  `.execute(getDb());
  return ids(rows.map((row) => row.budget_period_id));
}

/**
 * The one definition of "the periods a change to a transaction touches", as a `touched`
 * CTE of (transaction_id, budget_period_id): for each transaction of `wanted`, the periods of
 * its family (itself, its parent, its transfer's other side) and of that family's splits.
 *
 * Each read of transactions is by id or happens once, whatever the plan: while the table's
 * statistics don't know a ledger yet (its first big import), the planner takes its rows for one
 * or two and may join a few thousand of them to the ledger as a loop that reads the whole ledger
 * for each one. So the parent and the other side are each found by id, and the family's splits
 * are read once, against the family's ids as an array (never a join to transactions), before
 * they are matched to it.
 */
const touchedPeriods = (wanted: number[]) => sql`
  WITH own AS MATERIALIZED (
    SELECT id, budget_period_id, parent_transaction_id, transfer_transaction_id FROM transactions WHERE id = ANY(${wanted}::int[])
  ), family AS MATERIALIZED (
    SELECT id AS transaction_id, id, budget_period_id FROM own
    UNION ALL
    SELECT o.id, o.parent_transaction_id, (SELECT p.budget_period_id FROM transactions p WHERE p.id = o.parent_transaction_id)
      FROM own o WHERE o.parent_transaction_id IS NOT NULL
    UNION ALL
    SELECT o.id, o.transfer_transaction_id, (SELECT s.budget_period_id FROM transactions s WHERE s.id = o.transfer_transaction_id)
      FROM own o WHERE o.transfer_transaction_id IS NOT NULL
  ), splits AS MATERIALIZED (
    SELECT c.parent_transaction_id, c.budget_period_id
      FROM transactions c
     WHERE c.parent_transaction_id = ANY (ARRAY(SELECT DISTINCT f.id FROM family f))
       AND c.budget_period_id IS NOT NULL
  ), touched AS (
    SELECT transaction_id, budget_period_id FROM family WHERE budget_period_id IS NOT NULL
    UNION
    SELECT f.transaction_id, c.budget_period_id
      FROM family f JOIN splits c ON c.parent_transaction_id = f.id
  )`;

/**
 * For a list's rows: of the transactions `transactionIds`, the ones a closed period locks
 * (what {@link assertTransactionsOpen} would refuse a change to), each with that period's name
 * (the earliest, when more than one is closed). One query for the whole page, read without a
 * lock: it tells a page what to show as locked, and the write still asks under the lock.
 */
export async function closedPeriodNamesOfTransactions(transactionIds: Iterable<number | null | undefined>): Promise<Map<number, string>> {
  const wanted = ids(transactionIds);
  if (wanted.length === 0) return new Map();
  const { rows } = await sql<{ transaction_id: number; name: string }>`
    ${touchedPeriods(wanted)}
    SELECT DISTINCT ON (touched.transaction_id) touched.transaction_id, bp.name
      FROM touched
      JOIN budget_period bp ON bp.id = touched.budget_period_id
     WHERE bp.closed_at IS NOT NULL
     ORDER BY touched.transaction_id, bp.start_date, bp.id
  `.execute(getDb());
  return new Map(rows.map((row) => [row.transaction_id, row.name]));
}

/**
 * A list's rows, each with `closed_period_name`: the closed budget period that locks it, null
 * when none does ({@link closedPeriodNamesOfTransactions}: one query for all of them).
 */
export async function withClosedPeriodNames<T extends { id: number }>(rows: readonly T[]): Promise<(T & { closed_period_name: string | null })[]> {
  const names = await closedPeriodNamesOfTransactions(rows.map((row) => row.id));
  return rows.map((row) => ({ ...row, closed_period_name: names.get(row.id) ?? null }));
}

/** The first closed period a change to these transactions would touch, locked; null when none is closed. */
export async function closedPeriodOfTransactions(transactionIds: Iterable<number | null | undefined>): Promise<ClosedPeriod | null> {
  const [first] = (await closedAmong(await periodsOfTransactions(transactionIds))).values();
  return first ?? null;
}

/**
 * Refuse (409 BUDGET_PERIOD_CLOSED) a change to transactions when one of them, one of its
 * splits, its parent or the other side of its transfer is filed under a closed period.
 */
export async function assertTransactionsOpen(transactionIds: Iterable<number | null | undefined>): Promise<void> {
  const closed = await closedPeriodOfTransactions(transactionIds);
  if (closed) throw budgetPeriodClosed(closed);
}

/**
 * Of the transactions `transactionIds`, the ones filed under a closed period (their own
 * period only): what a write of one field of many rows leaves out, where refusing them all
 * would be wrong (a merchant rule applied to a year of rows). The open periods stay locked.
 */
export async function transactionsInClosedPeriods(transactionIds: readonly number[]): Promise<Set<number>> {
  const wanted = ids(transactionIds);
  if (wanted.length === 0) return new Set();
  const rows = await getDb()
    .selectFrom('transactions')
    .select(['id', 'budget_period_id'])
    .where('id', 'in', wanted)
    .where('budget_period_id', 'is not', null)
    .execute();
  const closed = await closedAmong(rows.map((row) => row.budget_period_id));
  return new Set(rows.filter((row) => row.budget_period_id !== null && closed.has(row.budget_period_id)).map((row) => row.id));
}

/**
 * On a transaction row `alias`: it is of the days `start` to `end` and filed under no period (not a
 * split, whose parent stands for it, nor an opening balance). `start` and `end` are SQL dates.
 */
export function unfiledInDays(alias: string, start: RawBuilder<unknown>, end: RawBuilder<unknown>) {
  const column = (name: string) => sql.ref(`${alias}.${name}`);
  return sql<boolean>`(${column('budget_period_id')} IS NULL
    AND ${column('parent_transaction_id')} IS NULL
    AND ${column('type')} IS DISTINCT FROM ${sql.lit(transactionType.enum['starting balance'])}
    AND ${column('transaction_date')} BETWEEN ${start} AND ${end})`;
}

/**
 * On a transaction row `alias`: it came into a closed month after that month was closed. The
 * row is of a closed period (filed under it, or of its days and filed under none: not a split,
 * not an opening balance) and either was created after the period was closed (a bank sync
 * brought it in, or a member added it) or was changed by a bank sync since (its amount, or a
 * pending row that left the feed)
 * (`closed_period_changed_at`, which the importer stamps). What was already in the month when
 * it was closed isn't picked, reviewed or not: a month closed as it was (closeEarlierPeriods)
 * may hold years of rows nobody reviewed, and they aren't news. `closed_at` is the current
 * close's: reopening a month and closing it again starts over.
 */
export function arrivedInClosedPeriod(alias: string) {
  const column = (name: string) => sql.ref(`${alias}.${name}`);
  return sql<boolean>`EXISTS (
    SELECT 1 FROM budget_period closed
     WHERE closed.closed_at IS NOT NULL
       AND (closed.id = ${column('budget_period_id')}
            OR ${unfiledInDays(alias, sql`closed.start_date`, sql`closed.end_date`)})
       AND (${column('created_at')} > closed.closed_at OR ${column('closed_period_changed_at')} > closed.closed_at)
  )`;
}
