import { sql } from 'kysely';
import {
  LOAN_ACCOUNT_TYPES,
  LOAN_CODES,
  LOAN_PAYOFF_ORDERS,
  type Loan,
  type LoanCreateInput,
  type LoanDetail,
  type LoanPayments,
  type LoanPayoffOrderAnswer,
  type LoanPlanCreateInput,
  type LoanTerms,
  type LoanUpdateInput,
  type LoanWhatIf,
  type LoanWhatIfQuery,
  type LoansAnswer,
  MAX_LOAN_PLANS,
  accountCreateSchema,
  accountGroup,
  assetType,
  budgetExpenseType,
  loanBillPaymentCents,
  loanStatus,
  loanTermsOf,
  paymentToPayOffBy,
  planLoanPayoffs,
  projectLoan,
  refinanceLoan,
} from '@nuggets/shared';
import { getDb, withSavepoint } from '../../db/withTenant.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { appToday } from '../../utils/appDate.js';
import { addDays, addMonths, firstOfMonth } from '../../utils/calendarDate.js';
import { violates } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, centsToNumber, invalidAmountAnswer, numericToCents, readCents } from '../../utils/money.js';
import { oneRow } from '../../utils/present.js';
import { createAccount } from '../accounts/AccountService.js';
import { createBudgetItem } from '../budgetItems/BudgetItemEditor.js';
import { deleteImageByUrl, imageUrl, storeImage } from '../ImageService.js';
import { LoanError, type LoanRef, accountTaken, billTaken, escrowTooHigh, loanNotFound } from './LoanError.js';
import { paymentOf, refuseUnfitBill, setBillPayment, stopPlan } from './loanBills.js';
import { splitLoanPayment } from './loanPayments.js';
import { type LoanRow, outcomeOf, readLoans } from './loanRows.js';

const logger = createLogger({ service: 'LoanService' });

/** The most months of balances a loan's chart goes back. */
const HISTORY_MONTHS = 240;

/** Another change held a row this one needed: nothing was saved. */
const loanBusy = () => new LoanError(409, 'RECORD_BUSY', 'Another change to this loan, its bill or its account was being saved at the same time, so nothing was saved. Try again.');

/** An amount from a body as text for its NUMERIC(12,2) column; more than 2 decimals, or too large, is a 400 INVALID_AMOUNT. */
function amountText(value: number | string, field: string): string {
  return centsToAmount(amountCents(value, field));
}

function amountCents(value: number | string, field: string): number {
  const read = readCents(value);
  if ('cents' in read) return read.cents;
  const { error, code } = invalidAmountAnswer(field, read.problem);
  throw new LoanError(400, code, error, { field });
}

/** An optional amount: left out stays left out, null stays none. */
const optionalAmount = <T extends null | undefined>(value: number | string | T, field: string): string | T =>
  value === null || value === undefined ? (value as T) : amountText(value as number | string, field);

interface LinkedBill {
  id: number;
  paymentCents: number;
}

/**
 * LoanService: loans, their payoff plans and pictures, and what a loan's payments went to.
 *
 * A loan names an account (its balance is what is owed) and the bill that pays it (its default
 * monthly amount is the payment). It stores neither figure. Using a plan changes the bill's
 * amount; the months already in the budget keep what they have.
 *
 * Everything runs on the request's tenant transaction (getDb()).
 */
export class LoanService {
  async list(): Promise<LoansAnswer> {
    const today = await appToday();
    return { today, loans: (await readLoans(today)).map((row) => row.loan) };
  }

  /** The loan `uuid` names, or a 404. */
  private async row(uuid: string, today: string): Promise<LoanRow> {
    const [row] = await readLoans(today, { uuid });
    if (!row) throw loanNotFound();
    return row;
  }

  private async answer(uuid: string): Promise<Loan> {
    return (await this.row(uuid, await appToday())).loan;
  }

  async detail(uuid: string): Promise<LoanDetail> {
    const today = await appToday();
    const row = await this.row(uuid, today);
    return { today, loan: row.loan, history: await this.history(row, today) };
  }

