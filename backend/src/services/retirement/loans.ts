import { sql } from 'kysely';
import { LOAN_ACCOUNT_TYPES, budgetExpenseType, transactionType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays, addMonths, firstOfMonth } from '../../utils/calendarDate.js';
import { numericToCents, toCents } from '../../utils/money.js';
import { type LoanRow, readLoans } from '../loans/loanRows.js';

/**
 * The loans a retirement plan's spending pays (the Spending tab's debts): a loan, mortgage or line
 * of credit account the ledger owes on, read live.
 *
 * - **The window** is the actual figures' (the 12 complete calendar months before the household's today).
 * - **What is owed:** the account's balance (pre-signed: a debt is below 0) today, by
 *   calculate_account_balance_as_of, the one balance definition.
 * - **The payment a month:** what came into the account over the window as payments and
 *   transfers (its side of each; a savings move is a transfer here), over 12.
 * - **The payoff:** at the pace the balance fell over the window, (owed a year ago − owed now) ÷ 12 a
 *   month, so the interest charged is in it: the first month owed ÷ that pace is past. Null when
 *   the balance didn't fall (a new loan, or one only charged). A credit card isn't a loan here: its
 *   payments pay for spending its own transactions already count.
 * - **A loan the Loans page has** (loans, with its rate and the bill that pays it) says more than the
 *   pace: its payment is the bill's, its payoff the month after the last payment of its projection
 *   (never, when its payment doesn't pay it off), and its bill pays it, whatever the window holds.
 * - **The items that pay it:** the budget items (an Expense or a Transfer: Payment item) of the
 *   other side of the transfers into it over the window. A payment into it with no such item (no
 *   item, or a Savings or Transfer one) is a loan payment booked as a transfer: in no spending.
 */

/** The budget item kinds whose payments to a loan are spending. */
const PAYING_TYPES: readonly string[] = [budgetExpenseType.enum.Expense, budgetExpenseType.enum['Transfer: Payment']];

/** The longest payoff said, in months: past it the plan reads the loan as never paid off. */
const PAYOFF_MAX_MONTHS = 100 * 12;

export interface LoanFacts {
  id: number;
  uuid: string;
  name: string;
  account_type: string;
  owed_cents: number;
  monthly_payment_cents: number;
  payoff_date: string | null;
  /** The paying items' ids, with what each paid over the window. */
  item_ids: number[];
}

export interface LoansAnswer {
  /** The loans owed on. */
  loans: LoanFacts[];
  /** The loans paid off or closed: their payoff is this month, so an item paying one ends now. */
  paidOff: LoanFacts[];
  /** Each paying item's loan: the one it paid most into over the window. */
  loanOfItem: Map<number, LoanFacts>;
  /**
   * The items whose payment has escrow in it, a loan's own bill: how much less they cost once it is
   * paid off, in percent (below 0). The taxes and insurance go on; the rest of the items end.
   */
  changeOfItem: Map<number, number>;
  /** Payments into the loans with no paying item: how many, and their total, in cents. */
  unfiled: { count: number; cents: number };
}

/** The first month a loan takes no payment any more, by its own projection; null when it is never paid off. */
const monthAfterPayoff = (outlook: NonNullable<LoanRow['loan']['outlook']>): string | null =>
  outlook.payoff_date === null ? null : addMonths(firstOfMonth(outlook.payoff_date), 1);

