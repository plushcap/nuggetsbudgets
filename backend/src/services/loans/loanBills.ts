import { LOAN_CODES, budgetExpenseType, budgetItemStatus, loanTermsOf, projectLoan } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { centsToAmount, numericToCents, toCents } from '../../utils/money.js';
import { LoanError, type LoanRef, billTaken, escrowTooHigh, usedByLoan } from './LoanError.js';
import { readLoans } from './loanRows.js';

/**
 * A loan and the bill that pays it.
 *
 * The loan stores no payment: it reads the bill's default monthly amount. So that the Bills list
 * shows that payment too, a loan's bill keeps its default monthly amount and its due amount the
 * same ({@link syncLoanBill}, which every edit of a budget item goes through), stays a bill due
 * every month ({@link billProblem}), and isn't archived or deleted while the loan needs it.
 */

/** The loan a budget item pays, or none; `escrowCents` is the part of its payment that isn't the loan's. */
export async function loanOfBill(budgetItemId: number): Promise<(LoanRef & { id: number; escrowCents: number }) | undefined> {
  const loan = await getDb().selectFrom('loans').select(['id', 'uuid', 'name', 'escrow_amount']).where('budget_item_id', '=', budgetItemId).executeTakeFirst();
  return loan && { id: loan.id, uuid: loan.uuid, name: loan.name, escrowCents: numericToCents(loan.escrow_amount) };
}

/** What a loan reads of its bill. */
export interface LoanBillFields {
  isbill: boolean | null;
  status?: string | null;
  expense_type: string | null;
  recurring_payment_frequency: number | null;
  recurring_next_payment_date: string | null;
  recurring_payment_amount: unknown;
  default_budget_amount: unknown;
}

/** An amount a budget item holds or is sent, in cents; 0 for none. Bills hold theirs positive. */
const amountCents = (value: unknown): number => Math.abs(toCents(value) ?? 0);

/** The monthly payment a bill makes: its default monthly amount, or its due amount while it has none. */
export const billPaymentCents = (bill: Pick<LoanBillFields, 'default_budget_amount' | 'recurring_payment_amount'>): number =>
  amountCents(bill.default_budget_amount) || amountCents(bill.recurring_payment_amount);

/** Why a budget item can't pay a loan, or null when it can: an active bill, due every month from a day on, with an amount. */
export function billProblem(bill: LoanBillFields): string | null {
  if (bill.isbill !== true || bill.expense_type === budgetExpenseType.enum.Income) return 'It isn’t a bill.';
  if ((bill.status ?? budgetItemStatus.enum.active) !== budgetItemStatus.enum.active) return 'It isn’t active.';
  if (bill.recurring_payment_frequency !== 1) return 'It isn’t due every month.';
  if (!bill.recurring_next_payment_date) return 'It has no due date.';
  if (billPaymentCents(bill) === 0) return 'It has no amount.';
  return null;
}

/** Refuse a bill that can't pay a loan (400 LOAN_BILL_NOT_MONTHLY). */
export function refuseUnfitBill(name: string, bill: LoanBillFields): void {
  const problem = billProblem(bill);
  if (problem) throw new LoanError(400, LOAN_CODES.billNotMonthly, `${name} can’t pay a loan. ${problem} A loan’s bill is due every month, with an amount and a due date.`);
}

/**
 * An edit of a budget item that pays a loan, under the item's lock: refused when the item could no
 * longer pay it, else `changes` with the default monthly amount and the due amount made the same.
 * The one that changed wins; the default when both did, or when they differed already.
 */