  /** What was owed at the end of each month since the account's first transaction (at most twenty years), and today. */
  private async history(row: LoanRow, today: string): Promise<LoanDetail['history']> {
    const { rows } = await sql<{ date: string; owed: string }>`
      WITH first AS (
        SELECT GREATEST(MIN(transaction_date), ${addMonths(firstOfMonth(today), -HISTORY_MONTHS)}::date) AS day
          FROM transactions WHERE account_id = ${row.account_id} AND transaction_date <= ${today}::date
      ), dates AS (
        SELECT day FROM first WHERE day IS NOT NULL
        UNION
        SELECT (m + interval '1 month' - interval '1 day')::date
          FROM first, generate_series(date_trunc('month', first.day::timestamp), ${firstOfMonth(today)}::timestamp - interval '1 month', interval '1 month') AS m
        UNION
        SELECT ${today}::date
      )
      SELECT b.as_of AS date, GREATEST(-b.balance, 0) AS owed
        FROM account_balances_as_of(ARRAY[${row.account_id}]::int[], ARRAY(SELECT day FROM dates)) b
       ORDER BY b.as_of
    `.execute(getDb());
    return rows.map((point) => ({ date: point.date, owed: centsToNumber(numericToCents(point.owed)) }));
  }

  async create(input: LoanCreateInput, userId: number): Promise<Loan> {
    const escrow = amountCents(input.escrow_amount, 'escrow_amount');
    const uuid = await refuseIfBusy(async () => {
      const accountId = input.new_account ? await this.newAccount(input.new_account, userId) : await this.accountFor(input.account_uuid ?? '');
      const bill = input.new_bill ? await this.newBill(input.new_bill, userId) : input.bill_uuid ? await this.billFor(input.bill_uuid) : null;
      if (bill && bill.paymentCents <= escrow) throw escrowTooHigh();
      const loan = await this.refuseTaken(() =>
        getDb()
          .insertInto('loans')
          .values({
            account_id: accountId,
            budget_item_id: bill?.id ?? null,
            name: input.name,
            kind: input.kind,
            original_amount: optionalAmount(input.original_amount ?? null, 'original_amount'),
            start_date: input.start_date ?? null,
            term_months: input.term_months ?? null,
            escrow_amount: centsToAmount(escrow),
            website: input.website ?? null,
            notes: input.notes ?? null,
            instructions: input.instructions ?? null,
          })
          .returning(['id', 'uuid'])
          .executeTakeFirstOrThrow(),
      );
      await this.writeRates(loan.id, input.rates);
      return loan.uuid;
    }, loanBusy());
    logger.info({ userId, loan: uuid }, 'Added a loan');
    return this.answer(uuid);
  }

  async update(uuid: string, input: LoanUpdateInput, userId: number): Promise<Loan> {
    await refuseIfBusy(async () => {
      const loan = await this.locked(uuid);
      const { rates, account_uuid, bill_uuid, new_bill, escrow_amount, original_amount, ...fields } = input;
      const escrow = escrow_amount === undefined ? numericToCents(loan.escrow_amount) : amountCents(escrow_amount, 'escrow_amount');
      const accountId = account_uuid === undefined ? undefined : await this.accountFor(account_uuid, loan.id);

      let bill: LinkedBill | null | undefined;
      if (new_bill) bill = await this.newBill(new_bill, userId);
      // The bill it has already, sent back, is no change: one paid off keeps its archived bill.
      else if (bill_uuid !== undefined && bill_uuid !== loan.bill_uuid) bill = bill_uuid === null ? null : await this.billFor(bill_uuid, loan.id);
      const billChanges = bill !== undefined && (bill?.id ?? null) !== loan.budget_item_id;
      if (billChanges) await stopPlan(loan);

      const payment = bill === undefined ? await paymentOf(loan.budget_item_id) : (bill?.paymentCents ?? null);
      if (payment !== null && payment <= escrow) throw escrowTooHigh();

      const changes = Object.fromEntries(
        Object.entries({
          ...fields,
          escrow_amount: escrow_amount === undefined ? undefined : centsToAmount(escrow),
          original_amount: optionalAmount(original_amount, 'original_amount'),
          account_id: accountId,
          budget_item_id: billChanges ? (bill?.id ?? null) : undefined,
        }).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(changes).length > 0) {
        await this.refuseTaken(() => getDb().updateTable('loans').set(changes).where('id', '=', loan.id).execute());
      }
      if (rates) {
        await getDb().deleteFrom('loan_rates').where('loan_id', '=', loan.id).execute();
        await this.writeRates(loan.id, rates);
      }
      const madeActive = fields.status === loanStatus.enum.active && loan.status !== loanStatus.enum.active;
      if (madeActive || account_uuid !== undefined) await this.refuseBillGone(uuid, loan);
    }, loanBusy());
    logger.info({ userId, loan: uuid }, 'Updated a loan');
    return this.answer(uuid);
  }

