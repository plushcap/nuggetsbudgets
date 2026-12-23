import { sql } from 'kysely';
import {
  type Loan,
  type LoanKind,
  type LoanOutcome,
  type LoanPlan,
  type LoanStatus,
  type LoanTerms,
  loanRateOn,
  loanStatus,
  loanTermsOf,
  monthIndexOf,
  originalLoanSchedule,
  projectLoan,
  scheduledOwedOn,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { accountBalanceService } from '../AccountBalanceService.js';
import { nextUnsettledDue, settledDueDates } from '../bills/settledDueDates.js';

/**
 * Reading loans as the routes answer them. Everything that can change on its own is worked out
 * here, when it is read: what is owed (the account's balance), the payment and its next due date
 * (the bill's), and where that takes the loan (loanSchedule.ts in @nuggets/shared).
 */

/** Which loans to read; none given, all of them. */
export interface LoanFilter {
  uuid?: string;
  /** The ones these bills (budget items) pay. */
  billIds?: readonly number[];
  /** Not the archived ones. */
  activeOnly?: boolean;
}

/** A loan with the ids of its account and bill, which no answer carries. */
export interface LoanRow {
  account_id: number;
  budget_item_id: number | null;
  loan: Loan;
}

interface StoredLoan {
  id: number;
  uuid: string;
  name: string;
  kind: LoanKind;
  status: LoanStatus;
  original_amount: string | null;
  start_date: string | null;
  term_months: number | null;
  escrow_amount: string;
  image_path: string | null;
  website: string | null;
  notes: string | null;
  instructions: string | null;
  created_at: Date;
  updated_at: Date;
  account_id: number;
  account_uuid: string;
  account_name: string;
  account_type: string;
  account_closed: boolean;
  account_synced: boolean;
  institution_name: string | null;
  balance_as_of: string | null;
  budget_item_id: number | null;
  bill_uuid: string | null;
  bill_name: string | null;
  bill_amount: string | null;
  bill_anchor: string | null;
  bill_archived: boolean;
}

const amount = (value: string | null): number | null => (value === null ? null : centsToNumber(numericToCents(value)));

/** How a projection ends, as the answers say it. `escrowCents` goes back on the payment. */
export function outcomeOf(terms: LoanTerms, escrowCents: number): LoanOutcome {
  const projection = projectLoan(terms);
  return {
    monthly_payment: centsToNumber(terms.paymentCents + escrowCents),
    payoff_date: projection.payoffDate,
    months: projection.payoffDate === null ? null : projection.months.length,
    interest: projection.interestCents === null ? null : centsToNumber(projection.interestCents),
    covers_interest: projection.coversInterest,
  };
}

async function storedLoans(filter: LoanFilter): Promise<StoredLoan[]> {
  const conditions = [sql`true`];
  if (filter.uuid !== undefined) conditions.push(sql`l.uuid = ${filter.uuid}::uuid`);
  if (filter.billIds) conditions.push(sql`l.budget_item_id = ANY(${[...filter.billIds]}::int[])`);
  if (filter.activeOnly) conditions.push(sql`l.status = ${loanStatus.enum.active}`);
  const { rows } = await sql<StoredLoan>`
    SELECT l.id, l.uuid, l.name, l.kind, l.status, l.original_amount, l.start_date, l.term_months, l.escrow_amount,
           l.image_path, l.website, l.notes, l.instructions, l.created_at, l.updated_at,
           a.id AS account_id, a.uuid AS account_uuid, a.name AS account_name, a.account_type,
           COALESCE(a.close_account, false) AS account_closed,
           (COALESCE(a.import_enabled, false) AND a.import_account_id IS NOT NULL) AS account_synced,
           i.name AS institution_name,
           GREATEST(
             (SELECT MAX(t.transaction_date) FROM transactions t WHERE t.account_id = a.id AND t.transaction_date <= app_today()),
             (a.import_last_sync AT TIME ZONE app_timezone())::date) AS balance_as_of,
           bi.id AS budget_item_id, bi.uuid AS bill_uuid, bi.name AS bill_name,
           ABS(COALESCE(NULLIF(bi.default_budget_amount, 0), bi.recurring_payment_amount)) AS bill_amount,
           bi.recurring_next_payment_date AS bill_anchor,
           COALESCE(bi.status, 'active') <> 'active' AS bill_archived
      FROM loans l
      JOIN accounts a ON a.id = l.account_id
      LEFT JOIN account_institutions i ON i.id = a.institution_id
      LEFT JOIN budget_items bi ON bi.id = l.budget_item_id
     WHERE ${sql.join(conditions, sql` AND `)}
     ORDER BY l.name, l.id
  `.execute(getDb());
  return rows;
}

/** The loans `filter` names, by name, as they stand on `today`. */
export async function readLoans(today: string, filter: LoanFilter = {}): Promise<LoanRow[]> {
  const stored = await storedLoans(filter);
  if (stored.length === 0) return [];
  const ids = stored.map((loan) => loan.id);
  const billIds = stored.flatMap((loan) => (loan.budget_item_id === null ? [] : [loan.budget_item_id]));
  // One after the other: they share the request's connection.
  const balances = await accountBalanceService.tryGetBalances(stored.map((loan) => loan.account_id));
  const rates = await getDb().selectFrom('loan_rates').select(['loan_id', 'effective_date', 'rate']).where('loan_id', 'in', ids).orderBy('effective_date').execute();
  const plans = await getDb().selectFrom('loan_scenarios').selectAll().where('loan_id', 'in', ids).orderBy('id').execute();
  const settled = await settledDueDates(billIds, today);

  return stored.map((row): LoanRow => {
    const billCents = row.bill_amount === null ? 0 : numericToCents(row.bill_amount);
    const bill: Loan['bill'] =
      row.budget_item_id === null || row.bill_uuid === null || row.bill_anchor === null || billCents === 0
        ? null
        : {
            uuid: row.bill_uuid,
            name: row.bill_name ?? '',
            monthly_amount: centsToNumber(billCents),
            next_payment_date: nextUnsettledDue(row.bill_anchor, today, settled.get(row.budget_item_id)),
            due_day: Number(row.bill_anchor.slice(8, 10)),
            archived: row.bill_archived,
          };
    const balance = balances?.get(row.account_id);
    // Pre-signed: a debt is below 0. Overpaid is nothing owed.
    const owedCents = balance === undefined ? null : Math.max(0, -numericToCents(balance));
    const originalCents = row.original_amount === null ? null : numericToCents(row.original_amount);
    const escrowCents = numericToCents(row.escrow_amount);
    const loanRates = rates.filter((rate) => rate.loan_id === row.id).map((rate) => ({ effective_date: rate.effective_date, rate: Number(rate.rate) }));

    const loan: Loan = {
      uuid: row.uuid,
      name: row.name,
      kind: row.kind,
      status: row.status,
      original_amount: amount(row.original_amount),
      start_date: row.start_date,
      term_months: row.term_months,
      escrow_amount: centsToNumber(escrowCents),
      image_path: row.image_path,
      website: row.website,
      notes: row.notes,
      instructions: row.instructions,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
      rate: loanRateOn(loanRates, today),
      rates: loanRates,
      account: {
        uuid: row.account_uuid,
        name: row.account_name,
        account_type: row.account_type,
        institution_name: row.institution_name,
        closed: row.account_closed,
        synced: row.account_synced,
        balance_as_of: row.balance_as_of,
      },
      bill,
      owed: owedCents === null ? null : centsToNumber(owedCents),
      paid_off: owedCents === 0,
      paid_percent:
        owedCents === null || originalCents === null ? null : Math.min(100, Math.max(0, Math.floor(((originalCents - owedCents) / originalCents) * 1000) / 10)),
      outlook: null,
      schedule: null,
      plans: plans
        .filter((plan) => plan.loan_id === row.id)
        .map((plan): LoanPlan => ({
          uuid: plan.uuid,
          name: plan.name,
          in_use: plan.in_use,
          monthly_payment: plan.in_use ? (bill?.monthly_amount ?? null) : amount(plan.monthly_payment),
          one_time_amount: amount(plan.one_time_amount),
          one_time_date: plan.one_time_date,
          yearly_amount: amount(plan.yearly_amount),
          yearly_month: plan.yearly_month,
        })),
    };
    const terms = loan.paid_off ? null : loanTermsOf(loan, today);
    if (terms) loan.outlook = outcomeOf(terms, escrowCents);
    if (originalCents !== null && row.start_date !== null && row.term_months !== null) {
      const schedule = originalLoanSchedule({ originalCents, startDate: row.start_date, termMonths: row.term_months, rates: loanRates });
      const payoff = loan.outlook?.payoff_date ?? null;
      loan.schedule = {
        payoff_date: schedule.payoffDate,
        owed: centsToNumber(scheduledOwedOn(schedule, originalCents, today)),
        months_ahead: payoff === null ? null : monthIndexOf(schedule.payoffDate) - monthIndexOf(payoff),
      };
    }
    return { account_id: row.account_id, budget_item_id: row.budget_item_id, loan };
  });
}