/** The loans the ledger owes on today, what pays them, and when each is paid off (see the header). */
export async function loansOf(today: string): Promise<LoansAnswer> {
  const monthStart = firstOfMonth(today);
  const windowStart = addMonths(monthStart, -12);
  const accounts = await getDb()
    .selectFrom('accounts')
    .select(['id', 'uuid', 'name', 'account_type'])
    .select('close_account')
    .where('account_type', 'in', [...LOAN_ACCOUNT_TYPES])
    .orderBy('name')
    .orderBy('id')
    .execute();
  const empty: LoansAnswer = { loans: [], paidOff: [], loanOfItem: new Map(), changeOfItem: new Map(), unfiled: { count: 0, cents: 0 } };
  if (accounts.length === 0) return empty;
  const ids = accounts.map((a) => a.id);
  // Owed today, and at each end of the window (the pace is over its 12 whole months).
  const { rows: balances } = await sql<{ id: number; now: string | null; before: string | null; after: string | null }>`
    SELECT a.id, calculate_account_balance_as_of(a.id, ${today}::date) AS now,
           calculate_account_balance_as_of(a.id, ${addDays(windowStart, -1)}::date) AS before,
           calculate_account_balance_as_of(a.id, ${addDays(monthStart, -1)}::date) AS after
      FROM accounts a WHERE a.id = ANY(${ids}::int[])
  `.execute(getDb());
  const { rows: paid } = await sql<{ account_id: number; total: string | null }>`
    SELECT t.account_id, SUM(t.amount) AS total
      FROM transactions t
     WHERE t.account_id = ANY(${ids}::int[]) AND t.amount > 0
       AND t.type IN (${sql.lit(transactionType.enum.payment)}, ${sql.lit(transactionType.enum.transfer)}, ${sql.lit(transactionType.enum['savings move'])})
       AND t.transaction_date >= ${windowStart}::date AND t.transaction_date < ${monthStart}::date
       AND t.parent_transaction_id IS NULL
     GROUP BY t.account_id
  `.execute(getDb());
  const { rows: pairs } = await sql<{ loan_id: number; budget_item_id: number | null; expense_type: string | null; n: number; total: string | null }>`
    SELECT dst.account_id AS loan_id, src.budget_item_id, bi.expense_type, count(*)::int AS n, SUM(dst.amount) AS total
      FROM transactions dst
      JOIN transactions src ON src.id = dst.transfer_transaction_id
      LEFT JOIN budget_items bi ON bi.id = src.budget_item_id
     WHERE dst.account_id = ANY(${ids}::int[]) AND dst.amount > 0
       AND dst.transaction_date >= ${windowStart}::date AND dst.transaction_date < ${monthStart}::date
     GROUP BY 1, 2, 3
  `.execute(getDb());

  const balanceOf = new Map(balances.map((b) => [b.id, b]));
  const paidOf = new Map(paid.map((p) => [p.account_id, numericToCents(p.total)]));
  const recordOf = new Map((await readLoans(today, { activeOnly: true })).map((row) => [row.account_id, row]));
  const loans: LoanFacts[] = [];
  /** Loans paid off already (nothing owed, or the account closed): an item that pays one ends this month. */
  const paidOff: LoanFacts[] = [];
  for (const account of accounts) {
    const b = balanceOf.get(account.id);
    const owed = Math.max(0, -numericToCents(b?.now ?? null));
    if (owed <= 0 || account.close_account) {
      paidOff.push({ id: account.id, uuid: account.uuid, name: account.name, account_type: account.account_type, owed_cents: 0, monthly_payment_cents: 0, payoff_date: monthStart, item_ids: [] });
      continue;
    }
    const owedBefore = Math.max(0, -numericToCents(b?.before ?? null));
    const owedAfter = Math.max(0, -numericToCents(b?.after ?? null));
    const pace = (owedBefore - owedAfter) / 12;
    const months = pace > 0 ? Math.ceil(owed / pace) : null;
    const outlook = recordOf.get(account.id)?.loan.outlook;
    loans.push({
      id: account.id,
      uuid: account.uuid,
      name: account.name,
      account_type: account.account_type,
      owed_cents: owed,
      monthly_payment_cents: outlook ? (toCents(outlook.monthly_payment) ?? 0) : Math.round((paidOf.get(account.id) ?? 0) / 12),
      payoff_date: outlook ? monthAfterPayoff(outlook) : months !== null && months <= PAYOFF_MAX_MONTHS ? addMonths(monthStart, months) : null,
      item_ids: [],
    });
  }
  const loanById = new Map([...loans, ...paidOff].map((l) => [l.id, l]));
  const best = new Map<number, { loan: LoanFacts; cents: number }>();
  const unfiled = { count: 0, cents: 0 };
  for (const pair of pairs) {
    const loan = loanById.get(pair.loan_id);
    if (!loan) continue;
    const cents = numericToCents(pair.total);
    const owed = loan.owed_cents > 0;
    if (pair.budget_item_id === null || !PAYING_TYPES.includes(pair.expense_type ?? '')) {
      // Left out of the spending only while the loan is still owed: a paid-off one's payments are over.
      if (owed) {
        unfiled.count += pair.n;
        unfiled.cents += cents;
      }
      continue;
    }
    if (!loan.item_ids.includes(pair.budget_item_id)) loan.item_ids.push(pair.budget_item_id);
    // An item's loan is one still owed before one paid off (a refinance pays the new loan on), then
    // the one it paid most into.
    const known = best.get(pair.budget_item_id);
    const knownOwed = (known?.loan.owed_cents ?? 0) > 0;
    if (!known || (owed && !knownOwed) || (owed === knownOwed && cents > known.cents)) best.set(pair.budget_item_id, { loan, cents });
  }
  const loanOfItem = new Map([...best].map(([item, { loan }]) => [item, loan]));
  // A loan's own bill pays it.
  const changeOfItem = new Map<number, number>();
  for (const [accountId, { budget_item_id, loan: record }] of recordOf) {
    const loan = loanById.get(accountId);
    if (!loan || budget_item_id === null) continue;
    loanOfItem.set(budget_item_id, loan);
    if (!loan.item_ids.includes(budget_item_id)) loan.item_ids.push(budget_item_id);
    const [payment, escrow] = [toCents(record.bill?.monthly_amount ?? 0) ?? 0, toCents(record.escrow_amount) ?? 0];
    if (loan.owed_cents > 0 && escrow > 0 && payment > escrow) changeOfItem.set(budget_item_id, Math.round((escrow / payment - 1) * 10_000) / 100);
  }
  return { loans, paidOff, loanOfItem, changeOfItem, unfiled };
}

/**
 * The loan account an item pays, by id, for the items given: the one it paid most into over the
 * window; absent for an item that pays none. Its default fate ends when that loan is paid off, or
 * changes then by `changePercent` when its payment has escrow in it.
 */
export async function loanAccountsOfItems(itemIds: readonly number[], today: string): Promise<Map<number, ItemLoan>> {
  return itemIds.length === 0 ? new Map() : itemLoansOf(await loansOf(today), itemIds);
}

/** The loan an item pays, as its default fate reads it. */
export interface ItemLoan {
  accountId: number;
  /** What the item changes by once the loan is paid off; null when it ends. */
  changePercent: number | null;
}

/** {@link loanAccountsOfItems}, of loans already read. */
export function itemLoansOf({ loanOfItem, changeOfItem }: LoansAnswer, itemIds: readonly number[]): Map<number, ItemLoan> {
  return new Map(
    itemIds.flatMap((id) => {
      const loan = loanOfItem.get(id);
      return loan ? [[id, { accountId: loan.id, changePercent: changeOfItem.get(id) ?? null }] as const] : [];
    }),
  );
}
