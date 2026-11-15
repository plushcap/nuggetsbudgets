import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A budget item merges only into one of its own kind: the same `expense_type`, `type` and
 * `rollover` (the fields an item's history fixes). A merge moves the item's history under
 * the target, where the figures count it the target's way (an expense's 200.00 as income, a
 * month's leftover as an envelope's balance), so any other merge is refused, 409
 * BUDGET_ITEM_KIND_MISMATCH, naming both items and the fields they differ in, with nothing
 * moved; whether or not either item has history.
 *
 * Each source here has a row and 40.00 planned this month, 12.50 spent and a matching rule.
 */
describe('Merging budget items of different kinds', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let periodId: number;
  let accountId: number;
  let seq = 0;
  type Ref = { id: number; uuid: string; name: string };
  type Kind = { expense_type?: string | null; type?: string | null; rollover?: boolean };

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = [], pool = tenant.pool) => (await pool.query(text, params)).rows[0] as T;

  beforeAll(async () => {
    tenant = await createTestTenant('Merge kinds');
    other = await createTestTenant('Merge kinds, another ledger');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    periodId = (await one<{ id: number }>(
      `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
       SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int,
              d, (d + interval '1 month - 1 day')::date
         FROM (SELECT date_trunc('month', app_today())::date AS d) m
       RETURNING id`,
    )).id;
    accountId = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`,
    )).id;
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  /** An item of the kind, with a row this month; `used` gives it 40.00 planned, 12.50 spent and a rule. */
  async function item(name: string, kind: Kind, used = false): Promise<Ref> {
    const created = await one<Ref>(
      `INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ($1, $2, $3, $4) RETURNING id, uuid, name`,
      [`${name} ${++seq}`, kind.expense_type === undefined ? 'Expense' : kind.expense_type, kind.type === undefined ? 'Monthly' : kind.type, kind.rollover ?? false],
    );
    const row = await one<{ id: number }>('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [periodId, created.id]);
    if (used) {
      await one(
        `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
         VALUES ($1, $2, 'add', 'budget_update', 40) RETURNING id`,
        [row.id, created.id],
      );
      await one(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id)
         SELECT $1, $2, start_date, $3, 'Used', $4, id FROM budget_period WHERE id = $5 RETURNING id`,
        [accountId, kind.expense_type === 'Income' ? 12.5 : -12.5, kind.expense_type === 'Income' ? 'income' : 'expense', created.id, periodId],
      );
      await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) VALUES ($1, 'contains', $2) RETURNING id`, [created.id, `KIND${seq}`]);
    }
    return created;
  }

  /** Everything a merge moves or writes, for one item. */
  const state = (ref: Ref) => one(
    `SELECT bi.status,
            (SELECT COUNT(*)::int FROM transactions WHERE budget_item_id = bi.id) AS transactions,
            (SELECT COUNT(*)::int FROM budget_period_transactions WHERE budget_item_id = bi.id) AS events,
            (SELECT COUNT(*)::int FROM budget_item_matching_rules WHERE budget_item_id = bi.id) AS rules,
            (SELECT COUNT(*)::int FROM budget_period_items WHERE budget_item_id = bi.id) AS period_rows,
            (SELECT calculate_remaining_for_period_item(bpi.id)::text FROM budget_period_items bpi
              WHERE bpi.budget_item_id = bi.id AND bpi.budget_period_id = $2) AS remaining
       FROM budget_items bi WHERE bi.id = $1`,
    [ref.id, periodId],
  );
  const merge = (s: { uuid: string }, t: { uuid: string }) =>
    request(app).post(`/api/budgets/items/${s.uuid}/merge`).send({ into_uuid: t.uuid, move_rules: true }).then((r) => r);

  const USED = { status: 'active', transactions: 1, events: 1, rules: 1, period_rows: 1 };

  it.each([
    {
      field: 'expense_type',
      source: { expense_type: 'Expense' }, target: { expense_type: 'Income' },
      says: (s: Ref, t: Ref) => `${s.name} is filed as Expense and ${t.name} as Income`,
    },
    {
      field: 'type',
      source: { type: 'Monthly' }, target: { type: 'Fixed' },
      says: (s: Ref, t: Ref) => `${s.name} is of type Monthly and ${t.name} is of type Fixed`,
    },
    {
      field: 'rollover',
      source: { type: 'Envelope', rollover: false }, target: { type: 'Envelope', rollover: true },
      says: (s: Ref, t: Ref) => `${t.name} rolls over and ${s.name} doesn’t`,
    },
  ])('refuses a merge of items that differ in $field alone: 409, naming both, nothing moved, either way round', async ({ field, source, target, says }) => {
    const s = await item('Source', source, true);
    const t = await item('Target', target, true);
    const before = [await state(s), await state(t)];
    expect(before[0]).toMatchObject(USED);

    const res = await merge(s, t);
    expect([res.status, res.body.code, res.body.fields]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH', [field]]);
    expect(res.body.error).toBe(`${s.name} and ${t.name} are different kinds of budget item`);
    expect(res.body.message).toBe(
      `${s.name} can’t be merged into ${t.name}: ${says(s, t)}. ` +
      `A merge moves ${s.name}’s history under ${t.name}, where it would be counted ${t.name}’s way and change what past months show. ` +
      'Merge it into a budget item of the same kind, or archive it.',
    );
    expect([await state(s), await state(t)]).toEqual(before);

    const back = await merge(t, s);
    expect([back.status, back.body.code, back.body.fields]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH', [field]]);
    expect([await state(s), await state(t)]).toEqual(before);
  });

  it('names every field two items differ in', async () => {
    const s = await item('Paycheck', { expense_type: 'Income', type: 'Monthly' }, true);
    const t = await item('Trip', { expense_type: 'Expense', type: 'Envelope', rollover: true });
    const res = await merge(s, t);
    expect([res.status, res.body.code, res.body.fields]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH', ['expense_type', 'type', 'rollover']]);
    expect(res.body.message).toContain(
      `${s.name} is filed as Income and ${t.name} as Expense, and ${s.name} is of type Monthly and ${t.name} is of type Envelope, and ${t.name} rolls over and ${s.name} doesn’t.`,
    );
    expect(await state(s)).toMatchObject(USED);
  });

  it('refuses two items with no history at all, too: the rule is not about what was used or closed', async () => {
    const s = await item('New monthly', { type: 'Monthly' });
    const t = await item('New envelope', { type: 'Envelope', rollover: true });
    const res = await merge(s, t);
    expect([res.status, res.body.code]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH']);
    expect(await state(s)).toMatchObject({ status: 'active', period_rows: 1 });
  });

  it('refuses an older spelling into today’s word for it, and an item with no type into one with a type', async () => {
    const old = await item('Old envelope', { type: 'Non-Monthly', rollover: true });
    const envelope = await item('Envelope', { type: 'Envelope', rollover: true });
    const res = await merge(old, envelope);
    expect([res.status, res.body.code, res.body.fields]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH', ['type']]);

    const untyped = await item('Untyped', { type: null }, true);
    const monthly = await item('Monthly', { type: 'Monthly' });
    const none = await merge(untyped, monthly);
    expect([none.status, none.body.fields]).toEqual([409, ['type']]);
    expect(none.body.message).toContain(`${untyped.name} has no type and ${monthly.name} is of type Monthly`);
    expect(await state(untyped)).toMatchObject(USED);
  });

  it.each([
    { name: 'two monthly expenses', kind: { type: 'Monthly' } },
    { name: 'two income items', kind: { expense_type: 'Income', type: 'Monthly' } },
    { name: 'two items holding the same older type (Fixed)', kind: { type: 'Fixed' } },
    { name: 'two items with no type', kind: { type: null } },
  ])('still merges $name: the transaction, the plan and the rule move, and the merged item is archived', async ({ kind }) => {
    const s = await item('Source', kind, true);
    const t = await item('Target', kind, true);
    const res = await merge(s, t);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ transactions: 1, rules: 1 });
    expect(await state(s)).toMatchObject({ status: 'archived', transactions: 0, events: 0, rules: 0 });
    expect(await state(t)).toMatchObject({
      status: 'active', transactions: 2, events: 2, rules: 2, period_rows: 1,
      // Planned 80.00; an expense spent 25.00 of it, income came in 25.00 against it.
      remaining: kind.expense_type === 'Income' ? '-55.00' : '55.00',
    });
  });

  it('still merges an empty envelope into an envelope, and still refuses one that holds money', async () => {
    const funded = await item('Funded', { type: 'Envelope', rollover: true }, true);
    const t = await item('Pot', { type: 'Envelope', rollover: true }, true);
    const refused = await merge(funded, t);
    expect(refused.status).toBe(409);
    expect(refused.body.code).not.toBe('BUDGET_ITEM_KIND_MISMATCH');
    expect(refused.body.error).toBe(`${funded.name} still holds $27.50. Transfer it to another budget item first, then archive it.`);

    const empty = await item('Empty', { type: 'Envelope', rollover: true });
    const res = await merge(empty, t);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await state(t)).toMatchObject({ status: 'active', transactions: 1, events: 1, remaining: '27.50' });
  });

  it('says an item’s kind in its usage, for the merge dialog to offer targets by', async () => {
    const legacy = await item('Legacy', { expense_type: 'Income', type: 'Fixed' });
    expect((await request(app).get(`/api/budgets/items/${legacy.uuid}/usage`).expect(200)).body.kind)
      .toEqual({ expense_type: 'Income', type: 'Fixed', rollover: false });
    const untyped = await item('Untyped', { type: null, rollover: true });
    expect((await request(app).get(`/api/budgets/items/${untyped.uuid}/usage`).expect(200)).body.kind)
      .toEqual({ expense_type: 'Expense', type: null, rollover: true });
  });

  it('answers another ledger’s item as before, 404 whatever its kind, and leaves it alone', async () => {
    const mine = await item('Mine', { type: 'Monthly' }, true);
    const theirs = async (type: string, rollover: boolean) => one<{ id: number; uuid: string; status: string }>(
      `INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ($1, 'Expense', $2, $3) RETURNING id, uuid, status`,
      [`Theirs ${++seq}`, type, rollover], other.pool,
    );
    for (const foreign of [await theirs('Monthly', false), await theirs('Envelope', true)]) {
      for (const [from, into] of [[mine, foreign], [foreign, mine]]) {
        const res = await merge(from, into);
        expect([res.status, res.body.code, res.body.error]).toEqual([404, 'NOT_FOUND', 'Budget item not found']);
      }
      expect(await one('SELECT status, (SELECT COUNT(*)::int FROM budget_period_items WHERE budget_item_id = bi.id) AS period_rows FROM budget_items bi WHERE id = $1', [foreign.id], other.pool))
        .toEqual({ status: 'active', period_rows: 0 });
    }
    expect(await state(mine)).toMatchObject(USED);
  });
});