  /**
   * Delete a loan: its terms, rates and plans. Its account, with the balance, its bill and their
   * transactions stay as they are, and so do its documents, in the library.
   */
  async delete(uuid: string, userId: number): Promise<void> {
    const deleted = await getDb().deleteFrom('loans').where('uuid', '=', uuid).returning(['id', 'image_path']).executeTakeFirst();
    if (!deleted) throw loanNotFound();
    await deleteImageByUrl(getDb(), deleted.image_path);
    logger.info({ userId, loan: uuid }, 'Deleted a loan');
  }

  /** An active loan made owed on (made active again, or its account changed) needs a bill that can pay it: its own may have been archived meanwhile. */
  private async refuseBillGone(uuid: string, before: { account_id: number; status: string }): Promise<void> {
    const { account_id, budget_item_id, loan } = await this.row(uuid, await appToday());
    if (budget_item_id === null || loan.paid_off || loan.status !== loanStatus.enum.active) return;
    if (account_id === before.account_id && loan.status === before.status) return;
    const bill = await getDb().selectFrom('budget_items').selectAll().where('id', '=', budget_item_id).forNoKeyUpdate().executeTakeFirstOrThrow();
    refuseUnfitBill(bill.name, bill);
  }

  /** Lock the loan's row, so two changes of one loan run one after the other. */
  private async locked(uuid: string) {
    const loan = await getDb()
      .selectFrom('loans as l')
      .leftJoin('budget_items as b', 'b.id', 'l.budget_item_id')
      .select(['l.id', 'l.status', 'l.account_id', 'l.budget_item_id', 'l.escrow_amount', 'l.image_path', 'b.uuid as bill_uuid'])
      .where('l.uuid', '=', uuid)
      .forNoKeyUpdate('l')
      .executeTakeFirst();
    if (!loan) throw loanNotFound();
    return loan;
  }

  // The account ----------------------------------------------------------------------------

  /** The account `uuid` names, for a loan's balance: a loan, mortgage or line of credit no other loan has. */
  private async accountFor(uuid: string, loanId?: number): Promise<number> {
    const account = await getDb().selectFrom('accounts').select(['id', 'name', 'account_type']).where('uuid', '=', uuid).forNoKeyUpdate().executeTakeFirst();
    if (!account) throw new LoanError(400, 'INVALID_REFERENCE', 'Choose an account of this tenant.', { field: 'account_uuid' });
    if (!(LOAN_ACCOUNT_TYPES as readonly string[]).includes(account.account_type)) {
      throw new LoanError(400, LOAN_CODES.accountType, `${account.name} isn’t a loan account. A loan’s balance is in a loan, mortgage or line of credit account.`, { field: 'account_uuid' });
    }
    const other = await this.otherLoan('account_id', account.id, loanId);
    if (other) throw accountTaken(other);
    return account.id;
  }

  private async newAccount(input: NonNullable<LoanCreateInput['new_account']>, userId: number): Promise<number> {
    const owed = amountCents(input.owed, 'owed');
    const account = await createAccount(
      accountCreateSchema.parse({
        name: input.name,
        type: assetType.enum.Liability,
        account_type: input.account_type,
        account_group: accountGroup.enum.loans,
        institution_id: input.institution_id ?? null,
        // Pre-signed: a debt is below 0.
        initial_balance: centsToAmount(-owed),
      }),
      undefined,
      userId,
    );
    return account.id;
  }