export async function syncLoanBill(item: LoanBillFields & { id: number; name: string }, changes: Record<string, unknown>): Promise<void> {
  const loan = await loanOfBill(item.id);
  if (!loan) return;
  const after = { ...item, ...changes };
  const defaultCents = amountCents(after.default_budget_amount);
  const dueCents = amountCents(after.recurring_payment_amount);
  const onlyDueChanged = dueCents !== amountCents(item.recurring_payment_amount) && defaultCents === amountCents(item.default_budget_amount);
  const payment = centsToAmount(onlyDueChanged || defaultCents === 0 ? dueCents : defaultCents);
  after.default_budget_amount = payment;
  after.recurring_payment_amount = payment;

  const problem = billProblem(after);
  if (problem) {
    throw usedByLoan(loan, `${item.name} pays the loan ${loan.name}, so it stays a bill due every month, with an amount and a due date. Choose another bill for the loan first.`);
  }
  if (billPaymentCents(after) <= loan.escrowCents) throw escrowTooHigh();
  if (defaultCents !== dueCents) {
    changes.default_budget_amount = payment;
    changes.recurring_payment_amount = payment;
  }
}

/**
 * Make `cents` what a loan's bill pays: its default monthly amount and its due amount, as
 * {@link syncLoanBill} keeps them. The months already in the budget keep what they have; a new one
 * takes the default. Under the bill's lock.
 */
export async function setBillPayment(budgetItemId: number, cents: number): Promise<void> {
  const payment = centsToAmount(cents);
  await getDb().updateTable('budget_items').set({ default_budget_amount: payment, recurring_payment_amount: payment }).where('id', '=', budgetItemId).execute();
}

/** The last payment a loan's bill makes. */
export interface LoanEnd {
  /** Its last due date; null when nothing more is due (the loan is paid off). */
  lastDue: string | null;
  /** What is due then, in cents: what is left, with the escrow. */
  lastCents: number;
}

/**
 * When each of `billIds` that pays a loan stops, by the loan's payoff: the bill is due no more after
 * it, and its last payment is only what is left. A bill whose loan is never paid off this way, or
 * whose balance can't be read, isn't in the answer: it goes on.
 */
export async function loanEndsOf(billIds: readonly number[], today: string): Promise<Map<number, LoanEnd>> {
  const ends = new Map<number, LoanEnd>();
  if (billIds.length === 0) return ends;
  for (const row of await readLoans(today, { billIds, activeOnly: true })) {
    if (row.budget_item_id === null) continue;
    const { loan } = row;
    if (loan.paid_off) {
      ends.set(row.budget_item_id, { lastDue: null, lastCents: 0 });
      continue;
    }
    const terms = loanTermsOf(loan, today);
    if (!terms) continue;
    const last = projectLoan(terms);
    const month = last.months.at(-1);
    if (last.payoffDate === null || !month) continue;
    // A one-time or yearly payment on top isn't the bill's.
    ends.set(row.budget_item_id, { lastDue: last.payoffDate, lastCents: month.interestCents + month.principalCents + (toCents(loan.escrow_amount) ?? 0) });
  }
  return ends;
}

/** Refuse archiving a bill while an active loan it pays is still owed on (409 USED_BY_LOAN). One paid off lets it go. */
export async function refuseOwedLoanBill(budgetItemId: number, name: string): Promise<void> {
  const [row] = await readLoans(await appToday(), { billIds: [budgetItemId], activeOnly: true });
  if (!row || row.loan.paid_off) return;
  throw usedByLoan(row.loan, `${name} pays the loan ${row.loan.name}, which is still owed on. Choose another bill for the loan first.`);
}

/**
 * A bill being merged into another: the loan it pays goes to the one that stays, which then sets
 * the loan's payment. Refused when that one already pays a loan (409 LOAN_BILL_TAKEN) or can't
 * (400 LOAN_BILL_NOT_MONTHLY). Under both items' locks.
 */
export async function moveLoanToBill(from: { id: number }, into: { id: number }): Promise<void> {
  const loan = await loanOfBill(from.id);
  if (!loan) return;
  const other = await loanOfBill(into.id);
  if (other) throw billTaken(other);
  const bill = await getDb().selectFrom('budget_items').selectAll().where('id', '=', into.id).executeTakeFirstOrThrow();
  refuseUnfitBill(bill.name, bill);
  if (billPaymentCents(bill) <= loan.escrowCents) throw escrowTooHigh();
  await getDb().updateTable('loans').set({ budget_item_id: into.id }).where('id', '=', loan.id).execute();
  await setBillPayment(bill.id, billPaymentCents(bill));
}
