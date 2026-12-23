import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import {
  type Loan,
  answerProblem,
  loanAnswerSchema,
  loanDetailResponseSchema,
  loanPaymentsResponseSchema,
  loanPayoffOrderResponseSchema,
  loanWhatIfResponseSchema,
  loansResponseSchema,
} from '@nuggets/shared';
import { png } from '../../test/imageFixtures.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { addDays, addMonths, firstOfMonth } from '../../utils/calendarDate.js';
import { startRouteHarness, type RouteHarness } from './routeHarness.js';

/**
 * /api/loans through the real app under RLS. A loan's balance is its account's and its payment its
 * bill's, so these follow the figures from one side to the other: the loan with a new account and
 * bill, a plan put to use, the bill edited on the budget page, the Bills list stopping at the
 * payoff, and what holds a loan's bill and account in place. Each test makes its own loan.
 */

const describeDb = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ? describe : describe.skip;

type Ref = { id: number; uuid: string };

describeDb('Loan routes', () => {
  let h: RouteHarness;
  let a: TestTenant;
  let b: TestTenant;
  let member: string;
  let checking: Ref;
  let today: string;
  /** The first of next month: a next due date no test's clock has passed. */
  let nextMonth: string;
  let seq = 0;
  const unique = (name: string) => `${name} ${++seq}`;
  const one = async <T>(t: TestTenant, text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;

  const terms = (changes: object = {}) => ({
    name: unique('Car'),
    kind: 'auto',
    rates: [{ effective_date: '2025-01-01', rate: 5.4 }],
    new_account: { name: unique('Car loan'), account_type: 'loan', owed: 18420 },
    new_bill: { name: unique('Car payment'), amount: 615, next_payment_date: nextMonth },
    ...changes,
  });
  /** A loan with a new account ($18,420 owed) and a new bill ($615 a month), as `changes` alters it. */
  const addLoan = async (changes: object = {}): Promise<Loan> => {
    const res = await h.call(member, 'post', '/api/loans', terms(changes));
    expect(res.status, res.text).toBe(201);
    expect(answerProblem(loanAnswerSchema, res.body)).toBeNull();
    return res.body.loan;
  };
  const read = async (uuid: string): Promise<Loan> => {
    const res = await h.call(member, 'get', `/api/loans/${uuid}`);
    expect(res.status, res.text).toBe(200);
    expect(answerProblem(loanDetailResponseSchema, res.body)).toBeNull();
    return res.body.loan;
  };
  const billRow = (uuid: string) =>
    one<{ id: number; default_budget_amount: string; recurring_payment_amount: string; isbill: boolean; expense_type: string }>(
      a,
      'SELECT id, default_budget_amount::text, recurring_payment_amount::text, isbill, expense_type FROM budget_items WHERE uuid = $1',
      [uuid],
    );
  const refused = async (request: PromiseLike<{ status: number; body: Record<string, unknown>; text: string }>, status: number, code: string) => {
    const res = await request;
    expect([res.status, res.body.code], res.text).toEqual([status, code]);
    return res.body;
  };

  beforeAll(async () => {
    h = await startRouteHarness('Loans');
    a = await createTestTenant('Loans A');
    b = await createTestTenant('Loans B');
    member = await h.signIn(a.userId, a.tenantId);
    today = (await one<{ day: string }>(a, 'SELECT app_today()::text AS day')).day;
    nextMonth = addMonths(firstOfMonth(today), 1);
    checking = await one<Ref>(a, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
  }, 60_000);

  afterAll(async () => {
    const settled = await Promise.allSettled([h?.close(), a?.cleanup(), b?.cleanup()]);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }, 60_000);

  describe('adding a loan', () => {
    it('makes its account and its bill, and works out its payoff from them', async () => {
      const loan = await addLoan({ original_amount: 24000, start_date: addMonths(firstOfMonth(today), -12), term_months: 48, website: 'lender.example.com' });
      expect(loan).toMatchObject({
        kind: 'auto', status: 'active', owed: 18420, rate: 5.4, paid_off: false, paid_percent: 23.2, website: 'https://lender.example.com', escrow_amount: 0,
        account: { account_type: 'loan', synced: false, closed: false, balance_as_of: today },
        bill: { monthly_amount: 615, next_payment_date: nextMonth, due_day: 1 },
        outlook: { monthly_payment: 615, months: 33, payoff_date: addMonths(nextMonth, 32), covers_interest: true },
        plans: [],
      });
      expect(loan.schedule).toMatchObject({ payoff_date: addMonths(firstOfMonth(today), 36), months_ahead: 3 });
      // A debt is below 0 in the ledger, and counts in the balance.
      const account = await one<{ balance: string; type: string }>(a, 'SELECT calculate_account_balance(id)::text AS balance, type FROM accounts WHERE uuid = $1', [loan.account.uuid]);
      expect(account).toEqual({ balance: '-18420.00', type: 'Liability' });
      // The bill is one like any other, with one amount for what is due and what is budgeted.
      expect(await billRow(loan.bill?.uuid ?? '')).toMatchObject({ default_budget_amount: '615.00', recurring_payment_amount: '615.00', isbill: true, expense_type: 'Expense' });

      const list = await h.call(member, 'get', '/api/loans');
      expect(answerProblem(loansResponseSchema, list.body)).toBeNull();
      expect(list.body.loans.map((entry: Loan) => entry.uuid)).toContain(loan.uuid);
    });

    it('takes an account and a bill there are, once each', async () => {
      const account = await one<Ref>(a, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Mortgage', 'mortgage', 'loans', 'Liability') RETURNING id, uuid`);
      await a.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type) VALUES ($1, -200000, app_today() - 40, 'starting balance')`, [account.id]);
      const bill = await one<Ref>(
        a,
        `INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment, recurring_payment_frequency, recurring_payment_amount, recurring_next_payment_date)
         VALUES ('Mortgage payment', 'Expense', 'Monthly', true, true, 1, 1800, $1) RETURNING id, uuid`,
        [nextMonth],
      );
      const linked = { new_account: undefined, new_bill: undefined, account_uuid: account.uuid, bill_uuid: bill.uuid, escrow_amount: 400 };
      const loan = await addLoan(linked);
      // Its default monthly amount was unset: from now on both are what is due.
      expect(await billRow(bill.uuid)).toMatchObject({ default_budget_amount: '1800.00', recurring_payment_amount: '1800.00' });
      expect(loan).toMatchObject({ owed: 200000, escrow_amount: 400, outlook: { monthly_payment: 1800 } });

      const taken = await refused(h.call(member, 'post', '/api/loans', terms({ ...linked, new_bill: undefined, bill_uuid: null })), 409, 'LOAN_ACCOUNT_TAKEN');
      expect(taken).toMatchObject({ loan_uuid: loan.uuid, loan_name: loan.name });
      await refused(h.call(member, 'post', '/api/loans', terms({ new_bill: undefined, bill_uuid: bill.uuid })), 409, 'LOAN_BILL_TAKEN');
    });

    it('keeps nothing of a loan it refuses: not its account or its bill', async () => {
      const counts = () => one<{ accounts: number; items: number }>(a, 'SELECT (SELECT count(*)::int FROM accounts) AS accounts, (SELECT count(*)::int FROM budget_items) AS items');
      const before = await counts();
      await refused(h.call(member, 'post', '/api/loans', terms({ escrow_amount: 615 })), 400, 'LOAN_ESCROW_TOO_HIGH');
      expect(await counts()).toEqual(before);
    });

    it('refuses an account that isn’t a loan’s, and a bill not due every month', async () => {
      await refused(h.call(member, 'post', '/api/loans', terms({ new_account: undefined, account_uuid: checking.uuid })), 400, 'LOAN_ACCOUNT_TYPE');
      const card = terms();
      await refused(h.call(member, 'post', '/api/loans', { ...card, new_account: { ...card.new_account, account_type: 'credit_card' } }), 400, 'VALIDATION_ERROR');
      const yearly = await one<Ref>(
        a,
        `INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment_frequency, recurring_payment_amount, recurring_next_payment_date)
         VALUES ('Insurance', 'Expense', 'Envelope', true, 12, 900, $1) RETURNING id, uuid`,
        [nextMonth],
      );
      await refused(h.call(member, 'post', '/api/loans', terms({ new_bill: undefined, bill_uuid: yearly.uuid })), 400, 'LOAN_BILL_NOT_MONTHLY');
    });

    it('needs an account, one or the other, and a rate', async () => {
      await refused(h.call(member, 'post', '/api/loans', terms({ new_account: undefined })), 400, 'VALIDATION_ERROR');
      await refused(h.call(member, 'post', '/api/loans', terms({ account_uuid: checking.uuid })), 400, 'VALIDATION_ERROR');
      await refused(h.call(member, 'post', '/api/loans', terms({ rates: [] })), 400, 'VALIDATION_ERROR');
      await refused(h.call(member, 'post', '/api/loans', terms({ website: 'javascript:alert(1)' })), 400, 'VALIDATION_ERROR');
      const loan = await addLoan({ new_bill: undefined });
      expect(loan).toMatchObject({ bill: null, outlook: null, owed: 18420 });
    });

    it('has another ledger’s account, bill and loan nowhere', async () => {
      const theirs = await one<Ref>(b, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Their loan', 'loan', 'loans', 'Liability') RETURNING id, uuid`);
      const loan = await one<Ref>(b, `INSERT INTO loans (account_id, name) VALUES ($1, 'Theirs') RETURNING id, uuid`, [theirs.id]);
      await refused(h.call(member, 'post', '/api/loans', terms({ new_account: undefined, account_uuid: theirs.uuid })), 400, 'INVALID_REFERENCE');
      for (const [verb, path] of [['get', ''], ['delete', ''], ['get', '/payments'], ['get', '/what-if'], ['delete', '/image']] as const) {
        expect((await h.call(member, verb, `/api/loans/${loan.uuid}${path}`)).status, `${verb} ${path}`).toBe(404);
      }
      expect((await h.call(member, 'put', `/api/loans/${loan.uuid}`, { name: 'Mine' })).status).toBe(404);
      expect((await one<{ name: string }>(b, 'SELECT name FROM loans WHERE id = $1', [loan.id])).name).toBe('Theirs');
    });
  });

  describe('the bill and the payment are one figure', () => {
    const savePlan = async (loan: Loan, plan: object) => {
      const res = await h.call(member, 'post', `/api/loans/${loan.uuid}/plans`, plan);
      expect(res.status, res.text).toBe(201);
      return res.body.loan as Loan;
    };
    const planOf = (loan: Loan, name: string) => loan.plans.find((plan) => plan.name === name)!;

    it('using a plan changes the bill’s default monthly amount, and changing that changes the plan', async () => {
      const loan = await addLoan();
      const withPlan = await savePlan(loan, { name: 'Faster', monthly_payment: 800, yearly_amount: 500, yearly_month: 4 });
      expect(planOf(withPlan, 'Faster')).toMatchObject({ in_use: false, monthly_payment: 800 });
      // Saving one changes nothing yet.
      expect(await billRow(loan.bill!.uuid)).toMatchObject({ default_budget_amount: '615.00' });

      const used = await h.call(member, 'post', `/api/loans/${loan.uuid}/plans/${planOf(withPlan, 'Faster').uuid}/use`);
      expect(used.status, used.text).toBe(200);
      expect(await billRow(loan.bill!.uuid)).toMatchObject({ default_budget_amount: '800.00', recurring_payment_amount: '800.00' });
      expect(planOf(used.body.loan, 'Faster')).toMatchObject({ in_use: true, monthly_payment: 800 });
      expect(used.body.loan.outlook.months).toBeLessThan(33);

      // On the budget page: only the default monthly amount.
      const edited = await h.call(member, 'put', `/api/budgets/items/${loan.bill!.uuid}`, { default_budget_amount: 900 });
      expect(edited.status, edited.text).toBe(200);
      expect(await billRow(loan.bill!.uuid)).toMatchObject({ default_budget_amount: '900.00', recurring_payment_amount: '900.00' });
      const after = await read(loan.uuid);
      expect(after.bill?.monthly_amount).toBe(900);
      expect(planOf(after, 'Faster')).toMatchObject({ in_use: true, monthly_payment: 900 });
      expect(after.outlook?.months).toBeLessThan(used.body.loan.outlook.months);

      // The amount due changed alone: the default follows it.
      await h.call(member, 'put', `/api/budgets/items/${loan.bill!.uuid}`, { recurring_payment_amount: 700 });
      expect(await billRow(loan.bill!.uuid)).toMatchObject({ default_budget_amount: '700.00', recurring_payment_amount: '700.00' });
    });

    it('keeps the payment of a plan it leaves, and up to three plans of different names', async () => {
      const loan = await addLoan();
      await savePlan(loan, { name: 'One', monthly_payment: 700 });
      await savePlan(loan, { name: 'Two', monthly_payment: 900 });
      await refused(h.call(member, 'post', `/api/loans/${loan.uuid}/plans`, { name: 'One', monthly_payment: 650 }), 409, 'LOAN_PLAN_NAME_TAKEN');
      let now = await savePlan(loan, { name: 'Three', monthly_payment: 1000, one_time_amount: 2000, one_time_date: nextMonth });
      await refused(h.call(member, 'post', `/api/loans/${loan.uuid}/plans`, { name: 'Four', monthly_payment: 650 }), 409, 'LOAN_TOO_MANY_PLANS');
      await h.call(member, 'post', `/api/loans/${loan.uuid}/plans/${planOf(now, 'One').uuid}/use`).expect(200);
      now = (await h.call(member, 'post', `/api/loans/${loan.uuid}/plans/${planOf(now, 'Two').uuid}/use`).expect(200)).body.loan;
      expect(now.plans.map((plan) => [plan.name, plan.in_use, plan.monthly_payment])).toEqual([['One', false, 700], ['Two', true, 900], ['Three', false, 1000]]);
      // Deleting the one in use leaves the bill as it is.
      now = (await h.call(member, 'delete', `/api/loans/${loan.uuid}/plans/${planOf(now, 'Two').uuid}`).expect(200)).body.loan;
      expect(now.bill?.monthly_amount).toBe(900);
      expect(now.plans.map((plan) => plan.in_use)).toEqual([false, false]);
    });

    it('refuses a plan with half of a payment on top, or none of the loan’s own', async () => {
      const loan = await addLoan({ escrow_amount: 100 });
      await refused(h.call(member, 'post', `/api/loans/${loan.uuid}/plans`, { name: 'Half', monthly_payment: 700, yearly_amount: 100 }), 400, 'VALIDATION_ERROR');
      await refused(h.call(member, 'post', `/api/loans/${loan.uuid}/plans`, { name: 'Escrow', monthly_payment: 100 }), 400, 'LOAN_ESCROW_TOO_HIGH');
      const noBill = await addLoan({ new_bill: undefined });
      const saved = await savePlan(noBill, { name: 'Some day', monthly_payment: 700 });
      await refused(h.call(member, 'post', `/api/loans/${noBill.uuid}/plans/${planOf(saved, 'Some day').uuid}/use`), 409, 'LOAN_HAS_NO_BILL');
    });

    it('keeps the bill one that can pay the loan, while the loan is owed on', async () => {
      const loan = await addLoan({ escrow_amount: 100 });
      const bill = `/api/budgets/items/${loan.bill!.uuid}`;
      await refused(h.call(member, 'put', bill, { recurring_payment_frequency: 3 }), 409, 'USED_BY_LOAN');
      await refused(h.call(member, 'put', bill, { isbill: false }), 409, 'USED_BY_LOAN');
      await refused(h.call(member, 'put', bill, { default_budget_amount: 100 }), 400, 'LOAN_ESCROW_TOO_HIGH');
      const archived = await refused(h.call(member, 'post', `${bill}/archive`), 409, 'USED_BY_LOAN');
      expect(archived).toMatchObject({ loan_uuid: loan.uuid, loan_name: loan.name });
      expect((await h.call(member, 'put', bill, { name: 'Another name' })).status).toBe(200);
      expect((await read(loan.uuid)).bill?.name).toBe('Another name');

      const other = await addLoan({ new_bill: undefined });
      await refused(h.call(member, 'put', `/api/loans/${other.uuid}`, { bill_uuid: loan.bill!.uuid }), 409, 'LOAN_BILL_TAKEN');
      expect((await h.call(member, 'put', `/api/loans/${loan.uuid}`, { bill_uuid: null })).body.loan).toMatchObject({ bill: null, outlook: null });
      expect((await h.call(member, 'put', `/api/loans/${other.uuid}`, { bill_uuid: loan.bill!.uuid })).body.loan.bill).toMatchObject({ uuid: loan.bill!.uuid });
    });

    it('goes with the bill when the bill is merged into another, whose amount is then the payment', async () => {
      const loan = await addLoan();
      const into = await addLoan({ new_bill: { name: unique('Other'), amount: 650, next_payment_date: nextMonth } });
      const merge = (uuid: string) => h.call(member, 'post', `/api/budgets/items/${loan.bill!.uuid}/merge`, { into_uuid: uuid });
      await refused(merge(into.bill!.uuid), 409, 'LOAN_BILL_TAKEN');
      await h.call(member, 'put', `/api/loans/${into.uuid}`, { bill_uuid: null }).expect(200);
      const merged = await merge(into.bill!.uuid);
      expect(merged.status, merged.text).toBe(200);
      expect((await read(loan.uuid)).bill).toMatchObject({ uuid: into.bill!.uuid, monthly_amount: 650 });
    });

    it('leaves the plan in use behind, at its own payment, when its bill is merged away', async () => {
      const loan = await addLoan();
      const saved = await h.call(member, 'post', `/api/loans/${loan.uuid}/plans`, { name: 'Faster', monthly_payment: 800 });
      const plan = (saved.body.loan as Loan).plans[0]!;
      await h.call(member, 'post', `/api/loans/${loan.uuid}/plans/${plan.uuid}/use`).expect(200);
      const into = await addLoan({ new_bill: { name: unique('Other'), amount: 650, next_payment_date: nextMonth } });
      await h.call(member, 'put', `/api/loans/${into.uuid}`, { bill_uuid: null }).expect(200);
      await h.call(member, 'post', `/api/budgets/items/${loan.bill!.uuid}/merge`, { into_uuid: into.bill!.uuid }).expect(200);
      const after = await read(loan.uuid);
      expect(after.bill?.monthly_amount).toBe(650);
      expect(after.plans).toEqual([expect.objectContaining({ in_use: false, monthly_payment: 800 })]);
    });

    it('records the payment that pays a loan off, made before its due date, on that date', async () => {
      const loan = await addLoan({ new_account: { name: unique('Nearly'), account_type: 'loan', owed: 300 }, new_bill: { name: unique('Last'), amount: 300, next_payment_date: addDays(today, 3) } });
      const month = addDays(today, 3).slice(0, 7);
      const mine = async () => {
        const res = await h.call(member, 'get', `/api/bills?month=${month}`);
        expect(res.status, res.text).toBe(200);
        return (res.body.occurrences as { bill: { uuid: string }; status: string }[]).filter((due) => due.bill.uuid === loan.bill!.uuid);
      };
      // What is left, with the month's interest.
      expect(await mine()).toMatchObject([{ expected: 301.35 }]);
      const { id: billId } = await billRow(loan.bill!.uuid);
      const payment = await one<Ref>(a, `INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, -300, $3, 'expense', 'Last one') RETURNING id, uuid`, [checking.id, billId, today]);
      await a.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) SELECT id, 300, $2, 'payment', 'Received' FROM accounts WHERE uuid = $1`, [loan.account.uuid, today]);
      expect((await read(loan.uuid)).paid_off).toBe(true);
      expect(await mine()).toMatchObject([{ status: 'paid' }]);

      // Filed late, after the due date was dropped: it can still be put on it by hand.
      await a.pool.query('DELETE FROM bill_occurrences WHERE budget_item_id = $1', [billId]);
      const dates = await h.call(member, 'get', `/api/bills/${loan.bill!.uuid}/due-dates`);
      const offered = (Array.isArray(dates.body) ? dates.body : dates.body.due_dates) as { due_date: string }[];
      expect(offered.map((row) => row.due_date)).toEqual([addDays(today, 3)]);
      const { BillService } = await import('../../services/bills/BillService.js');
      const { withTenant } = await import('../../db/withTenant.js');
      const placed = await withTenant(a.tenantId, () => new BillService().place(loan.bill!.uuid, payment.uuid, addDays(today, 3), a.userId, today));
      expect(placed).toMatchObject({ status: 'paid', expected: 300 });
    });

    it('can be edited, and its archived bill too, once it is paid off; an owed one restored needs its bill', async () => {
      const loan = await addLoan();
      const bill = `/api/budgets/items/${loan.bill!.uuid}`;
      await a.pool.query('UPDATE loans SET status = $2 WHERE uuid = $1', [loan.uuid, 'archived']);
      expect((await h.call(member, 'post', `${bill}/archive`)).status).toBe(200);
      const restored = await refused(h.call(member, 'put', `/api/loans/${loan.uuid}`, { status: 'active' }), 400, 'LOAN_BILL_NOT_MONTHLY');
      expect(restored.message).toContain('isn’t active');
      expect((await read(loan.uuid)).status).toBe('archived');

      const renamed = await h.call(member, 'put', bill, { notes: 'Kept' });
      expect(renamed.status, renamed.text).toBe(200);
      await refused(h.call(member, 'put', bill, { recurring_payment_frequency: 3 }), 409, 'USED_BY_LOAN');

      await a.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) SELECT id, 18420, $2, 'payment', 'Paid off' FROM accounts WHERE uuid = $1`, [loan.account.uuid, today]);
      const saved = await h.call(member, 'put', `/api/loans/${loan.uuid}`, { status: 'active', name: 'Paid car', bill_uuid: loan.bill!.uuid });
      expect(saved.status, saved.text).toBe(200);
      expect(saved.body.loan).toMatchObject({ name: 'Paid car', status: 'active', paid_off: true });
      // Owed on again, by another account or a new charge: refused, or said.
      const other = await addLoan();
      await h.call(member, 'delete', `/api/loans/${other.uuid}`).expect(200);
      await refused(h.call(member, 'put', `/api/loans/${loan.uuid}`, { account_uuid: other.account.uuid }), 400, 'LOAN_BILL_NOT_MONTHLY');
      await a.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) SELECT id, -900, $2, 'payment', 'Reversed' FROM accounts WHERE uuid = $1`, [loan.account.uuid, today]);
      expect(await read(loan.uuid)).toMatchObject({ owed: 900, bill: { archived: true } });
    });

    it('is due at the loan’s payment, whatever was paid before, and its last asks for all that is left', async () => {
      const loan = await addLoan({ rates: [{ effective_date: '2025-01-01', rate: 0 }], new_account: { name: unique('Even'), account_type: 'loan', owed: 1240 } });
      const varies = await h.call(member, 'put', `/api/budgets/items/${loan.bill!.uuid}`, { recurring_amount_varies: true });
      expect(varies.status, varies.text).toBe(200);
      const { id: billId } = await billRow(loan.bill!.uuid);
      const past = addMonths(firstOfMonth(today), -1);
      const paid = await one<Ref>(a, `INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, -2000, $3, 'expense', 'Big') RETURNING id, uuid`, [checking.id, billId, past]);
      const due = await one<Ref>(a, 'INSERT INTO bill_occurrences (budget_item_id, due_date, expected_amount) VALUES ($1, $2, -615) RETURNING id, uuid', [billId, past]);
      await a.pool.query(`INSERT INTO bill_occurrence_transactions (bill_occurrence_id, transaction_id, matched_by) VALUES ($1, $2, 'auto')`, [due.id, paid.id]);
      const dates = await h.call(member, 'get', `/api/bills/${loan.bill!.uuid}/due-dates`);
      const ahead = ((Array.isArray(dates.body) ? dates.body : dates.body.due_dates) as { due_date: string; expected: number }[]).filter((row) => row.due_date >= nextMonth);
      expect(ahead.map((row) => row.expected)).toEqual([615, 625]);
    });

    it('offers no due date after the payoff for a payment', async () => {
      const loan = await addLoan({ new_account: { name: unique('Small'), account_type: 'loan', owed: 1000 } });
      const dates = await h.call(member, 'get', `/api/bills/${loan.bill!.uuid}/due-dates`);
      expect(dates.status, dates.text).toBe(200);
      const due = (Array.isArray(dates.body) ? dates.body : dates.body.due_dates) as { due_date: string; expected: number }[];
      expect(due.map((row) => row.due_date)).toEqual([nextMonth, addMonths(nextMonth, 1)]);
      expect(due[1]!.expected).toBeLessThan(400);
    });

    it('names the loan in the bill’s usage, and holds back its deletion', async () => {
      const loan = await addLoan();
      const usage = await h.call(member, 'get', `/api/budgets/items/${loan.bill!.uuid}/usage`);
      expect(usage.status, usage.text).toBe(200);
      expect(usage.body).toMatchObject({ loan: { uuid: loan.uuid, name: loan.name }, can_delete: false });
      expect((await h.call(member, 'delete', `/api/budgets/items/${loan.bill!.uuid}`)).status).toBe(409);
      expect((await read(loan.uuid)).bill?.uuid).toBe(loan.bill!.uuid);
    });

    it('keeps the account a loan’s, until the loan goes', async () => {
      const loan = await addLoan();
      const account = `/api/accounts/${loan.account.uuid}`;
      await refused(h.call(member, 'put', account, { name: loan.account.name, account_type: 'checking' }), 409, 'USED_BY_LOAN');
      expect((await h.call(member, 'put', account, { name: loan.account.name, account_type: 'line_of_credit' })).status).toBe(200);
      await h.call(member, 'delete', `/api/loans/${loan.uuid}`).expect(200);
      expect((await h.call(member, 'get', `/api/loans/${loan.uuid}`)).status).toBe(404);
      // The account, with its balance, and the bill stay.
      expect(await one(a, 'SELECT calculate_account_balance(id)::text AS balance FROM accounts WHERE uuid = $1', [loan.account.uuid])).toEqual({ balance: '-18420.00' });
      expect(await billRow(loan.bill!.uuid)).toMatchObject({ default_budget_amount: '615.00' });
      expect((await h.call(member, 'put', account, { name: loan.account.name, account_type: 'checking' })).status).toBe(200);
    });
  });

  describe('the balance', () => {
    it('is the account’s, adjusted by hand there', async () => {
      const loan = await addLoan({ original_amount: 24000 });
      const adjusted = await h.call(member, 'post', `/api/accounts/${loan.account.uuid}/adjust-balance`, { targetBalance: -12000 });
      expect(adjusted.status, adjusted.text).toBe(200);
      expect(await read(loan.uuid)).toMatchObject({ owed: 12000, paid_percent: 50, account: { balance_as_of: today } });
      await h.call(member, 'post', `/api/accounts/${loan.account.uuid}/adjust-balance`, { targetBalance: 0 }).expect(200);
      const paid = await read(loan.uuid);
      expect(paid).toMatchObject({ owed: 0, paid_off: true, paid_percent: 100, outlook: null });
      // Its bill is due no more, so it may go.
      expect((await h.call(member, 'post', `/api/budgets/items/${loan.bill!.uuid}/archive`)).status).toBe(200);
    });

    it('is drawn month by month from the account’s transactions', async () => {
      const loan = await addLoan();
      const { id } = await one<Ref>(a, 'SELECT id, uuid FROM accounts WHERE uuid = $1', [loan.account.uuid]);
      const monthStart = firstOfMonth(today);
      await a.pool.query(`UPDATE transactions SET transaction_date = $2::date - interval '3 months' WHERE account_id = $1`, [id, monthStart]);
      await a.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type) VALUES ($1, 420, $2::date - interval '1 month', 'balance adjustment')`, [id, monthStart]);
      const { history } = (await h.call(member, 'get', `/api/loans/${loan.uuid}`)).body as { history: { date: string; owed: number }[] };
      expect(history.at(-1)).toEqual({ date: today, owed: 18000 });
      expect(history.map((point) => point.owed).filter((owed) => owed === 18420).length).toBeGreaterThanOrEqual(3);
      expect(history[0]).toEqual({ date: addMonths(monthStart, -3), owed: 18420 });
      expect([...history].sort((x, y) => x.date.localeCompare(y.date))).toEqual(history);
    });
  });

  describe('the Bills list', () => {
    const billsIn = async (month: string) => {
      const res = await h.call(member, 'get', `/api/bills?month=${month.slice(0, 7)}`);
      expect(res.status, res.text).toBe(200);
      return res.body.occurrences as { bill: { uuid: string; loan: { uuid: string; name: string } | null }; expected: number; due_date: string }[];
    };

    it('shows the payment with a link to its loan', async () => {
      const loan = await addLoan();
      const occurrence = (await billsIn(nextMonth)).find((due) => due.bill.uuid === loan.bill!.uuid);
      expect(occurrence).toMatchObject({ expected: 615, due_date: nextMonth, bill: { loan: { uuid: loan.uuid, name: loan.name } } });
    });

    it('ends with the loan: the last payment is what is left, and nothing is due after it', async () => {
      const account = { name: unique('Nearly done'), account_type: 'loan', owed: 1000 };
      const loan = await addLoan({ new_account: account, rates: [{ effective_date: '2025-01-01', rate: 0 }] });
      expect(loan.outlook).toMatchObject({ months: 2, payoff_date: addMonths(nextMonth, 1), interest: 0 });
      const mine = async (month: string) => (await billsIn(month)).filter((due) => due.bill.uuid === loan.bill!.uuid).map((due) => due.expected);
      expect(await mine(nextMonth)).toEqual([615]);
      expect(await mine(addMonths(nextMonth, 1))).toEqual([385]);
      expect(await mine(addMonths(nextMonth, 2))).toEqual([]);
    });
  });

  describe('payments', () => {
    it('are split into interest, escrow, principal and extra', async () => {
      const loan = await addLoan({ escrow_amount: 100 });
      const { id: accountId } = await one<Ref>(a, 'SELECT id, uuid FROM accounts WHERE uuid = $1', [loan.account.uuid]);
      const { id: billId } = await billRow(loan.bill!.uuid);
      const lastMonth = addMonths(firstOfMonth(today), -1);
      await a.pool.query(`UPDATE transactions SET transaction_date = $2::date - interval '2 months' WHERE account_id = $1`, [accountId, lastMonth]);
      const pay = (amount: number, day: string, description: string) =>
        a.pool.query(`INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, $4, 'expense', $5)`, [checking.id, billId, amount, day, description]);
      await pay(-615, lastMonth, 'Payment');
      await pay(-200, addMonths(firstOfMonth(today), -1).replace(/01$/, '15'), 'More');

      const res = await h.call(member, 'get', `/api/loans/${loan.uuid}/payments`);
      expect(res.status, res.text).toBe(200);
      expect(answerProblem(loanPaymentsResponseSchema, res.body)).toBeNull();
      expect(res.body.total).toBe(2);
      // $18,420 at 5.4% a year is $82.89 for the month.
      expect(res.body.payments).toMatchObject([
        { description: 'More', amount: 200, interest: 0, escrow: 0, principal: 0, extra: 200 },
        { description: 'Payment', account: 'Checking', amount: 615, interest: 82.89, escrow: 100, principal: 432.11, extra: 0 },
      ]);
      const first = await h.call(member, 'get', `/api/loans/${loan.uuid}/payments?limit=1`);
      expect(first.body).toMatchObject({ total: 2, payments: [{ description: 'More', extra: 200 }] });
    });

    it('go by the due date they pay, not the month they were made in, and a part goes on from the last', async () => {
      const loan = await addLoan({ escrow_amount: 100 });
      const { id: accountId } = await one<Ref>(a, 'SELECT id, uuid FROM accounts WHERE uuid = $1', [loan.account.uuid]);
      const { id: billId } = await billRow(loan.bill!.uuid);
      const [before, last] = [addMonths(firstOfMonth(today), -3), addMonths(firstOfMonth(today), -2)];
      await a.pool.query(`UPDATE transactions SET transaction_date = $2::date - interval '2 months' WHERE account_id = $1`, [accountId, before]);
      const pay = async (amount: number, day: string, description: string, due?: string) => {
        const { id } = await one<Ref>(a, `INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, $4, 'expense', $5) RETURNING id, uuid`, [checking.id, billId, amount, day, description]);
        if (!due) return;
        const occurrence = await one<Ref>(a, `INSERT INTO bill_occurrences (budget_item_id, due_date, expected_amount) VALUES ($1, $2, -615) ON CONFLICT (budget_item_id, due_date) DO UPDATE SET expected_amount = -615 RETURNING id, uuid`, [billId, due]);
        await a.pool.query(`INSERT INTO bill_occurrence_transactions (bill_occurrence_id, transaction_id, matched_by) VALUES ($1, $2, 'auto')`, [occurrence.id, id]);
      };
      await pay(-200, before, 'Extra first');
      await pay(-615, before.replace(/01$/, '05'), 'Regular', before.replace(/01$/, '05'));
      // Early, in the same month, for the next due date; and that one in two parts.
      await pay(-150, before.replace(/01$/, '27'), 'Part 1', last);
      await pay(-465, before.replace(/01$/, '28'), 'Part 2', last);

      const res = await h.call(member, 'get', `/api/loans/${loan.uuid}/payments`);
      expect(res.status, res.text).toBe(200);
      expect(res.body.payments).toMatchObject([
        { description: 'Part 2', interest: 0, escrow: 32.89, principal: 432.11, extra: 0 },
        { description: 'Part 1', interest: 82.89, escrow: 67.11, principal: 0, extra: 0 },
        { description: 'Regular', interest: 82.89, escrow: 100, principal: 432.11, extra: 0 },
        { description: 'Extra first', interest: 0, escrow: 0, principal: 0, extra: 200 },
      ]);
    });
  });

  describe('what if', () => {
    it('tries a plan without saving it, and answers the payment for a date', async () => {
      const loan = await addLoan();
      const goal = addMonths(nextMonth, 19);
      const res = await h.call(member, 'get', `/api/loans/${loan.uuid}/what-if?monthly_payment=800&one_time_amount=1000&one_time_date=${nextMonth}&payoff_date=${goal}&refinance_rate=3.9&refinance_months=36&refinance_costs=150`);
      expect(res.status, res.text).toBe(200);
      expect(answerProblem(loanWhatIfResponseSchema, res.body)).toBeNull();
      expect(res.body.now).toEqual(loan.outlook);
      expect(res.body.tried.monthly_payment).toBe(800);
      expect(res.body.tried.months).toBeLessThan(loan.outlook!.months!);
      expect(res.body.tried.interest).toBeLessThan(loan.outlook!.interest!);
      // The answer to the date, tried, makes it.
      const needed = res.body.payment_for_payoff_date as number;
      const check = await h.call(member, 'get', `/api/loans/${loan.uuid}/what-if?monthly_payment=${needed}&one_time_amount=1000&one_time_date=${nextMonth}`);
      expect(check.body.tried.payoff_date <= goal).toBe(true);
      expect(res.body.refinance.break_even_months).toBe(Math.ceil(150 / (615 - res.body.refinance.monthly_payment)));
      expect(await read(loan.uuid)).toEqual(loan);
    });

    it('refuses what it can’t work out', async () => {
      const loan = await addLoan();
      await refused(h.call(member, 'get', `/api/loans/${loan.uuid}/what-if?refinance_rate=5`), 400, 'VALIDATION_ERROR');
      await refused(h.call(member, 'get', `/api/loans/${loan.uuid}/what-if?monthly_payment=-5`), 400, 'VALIDATION_ERROR');
      await refused(h.call(member, 'get', `/api/loans/${(await addLoan({ new_bill: undefined })).uuid}/what-if`), 409, 'LOAN_HAS_NO_BILL');
    });

    it('compares paying the loans off in each order', async () => {
      const student = await addLoan({ new_account: { name: unique('Student'), account_type: 'loan', owed: 3000 }, rates: [{ effective_date: '2025-01-01', rate: 3 }] });
      const res = await h.call(member, 'get', '/api/loans/payoff-order?extra_monthly=300');
      expect(res.status, res.text).toBe(200);
      expect(answerProblem(loanPayoffOrderResponseSchema, res.body)).toBeNull();
      const [avalanche, snowball] = res.body.plans;
      expect([avalanche.order, snowball.order]).toEqual(['avalanche', 'snowball']);
      expect(avalanche.interest).toBeLessThanOrEqual(snowball.interest);
      expect(snowball.interest).toBeLessThan(res.body.now.interest);
      expect(snowball.loans.map((loan: { uuid: string }) => loan.uuid)).toContain(student.uuid);
      expect(res.body.without_bill.length).toBeGreaterThan(0);
    });
  });

  describe('its picture, documents and export', () => {
    it('has a picture that can be changed and taken off', async () => {
      const loan = await addLoan();
      const upload = () => h.call(member, 'post', `/api/loans/${loan.uuid}/image`).attach('image', png(), { filename: 'car.png', contentType: 'image/png' });
      const first = (await upload()).body.loan as Loan;
      expect(first.image_path).toMatch(/^\/api\/images\//);
      const second = (await upload()).body.loan as Loan;
      expect(second.image_path).not.toBe(first.image_path);
      const gone = await h.call(member, 'get', first.image_path!);
      expect(gone.status).toBe(404);
      expect((await h.call(member, 'delete', `/api/loans/${loan.uuid}/image`)).body.loan.image_path).toBeNull();
      expect((await h.call(member, 'delete', `/api/loans/${loan.uuid}/image`)).status).toBe(404);
    });

    it('is in the loans export, with its figures', async () => {
      const loan = await addLoan();
      const res = await h.call(member, 'get', '/api/export/loans');
      expect(res.status, res.text).toBe(200);
      const [headers, ...rows] = res.text.replace(/^\ufeff/, '').trim().split(/\r?\n/);
      expect(headers).toBe('uuid,name,kind,status,owed,rate,monthly_payment,escrow_amount,payoff_date,original_amount,start_date,term_months,account,account_uuid,bill,bill_uuid,website,notes,created_at,updated_at');
      expect(rows.find((row) => row.startsWith(loan.uuid))).toContain(`${loan.name},auto,active,18420.00,5.4,615.00,0.00,${loan.outlook!.payoff_date},`);
    });
  });

  it('gives the retirement plan the loan’s own payoff', async () => {
    const loan = await addLoan();
    const { withTenant } = await import('../../db/withTenant.js');
    const { loansOf } = await import('../../services/retirement/loans.js');
    const { loans, loanOfItem } = await withTenant(a.tenantId, () => loansOf(today));
    const fact = loans.find((entry) => entry.uuid === loan.account.uuid)!;
    expect(fact).toMatchObject({ monthly_payment_cents: 615_00, payoff_date: addMonths(loan.outlook!.payoff_date!, 1) });
    expect(loanOfItem.get((await billRow(loan.bill!.uuid)).id)).toBe(fact);
  });

  it('leaves the escrow in the retirement plan once the loan is paid off', async () => {
    const [plain, withEscrow] = [await addLoan(), await addLoan({ escrow_amount: 123 })];
    const ids = [(await billRow(plain.bill!.uuid)).id, (await billRow(withEscrow.bill!.uuid)).id];
    const { withTenant } = await import('../../db/withTenant.js');
    const { loanAccountsOfItems } = await import('../../services/retirement/loans.js');
    const { defaultSpendingValues } = await import('../../services/retirement/RetirementPlanService.js');
    const loans = await withTenant(a.tenantId, () => loanAccountsOfItems(ids, today));
    expect(ids.map((id) => defaultSpendingValues(null, loans.get(id)))).toMatchObject([
      { fate: 'ends', change_percent: null, milestone_kind: 'loan_payoff' },
      { fate: 'changes', change_percent: -80, milestone_kind: 'loan_payoff' },
    ]);
  });
});
