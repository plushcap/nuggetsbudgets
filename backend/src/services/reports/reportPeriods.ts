import { sql, type RawBuilder } from 'kysely';
import type { ReportPeriod } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { reportPeriodNotFound } from './reportErrors.js';

/** A budget period's row as the reports read it. */
export interface ReportPeriodRow {
  id: number;
  uuid: string;
  name: string;
  year: number;
  month_number: number;
  start_date: string;
  end_date: string;
  closed: boolean;
}

/** A period as a report answers it (no internal id). */
export const reportPeriod = (period: ReportPeriodRow): ReportPeriod => ({
  uuid: period.uuid,
  name: period.name,
  year: period.year,
  month_number: period.month_number,
  start_date: period.start_date,
  end_date: period.end_date,
  closed: period.closed,
});

const periodColumns = sql`bp.id, bp.uuid, bp.name, bp.year, bp.month_number, bp.start_date, bp.end_date, bp.closed_at IS NOT NULL AS closed`;

/** The period `uuid` names, under RLS: another ledger's is not found (404), as one that doesn't exist. */
export async function reportPeriodByUuid(uuid: string): Promise<ReportPeriodRow> {
  const { rows } = await sql<ReportPeriodRow>`SELECT ${periodColumns} FROM budget_period bp WHERE bp.uuid = ${uuid}`.execute(getDb());
  const [row] = rows;
  if (!row) throw reportPeriodNotFound();
  return row;
}

/**
 * The transactions a money report counts, as a condition on `t` (transactions): a budget
 * period's are the ones filed under it (`periodId`), a range's the ones dated in it (either
 * end open).
 */
export function transactionWindow(periodId: number | null, startDate: string | null, endDate: string | null): RawBuilder<unknown> {
  return periodId !== null
    ? sql`t.budget_period_id = ${periodId}`
    : sql`(${startDate}::date IS NULL OR t.transaction_date >= ${startDate}::date)
          AND (${endDate}::date IS NULL OR t.transaction_date <= ${endDate}::date)`;
}

/**
 * The budget periods a report's planned amounts come from, as a condition on `bp`
 * (budget_period): the period `periodId`, or a range's periods wholly inside it (either end open).
 */
export function periodWindow(periodId: number | null, startDate: string | null, endDate: string | null): RawBuilder<unknown> {
  return periodId !== null
    ? sql`bp.id = ${periodId}`
    : sql`(${startDate}::date IS NULL OR bp.start_date >= ${startDate}::date)
          AND (${endDate}::date IS NULL OR bp.end_date <= ${endDate}::date)`;
}

/** How many periods a planned report adds up: 1 for a budget period, else those `window` ({@link periodWindow}) picks. */
export async function plannedPeriodCount(periodId: number | null, window: RawBuilder<unknown>): Promise<number> {
  if (periodId !== null) return 1;
  const { rows } = await sql<{ n: string }>`SELECT COUNT(*)::text AS n FROM budget_period bp WHERE ${window}`.execute(getDb());
  return Number(rows[0]?.n ?? 0);
}

/**
 * The `count` periods up to and including `last`, oldest first, ordered by first day (never by
 * id, which follows creation), and the one before them, if any.
 */
export async function periodsThrough(last: ReportPeriodRow, count: number): Promise<{ periods: ReportPeriodRow[]; before: ReportPeriodRow | null }> {
  const { rows } = await sql<ReportPeriodRow>`
    SELECT ${periodColumns}
      FROM budget_period bp
     WHERE (bp.start_date, bp.id) <= (${last.start_date}::date, ${last.id})
     ORDER BY bp.start_date DESC, bp.id DESC
     LIMIT ${count + 1}
  `.execute(getDb());
  const newestFirst = rows.slice(0, count);
  return { periods: newestFirst.reverse(), before: rows[count] ?? null };
}