  // The bill -------------------------------------------------------------------------------

  /** The bill `uuid` names, to pay a loan: due every month, and no other loan's. Locked, so an edit of it waits. */
  private async billFor(uuid: string, loanId?: number): Promise<LinkedBill> {
    const bill = await getDb().selectFrom('budget_items').selectAll().where('uuid', '=', uuid).forUpdate().executeTakeFirst();
    if (!bill) throw new LoanError(400, 'INVALID_REFERENCE', 'Choose a bill of this tenant.', { field: 'bill_uuid' });
    refuseUnfitBill(bill.name, bill);
    const other = await this.otherLoan('budget_item_id', bill.id, loanId);
    if (other) throw billTaken(other);
    const paymentCents = loanBillPaymentCents(bill);
    // One amount from here on: what it is due and its default monthly amount.
    await setBillPayment(bill.id, paymentCents);
    return { id: bill.id, paymentCents };
  }

  /** A new bill due every month, paid from each month's budget. */
  private async newBill(input: NonNullable<LoanCreateInput['new_bill']>, userId: number): Promise<LinkedBill> {
    const payment = amountText(input.amount, 'amount');
    const bill = await createBudgetItem(
      {
        name: input.name,
        expense_type: budgetExpenseType.enum.Expense,
        type: 'Monthly',
        subtype: 'Fixed',
        rollover: false,
        isbill: true,
        recurring_payment: true,
        recurring_payment_frequency: 1,
        recurring_payment_amount: payment,
        recurring_next_payment_date: input.next_payment_date,
        default_budget_amount: payment,
        category_id: input.category_id ?? null,
      },
      userId,
    );
    return { id: bill.id, paymentCents: numericToCents(payment) };
  }

  private otherLoan(field: 'account_id' | 'budget_item_id', id: number, loanId: number | undefined): Promise<LoanRef | undefined> {
    return getDb()
      .selectFrom('loans')
      .select(['uuid', 'name'])
      .where(field, '=', id)
      .$if(loanId !== undefined, (query) => query.where('id', '!=', loanId ?? 0))
      .executeTakeFirst();
  }

