import {
  answerProblem,
  calculateActualRemaining,
  envelopeBalancesResponseSchema,
  envelopeReconciliation,
  monthlyStatementResponseSchema,
  reimbursableResponseSchema,
  spendingByMerchantResponseSchema,
} from '@nuggets/shared';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { startRouteHarness, type RouteHarness } from './routeHarness.js';

/**
 * The four household reports through the real app (GET /api/reports/monthly-statement,
 * /spending-by-merchant, /envelope-balances, /reimbursable): each report's figures against
 * seeded data and against the app's own pages for the same scope (the Budget page's period
 * items, Close-Out's envelope reconciliation, the tag page's summary and breakdown, the merchant
 * page's net), their refusals, and nothing of another ledger.
 *
 * Ledger B is seeded in the same shape with every amount seven times A's, under the same names,
 * so a figure of B's counted in A's shows as a wrong number.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

type Ref = { id: number; uuid: string };

interface Seeded {
  periods: Record<'sep' | 'oct' | 'nov', Ref>;
  items: Record<'salary' | 'rent' | 'groceries' | 'vacation' | 'car' | 'fund', Ref>;
  periodItems: Record<string, Ref>;
  merchants: Record<'grocer' | 'hardware' | 'employer' | 'cafe', Ref>;
  tags: Record<'reimbursable' | 'workA' | 'workB', Ref>;
  checking: Ref;
}

describeDb('Household reports', () => {
  let h: RouteHarness;
  let a: TestTenant;
  let b: TestTenant;
  let sessionA: string;
  let sessionB: string;
  let A: Seeded;
  let B: Seeded;

  const one = async <T>(t: TestTenant, text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;

  /** Both sides of a transfer of `amount` from checking to the envelope account, filed under `periodId`. */
  async function envelopeTransfer(t: TestTenant, from: number, to: number, amount: string, date: string, periodId: number) {
    const client = await t.pool.connect();
    try {
      await client.query('BEGIN');
      const insert = `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, transfer_source_account_id)
                      VALUES ($1, $2, $3, 'transfer', 'To the envelopes', $4, $5) RETURNING id`;
      const out = (await client.query(insert, [from, `-${amount}`, date, periodId, null])).rows[0].id;
      const into = (await client.query(insert, [to, amount, date, periodId, from])).rows[0].id;
      await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [into, out]);
      await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [out, into]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** One ledger's periods, budget, merchants and tags; every amount times `scale`. */
  async function seed(t: TestTenant, session: string, scale: number): Promise<Seeded> {
    const money = (amount: number) => (amount * scale).toFixed(2);
    const period = (name: string, month: number, start: string, end: string) =>
      one<Ref>(
        t,
        `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date) VALUES ($1, $1, 2026, $2, $3, $4) RETURNING id, uuid`,
        [name, month, start, end],
      );
    const periods = {
      sep: await period('September 2026', 9, '2026-09-01', '2026-09-30'),
      oct: await period('October 2026', 10, '2026-10-01', '2026-10-31'),
      nov: await period('November 2026', 11, '2026-11-01', '2026-11-30'),
    };
    const item = (name: string, expenseType: string, type: string | null, subtype: string | null, rollover = false) =>
      one<Ref>(
        t,
        `INSERT INTO budget_items (name, expense_type, type, subtype, rollover) VALUES ($1, $2, $3, $4, $5) RETURNING id, uuid`,
        [name, expenseType, type, subtype, rollover],
      );
    const items = {
      salary: await item('Salary', 'Income', 'Monthly', null),
      rent: await item('Rent', 'Expense', 'Monthly', 'Fixed'),
      groceries: await item('Groceries', 'Expense', 'Monthly', 'Flexible'),
      vacation: await item('Vacation', 'Expense', 'Envelope', null, true),
      car: await item('Car repairs', 'Expense', 'Envelope', null, true),
      fund: await item('Emergency fund', 'Savings', 'Envelope', null, true),
    };
    const periodItems: Record<string, Ref> = {};
    for (const [periodName, p] of Object.entries(periods)) {
      for (const [itemName, it] of Object.entries(items)) {
        // The car envelope starts in October.
        if (itemName === 'car' && periodName === 'sep') continue;
        periodItems[`${itemName}:${periodName}`] = await one<Ref>(
          t,
          'INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id, uuid',
          [p.id, it.id],
        );
      }
    }
    const budget = async (key: string, amount: number) => {
      const res = await h.call(session, 'put', `/api/budgets/period-items/${periodItems[key].uuid}/budget`, { amount: Number(money(amount)) });
      expect(res.status, res.text).toBe(200);
    };
    for (const p of ['sep', 'oct', 'nov']) {
      await budget(`salary:${p}`, 3000);
      await budget(`rent:${p}`, 1200);
      await budget(`groceries:${p}`, 400);
      await budget(`vacation:${p}`, 100);
      await budget(`fund:${p}`, 250);
      if (p !== 'sep') await budget(`car:${p}`, 60);
    }

    const account = (name: string, envelope = false) =>
      one<Ref>(
        t,
        `INSERT INTO accounts (name, account_type, account_group, type, is_envelope_account) VALUES ($1, 'checking', 'cash', 'Asset', $2) RETURNING id, uuid`,
        [name, envelope],
      );
    const checking = await account('Checking');
    const envelopes = await account('Envelope savings', true);
    const merchant = (name: string) => one<Ref>(t, 'INSERT INTO merchants (name) VALUES ($1) RETURNING id, uuid', [name]);
    const merchants = {
      grocer: await merchant('Corner Grocer'),
      hardware: await merchant('Hardware Barn'),
      employer: await merchant('Employer Inc'),
      cafe: await merchant('=HYPERLINK("x") Cafe'),
    };
    const tx = (values: { amount: number; date: string; item?: Ref | null; period?: Ref | null; merchant?: Ref | null; type?: string; description?: string }) =>
      one<Ref>(
        t,
        `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id, merchant_id, description)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, uuid`,
        [
          checking.id,
          money(values.amount),
          values.date,
          values.type ?? (values.amount > 0 ? 'income' : 'expense'),
          values.item?.id ?? null,
          values.period?.id ?? null,
          values.merchant?.id ?? null,
          values.description ?? 'seed',
        ],
      );

    // September and October's money; October is the month the statement tests read.
    await tx({ amount: 3000, date: '2026-09-01', item: items.salary, period: periods.sep, merchant: merchants.employer });
    await tx({ amount: -1200, date: '2026-09-02', item: items.rent, period: periods.sep });
    await tx({ amount: -80, date: '2026-09-15', item: items.vacation, period: periods.sep });
    await tx({ amount: 3100.1, date: '2026-10-01', item: items.salary, period: periods.oct, merchant: merchants.employer });
    await tx({ amount: -1200, date: '2026-10-02', item: items.rent, period: periods.oct });
    await tx({ amount: -150.25, date: '2026-10-05', item: items.groceries, period: periods.oct, merchant: merchants.grocer });
    await tx({ amount: -99.95, date: '2026-10-20', item: items.groceries, period: periods.oct, merchant: merchants.grocer });
    // A refund at the grocer takes from its spending.
    await tx({ amount: 20.2, date: '2026-10-21', item: items.groceries, period: periods.oct, merchant: merchants.grocer });
    await tx({ amount: -45, date: '2026-10-12', item: items.car, period: periods.oct, merchant: merchants.hardware });
    await tx({ amount: -30.3, date: '2026-10-14', item: items.vacation, period: periods.oct, merchant: merchants.cafe });
    // No merchant; and a paycheck without one, which isn't spending.
    await tx({ amount: -12.34, date: '2026-10-25', period: periods.oct });
    await tx({ amount: 900, date: '2026-10-15', description: 'Paycheck without a merchant' });
    // A transfer and a card payment carrying a merchant aren't spending with it.
    await tx({ amount: -500, date: '2026-10-09', merchant: merchants.hardware, type: 'transfer' });
    await tx({ amount: -75, date: '2026-10-09', merchant: merchants.hardware, type: 'payment' });
    // Outside October.
    await tx({ amount: -66.66, date: '2026-11-03', item: items.groceries, period: periods.nov, merchant: merchants.grocer });
    // A split at the hardware store: the parent carries the merchant and counts once.
    await t.pool.query(
      `WITH parent AS (
         INSERT INTO transactions (account_id, merchant_id, amount, transaction_date, type, is_split_parent, budget_period_id)
         VALUES ($1, $2, $3, '2026-10-18', 'expense', true, $6) RETURNING id
       )
       INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, parent_transaction_id, budget_period_id)
       SELECT $1, v.item, v.amount, '2026-10-18', 'expense', parent.id, $6
         FROM parent, (VALUES ($4::int, $7::numeric), ($5::int, $8::numeric)) AS v(item, amount)`,
      [checking.id, merchants.hardware.id, money(-60), items.car.id, items.groceries.id, periods.oct.id, money(-35), money(-25)],
    );
    await envelopeTransfer(t, checking.id, envelopes.id, money(410), '2026-10-28', periods.oct.id);

    // The reimbursable tag, a sub-tag per employer, and the tagged expenses and repayments.
    const tag = (name: string, parent: number | null) =>
      one<Ref>(t, 'INSERT INTO tags (name, parent_id) VALUES ($1, $2) RETURNING id, uuid', [name, parent]);
    const reimbursableTag = await tag('reimbursable', null);
    const tags = { reimbursable: reimbursableTag, workA: await tag('Work A', reimbursableTag.id), workB: await tag('Work B', reimbursableTag.id) };
    const tagged = async (tagRef: Ref, values: Parameters<typeof tx>[0]) => {
      const row = await tx(values);
      await t.pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [tagRef.id, row.id]);
      return row;
    };
    await tagged(tags.workA, { amount: -100, date: '2026-09-01', description: 'Flight' });
    await tagged(tags.workA, { amount: -50, date: '2026-09-10', description: 'Hotel' });
    await tagged(tags.workA, { amount: 120, date: '2026-09-20', description: 'Paid back' });
    await tagged(tags.workB, { amount: -40, date: '2026-10-03', description: 'Taxi' });
    await tagged(tags.reimbursable, { amount: -10, date: '2026-10-04', description: 'Parking' });

    return { periods, items, periodItems, merchants, tags, checking };
  }

  beforeAll(async () => {
    h = await startRouteHarness('Household reports');
    a = await createTestTenant('Household reports A');
    b = await createTestTenant('Household reports B');
    sessionA = await h.signIn(a.userId, a.tenantId);
    sessionB = await h.signIn(b.userId, b.tenantId);
    A = await seed(a, sessionA, 1);
    B = await seed(b, sessionB, 7);
  }, 120_000);

  afterAll(async () => {
    const settled = await Promise.allSettled([h?.close(), a?.cleanup(), b?.cleanup()]);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }, 60_000);

  const get = async (path: string, session = sessionA, status = 200) => {
    const res = await h.call(session, 'get', path);
    expect(res.status, res.text).toBe(status);
    return res.body;
  };

  describe('Monthly statement', () => {
    it("is the Budget page's figures for the period, put together by the Budget page's code", async () => {
      const statement = await get(`/api/reports/monthly-statement?budget_period_uuid=${A.periods.oct.uuid}`);
      expect(answerProblem(monthlyStatementResponseSchema, statement)).toBeNull();
      const items = (await get(`/api/budgets/periods/${A.periods.oct.uuid}/items`)).data;
      const remaining = calculateActualRemaining(items);
      expect(statement.summary).toMatchObject({
        actual_income: remaining.actualIncome,
        monthly_actual: remaining.monthlyActual,
        envelope_budget: remaining.envelopeBudgetAmount,
        savings_budget: remaining.savingsBudgetAmount,
        actual_remaining: remaining.remaining,
        fixed_remaining: remaining.fixedRemaining,
        estimated_remaining: remaining.estimatedRemaining,
      });
      // By hand: income 3100.10; rent 1200, groceries 150.25 + 99.95 - 20.20 + the split's 25;
      // envelopes plan 100 + 60; the goal saves 250.
      expect(statement.summary).toEqual({
        planned_income: 3000,
        actual_income: 3100.1,
        monthly_actual: -1455,
        planned_monthly: 1600,
        envelope_budget: 160,
        savings_budget: 250,
        actual_remaining: 1235.1,
        fixed_remaining: 0,
        estimated_remaining: 1235.1,
      });
      // Each line is its period item's figures.
      const byUuid = new Map(items.map((item: { uuid: string }) => [item.uuid, item]));
      const lines = [
        ...statement.income.lines,
        ...statement.goals.lines,
        ...statement.spending.groups.flatMap((group: { lines: unknown[] }) => group.lines),
      ];
      expect(lines).toHaveLength(6);
      for (const line of lines) {
        const item = byUuid.get(line.period_item_uuid) as Record<string, string>;
        expect([line.budget, line.actual, line.transfers, line.remaining]).toEqual(
          [item.calculated_budget, item.calculated_actual, item.calculated_transfers, item.calculated_remaining].map(Number),
        );
      }
      expect(statement.spending.groups.map((g: { type: string; subtype: string; totals: unknown }) => [g.type, g.subtype, g.totals])).toEqual([
        ['Envelope', '', { budget: 160, actual: -110.3, transfers: 0, remaining: 69.7 }],
        ['Monthly', 'Fixed', { budget: 1200, actual: -1200, transfers: 0, remaining: 0 }],
        ['Monthly', 'Flexible', { budget: 400, actual: -255, transfers: 0, remaining: 145 }],
      ]);
      expect(statement.envelope_transfers).toEqual({ account_name: 'Envelope savings', net: 410, count: 1 });
      expect(statement.period).toMatchObject({ uuid: A.periods.oct.uuid, name: 'October 2026', closed: false });
    });

    it('reads a closed period the same way, and says it is closed', async () => {
      const before = await get(`/api/reports/monthly-statement?budget_period_uuid=${A.periods.sep.uuid}`);
      await a.pool.query('UPDATE budget_period SET closed_at = now(), closed_by = $2 WHERE id = $1', [A.periods.sep.id, a.userId]);
      try {
        const closed = await get(`/api/reports/monthly-statement?budget_period_uuid=${A.periods.sep.uuid}`);
        expect(closed.period.closed).toBe(true);
        expect({ ...closed, period: undefined }).toEqual({ ...before, period: undefined });
        expect(closed.summary.actual_income).toBe(3000);
      } finally {
        await a.pool.query('UPDATE budget_period SET closed_at = NULL, closed_by = NULL WHERE id = $1', [A.periods.sep.id]);
      }
    });

    it("counts only the ledger's own figures, and doesn't find another ledger's period", async () => {
      const ofB = await get(`/api/reports/monthly-statement?budget_period_uuid=${B.periods.oct.uuid}`, sessionB);
      expect(ofB.summary.actual_income).toBe(3100.1 * 7);
      await get(`/api/reports/monthly-statement?budget_period_uuid=${B.periods.oct.uuid}`, sessionA, 404);
    });

    it('refuses a missing or malformed period (400)', async () => {
      for (const query of ['', '?budget_period_uuid=', '?budget_period_uuid=nope', `?budget_period_uuid=${A.periods.oct.uuid}&budget_period_uuid=${A.periods.oct.uuid}`]) {
        const res = await h.call(sessionA, 'get', `/api/reports/monthly-statement${query}`);
        expect(res.status, query).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
      }
    });
  });

  describe('Spending by merchant', () => {
    const october = 'start_date=2026-10-01&end_date=2026-10-31';

    it('ranks merchants by net spending in the range: refunds net out, transfers and payments left out, a split once', async () => {
      const report = await get(`/api/reports/spending-by-merchant?${october}`);
      expect(answerProblem(spendingByMerchantResponseSchema, report)).toBeNull();
      expect(report.merchants.map((m: { name: string; net: number; transaction_count: number; last_date: string }) => [m.name, m.net, m.transaction_count, m.last_date])).toEqual([
        // 150.25 + 99.95 - 20.20
        ['Corner Grocer', -230, 3, '2026-10-21'],
        // 45 + the split's 60 (not its parts, not the transfer or the payment)
        ['Hardware Barn', -105, 2, '2026-10-18'],
        ['=HYPERLINK("x") Cafe', -30.3, 1, '2026-10-14'],
      ]);
      // The employer paid in: not a place money went.
      expect(report.merchant_count).toBe(3);
      expect(report.total_net).toBe(-365.3);
      // Rent (1200), the 12.34 and the two reimbursable expenses of October (40 and 10); not the 900 paycheck.
      expect(report.no_merchant).toEqual({ net: -1262.34, transaction_count: 4 });
      expect(report.top).toEqual(report.merchants);
      expect(report.merchants[0].merchant_uuid).toBe(A.merchants.grocer.uuid);
    });

    it("is the merchant page's net where the merchant has only spending", async () => {
      const page = await get(`/api/merchant-spending/${A.merchants.grocer.uuid}`);
      const october2026 = page.monthly.find((m: { month: string }) => m.month === '2026-10');
      const report = await get(`/api/reports/spending-by-merchant?${october}`);
      expect(report.merchants[0].net).toBe(Number(october2026.net));
    });

    it('pages the ranking and keeps the chart on the top ten', async () => {
      const second = await get(`/api/reports/spending-by-merchant?${october}&page=2&limit=1`);
      expect(second.merchants.map((m: { name: string }) => m.name)).toEqual(['Hardware Barn']);
      expect(second.top.map((m: { name: string }) => m.name)).toEqual(['Corner Grocer', 'Hardware Barn', '=HYPERLINK("x") Cafe']);
      expect([second.page, second.limit, second.merchant_count]).toEqual([2, 1, 3]);
      const capped = await get(`/api/reports/spending-by-merchant?${october}&limit=100000`);
      expect(capped.limit).toBe(200);
    });

    it("never counts another ledger's spending", async () => {
      const ofB = await get(`/api/reports/spending-by-merchant?${october}`, sessionB);
      expect(ofB.total_net).toBe(Math.round(-365.3 * 7 * 100) / 100);
      const ofA = await get(`/api/reports/spending-by-merchant?${october}`);
      expect(ofA.merchants.map((m: { merchant_uuid: string }) => m.merchant_uuid)).not.toContain(B.merchants.grocer.uuid);
    });

    it('refuses a missing, malformed or backwards range (400)', async () => {
      for (const query of ['', 'start_date=2026-10-01', 'end_date=2026-10-31', 'start_date=2026-13-01&end_date=2026-10-31', 'start_date=2026-11-01&end_date=2026-10-31']) {
        const res = await h.call(sessionA, 'get', `/api/reports/spending-by-merchant?${query}`);
        expect(res.status, query).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
      }
    });
  });

  describe('Envelope balances', () => {
    it("is each envelope's remaining at each period's end, and Close-Out's expected balance in all", async () => {
      const report = await get(`/api/reports/envelope-balances?budget_period_uuid=${A.periods.nov.uuid}&periods=2`);
      expect(answerProblem(envelopeBalancesResponseSchema, report)).toBeNull();
      expect(report.periods.map((p: { name: string }) => p.name)).toEqual(['October 2026', 'November 2026']);
      expect(report.before.name).toBe('September 2026');

      const remainingOf = async (periodUuid: string) => {
        // NUMERIC as pg sends it: text, which the shared code reads as amounts.
        const items = (await get(`/api/budgets/periods/${periodUuid}/items`)).data as Array<{ budget_item_uuid: string; calculated_remaining: number; type: string; calculated_budget: number; calculated_actual: number }>;
        return items;
      };
      const [sep, oct, nov] = [await remainingOf(A.periods.sep.uuid), await remainingOf(A.periods.oct.uuid), await remainingOf(A.periods.nov.uuid)];
      const remaining = (items: typeof sep, uuid: string) => {
        const found = items.find((item) => item.budget_item_uuid === uuid);
        return found ? Number(found.calculated_remaining) : null;
      };
      // By name: Car repairs, Emergency fund, Vacation.
      expect(report.envelopes.map((e: { name: string }) => e.name)).toEqual(['Car repairs', 'Emergency fund', 'Vacation']);
      for (const envelope of report.envelopes) {
        expect(envelope.balances, envelope.name).toEqual([remaining(oct, envelope.budget_item_uuid), remaining(nov, envelope.budget_item_uuid)]);
        expect(envelope.start_balance, envelope.name).toEqual(remaining(sep, envelope.budget_item_uuid));
      }
      // Vacation: 100 - 80 in September, + 100 - 30.30 in October, + 100 in November.
      const vacation = report.envelopes.find((e: { name: string }) => e.name === 'Vacation');
      expect(vacation).toMatchObject({ start_balance: 20, balances: [89.7, 189.7], budgeted: 200, spent: -30.3 });
      // The car envelope starts in October: no balance before it. 60 - 45 - the split's 35.
      const car = report.envelopes.find((e: { name: string }) => e.name === 'Car repairs');
      expect(car).toMatchObject({ start_balance: null, balances: [-20, 40], budgeted: 120, spent: -80 });

      // Each period's total is Close-Out's expected envelope balance.
      const expected = (items: typeof sep) =>
        envelopeReconciliation(items, [{ uuid: 'x', name: 'x', icon: null, is_envelope_account: true, calculated_balance: 0 }])?.budget_summary?.expected_balance;
      expect(report.totals.balances).toEqual([expected(oct), expected(nov)]);
      expect(report.totals).toMatchObject({ start_balance: 270, budgeted: 200 + 120 + 500, spent: -110.3 });
    });

    it('starts at the first period there is, with nothing before it', async () => {
      const report = await get(`/api/reports/envelope-balances?budget_period_uuid=${A.periods.oct.uuid}`);
      expect(report.periods.map((p: { name: string }) => p.name)).toEqual(['September 2026', 'October 2026']);
      expect(report.before).toBeNull();
      expect(report.totals.start_balance).toBe(0);
    });

    it("never shows another ledger's envelopes", async () => {
      const ofB = await get(`/api/reports/envelope-balances?budget_period_uuid=${B.periods.nov.uuid}&periods=2`, sessionB);
      const vacationB = ofB.envelopes.find((e: { name: string }) => e.name === 'Vacation');
      expect(vacationB.balances).toEqual([Math.round(89.7 * 7 * 100) / 100, Math.round(189.7 * 7 * 100) / 100]);
      await get(`/api/reports/envelope-balances?budget_period_uuid=${B.periods.nov.uuid}`, sessionA, 404);
    });

    it('refuses a missing or malformed period (400)', async () => {
      for (const query of ['', 'budget_period_uuid=x', 'periods=3']) {
        const res = await h.call(sessionA, 'get', `/api/reports/envelope-balances?${query}`);
        expect(res.status, query).toBe(400);
      }
    });
  });

  describe('Reimbursable', () => {
    it("finds the tag named Reimbursable, and its figures are the tag page's", async () => {
      const report = await get('/api/reports/reimbursable');
      expect(answerProblem(reimbursableResponseSchema, report)).toBeNull();
      expect(report.tag).toMatchObject({ uuid: A.tags.reimbursable.uuid, name: 'reimbursable', chosen_by_name: true });
      // Spent 100 + 50 + 40 + 10; 120 back.
      expect(report.totals).toEqual({ spent: 200, paid_back: 120, owed: 80, transaction_count: 5 });

      const summary = await get(`/api/tags/${A.tags.reimbursable.uuid}/summary`);
      const summaryRow = summary;
      expect(Number(summaryRow.total_amount)).toBe(-report.totals.owed);
      expect(Number(summaryRow.transaction_count)).toBe(report.totals.transaction_count);

      const breakdown = await get(`/api/tags/${A.tags.reimbursable.uuid}/breakdown`);
      const slices = breakdown.breakdown as Array<{ uuid: string; net: number; value: number; count: number }>;
      expect(report.groups.map((g: { name: string; spent: number; paid_back: number; owed: number; transaction_count: number }) => [g.name, g.spent, g.paid_back, g.owed, g.transaction_count])).toEqual([
        ['Work A', 150, 120, 30, 3],
        ['Work B', 40, 0, 40, 1],
        ['reimbursable', 10, 0, 10, 1],
      ]);
      for (const group of report.groups) {
        const slice = slices.find((s) => s.uuid === group.tag_uuid);
        expect(slice?.net, group.name).toBe(-group.owed);
        expect(slice?.count, group.name).toBe(group.transaction_count);
      }
    });

    it("lists what is still owed, newest first: a group's money back settles its oldest expenses", async () => {
      const report = await get('/api/reports/reimbursable');
      expect(report.outstanding).toMatchObject({ total: 3, amount: 80, page: 1 });
      expect(report.outstanding.rows.map((r: { description: string; amount: number; owed: number; group: string }) => [r.description, r.amount, r.owed, r.group])).toEqual([
        ['Parking', -10, 10, 'reimbursable'],
        ['Taxi', -40, 40, 'Work B'],
        // The 120 back paid the flight (100) and 20 of the hotel.
        ['Hotel', -50, 30, 'Work A'],
      ]);
      const second = await get('/api/reports/reimbursable?page=2&limit=2');
      expect(second.outstanding.rows.map((r: { description: string }) => r.description)).toEqual(['Hotel']);
    });

    it("never lets one group's overpayment take from another's debt", async () => {
      const workC = await one<Ref>(a, 'INSERT INTO tags (name, parent_id) VALUES ($1, $2) RETURNING id, uuid', ['Work C', A.tags.reimbursable.id]);
      const rows: number[] = [];
      for (const [amount, date] of [[-10, '2026-10-06'], [70, '2026-10-07']] as const) {
        const row = await one<Ref>(
          a,
          `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, $4, 'Work C') RETURNING id, uuid`,
          [A.checking.id, amount, date, amount > 0 ? 'income' : 'expense'],
        );
        rows.push(row.id);
        await a.pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [workC.id, row.id]);
      }
      try {
        const report = await get('/api/reports/reimbursable');
        // The tag page's net: 210 spent, 190 back.
        expect(report.totals).toEqual({ spent: 210, paid_back: 190, owed: 20, transaction_count: 7 });
        expect(report.groups.find((g: { name: string }) => g.name === 'Work C')).toMatchObject({ spent: 10, paid_back: 70, owed: -60 });
        // Still owed is each group's debt: 30 + 40 + 10, Work C's extra 60 counting against none of it.
        const owing = report.groups.filter((g: { owed: number }) => g.owed > 0).reduce((sum: number, g: { owed: number }) => sum + g.owed, 0);
        expect(report.outstanding.amount).toBe(80);
        expect(owing).toBe(80);
        expect(report.outstanding.total).toBe(3);
      } finally {
        await a.pool.query(`DELETE FROM taggings WHERE tag_id = $1`, [workC.id]);
        await a.pool.query('DELETE FROM transactions WHERE id = ANY($1)', [rows]);
        await a.pool.query('DELETE FROM tags WHERE id = $1', [workC.id]);
      }
    });

    it('reads a tag chosen by uuid, and its sub-tag alone', async () => {
      const report = await get(`/api/reports/reimbursable?tag_uuid=${A.tags.workA.uuid}`);
      expect(report.tag).toMatchObject({ uuid: A.tags.workA.uuid, chosen_by_name: false });
      expect(report.totals).toEqual({ spent: 150, paid_back: 120, owed: 30, transaction_count: 3 });
      expect(report.groups.map((g: { name: string; is_parent: boolean }) => [g.name, g.is_parent])).toEqual([['Work A', true]]);
    });

    it('answers no tag when none is named Reimbursable', async () => {
      await a.pool.query('UPDATE tags SET name = $1 WHERE id = $2', ['Work expenses', A.tags.reimbursable.id]);
      try {
        const report = await get('/api/reports/reimbursable');
        expect(report.tag).toBeNull();
        expect(report.totals).toEqual({ spent: 0, paid_back: 0, owed: 0, transaction_count: 0 });
      } finally {
        await a.pool.query('UPDATE tags SET name = $1 WHERE id = $2', ['reimbursable', A.tags.reimbursable.id]);
      }
    });

    it("never reads another ledger's tag", async () => {
      const ofB = await get('/api/reports/reimbursable', sessionB);
      expect(ofB.tag.uuid).toBe(B.tags.reimbursable.uuid);
      expect(ofB.totals.owed).toBe(80 * 7);
      const res = await h.call(sessionA, 'get', `/api/reports/reimbursable?tag_uuid=${B.tags.reimbursable.uuid}`);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain(B.tags.reimbursable.uuid);
    });

    it('refuses a malformed tag (400)', async () => {
      const res = await h.call(sessionA, 'get', '/api/reports/reimbursable?tag_uuid=not-a-uuid');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    });
  });
});
