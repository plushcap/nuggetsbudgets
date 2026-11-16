import { sql } from 'kysely';
import type { EnvelopeBalancesResponse } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { listedInPeriod } from '../budgetPeriods/BudgetPeriodReads.js';
import { periodsThrough, reportPeriod, reportPeriodByUuid } from './reportPeriods.js';

/**
 * The Envelope balances report (GET /api/reports/envelope-balances): each envelope's balance at
 * the end of each period of a range, and what the range budgeted and spent.
 *
 * A balance is the envelope's period item's remaining, calculate_remaining_for_period_items (the
 * one remaining, worked out from the budget event log and the spending, for a series): what the
 * Budget page shows for that period and Close-Out reconciles against the envelope account. The
 * envelopes are the budget items of type Envelope, as Close-Out's reconciliation counts them,
 * and in each period the ones the Budget page lists (listedInPeriod), so a period's total is
 * Close-Out's expected envelope balance for it. Budgeted and spent are the period items'
 * calculate_budget_for_period_item and calculate_actual_for_period_item, added up over the range.
 */

interface EnvelopeItemRow {
  period_item_id: number;
  budget_period_id: number;
  budget_item_id: number;
  budget_item_uuid: string;
  name: string;
  budget: string;
  actual: string;
  remaining: string;
}

export async function envelopeBalances(query: { budgetPeriodUuid: string; periods: number }): Promise<EnvelopeBalancesResponse> {
  const last = await reportPeriodByUuid(query.budgetPeriodUuid);
  const { periods, before } = await periodsThrough(last, query.periods);
  const periodIds = [...(before ? [before.id] : []), ...periods.map((period) => period.id)];

  const { rows } = await sql<EnvelopeItemRow>`
    WITH items AS MATERIALIZED (
      SELECT bpi.id, bpi.budget_period_id, bi.id AS budget_item_id, bi.uuid AS budget_item_uuid, bi.name
        FROM budget_period_items bpi
        JOIN budget_items bi ON bi.id = bpi.budget_item_id
       WHERE bpi.budget_period_id = ANY(${periodIds})
         AND bi.type = 'Envelope'
         AND ${listedInPeriod}
    )
    SELECT items.id AS period_item_id, items.budget_period_id, items.budget_item_id, items.budget_item_uuid, items.name,
           calculate_budget_for_period_item(items.id) AS budget,
           calculate_actual_for_period_item(items.id) AS actual,
           r.remaining
      FROM items
      JOIN calculate_remaining_for_period_items(ARRAY(SELECT id FROM items)) r ON r.budget_period_item_id = items.id
  `.execute(getDb());

  // The envelopes the range lists, by name (the Budget page's order), the id breaking a tie.
  const inRange = new Set(periods.map((period) => period.id));
  const envelopes = new Map<number, { uuid: string; name: string }>();
  for (const row of rows) if (inRange.has(row.budget_period_id)) envelopes.set(row.budget_item_id, { uuid: row.budget_item_uuid, name: row.name });
  const ordered = [...envelopes.entries()].sort(([idA, a], [idB, b]) => a.name.localeCompare(b.name) || idA - idB);

  const byKey = new Map(rows.map((row) => [`${row.budget_item_id}:${row.budget_period_id}`, row]));
  const totalBalances = periods.map(() => 0);
  let totalStart = 0;
  let totalBudgeted = 0;
  let totalSpent = 0;

  const answer = ordered.map(([itemId, envelope]) => {
    let budgeted = 0;
    let spent = 0;
    const balances = periods.map((period, at) => {
      const row = byKey.get(`${itemId}:${period.id}`);
      if (!row) return null;
      const cents = numericToCents(row.remaining);
      totalBalances[at] = (totalBalances[at] ?? 0) + cents;
      budgeted += numericToCents(row.budget);
      spent += numericToCents(row.actual);
      return centsToNumber(cents);
    });
    const startRow = before ? byKey.get(`${itemId}:${before.id}`) : undefined;
    const startCents = startRow ? numericToCents(startRow.remaining) : null;
    totalStart += startCents ?? 0;
    totalBudgeted += budgeted;
    totalSpent += spent;
    return {
      budget_item_uuid: envelope.uuid,
      name: envelope.name,
      balances,
      start_balance: startCents === null ? null : centsToNumber(startCents),
      budgeted: centsToNumber(budgeted),
      spent: centsToNumber(spent),
    };
  });

  return {
    periods: periods.map(reportPeriod),
    before: before ? reportPeriod(before) : null,
    envelopes: answer,
    totals: {
      balances: totalBalances.map(centsToNumber),
      start_balance: centsToNumber(totalStart),
      budgeted: centsToNumber(totalBudgeted),
      spent: centsToNumber(totalSpent),
    },
  };
}