  /** Run a write of a loan's row; an account or a bill another loan took since it was checked is that refusal. */
  private async refuseTaken<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await withSavepoint(write);
    } catch (err) {
      const other: LoanRef = { uuid: '', name: 'another request just added' };
      if (violates(err, 'unique', 'loans_account_key')) throw accountTaken(other);
      if (violates(err, 'unique', 'loans_budget_item_key')) throw billTaken(other);
      throw err;
    }
  }

  private async writeRates(loanId: number, rates: LoanCreateInput['rates']): Promise<void> {
    await getDb()
      .insertInto('loan_rates')
      .values(rates.map((entry) => ({ loan_id: loanId, effective_date: entry.effective_date, rate: entry.rate.toFixed(3) })))
      .execute();
  }

  // Payoff plans ---------------------------------------------------------------------------

  async addPlan(uuid: string, input: LoanPlanCreateInput, userId: number): Promise<Loan> {
    await refuseIfBusy(async () => {
      const loan = await this.locked(uuid);
      const payment = amountCents(input.monthly_payment, 'monthly_payment');
      if (payment <= numericToCents(loan.escrow_amount)) throw escrowTooHigh();
      const { count } = await getDb().selectFrom('loan_scenarios').select((eb) => eb.fn.countAll<string>().as('count')).where('loan_id', '=', loan.id).executeTakeFirstOrThrow();
      if (Number(count) >= MAX_LOAN_PLANS) throw new LoanError(409, LOAN_CODES.tooManyPlans, `A loan keeps up to ${MAX_LOAN_PLANS} plans. Delete one first.`);
      try {
        await withSavepoint(() =>
          getDb()
            .insertInto('loan_scenarios')
            .values({
              loan_id: loan.id,
              name: input.name,
              monthly_payment: centsToAmount(payment),
              one_time_amount: optionalAmount(input.one_time_amount ?? null, 'one_time_amount'),
              one_time_date: input.one_time_date ?? null,
              yearly_amount: optionalAmount(input.yearly_amount ?? null, 'yearly_amount'),
              yearly_month: input.yearly_month ?? null,
            })
            .execute(),
        );
      } catch (err) {
        if (!violates(err, 'unique', 'loan_scenarios_name_key')) throw err;
        throw new LoanError(409, LOAN_CODES.planName, `This loan already has a plan called ${input.name}. Give this one another name.`, { field: 'name' });
      }
    }, loanBusy());
    logger.info({ userId, loan: uuid }, 'Saved a payoff plan');
    return this.answer(uuid);
  }

  /**
   * Use a plan: the bill's default monthly amount (and what it is due) becomes the plan's payment.
   * From then on the plan's payment is the bill's, so a change of the bill changes the plan. Its one-time and
   * yearly payments stay in the plan: they count in the payoff, not in the bill.
   */
  async usePlan(uuid: string, planUuid: string, userId: number): Promise<Loan> {
    await refuseIfBusy(async () => {
      const loan = await this.locked(uuid);
      const plan = await this.plan(loan.id, planUuid);
      if (plan.in_use) return;
      if (loan.budget_item_id === null) throw new LoanError(409, LOAN_CODES.noBill, 'Choose the bill that pays this loan first: using a plan changes that bill’s monthly amount.');
      const payment = plan.monthly_payment === null ? 0 : numericToCents(plan.monthly_payment);
      // The escrow may have gone up since the plan was saved.
      if (payment <= numericToCents(loan.escrow_amount)) throw escrowTooHigh();
      await getDb().selectFrom('budget_items').select('id').where('id', '=', loan.budget_item_id).forUpdate().execute();
      await stopPlan(loan);
      await getDb().updateTable('loan_scenarios').set({ in_use: true, monthly_payment: null }).where('id', '=', plan.id).execute();
      await setBillPayment(loan.budget_item_id, payment);
    }, loanBusy());
    logger.info({ userId, loan: uuid, plan: planUuid }, 'Used a payoff plan');
    return this.answer(uuid);
  }

  /** Delete a plan. The one in use too: the bill keeps its amount, and the loan is projected at that alone. */
  async deletePlan(uuid: string, planUuid: string, userId: number): Promise<Loan> {
    const loan = await this.locked(uuid);
    const plan = await this.plan(loan.id, planUuid);
    await getDb().deleteFrom('loan_scenarios').where('id', '=', plan.id).execute();
    logger.info({ userId, loan: uuid, plan: planUuid }, 'Deleted a payoff plan');
    return this.answer(uuid);
  }

  private async plan(loanId: number, planUuid: string) {
    const plan = await getDb()
      .selectFrom('loan_scenarios')
      .select(['id', 'in_use', 'monthly_payment'])
      .where('loan_id', '=', loanId)
      .where('uuid', '=', planUuid)
      .executeTakeFirst();
    if (!plan) throw new LoanError(404, 'NOT_FOUND', 'Plan not found');
    return plan;
  }

  // What if --------------------------------------------------------------------------------

  /** The loan paid another way, beside how it is paid now; nothing is saved. */
  async whatIf(uuid: string, query: LoanWhatIfQuery): Promise<LoanWhatIf> {
    const today = await appToday();
    const { loan } = await this.row(uuid, today);
    const now = loanTermsOf(loan, today);
    if (!now) throw new LoanError(409, LOAN_CODES.noBill, 'Choose the bill that pays this loan first: its amount is what the loan is paid each month.');
    const escrow = numericToCents(loan.escrow_amount);
    const inUse = loan.plans.find((plan) => plan.in_use);
    const tried = loanTermsOf(loan, today, {
      monthly_payment: query.monthly_payment,
      one_time_amount: query.one_time_amount ?? inUse?.one_time_amount,
      one_time_date: query.one_time_date ?? inUse?.one_time_date,
      yearly_amount: query.yearly_amount ?? inUse?.yearly_amount,
      yearly_month: query.yearly_month ?? inUse?.yearly_month,
    }) ?? now;
    if (tried.paymentCents <= 0) throw escrowTooHigh();
    const needed = query.payoff_date === undefined ? null : paymentToPayOffBy(tried, query.payoff_date);
    const refinance =
      query.refinance_rate === undefined || query.refinance_months === undefined
        ? null
        : refinanceLoan(now, { rate: query.refinance_rate, termMonths: query.refinance_months, costsCents: amountCents(query.refinance_costs ?? 0, 'refinance_costs') });
    return {
      now: outcomeOf(now, escrow),
      tried: outcomeOf(tried, escrow),
      payment_for_payoff_date: needed === null ? null : centsToNumber(needed + escrow),
      refinance: refinance && {
        monthly_payment: centsToNumber(refinance.paymentCents + escrow),
        payoff_date: refinance.payoffDate,
        interest: refinance.interestCents === null ? null : centsToNumber(refinance.interestCents),
        break_even_months: refinance.breakEvenMonths,
        saves: refinance.savesCents === null ? null : centsToNumber(refinance.savesCents),
      },
    };
  }

  /** Every active loan still owed on, paid as now, and with one extra amount a month in each order. */
  async payoffOrder(extraMonthly: number | string): Promise<LoanPayoffOrderAnswer> {
    const today = await appToday();
    const extraCents = amountCents(extraMonthly, 'extra_monthly');
    const owed = (await readLoans(today, { activeOnly: true })).map((row) => row.loan).filter((loan) => !loan.paid_off);
    const paying: (LoanTerms & { uuid: string })[] = [];
    const withoutBill: LoanRef[] = [];
    for (const loan of owed) {
      const terms = loanTermsOf(loan, today);
      if (terms) paying.push({ ...terms, uuid: loan.uuid });
      else withoutBill.push({ uuid: loan.uuid, name: loan.name });
    }
    const names = new Map(owed.map((loan) => [loan.uuid, loan.name]));
    const alone = paying.map((terms) => projectLoan(terms));
    const ends = alone.map((projection) => projection.payoffDate);
    const interest = alone.reduce<number | null>((sum, projection) => (sum === null || projection.interestCents === null ? null : sum + projection.interestCents), 0);
    return {
      extra_monthly: centsToNumber(extraCents),
      now: { debt_free_date: ends.includes(null) ? null : (ends.sort().at(-1) ?? null), interest: interest === null ? null : centsToNumber(interest) },
      plans: LOAN_PAYOFF_ORDERS.map((order) => {
        const plan = planLoanPayoffs(paying, extraCents, order);
        return {
          order,
          debt_free_date: plan.debtFreeDate,
          interest: plan.interestCents === null ? null : centsToNumber(plan.interestCents),
          loans: plan.loans.map((loan) => ({ uuid: loan.uuid, name: names.get(loan.uuid) ?? '', payoff_date: loan.payoffDate })),
        };
      }),
      without_bill: withoutBill,
    };
  }

  // Payments -------------------------------------------------------------------------------

  /**
   * The payments filed under the loan's bill, newest first: expenses and payments out of any account, as the Bills
   * page counts them, each split into interest, escrow and principal (loanPayments.ts).
   */
  async payments(uuid: string, limit: number): Promise<LoanPayments> {
    const today = await appToday();
    const row = await this.row(uuid, today);
    if (row.budget_item_id === null) return { payments: [], total: 0 };
    // A month's payments are those on its due date, or made in it on none: the ones on a due date first.
    const { rows } = await sql<{ uuid: string; date: string; description: string | null; account: string | null; type: string; amount: string; due: string; before: string; first_date: string; total: number }>`
      WITH paid AS (
        SELECT t.id, t.uuid, t.transaction_date AS date, t.description, t.account_id, t.type, -t.amount AS amount,
               o.expected, o.id IS NULL AS on_none, date_trunc('month', COALESCE(o.due_date, t.transaction_date)::timestamp) AS month
          FROM transactions t
          LEFT JOIN LATERAL (
                SELECT o.id, o.due_date, -o.expected_amount AS expected
                  FROM bill_occurrence_transactions l
                  JOIN bill_occurrences o ON o.id = l.bill_occurrence_id
                 WHERE l.transaction_id = t.id AND l.matched_by <> 'excluded'
                 LIMIT 1
               ) o ON true
         WHERE t.budget_item_id = ${row.budget_item_id}
           AND t.amount < 0
           AND t.type IN ('expense', 'payment')
           AND t.account_id <> ${row.account_id}
           AND NOT COALESCE(t.is_split_parent, false)
      )
      SELECT p.uuid, p.date, p.description, a.name AS account, p.type, p.amount,
             COALESCE(max(p.expected) OVER (PARTITION BY p.month), first_value(p.amount) OVER in_order) AS due,
             COALESCE(sum(p.amount) OVER (in_order ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before,
             min(p.date) OVER (PARTITION BY p.month) AS first_date,
             (count(*) OVER ())::int AS total
        FROM paid p
        LEFT JOIN accounts a ON a.id = p.account_id
      WINDOW in_order AS (PARTITION BY p.month ORDER BY p.on_none, p.date, p.id)
       ORDER BY p.date DESC, p.id DESC
       LIMIT ${limit}
    `.execute(getDb());
    if (rows.length === 0) return { payments: [], total: 0 };

    // What was owed as each month began to be paid: the day before its first payment.
    const dayBefore = [...new Set(rows.map((payment) => addDays(payment.first_date, -1)))];
    const { rows: balances } = await sql<{ date: string; owed: string; known: boolean }>`
      SELECT b.as_of AS date, GREATEST(-b.balance, 0) AS owed,
             EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = ${row.account_id} AND t.transaction_date <= b.as_of) AS known
        FROM account_balances_as_of(ARRAY[${row.account_id}]::int[], ${dayBefore}::date[]) b
    `.execute(getDb());
    const owedOn = new Map(balances.filter((balance) => balance.known).map((balance) => [balance.date, numericToCents(balance.owed)]));

    return {
      total: oneRow(rows.slice(0, 1), 'the payments').total,
      payments: rows.map((payment) => {
        const split = splitLoanPayment({
          paidCents: numericToCents(payment.amount),
          beforeCents: numericToCents(payment.before),
          dueCents: numericToCents(payment.due),
          owedCents: owedOn.get(addDays(payment.first_date, -1)) ?? null,
          escrowCents: numericToCents(row.loan.escrow_amount),
          rates: row.loan.rates,
          date: payment.first_date,
        });
        const dollars = (cents: number | null) => (cents === null ? null : centsToNumber(cents));
        return {
          transaction_uuid: payment.uuid,
          date: payment.date,
          description: payment.description,
          account: payment.account,
          type: payment.type,
          amount: centsToNumber(numericToCents(payment.amount)),
          interest: dollars(split.interestCents),
          escrow: dollars(split.escrowCents),
          principal: dollars(split.principalCents),
          extra: dollars(split.extraCents),
        };
      }),
    };
  }

  // The picture ----------------------------------------------------------------------------

  /** Set the loan's picture: stored in the database (storeImage takes its type from its bytes and strips its metadata), the one before it deleted. */
  async setImage(uuid: string, file: { mimetype: string; buffer: Buffer }, userId: number): Promise<Loan> {
    const loan = await this.locked(uuid);
    const image = await storeImage(getDb(), { mimeType: file.mimetype, data: file.buffer, createdByUserId: userId });
    await getDb().updateTable('loans').set({ image_path: imageUrl(image) }).where('id', '=', loan.id).execute();
    await deleteImageByUrl(getDb(), loan.image_path);
    return this.answer(uuid);
  }

  async deleteImage(uuid: string): Promise<Loan> {
    const loan = await this.locked(uuid);
    if (!loan.image_path) throw new LoanError(404, 'NOT_FOUND', 'This loan has no picture.');
    await getDb().updateTable('loans').set({ image_path: null }).where('id', '=', loan.id).execute();
    await deleteImageByUrl(getDb(), loan.image_path);
    return this.answer(uuid);
  }
}
