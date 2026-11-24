import { sql } from 'kysely';
import {
  amountCents,
  calculateActualRemaining,
  computeAllSubtotals,
  deriveBudgetSections,
  type Subtotal,
  type SubtotalItem,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { budgetPeriodItems } from './BudgetPeriodReads.js';

/**
 * A month's figures as the Budget page and the close-out statement work them out: each line's
 * event-sourced figures (budgetPeriodItems: calculate_*_for_period_item) and the shared totals
 * (`@nuggets/shared` budgetTotals.ts: the sections' subtotals and the actual remaining, the
 * month's "Left"). Read only.
 */

/** A period's line as budgetPeriodItems reads it: its budget item's fields and its figures (NUMERIC as text, which the totals read as cents). */
export type PeriodLine = SubtotalItem & { budget_item_uuid: string; budget_item_id: number };

/** The period's lines, as the Budget page lists them. */
export async function periodLines(periodUuid: string): Promise<PeriodLine[]> {
  // The figures are NUMERIC text; amountCents reads text as it reads numbers.
  return (await budgetPeriodItems(periodUuid)) as unknown as PeriodLine[];
}

/** A month's planned expenses, planned income and "Left" (the actual remaining), in cents. */
export interface MonthTotals {
  plannedExpensesCents: number;
  plannedIncomeCents: number;
  leftCents: number;
}

/** {@link MonthTotals} of `lines`, by the shared totals. */
export function monthTotals(lines: readonly PeriodLine[]): MonthTotals {
  const subtotals = computeAllSubtotals(deriveBudgetSections(lines));
  return {
    plannedExpensesCents: amountCents(subtotals.expense.budget),
    plannedIncomeCents: amountCents(subtotals.income.budget),
    leftCents: amountCents(calculateActualRemaining(lines).remaining),
  };
}

const subtotalFigures = (into: Map<string, number>, key: string, subtotal: Subtotal) => {
  into.set(`${key}.budget`, amountCents(subtotal.budget));
  into.set(`${key}.actual`, amountCents(subtotal.actual));
  into.set(`${key}.transfers`, amountCents(subtotal.transfers));
  into.set(`${key}.remaining`, amountCents(subtotal.remaining));
};

/**
 * Every figure of a month, by name, in cents: the actual remaining and what it is made of, each
 * section's, type's and subtype's subtotals, and each budget item's line (by the item's uuid).
 * A figure of 0 is left out, so a line of nothing and no line are the same.
 */
export function monthFigures(lines: readonly PeriodLine[]): Map<string, number> {
  const figures = new Map<string, number>();
  const remaining = calculateActualRemaining(lines);
  for (const [key, value] of Object.entries(remaining)) figures.set(`month.${key}`, amountCents(value));
  const subtotals = computeAllSubtotals(deriveBudgetSections(lines));
  subtotalFigures(figures, 'income', subtotals.income);
  subtotalFigures(figures, 'expense', subtotals.expense);
  for (const [type, subtotal] of Object.entries(subtotals.byType)) subtotalFigures(figures, `type:${type}`, subtotal);
  for (const [subtype, subtotal] of Object.entries(subtotals.bySubtype)) subtotalFigures(figures, `subtype:${subtype}`, subtotal);
  for (const line of lines) {
    const key = `item:${line.budget_item_uuid}`;
    figures.set(`${key}.budget`, (figures.get(`${key}.budget`) ?? 0) + amountCents(line.calculated_budget));
    figures.set(`${key}.actual`, (figures.get(`${key}.actual`) ?? 0) + amountCents(line.calculated_actual));
    figures.set(`${key}.transfers`, (figures.get(`${key}.transfers`) ?? 0) + amountCents(line.calculated_transfers));
    figures.set(`${key}.remaining`, (figures.get(`${key}.remaining`) ?? 0) + amountCents(line.calculated_remaining));
  }
  for (const [key, value] of [...figures]) if (value === 0) figures.delete(key);
  return figures;
}

/** A closed period's figures ({@link monthFigures}), by the period's id. */
export interface ClosedMonth {
  uuid: string;
  name: string;
  figures: Map<string, number>;
}

/**
 * Every closed period's figures, oldest first: {@link monthFigures}, and what is filed under the
 * period by budget item (how many transactions and their amounts, with or without a line there:
 * `filed:<item uuid>`, `filed:none` for no item), which a line's figures leave out when the item
 * has no line in the month.
 */
export async function closedMonthFigures(): Promise<Map<number, ClosedMonth>> {
  const db = getDb();
  const { rows } = await sql<{ id: number; uuid: string; name: string }>`
    SELECT id, uuid, name FROM budget_period WHERE closed_at IS NOT NULL AND tenant_id = current_tenant_id() ORDER BY start_date, id
  `.execute(db);
  const { rows: filed } = await sql<{ budget_period_id: number; item: string; n: number; total: string }>`
    SELECT t.budget_period_id, COALESCE(bi.uuid::text, 'none') AS item, count(*)::int AS n, COALESCE(sum(t.amount), 0)::text AS total
      FROM transactions t
      LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
     WHERE t.budget_period_id = ANY(${rows.map((row) => row.id)}::int[]) AND t.tenant_id = current_tenant_id()
     GROUP BY 1, 2
  `.execute(db);
  const months = new Map<number, ClosedMonth>();
  for (const period of rows) {
    const figures = monthFigures(await periodLines(period.uuid));
    for (const row of filed.filter((entry) => entry.budget_period_id === period.id)) {
      figures.set(`filed:${row.item}.count`, row.n);
      figures.set(`filed:${row.item}.amount`, amountCents(row.total));
    }
    for (const [key, value] of [...figures]) if (value === 0) figures.delete(key);
    months.set(period.id, { uuid: period.uuid, name: period.name, figures });
  }
  return months;
}

/** The first closed period (oldest first) whose figures differ between `before` and `after`, or that is in one and not the other; null when none. */
export function firstChangedMonth(before: Map<number, ClosedMonth>, after: Map<number, ClosedMonth>): ClosedMonth | null {
  for (const [id, was] of before) {
    const now = after.get(id);
    if (!now) return was;
    const keys = new Set([...was.figures.keys(), ...now.figures.keys()]);
    for (const key of keys) if ((was.figures.get(key) ?? 0) !== (now.figures.get(key) ?? 0)) return was;
  }
  for (const [id, now] of after) if (!before.has(id)) return now;
  return null;
}
