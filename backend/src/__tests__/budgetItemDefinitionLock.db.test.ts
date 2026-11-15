import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express } from 'express';
import { answerProblem, budgetItemResponseSchema, budgetItemUsageResponseSchema } from '@nuggets/shared';
import { createBudgetRoutes } from '../routes/budgets.js';
import { createGoalRoutes } from '../routes/goals.js';
import { requestScope } from '../middleware/requestScope.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * A budget item's definition can't change once it has history. The budget figures are worked
 * out live from the item's row (whether it rolls over, whether it is income, its type), so a
 * change re-read every past month: a monthly item's leftovers became an envelope's balance, an
 * expense's remaining turned its sign. A change to `expense_type`, `type` or `rollover` of an
 * item with history is 409 BUDGET_ITEM_DEFINITION_LOCKED, naming the fields, and nothing is
 * written; the item's answers say so first (`definition_locked`), for the edit pages.
 *
 * History: a transaction filed under it; money moved or a starting balance; a planned amount
 * in more than one period, or in a period that is closed or over; a goal that counts it.
 *
 * Three periods: last month's, this month's (the current one) and next month's.
 */
describe("A change to a budget item's definition once it has history", () => {
  let tenant: TestTenant;
  let app: Express;
  let accountId: number;
  const periods = {} as Record<'last' | 'current' | 'next', { id: number; day: string }>;
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;

  type Money = { in: keyof typeof periods; event?: string; spent?: string; date?: string; type?: 'budget_update' | 'transfer' | 'starting_balance' };
  /** An item with a row in each period; `money` puts a budget event or a transaction in the periods named. */
  async function item(kind: 'Monthly' | 'Envelope', money: Money[] = [], expenseType = 'Expense') {
    const created = await one<{ id: number; uuid: string; name: string }>(
      `INSERT INTO budget_items (name, expense_type, rollover, type) VALUES ($1, $4, $2, $3) RETURNING id, uuid, name`,
      [`${kind} ${++seq}`, kind === 'Envelope', kind, expenseType]
    );
    const rows = {} as Record<keyof typeof periods, number>;
    for (const key of ['last', 'current', 'next'] as const) {
      rows[key] = (await one<{ id: number }>(
        'INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id',
        [periods[key].id, created.id]
      )).id;
    }
    for (const m of money) {
      if (m.event !== undefined) {
        const type = m.type ?? 'budget_update';
        await tenant.pool.query(
          `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
           VALUES ($1, $2, $4, $5, $3)`,
          [rows[m.in], created.id, m.event, type === 'transfer' ? 'move_in' : 'add', type]
        );
      }
      if (m.spent !== undefined) {
        await tenant.pool.query(
          `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id)
           VALUES ($1, $2, $3, 'expense', 'Shop', $4, $5)`,
          [accountId, m.spent, m.date ?? periods[m.in].day, created.id, periods[m.in].id]
        );
      }
    }
    return { ...created, rows };
  }
  /** Whether the item is locked, which its usage, the list and a save's answer must all say alike. */
  const locked = async (uuid: string) => {
    const usage = (await request(app).get(`/api/budgets/items/${uuid}/usage`).expect(200)).body;
    expect(answerProblem(budgetItemUsageResponseSchema, usage)).toBeNull();
    const list = (await request(app).get('/api/budgets/items').expect(200)).body as Array<{ uuid: string; definition_locked: boolean }>;
    const listed = list.find((row) => row.uuid === uuid);
    expect(answerProblem(budgetItemResponseSchema, listed)).toBeNull();
    expect(listed?.definition_locked).toBe(usage.definition_locked);
    return usage.definition_locked as boolean;
  };
  const put = (uuid: string, body: Record<string, unknown>) => request(app).put(`/api/budgets/items/${uuid}`).send(body);
  const change = (uuid: string, to: 'Monthly' | 'Envelope') => put(uuid, { type: to, rollover: to === 'Envelope' });
  const stored = (id: number) => one('SELECT rollover, type, expense_type FROM budget_items WHERE id = $1', [id]);
  const typeChangeEvents = async (id: number) =>
    (await one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM budget_period_transactions WHERE budget_item_id = $1 AND source_system = 'type_change'`, [id])).n;

  beforeAll(async () => {
    tenant = await createTestTenant('Definition lock');
    app = express();
    app.use(express.json());
    app.use(requestScope);
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    app.use('/api/goals', createGoalRoutes());
    for (const [key, offset] of [['last', -1], ['current', 0], ['next', 1]] as const) {
      periods[key] = await one<{ id: number; day: string }>(
        `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
         SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int,
                d, (d + interval '1 month - 1 day')::date
           FROM (SELECT (date_trunc('month', app_today()) + make_interval(months => $1))::date AS d) m
         RETURNING id, to_char(start_date + 4, 'YYYY-MM-DD') AS day`,
        [offset]
      );
    }
    accountId = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`
    )).id;
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('refuses each definition field of an item with history: 409 naming the field and why, nothing written', async () => {
    const m = await item('Monthly', [{ in: 'last', event: '100.00' }, { in: 'current', event: '50.00', spent: '-20.00' }]);
    expect(await locked(m.uuid)).toBe(true);
    for (const [body, fields] of [
      [{ rollover: true }, ['rollover']],
      [{ type: 'Envelope' }, ['type']],
      [{ expense_type: 'Income' }, ['expense_type']],
      [{ type: null }, ['type']],
      [{ name: 'Renamed', expense_type: 'Savings', type: 'Goal', rollover: true }, ['expense_type', 'type', 'rollover']],
    ] as const) {
      const res = await put(m.uuid, body);
      expect([res.status, res.body.code, res.body.fields], JSON.stringify(body)).toEqual([409, 'BUDGET_ITEM_DEFINITION_LOCKED', fields]);
    }
    const res = await change(m.uuid, 'Envelope');
    expect(res.body).toMatchObject({
      code: 'BUDGET_ITEM_DEFINITION_LOCKED',
      error: `${m.name} can’t change its kind any more`,
      message: `${m.name} has transactions or budget history, so its type and whether it rolls over can’t change: that would change what past months show. Make a new budget item for the new way, and archive this one when it is no longer needed.`,
      fields: ['type', 'rollover'],
    });
    expect(await stored(m.id)).toEqual({ rollover: false, type: 'Monthly', expense_type: 'Expense' });
    expect(await one('SELECT name FROM budget_items WHERE id = $1', [m.id])).toEqual({ name: m.name });
    expect(await typeChangeEvents(m.id)).toBe(0);
  });

  it('refuses an income item becoming an expense, and an empty envelope becoming monthly', async () => {
    const income = await item('Monthly', [{ in: 'last', spent: '900.00' }], 'Income');
    expect([(await put(income.uuid, { expense_type: 'Expense' })).body.code]).toEqual(['BUDGET_ITEM_DEFINITION_LOCKED']);
    // Budgeted 40 and spent 40 last month: it holds nothing, so only its history refuses it.
    const e = await item('Envelope', [{ in: 'last', event: '40.00', spent: '-40.00' }]);
    const res = await change(e.uuid, 'Monthly');
    expect([res.status, res.body.code]).toEqual([409, 'BUDGET_ITEM_DEFINITION_LOCKED']);
    expect(await stored(e.id)).toEqual({ rollover: true, type: 'Envelope', expense_type: 'Expense' });
  });

  it.each<[string, Money[]]>([
    ['a transaction this month', [{ in: 'current', spent: '-12.34' }]],
    ['a transaction of no amount', [{ in: 'current', spent: '0.00' }]],
    ['money moved in this month', [{ in: 'current', event: '5.00', type: 'transfer' }]],
    ['a starting balance', [{ in: 'current', event: '5.00', type: 'starting_balance' }]],
    ['planned amounts in two months', [{ in: 'current', event: '50.00' }, { in: 'next', event: '50.00' }]],
    ['a planned amount in a month gone by', [{ in: 'last', event: '50.00' }]],
  ])('counts %s as history', async (_what, money) => {
    const m = await item('Monthly', money);
    expect(await locked(m.uuid)).toBe(true);
    expect((await put(m.uuid, { expense_type: 'Income' })).status).toBe(409);
    expect((await change(m.uuid, 'Envelope')).status).toBe(409);
  });

  it('counts a transaction the figures leave out (dated before the first period), and a split filed under it', async () => {
    const before = (await one<{ d: string }>('SELECT (start_date - 3)::text AS d FROM budget_period WHERE id = $1', [periods.last.id])).d;
    const early = await item('Monthly', [{ in: 'last', spent: '-12.34', date: before }]);
    expect(await locked(early.uuid)).toBe(true);

    const other = await item('Monthly');
    const m = await item('Monthly');
    // A parent and its split in one statement: the database checks they add up at commit.
    await tenant.pool.query(
      `WITH parent AS (
         INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id, is_split_parent)
         VALUES ($1, -30, $2, 'expense', 'Shop', $3, $5, true) RETURNING id
       )
       INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id, parent_transaction_id)
       SELECT $1, -30, $2, 'expense', 'Part', $4, $5, parent.id FROM parent`,
      [accountId, periods.current.day, other.id, m.id, periods.current.id]
    );
    expect(await locked(m.uuid)).toBe(true);
    expect((await change(m.uuid, 'Envelope')).body.code).toBe('BUDGET_ITEM_DEFINITION_LOCKED');
  });

  it('counts a planned amount in a closed period, and a goal that counts the envelope', async () => {
    // Its own ledger's periods aren't closed here: a period of its own, closed, ahead of today.
    const closed = await one<{ id: number }>(
      `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date, closed_at)
       SELECT 'Closed ahead', 'Closed', extract(month FROM d)::int, extract(year FROM d)::int, d, (d + interval '1 month - 1 day')::date, now()
         FROM (SELECT (date_trunc('month', app_today()) + interval '3 months')::date AS d) m RETURNING id`
    );
    const m = await item('Monthly');
    const row = await one<{ id: number }>('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [closed.id, m.id]);
    expect(await locked(m.uuid)).toBe(false);
    await tenant.pool.query(
      `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount) VALUES ($1, $2, 'add', 'budget_update', 10)`,
      [row.id, m.id]
    );
    expect(await locked(m.uuid)).toBe(true);
    await tenant.pool.query('DELETE FROM budget_period_transactions WHERE budget_item_id = $1', [m.id]);
    await tenant.pool.query('DELETE FROM budget_period_items WHERE budget_period_id = $1', [closed.id]);
    await tenant.pool.query('DELETE FROM budget_period WHERE id = $1', [closed.id]);

    const envelope = await item('Envelope');
    expect(await locked(envelope.uuid)).toBe(false);
    const goal = (await request(app).post('/api/goals').send({ name: `Trip ${++seq}`, target_amount: 1000, target_date: '2031-01-01' }).expect(201)).body.goal;
    await request(app).post(`/api/goals/${goal.uuid}/budget-items`).send({ budget_item_id: envelope.id }).expect(201);
    expect(await locked(envelope.uuid)).toBe(true);
    expect((await change(envelope.uuid, 'Monthly')).body.code).toBe('BUDGET_ITEM_DEFINITION_LOCKED');
    // The goal itself, with nothing but that link: as another kind it would stop being a goal and lose it.
    expect(await locked(goal.uuid)).toBe(true);
    expect((await put(goal.uuid, { type: 'Monthly', expense_type: 'Expense' })).body.code).toBe('BUDGET_ITEM_DEFINITION_LOCKED');
    expect(await stored(goal.id)).toEqual({ rollover: false, type: 'Goal', expense_type: 'Savings' });
  });

  // A monthly item's row can hold a starting balance (the API takes it) with no event behind it.
  it('records the whole starting balance when a monthly item that held one becomes an envelope', async () => {
    const created = (await request(app).post('/api/budgets/items')
      .send({ name: `Held ${++seq}`, expense_type: 'Expense', type: 'Monthly', rollover: false, rollover_starting_balance: 50 }).expect(201)).body;
    const events = async () => (await tenant.pool.query<{ t: string; amount: string }>(
      `SELECT transaction_type AS t, amount::text FROM budget_period_transactions WHERE budget_item_id = $1 AND type = 'starting_balance' ORDER BY id`, [created.id]
    )).rows.map((row) => `${row.t} ${row.amount}`);
    expect(await events()).toEqual([]);
    expect((await change(created.uuid, 'Envelope')).status).toBe(200);
    expect(await events()).toEqual(['add 50.00']);
    expect((await put(created.uuid, { rollover_starting_balance: 80 })).status).toBe(200);
    expect(await events()).toEqual(['add 50.00', 'add 30.00']);
  });

  it('lets an item with only the plan of this month, or of a month ahead, or an event of nothing, still be corrected', async () => {
    const m = await item('Monthly', [{ in: 'last', event: '0.00' }, { in: 'current', event: '50.00' }]);
    expect(await locked(m.uuid)).toBe(false);
    const res = await put(m.uuid, { type: 'Envelope', rollover: true, expense_type: 'Income' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(budgetItemResponseSchema, res.body)).toBeNull();
    expect(res.body.definition_locked).toBe(false);
    expect(await stored(m.id)).toEqual({ rollover: true, type: 'Envelope', expense_type: 'Income' });
    // What it has left this month reads the same as an envelope: nothing to carry over.
    expect(await typeChangeEvents(m.id)).toBe(0);
    expect(await one('SELECT calculate_remaining_for_period_item($1)::text AS left', [m.rows.current])).toEqual({ left: '-50.00' });

    const ahead = await item('Monthly', [{ in: 'next', event: '75.00' }]);
    expect(await locked(ahead.uuid)).toBe(false);
    expect((await change(ahead.uuid, 'Envelope')).status).toBe(200);
    // An envelope with nothing recorded turns monthly (one holding money is refused for that, as before).
    const empty = await item('Envelope');
    expect((await change(empty.uuid, 'Monthly')).status).toBe(200);
    const held = await item('Envelope', [{ in: 'current', event: '20.00' }]);
    const refused = await change(held.uuid, 'Monthly');
    expect(refused.status).toBe(409);
    expect(refused.body.code).not.toBe('BUDGET_ITEM_DEFINITION_LOCKED');
  });

  it('leaves the other edits of an item with history alone, its definition sent back unchanged included', async () => {
    const m = await item('Monthly', [{ in: 'last', event: '100.00', spent: '-5.00' }]);
    // A whole form, as the edit pages send it; and what an MCP update of one field sends.
    const whole = await put(m.uuid, {
      name: `${m.name} renamed`, description: 'Food', expense_type: 'Expense', type: 'Monthly', rollover: false,
      subtype: 'Flexible', priority: 'Essential', isbill: false, default_budget_amount: 120, notes: 'n', color: '#112233',
    });
    expect(whole.status, JSON.stringify(whole.body)).toBe(200);
    expect(whole.body).toMatchObject({ definition_locked: true, subtype: 'Flexible', priority: 'Essential' });
    expect((await put(m.uuid, { instructions: 'For the agent' })).status).toBe(200);
    expect((await put(m.uuid, { rollover: false })).status).toBe(200);
    // A bill made of it, and back: isbill is not part of the definition.
    expect((await put(m.uuid, { isbill: true, recurring_payment: true, recurring_payment_frequency: 1 })).status).toBe(200);
    expect((await put(m.uuid, { isbill: false, recurring_payment: false })).status).toBe(200);
  });

  it("leaves a goal's own edits alone, whatever its history", async () => {
    const goal = (await request(app).post('/api/goals').send({ name: `House ${++seq}`, target_amount: 5000, target_date: '2031-06-01' }).expect(201)).body.goal;
    const goalId = (await one<{ id: number }>('SELECT id FROM budget_items WHERE uuid = $1', [goal.uuid])).id;
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id)
       VALUES ($1, -50, $2, 'expense', 'Saved', $3, $4)`,
      [accountId, periods.last.day, goalId, periods.last.id]
    );
    expect(await locked(goal.uuid)).toBe(true);
    const res = await request(app).put(`/api/goals/${goal.uuid}`).send({
      name: 'House deposit', target_amount: 6000, target_date: '2032-01-01', estimated_monthly_contribution: 250, status: 'paused',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await one('SELECT name, goal_target_amount::text AS target, status FROM budget_items WHERE id = $1', [goalId]))
      .toEqual({ name: 'House deposit', target: '6000.00', status: 'paused' });
    // Through the budget-item route it stays a goal: its kind is fixed like any other item's.
    expect((await put(goal.uuid, { type: 'Monthly' })).body.code).toBe('BUDGET_ITEM_DEFINITION_LOCKED');
    expect((await put(goal.uuid, { name: 'House', expense_type: 'Savings', type: 'Goal', rollover: false })).status).toBe(200);
  });

  // Postgres reads these as booleans, and the type change saw a change only in
  // true or false, so each flipped the item past every check (the lock, the empty envelope, the
  // carry-over). They are refused before anything reads them now, as is null (NOT NULL: a 500).
  it.each([['true'], [1], ['t'], ['yes'], ['on'], ['false'], [0], ['f'], ['no'], ['off'], [null]])(
    'refuses rollover sent as %j with 400 VALIDATION_ERROR, on update and create, nothing written',
    async (value) => {
      const m = await item('Monthly', [{ in: 'last', event: '100.00' }]);
      const res = await request(app).put(`/api/budgets/items/${m.uuid}`).send({ rollover: value });
      expect([res.status, res.body.code, res.body.details?.[0]?.field]).toEqual([400, 'VALIDATION_ERROR', 'rollover']);
      expect(await stored(m.id)).toMatchObject({ rollover: false, type: 'Monthly' });
      const before = (await one<{ n: number }>('SELECT COUNT(*)::int AS n FROM budget_items')).n;
      const created = await request(app).post('/api/budgets/items').send({ name: `Flag ${++seq}`, rollover: value });
      expect([created.status, created.body.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect((await one<{ n: number }>('SELECT COUNT(*)::int AS n FROM budget_items')).n).toBe(before);
    },
  );

  it('refuses the other fields sent as the wrong type, or past their column, with 400 naming the field', async () => {
    const m = await item('Monthly');
    for (const [field, value] of [
      ['isbill', 'yes'], ['recurring_payment', 1], ['recurring_amount_varies', null], ['type', 7], ['color', '#12345678'],
      ['name', 'x'.repeat(101)], ['recurring_payment_frequency', 'monthly'], ['notes', { text: 'x' }], ['merchant_id', true],
    ] as const) {
      const res = await request(app).put(`/api/budgets/items/${m.uuid}`).send({ [field]: value });
      expect([res.status, res.body.code, res.body.details?.[0]?.field], `${field}: ${JSON.stringify(res.body)}`).toEqual([400, 'VALIDATION_ERROR', field]);
    }
  });

});
