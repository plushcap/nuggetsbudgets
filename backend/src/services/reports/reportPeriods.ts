import { sql } from 'kysely';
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
