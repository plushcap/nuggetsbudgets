import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { sql } from 'kysely';
import { answerProblem, budgetItemResponseSchema, type BillDueDate, type BillForecastMonth, type BillMonthView } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { BillService } from '../../services/bills/BillService.js';
import { nextUnsettledDue, settledDueDates } from '../../services/bills/settledDueDates.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { addDays, addMonths, firstOfMonth, lastOfMonth } from '../../utils/calendarDate.js';
import { startRouteHarness, type RouteHarness } from './routeHarness.js';

/**
 * A bill's schedule changed through PUT /api/budgets/items/:uuid: the open due dates ahead that the
 * new schedule doesn't have go, in the edit itself and in the next sync, and the ones gone by stay
 * and are answered. Each test makes its own bill. Its due dates are written directly where they
 * must not depend on the day of the month the test runs on.
 */

const describeDb = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ? describe : describe.skip;

type Ref = { id: number; uuid: string };

describeDb("A bill's schedule changed", () => {
  let h: RouteHarness;
  let t: TestTenant;
  let member: string;
  let account: number;
  let today: string;
  /** The first of the month after next, and of the one after that: no test's clock has passed them. */
  let ahead: string;
  let later: string;
  let seq = 0;
  const one = async <T>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;

  const addBill = (anchor: string | null, frequency = 1, amount = 100) =>
    one<Ref>(
      `INSERT INTO budget_items (name, expense_type, type, subtype, isbill, recurring_payment, recurring_payment_amount,
                                 default_budget_amount, recurring_payment_frequency, recurring_next_payment_date)
       VALUES ($1, 'Expense', 'Monthly', 'Fixed', true, true, $2, $2, $3, $4) RETURNING id, uuid`,
      [`Bill ${++seq}`, amount, frequency, anchor],
    );
  const addDue = (bill: Ref, due: string, resolution: string | null = null) =>
    one<Ref>('INSERT INTO bill_occurrences (budget_item_id, due_date, expected_amount, resolution) VALUES ($1, $2, -100, $3) RETURNING id, uuid', [bill.id, due, resolution]);
  /** A payment on a due date, linked as `matchedBy`. */
  const pay = async (due: Ref, amount: number, matchedBy: string) => {
    const { id } = await one<Ref>(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, 'expense', 'Paid') RETURNING id, uuid`, [account, -amount, today]);
    await t.pool.query('INSERT INTO bill_occurrence_transactions (bill_occurrence_id, transaction_id, matched_by) VALUES ($1, $2, $3)', [due.id, id, matchedBy]);
  };
  const dueDates = async (bill: Ref) =>
    (await t.pool.query('SELECT due_date::text AS due FROM bill_occurrences WHERE budget_item_id = $1 ORDER BY due_date', [bill.id])).rows.map((row) => row.due as string);
  const edit = async (bill: Ref, changes: object) => {
    const res = await h.call(member, 'put', `/api/budgets/items/${bill.uuid}`, changes);
    expect(res.status, res.text).toBe(200);
    expect(answerProblem(budgetItemResponseSchema, res.body)).toBeNull();
    return res.body as { unpaid_due_dates?: { uuid: string; due_date: string; expected: number }[] };
  };
  const month = async (day: string, bill: Ref) => {
    const res = await h.call(member, 'get', `/api/bills?month=${day.slice(0, 7)}`);
    expect(res.status, res.text).toBe(200);
    return (res.body as BillMonthView).occurrences.filter((occurrence) => occurrence.bill.uuid === bill.uuid);
  };

  beforeAll(async () => {
    h = await startRouteHarness('Bill schedule');
    t = await createTestTenant('Bill schedule change');
    member = await h.signIn(t.userId, t.tenantId);
    account = (await one<Ref>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`)).id;
    today = (await one<{ today: string }>('SELECT app_today()::text AS today')).today;
    ahead = addMonths(firstOfMonth(today), 2);
    later = addMonths(ahead, 1);
  });
  afterAll(async () => {
    await t?.cleanup();
    await h?.close();
  });

  it('leaves one due date, at the new day and amount, when the day moves within a month', async () => {
    const bill = await addBill(ahead);
    expect(await month(ahead, bill)).toMatchObject([{ due_date: ahead, expected: 100 }]);
    const moved = addDays(ahead, 15);

    const saved = await edit(bill, { recurring_next_payment_date: moved, recurring_payment_amount: 150 });
    expect(saved.unpaid_due_dates).toBeUndefined();
    // Gone with the edit, before anything looks at the bills.
    expect(await dueDates(bill)).toEqual([]);
    expect(await month(ahead, bill)).toMatchObject([{ due_date: moved, expected: 150 }]);
  });

  it('drops the due dates ahead that come before a first due date moved to a later month', async () => {
    const bill = await addBill(ahead);
    await month(ahead, bill);
    await edit(bill, { recurring_next_payment_date: later });
    expect(await dueDates(bill)).toEqual([]);
    expect(await month(ahead, bill)).toEqual([]);
    expect(await month(later, bill)).toMatchObject([{ due_date: later }]);
  });

  it('drops the due dates ahead a new frequency skips, and keeps the ones it has', async () => {
    const bill = await addBill(ahead);
    await addDue(bill, ahead);
    await addDue(bill, later);
    await edit(bill, { recurring_payment_frequency: 6 });
    expect(await dueDates(bill)).toEqual([ahead]);
  });

  it('keeps an old due date someone paid, paid in part, decided, or unlinked a payment from', async () => {
    const bill = await addBill(ahead);
    const days = [0, 1, 2, 3, 4, 5].map((count) => addMonths(ahead, count));
    const [paid, partly, , , excluded] = [
      await addDue(bill, days[0]!), await addDue(bill, days[1]!), await addDue(bill, days[2]!, 'skipped'),
      await addDue(bill, days[3]!, 'paid_manually'), await addDue(bill, days[4]!),
    ];
    await addDue(bill, days[5]!);
    await pay(paid!, 100, 'manual');
    await pay(partly!, 40, 'manual');
    await pay(excluded!, 100, 'excluded');
    await edit(bill, { recurring_next_payment_date: addDays(ahead, 9) });
    expect(await dueDates(bill)).toEqual(days.slice(0, 5));
  });

  it('keeps an unpaid due date gone by, and answers it; one paid, skipped or paid in part is not asked about', async () => {
    const past = [-5, -4, -3, -2].map((count) => addMonths(firstOfMonth(today), count));
    const bill = await addBill(past[0]!);
    const missed = await addDue(bill, past[0]!);
    await addDue(bill, past[1]!, 'skipped');
    await pay(await addDue(bill, past[2]!), 40, 'manual');
    const unlinked = await addDue(bill, past[3]!);
    await pay(unlinked, 100, 'excluded');

    const saved = await edit(bill, { recurring_next_payment_date: later });
    expect(saved.unpaid_due_dates).toEqual([
      { uuid: missed.uuid, due_date: past[0], expected: 100 },
      { uuid: unlinked.uuid, due_date: past[3], expected: 100 },
    ]);
    expect(await dueDates(bill)).toEqual(past);

    // Skipped by the uuid it answers, and undone.
    for (const [resolution, status] of [['skipped', 'skipped'], [null, 'overdue']] as const) {
      const res = await h.call(member, 'put', `/api/bills/occurrences/${missed.uuid}/resolution`, { resolution });
      expect(res.body, res.text).toMatchObject({ status });
    }
  });

  it('makes no second due date in a month the bill was paid in on its old day, and forecasts what was paid', async () => {
    const first = firstOfMonth(today);
    const bill = await addBill(first);
    const paid = await addDue(bill, first);
    await pay(paid, 100, 'manual');
    await edit(bill, { recurring_next_payment_date: addDays(first, 9) });
    expect(await month(today, bill)).toMatchObject([{ due_date: first, status: 'paid' }]);
    const forecast = await h.call(member, 'get', '/api/bills/forecast?months=2');
    const mine = (forecast.body as BillForecastMonth[]).flatMap((entry) => entry.items.filter((item) => item.bill.uuid === bill.uuid));
    expect(mine).toMatchObject([{ due_date: first, basis: 'paid', amount: 100 }, { due_date: addDays(addMonths(first, 1), 9), basis: 'expected' }]);
  });

  it('drops the new due date of a month once the old one is paid, and offers no other for a payment', async () => {
    const bill = await addBill(ahead);
    const old = await addDue(bill, ahead);
    await pay(old, 40, 'excluded');
    const moved = addDays(ahead, 9);
    await edit(bill, { recurring_next_payment_date: moved });
    expect(await month(ahead, bill)).toHaveLength(2);
    const { id } = await one<Ref>(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -60, $2, 'expense', 'Paid') RETURNING id, uuid`, [account, today]);
    await t.pool.query(`INSERT INTO bill_occurrence_transactions (bill_occurrence_id, transaction_id, matched_by) VALUES ($1, $2, 'manual')`, [old.id, id]);
    expect(await month(ahead, bill)).toMatchObject([{ due_date: ahead, status: 'partly_paid' }]);
    const offered = await h.call(member, 'get', `/api/bills/${bill.uuid}/due-dates`);
    expect((offered.body as BillDueDate[]).slice(0, 2).map((due) => due.due_date)).toEqual([ahead, addMonths(moved, 1)]);
  });

  it('matches a payment that is in already to the old due date before the schedule changes', async () => {
    const bill = await addBill(addDays(today, -3));
    const old = await addDue(bill, addDays(today, -3));
    await t.pool.query(`INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, -100, $3, 'expense', 'Paid')`, [account, bill.id, addDays(today, -1)]);
    const saved = await edit(bill, { recurring_next_payment_date: addDays(today, 20) });
    expect(saved.unpaid_due_dates).toBeUndefined();
    expect(await one('SELECT bill_occurrence_id AS id FROM bill_occurrence_transactions WHERE bill_occurrence_id = $1', [old.id])).toEqual({ id: old.id });
  });

  it('makes no new due date gone by beside the old one still open, until the old one is skipped', async () => {
    const service = new BillService();
    const day = `${today.slice(0, 7)}-28`;
    const [old, moved] = [addDays(day, -10), addDays(day, -5)];
    const bill = await addBill(moved);
    const open = await addDue(bill, old);
    const due = () => withTenant(t.tenantId, async () => (await service.monthView(day.slice(0, 7), day)).occurrences
      .filter((occurrence) => occurrence.bill.uuid === bill.uuid).map((occurrence) => [occurrence.due_date, occurrence.status]));
    expect(await due()).toEqual([[old, 'overdue']]);
    await t.pool.query(`UPDATE bill_occurrences SET resolution = 'skipped' WHERE id = $1`, [open.id]);
    expect(await due()).toEqual([[old, 'skipped'], [moved, 'overdue']]);
  });

  it('forecasts, and offers for a payment, the one due date a month with two is about', async () => {
    const service = new BillService();
    const day = `${today.slice(0, 7)}-28`;
    const [old, moved, next] = [addDays(day, -10), addDays(day, -5), addMonths(addDays(day, -5), 1)];
    const seen = (bill: Ref) => withTenant(t.tenantId, async () => ({
      forecast: (await service.forecast(1, day))[0]!.items.filter((item) => item.bill.uuid === bill.uuid).map((item) => [item.due_date, item.basis, item.amount]),
      offered: (await service.dueDates(bill.uuid, day)).map((due) => due.due_date).filter((due) => due <= next),
    }));

    const open = await addBill(moved);
    await addDue(open, old);
    expect(await seen(open)).toEqual({ forecast: [[old, 'expected', 100]], offered: [old, next] });

    const skipped = await addBill(moved);
    await pay(await addDue(skipped, old, 'skipped'), 40, 'manual');
    expect(await seen(skipped)).toEqual({ forecast: [[moved, 'expected', 100]], offered: [moved, next] });

    const both = await addBill(moved);
    await pay(await addDue(both, old), 40, 'manual');
    await pay(await addDue(both, moved), 100, 'manual');
    expect((await seen(both)).forecast).toEqual([[moved, 'paid', 100]]);
  });

  it('offers no due date further ahead than a year, though a later month was looked at', async () => {
    const bill = await addBill(today);
    const far = addMonths(firstOfMonth(today), 18);
    expect(await month(far, bill)).toHaveLength(1);
    const offered = (await h.call(member, 'get', `/api/bills/${bill.uuid}/due-dates`)).body as BillDueDate[];
    expect(offered.every((due) => due.due_date < addMonths(firstOfMonth(today), 12))).toBe(true);
  });

  it('matches a payment refiled from another bill before the schedule changes', async () => {
    const day = addDays(today, -3);
    const [from, to] = [await addBill(day), await addBill(day)];
    const [wrong, right] = [await addDue(from, day), await addDue(to, day)];
    await t.pool.query(`WITH paid AS (INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, -100, $3, 'expense', 'Paid') RETURNING id)
      INSERT INTO bill_occurrence_transactions (bill_occurrence_id, transaction_id, matched_by) SELECT $4, id, 'auto' FROM paid`, [account, to.id, day, wrong.id]);
    expect((await edit(to, { recurring_next_payment_date: addDays(today, 20) })).unpaid_due_dates).toBeUndefined();
    expect((await edit(from, { recurring_next_payment_date: addDays(today, 20) })).unpaid_due_dates).toMatchObject([{ uuid: wrong.uuid }]);
    expect((await t.pool.query('SELECT 1 FROM bill_occurrence_transactions WHERE bill_occurrence_id = $1', [right.id])).rowCount).toBe(1);
  });

  it('saves the edit while the payment it would match is being deleted', async () => {
    const day = addDays(today, -2);
    const bill = await addBill(day);
    const due = await addDue(bill, day);
    const { id } = await one<Ref>(`INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, -100, $3, 'expense', 'Paid') RETURNING id, uuid`, [account, bill.id, day]);
    let editing: ReturnType<typeof edit> | undefined;
    await withTenant(t.tenantId, async () => {
      await getDb().deleteFrom('transactions').where('id', '=', id).execute();
      editing = edit(bill, { recurring_next_payment_date: addDays(today, 20) });
      const { rows: [mine] } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(getDb());
      // Until the edit, which still sees the transaction, waits for the delete.
      await vi.waitFor(async () => {
        const waiting = await t.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [mine!.pid]);
        expect(waiting.rowCount).toBeGreaterThan(0);
      }, { timeout: 4000, interval: 25 });
    });
    expect((await editing!).unpaid_due_dates).toMatchObject([{ uuid: due.uuid }]);
  });

  it('edits, looks at the bills and payments at once all succeed, and no payment is matched twice or lost', async () => {
    const bills = await Promise.all([0, 1, 2].map(() => addBill(today)));
    const answers: number[] = [];
    for (let round = 0; round < 12; round++) {
      await Promise.all(bills.flatMap((bill, index) => [
        t.pool.query(`INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, -100, $3, 'expense', 'Paid')`, [account, bill.id, today]),
        h.call(member, 'put', `/api/budgets/items/${bill.uuid}`, { recurring_next_payment_date: addDays(today, (round + index) % 9) }).then((res) => answers.push(res.status)),
        h.call(member, 'get', '/api/bills').then((res) => answers.push(res.status)),
      ]));
    }
    expect(answers.filter((status) => status !== 200)).toEqual([]);
    const { rows } = await t.pool.query('SELECT COUNT(DISTINCT due_date) AS n FROM bill_occurrences WHERE budget_item_id = ANY($1) AND due_date > $2 AND NOT EXISTS (SELECT 1 FROM bill_occurrence_transactions l WHERE l.bill_occurrence_id = bill_occurrences.id) GROUP BY budget_item_id, date_trunc(\'month\', due_date)', [bills.map((bill) => bill.id), today]);
    expect(rows.every((row) => Number(row.n) === 1)).toBe(true);
  });

  it("says a loan's next payment is next month's once this month's was paid on the old day", async () => {
    const first = firstOfMonth(today);
    const bill = await addBill(first);
    await pay(await addDue(bill, first), 100, 'manual');
    const dayInMonth = lastOfMonth(today);
    const settled = await withTenant(t.tenantId, () => settledDueDates([bill.id], today));
    expect(nextUnsettledDue(dayInMonth, today, settled.get(bill.id))).toBe(lastOfMonth(addMonths(first, 1)));
    // A date skipped as wrong settles only itself.
    const wrong = await addBill(first);
    await addDue(wrong, dayInMonth, 'skipped');
    const skipped = await withTenant(t.tenantId, () => settledDueDates([wrong.id], first));
    expect(nextUnsettledDue(addDays(first, 3), first, skipped.get(wrong.id))).toBe(addDays(first, 3));
  });

  it('makes the new due date in a month whose old one was skipped as wrong', async () => {
    const bill = await addBill(ahead);
    await addDue(bill, ahead, 'skipped');
    await edit(bill, { recurring_next_payment_date: addDays(ahead, 9) });
    expect(await month(ahead, bill)).toMatchObject([{ status: 'skipped' }, { due_date: addDays(ahead, 9), status: 'upcoming' }]);
  });

  it('offers an old due date gone by for a payment, this month included', async () => {
    const service = new BillService();
    const day = `${today.slice(0, 7)}-15`;
    const bill = await addBill(addDays(day, 10));
    await addDue(bill, addDays(day, -10));
    const offered = await withTenant(t.tenantId, () => service.dueDates(bill.uuid, day));
    expect(offered.slice(0, 2)).toMatchObject([{ due_date: addDays(day, -10), status: 'overdue' }, { due_date: addDays(day, 10) }]);
  });

  it('answers no due date gone by that the new schedule still has', async () => {
    const past = addMonths(firstOfMonth(today), -2);
    const bill = await addBill(past);
    await addDue(bill, past);
    expect((await edit(bill, { recurring_payment_frequency: 12 })).unpaid_due_dates).toBeUndefined();
  });

  it('drops every open due date ahead when the date is cleared', async () => {
    const bill = await addBill(ahead);
    await addDue(bill, ahead);
    await addDue(bill, later, 'skipped');
    await edit(bill, { recurring_next_payment_date: null });
    expect(await dueDates(bill)).toEqual([later]);
  });

  it('drops nothing when only the amount, name or budget changes, or the same schedule is sent back', async () => {
    const bill = await addBill(ahead);
    const off = addDays(ahead, 3);
    await addDue(bill, ahead);
    await addDue(bill, off);
    const saved = await edit(bill, {
      name: `Renamed ${seq}`, recurring_payment_amount: 120, default_budget_amount: 120,
      recurring_next_payment_date: ahead, recurring_payment_frequency: 1,
    });
    expect(saved.unpaid_due_dates).toBeUndefined();
    expect(await dueDates(bill)).toEqual([ahead, off]);
  });

  it('counts the last day of a shorter month as on schedule for a bill due on the 31st', async () => {
    const january = `${Number(today.slice(0, 4)) + 1}-01-31`;
    const february = lastOfMonth(addMonths(firstOfMonth(january), 1));
    const bill = await addBill(january, 12);
    await addDue(bill, february);
    await edit(bill, { recurring_payment_frequency: 1 });
    expect(await dueDates(bill)).toEqual([february]);
  });

  it("the next look at the bills drops what an earlier edit left ahead, of this ledger's bills only, and keeps what is past", async () => {
    const other = await createTestTenant('Bill schedule change (other ledger)');
    try {
      const foreign = (await other.pool.query(`INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment_amount, recurring_payment_frequency, recurring_next_payment_date)
        VALUES ('Theirs', 'Expense', 'Monthly', true, 50, 1, $1) RETURNING id`, [later])).rows[0].id as number;
      await other.pool.query('INSERT INTO bill_occurrences (budget_item_id, due_date, expected_amount) VALUES ($1, $2, -50)', [foreign, addDays(ahead, 4)]);

      const bill = await addBill(later);
      const cleared = await addBill(null);
      const past = addMonths(firstOfMonth(today), -1);
      await addDue(bill, past);
      await addDue(bill, addDays(ahead, 4));
      await addDue(cleared, ahead);
      await month(ahead, bill);
      expect(await dueDates(bill)).toEqual([past]);
      expect(await dueDates(cleared)).toEqual([]);
      expect((await other.pool.query('SELECT 1 FROM bill_occurrences')).rowCount).toBe(1);
    } finally {
      await other.cleanup();
    }
  });

  it('puts a payment on the new due date, not on the one the schedule lost', async () => {
    const bill = await addBill(addDays(today, 5));
    await addDue(bill, addDays(today, 2));
    await t.pool.query(`INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, description) VALUES ($1, $2, -100, $3, 'expense', 'Paid')`, [account, bill.id, today]);
    expect(await month(addDays(today, 5), bill)).toMatchObject([{ due_date: addDays(today, 5), status: 'paid' }]);
    expect(await dueDates(bill)).not.toContain(addDays(today, 2));
  });

  // A sync writes due dates and then locks the items; an edit holds its item and drops due dates.
  // Waiting for each other, one of them would be refused.
  it("doesn't wait for a due date another request holds: the next sync drops it", async () => {
    const bill = await addBill(ahead);
    const held = await addDue(bill, ahead);
    await withTenant(t.tenantId, async () => {
      await getDb().selectFrom('bill_occurrences').select('id').where('id', '=', held.id).forUpdate().execute();
      await edit(bill, { recurring_next_payment_date: later });
      expect(await dueDates(bill)).toEqual([ahead]);
    });
    await withTenant(t.tenantId, () => new BillService().sync(today));
    expect(await dueDates(bill)).toEqual([]);
  });
});
