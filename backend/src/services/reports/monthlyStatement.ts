import {
  amountCents,
  calculateActualRemaining,
  centsAmount,
  computeAllSubtotals,
  deriveBudgetSections,
  type BudgetItemStatus,
  type MonthlyStatementResponse,
  type StatementLine,
  type Subtotal,
} from '@nuggets/shared';
import { budgetPeriodItems, envelopeTransfers } from '../budgetPeriods/BudgetPeriodReads.js';
import { BudgetPeriodError } from '../budgetPeriods/BudgetPeriodError.js';
import { reportPeriod, reportPeriodByUuid } from './reportPeriods.js';

/**
 * The Monthly statement report (GET /api/reports/monthly-statement): one budget period's
 * income, spending and savings against its plan.
 *
 * Nothing here adds up a transaction or a budget event. The figures are the period items the
 * Budget page reads (budgetPeriodItems: calculate_budget/actual/transfers/remaining_for_period_item
 * over the event log), put together with the code the Budget page, Close-Out and the Reports hub
 * run on the same rows (@nuggets/shared budgetTotals.ts): calculateActualRemaining for the
 * summary, deriveBudgetSections and computeAllSubtotals for the sections. A closed period is read
 * the same way, from the same functions, so its statement is what the Budget page and Close-Out
 * show for it now.
 */

/** The fields of a period item row the statement reads; budgetPeriodItems' NUMERIC columns arrive as text. */
interface PeriodItemRow {
  uuid: string;
  budget_item_uuid: string;
  budget_item_name: string;
  expense_type: string;
  type: string | null;
  subtype: string | null;
  status: BudgetItemStatus | null;
  goal_target_date: string | null;
  calculated_budget: string | number | null;
  calculated_actual: string | number | null;
  calculated_transfers: string | number | null;
  calculated_remaining: string | number | null;
}

/** A period item with its figures as amounts, which the shared budget code reads. */
interface Item {
  uuid: string;
  budget_item_uuid: string;
  budget_item_name: string;
  expense_type: 'Expense' | 'Income' | 'Savings' | 'Transfer' | 'Transfer: Payment';
  type: string | null;
  subtype: string | null;
  status: BudgetItemStatus | null;
  goal_target_date: string | null;
  calculated_budget: number;
  calculated_actual: number;
  calculated_transfers: number;
  calculated_remaining: number;
}

const amount = (value: unknown): number => centsAmount(amountCents(value));

const toItem = (row: PeriodItemRow): Item => ({
  uuid: row.uuid,
  budget_item_uuid: row.budget_item_uuid,
  budget_item_name: row.budget_item_name,
  expense_type: row.expense_type as Item['expense_type'],
  type: row.type,
  subtype: row.subtype,
  status: row.status,
  goal_target_date: row.goal_target_date,
  calculated_budget: amount(row.calculated_budget),
  calculated_actual: amount(row.calculated_actual),
  calculated_transfers: amount(row.calculated_transfers),
  calculated_remaining: amount(row.calculated_remaining),
});

const line = (item: Item): StatementLine => ({
  budget_item_uuid: item.budget_item_uuid,
  period_item_uuid: item.uuid,
  name: item.budget_item_name,
  budget: item.calculated_budget,
  actual: item.calculated_actual,
  transfers: item.calculated_transfers,
  remaining: item.calculated_remaining,
});

const totals = (subtotal: Subtotal | undefined) => subtotal ?? { budget: 0, actual: 0, transfers: 0, remaining: 0 };

/** The envelope account's transfers filed under the period, as Close-Out reads them; null without an envelope account. */
async function transfersOf(periodUuid: string): Promise<MonthlyStatementResponse['envelope_transfers']> {
  try {
    const transfers = await envelopeTransfers(periodUuid);
    return { account_name: transfers.envelope_account.name, net: transfers.net_transfer_amount, count: transfers.transfer_count };
  } catch (err) {
    // Thrown after a query that succeeded, so the request's transaction carries on.
    if (err instanceof BudgetPeriodError && err.code === 'NO_ENVELOPE_ACCOUNT') return null;
    throw err;
  }
}

/** The statement of the period `periodUuid` names; another ledger's period is a 404. */
export async function monthlyStatement(periodUuid: string): Promise<MonthlyStatementResponse> {
  const period = await reportPeriodByUuid(periodUuid);
  const items = ((await budgetPeriodItems(period.uuid)) as unknown as PeriodItemRow[]).map(toItem);

  const remaining = calculateActualRemaining(items);
  const sections = deriveBudgetSections(items);
  const subtotals = computeAllSubtotals(sections);

  const groups = Object.entries(sections.expenseGrouped).flatMap(([type, subtypes]) =>
    Object.entries(subtypes).map(([subtype, groupItems]) => ({
      type,
      subtype,
      totals: totals(subtotals.bySubtype[`${type}::${subtype}`]),
      lines: groupItems.map(line),
    })),
  );

  return {
    period: reportPeriod(period),
    summary: {
      planned_income: subtotals.income.budget,
      actual_income: remaining.actualIncome,
      monthly_actual: remaining.monthlyActual,
      planned_monthly: totals(subtotals.byType['Monthly']).budget,
      envelope_budget: remaining.envelopeBudgetAmount,
      savings_budget: remaining.savingsBudgetAmount,
      actual_remaining: remaining.remaining,
      fixed_remaining: remaining.fixedRemaining,
      estimated_remaining: remaining.estimatedRemaining,
    },
    income: { totals: subtotals.income, lines: sections.income.map(line) },
    spending: { totals: subtotals.expense, groups },
    goals: { totals: subtotals.savings, lines: sections.savings.map(line) },
    envelope_transfers: await transfersOf(period.uuid),
  };
}
