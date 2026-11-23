import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { Express, type RequestHandler } from 'express';
import {
  answerProblem,
  calculateActualRemaining,
  transactionWithSplitsResponseSchema,
  transferResponseSchema,
  type RemainingItem,
} from '@nuggets/shared';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { createTransactionsRoutes } from '../transactions.js';
import { createTransferRoutes } from '../transfer.js';
import { createRetirementBasisRoutes } from '../retirementBasis.js';
import { withTenant } from '../../db/withTenant.js';
import { buildRetirementModel } from '../../services/retirement/RetirementModelService.js';
import { spendingByMerchant } from '../../services/reports/merchantRanking.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A savings move: a pair of transactions between two of the household's accounts, like a transfer,
 * whose one side may be filed under a budget item, and that side counts in the budget as an
 * expense or an income does. Saving from checking files the checking side under a Savings expense
 * line; drawing on savings files it under an income line. A savings move with no budget item, a
 * transfer and a payment are ignored by the budget. At most one side is filed: the services
 * refuse a second (409 SAVINGS_MOVE_ONE_SIDE), and the database does at COMMIT. A side is filed
 * under an income or an expense line, never a Transfer line (400 SAVINGS_MOVE_ITEM_KIND), and a
 * savings move is only ever a pair, which the database checks at COMMIT too. Everywhere else
 * (the envelope account's transfers, spending by merchant, the retirement plan's spending and its
 * basis tagging) it is a transfer.
 */
describe('A savings move', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let app: Express;
  type Ref = { id: number; uuid: string };
  let checking: Ref;
  let savings: Ref;
  let envelope: Ref;
  let roth: Ref;
  let savingsLine: Ref;
  let fromSavings: Ref;
  let groceries: Ref;
  let transferLine: Ref;
  let cardPayment: Ref;
  let march: Ref;
  let april: Ref;
  let may: Ref;
  let lastMonth: Ref;
  let lastMonthDay: string;
  let otherItem: Ref;
  let otherAccount: Ref;

  const one = async <T = Ref>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);
  const period = async (year: number, month: number): Promise<Ref> => {
    const res = await request(app).post('/api/budget-periods').send({ year, month, associate_transactions: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return one('SELECT id, uuid FROM budget_period WHERE id = $1', [res.body.period_id]);
  };
  const side = (uuid: string) =>
    one<{
      id: number; uuid: string; type: string; amount: string; account_id: number; budget_item_id: number | null; budget_period_id: number | null;
      budget_period_item_id: number | null; transfer_transaction_id: number | null; merchant_name: string | null;
    }>(
      `SELECT t.id, t.uuid, t.type, t.amount::text, t.account_id, t.budget_item_id, t.budget_period_id, t.budget_period_item_id,
              t.transfer_transaction_id, m.name AS merchant_name
         FROM transactions t LEFT JOIN merchants m ON m.id = t.merchant_id WHERE t.uuid = $1`,
      [uuid],
    );
  const actual = async (periodId: number, itemId: number) =>
    (await one<{ actual: string }>(
      `SELECT calculate_actual_for_period_item(bpi.id)::text AS actual FROM budget_period_items bpi WHERE bpi.budget_period_id = $1 AND bpi.budget_item_id = $2`,
      [periodId, itemId],
    )).actual;
  type ItemRow = RemainingItem & { budget_item_id: number; calculated_actual: string | null; calculated_remaining: string | null };
  const items = async (periodUuid: string): Promise<ItemRow[]> => {
    const res = await request(app).get(`/api/budgets/periods/${periodUuid}/items`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as ItemRow[];
  };
  const itemRow = (rows: ItemRow[], itemId: number) => rows.find((row) => row.budget_item_id === itemId);
  const move = (body: Record<string, unknown>) =>
    request(app).post('/api/transfer').send({ transaction_date: '2021-04-10', type: 'savings move', budget_period_uuid: april.uuid, ...body });
  const count = async () => (await one<{ n: number }>('SELECT count(*)::int AS n FROM transactions')).n;
  /** Statements run as the app role in one transaction, committed: null, or the error it was refused with. */
  const commit = async (statements: Array<[string, unknown[]]>) => {
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      for (const [text, params] of statements) await client.query(text, params);
      await client.query('COMMIT');
      return null;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      return err as { code?: string; constraint?: string; message?: string };
    } finally {
      client.release();
    }
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Savings move');
    other = await createTestTenant('Savings move other ledger');
    app = express();
    app.use(express.json());
    const asAdmin: RequestHandler = (req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    };
    app.use(asAdmin);
    app.use(tenant.context());
    app.use('/api/budget-periods', createBudgetPeriodRoutes());
    app.use('/api/budgets', createBudgetRoutes());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use('/api/transfer', createTransferRoutes());
    app.use('/api/retirement-basis', createRetirementBasisRoutes());

    const account = (name: string, kind: string, group: string, extra: { column: string; value: string } | null = null) =>
      one(
        `INSERT INTO accounts (name, account_type, account_group, type${extra ? `, ${extra.column}` : ''})
         VALUES ($1, $2, $3, 'Asset'${extra ? `, ${extra.value}` : ''}) RETURNING id, uuid`,
        [name, kind, group],
      );
    checking = await account('Move checking', 'checking', 'cash');
    savings = await account('Move savings', 'savings', 'cash');
    envelope = await account('Move envelopes', 'savings', 'cash', { column: 'is_envelope_account', value: 'true' });
    roth = await account('Move Roth IRA', 'investment', 'investments', { column: 'tax_treatment', value: "'roth'" });
    savingsLine = await one(
      `INSERT INTO budget_items (name, expense_type, type, subtype, default_budget_amount) VALUES ('Savings', 'Expense', 'Monthly', 'Fixed', 500) RETURNING id, uuid`,
    );
    fromSavings = await one(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('From savings', 'Income', 'Monthly', 0) RETURNING id, uuid`);
    groceries = await one(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Groceries', 'Expense', 'Monthly', 300) RETURNING id, uuid`);
    // Transfer lines, whose actual counts in no budget total: no savings move's side goes under one.
    transferLine = await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Moves', 'Transfer', 'Monthly') RETURNING id, uuid`);
    cardPayment = await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Card payment', 'Transfer: Payment', 'Monthly') RETURNING id, uuid`);
    march = await period(2021, 3);
    april = await period(2021, 4);
    may = await period(2021, 5);
    // The month before this one, for the figures over the last 12 complete months.
    const { year, month, day } = await one<{ year: number; month: number; day: string }>(
      `SELECT extract(year FROM d)::int AS year, extract(month FROM d)::int AS month, (d + 4)::text AS day
         FROM (SELECT (date_trunc('month', app_today()) - interval '1 month')::date AS d) m`,
    );
    lastMonth = await period(year, month);
    lastMonthDay = day;
    await tenant.pool.query('UPDATE budget_period SET closed_at = CURRENT_TIMESTAMP WHERE id = $1', [march.id]);

    otherItem = (await other.pool.query(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Theirs', 'Expense', 'Monthly') RETURNING id, uuid`)).rows[0];
    otherAccount = (await other.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Theirs', 'checking', 'cash', 'Asset') RETURNING id, uuid`)).rows[0];
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('saved from checking under a Savings line: the from side is filed, counts as spending, and takes the fixed remaining off', async () => {
    const before = calculateActualRemaining(await items(april.uuid));
    const res = await move({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 500, from_budget_item_uuid: savingsLine.uuid });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(transferResponseSchema, res.body)).toBeNull();
    expect(res.body.budget_item_side).toBe('from');

    const from = await side(res.body.source_transaction_uuid);
    const to = await side(res.body.destination_transaction_uuid);
    expect(from).toMatchObject({
      type: 'savings move', amount: '-500.00', account_id: checking.id, budget_item_id: savingsLine.id, budget_period_id: april.id,
      transfer_transaction_id: to.id, merchant_name: 'Savings move: Move savings',
    });
    expect(from.budget_period_item_id).not.toBeNull();
    expect(to).toMatchObject({
      type: 'savings move', amount: '500.00', account_id: savings.id, budget_item_id: null, budget_period_id: april.id,
      transfer_transaction_id: from.id, merchant_name: 'Savings move: Move savings',
    });

    // The item's actual, and "Left this month": the 500.00 is spent, and the fixed line is paid.
    expect(await actual(april.id, savingsLine.id)).toBe('-500.00');
    const rows = await items(april.uuid);
    expect(itemRow(rows, savingsLine.id)).toMatchObject({ calculated_actual: '-500.00', calculated_remaining: '0.00' });
    const after = calculateActualRemaining(rows);
    expect(after.monthlyActual).toBeCloseTo(before.monthlyActual - 500, 2);
    expect(after.remaining).toBeCloseTo(before.remaining - 500, 2);
    expect(after.fixedRemaining).toBeCloseTo(before.fixedRemaining - 500, 2);
    expect(after.estimatedRemaining).toBeCloseTo(before.estimatedRemaining, 2);

    // GET one transaction names the other side of its pair, with its budget item.
    const read = await request(app).get(`/api/transactions/${to.uuid}`);
    expect(read.status).toBe(200);
    expect(answerProblem(transactionWithSplitsResponseSchema, read.body)).toBeNull();
    expect(read.body).toMatchObject({
      type: 'savings move', budget_item_uuid: null,
      transfer_transaction_uuid: from.uuid, transfer_account_uuid: checking.uuid, transfer_account_name: 'Move checking',
      transfer_budget_item_uuid: savingsLine.uuid, transfer_budget_item_name: 'Savings',
    });
    const plain = await request(app).post('/api/transactions').send({ account_uuid: checking.uuid, amount: -3, transaction_date: '2021-04-02', type: 'expense' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    const alone = await request(app).get(`/api/transactions/${plain.body.transaction.uuid}`);
    expect(answerProblem(transactionWithSplitsResponseSchema, alone.body)).toBeNull();
    expect(alone.body).toMatchObject({ transfer_transaction_uuid: null, transfer_account_uuid: null, transfer_budget_item_uuid: null });

    // A side of a savings move isn't split, as a transfer's isn't.
    const split = await request(app).post(`/api/transactions/${from.uuid}/split`).send({ splits: [{ amount: -250 }, { amount: -250 }] });
    expect(split.status).toBe(409);
    expect(split.body.code).toBe('TRANSFER_SPLIT_REFUSED');
  });

  it('drawn from savings into checking under an income line: the to side is filed and counts as income', async () => {
    const before = calculateActualRemaining(await items(april.uuid));
    // By id, as the transfer form sends its accounts.
    const res = await move({ source_account_id: savings.id, destination_account_id: checking.id, amount: '2000.00', to_budget_item_id: fromSavings.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.budget_item_side).toBe('to');
    expect(await side(res.body.source_transaction_uuid)).toMatchObject({ amount: '-2000.00', account_id: savings.id, budget_item_id: null });
    expect(await side(res.body.destination_transaction_uuid)).toMatchObject({
      type: 'savings move', amount: '2000.00', account_id: checking.id, budget_item_id: fromSavings.id, merchant_name: 'Savings move: Move checking',
    });
    expect(await actual(april.id, fromSavings.id)).toBe('2000.00');
    const after = calculateActualRemaining(await items(april.uuid));
    expect(after.actualIncome).toBeCloseTo(before.actualIncome + 2000, 2);
    expect(after.remaining).toBeCloseTo(before.remaining + 2000, 2);
  });

  it('with no budget item is ignored by the budget, like a transfer, and so is a transfer under one', async () => {
    const before = (await items(may.uuid)).map((row) => [row.budget_item_id, row.calculated_actual, row.calculated_remaining]);
    const res = await move({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 75, transaction_date: '2021-05-03', budget_period_uuid: may.uuid });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.budget_item_side).toBeNull();
    expect(await side(res.body.source_transaction_uuid)).toMatchObject({ type: 'savings move', budget_item_id: null });
    expect(await side(res.body.destination_transaction_uuid)).toMatchObject({ type: 'savings move', budget_item_id: null });

    const transfer = await request(app).post('/api/transfer').send({
      source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 40, transaction_date: '2021-05-04', type: 'transfer', budget_period_uuid: may.uuid,
    });
    expect(transfer.status).toBe(200);
    expect(transfer.body.budget_item_side).toBeNull();
    const filed = await request(app).put(`/api/transactions/${transfer.body.source_transaction_uuid}`).send({ budget_item_id: savingsLine.id, budget_period_id: may.id });
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);

    expect((await items(may.uuid)).map((row) => [row.budget_item_id, row.calculated_actual, row.calculated_remaining])).toEqual(before);
    expect(await actual(may.id, savingsLine.id)).toBe('0.00');
  });

  it('refuses a budget item on both sides, on a transfer or a payment, and one without a budget period, writing nothing', async () => {
    const written = await count();
    const accounts = { source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 10 };
    const both = await move({ ...accounts, from_budget_item_uuid: savingsLine.uuid, to_budget_item_uuid: groceries.uuid });
    expect(both.status).toBe(400);
    expect(both.body).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'to_budget_item_uuid', message: expect.stringMatching(/one side at most/) }] });
    const bothById = await move({ ...accounts, from_budget_item_id: savingsLine.id, to_budget_item_id: groceries.id });
    expect(bothById.status).toBe(400);
    expect(bothById.body.details[0].field).toBe('to_budget_item_id');
    for (const type of ['transfer', 'payment']) {
      const onTransfer = await move({ ...accounts, type, from_budget_item_uuid: savingsLine.uuid });
      expect(onTransfer.status).toBe(400);
      expect(onTransfer.body).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'from_budget_item_uuid', message: expect.stringMatching(/Only a savings move/) }] });
    }
    const badUuid = await move({ ...accounts, from_budget_item_uuid: 'savings' });
    expect(badUuid.status).toBe(400);
    const unknownType = await move({ ...accounts, type: 'withdrawal' });
    expect(unknownType.status).toBe(400);
    expect(unknownType.body.message).toBe('Type must be payment, transfer or savings move');

    const noPeriod = await move({ ...accounts, budget_period_uuid: undefined, from_budget_item_uuid: savingsLine.uuid });
    expect(noPeriod.status).toBe(400);
    expect(noPeriod.body).toMatchObject({ code: 'BUDGET_PERIOD_REQUIRED', field: 'budget_period_uuid' });
    expect(await count()).toBe(written);
  });

  it('refuses a closed month, and another ledger’s budget item or account, writing nothing', async () => {
    const written = await count();
    const accounts = { source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 10 };
    const closed = await move({ ...accounts, transaction_date: '2021-03-15', budget_period_uuid: march.uuid, from_budget_item_uuid: savingsLine.uuid });
    expect(closed.status).toBe(409);
    expect(closed.body).toMatchObject({ code: 'BUDGET_PERIOD_CLOSED', budget_period_uuid: march.uuid });

    const theirItem = await move({ ...accounts, from_budget_item_uuid: otherItem.uuid });
    expect(theirItem.status).toBe(400);
    expect(theirItem.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'from_budget_item_uuid' });
    const theirItemId = await move({ ...accounts, to_budget_item_id: otherItem.id });
    expect(theirItemId.status).toBe(400);
    expect(theirItemId.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'to_budget_item_id' });

    const theirAccount = await move({ ...accounts, destination_account_uuid: otherAccount.uuid, from_budget_item_uuid: savingsLine.uuid });
    expect(theirAccount.status).toBe(404);
    const theirAccountId = await move({ source_account_id: otherAccount.id, destination_account_id: checking.id, amount: 10, to_budget_item_id: fromSavings.id });
    expect(theirAccountId.status).toBe(400);
    expect(theirAccountId.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'source_account_id' });
    expect(await count()).toBe(written);
  });

  it('the database refuses both sides filed under a budget item at COMMIT, as the app role, whatever wrote it', async () => {
    const pair = await move({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 20, from_budget_item_uuid: savingsLine.uuid });
    expect(pair.status).toBe(200);
    const destination = await side(pair.body.destination_transaction_uuid);

    const refused = await commit([['UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [groceries.id, destination.id]]]);
    expect(refused).toMatchObject({ code: '23514', constraint: 'transactions_savings_move_one_side' });
    expect(refused?.message).toMatch(/at most one may be/);
    expect((await side(destination.uuid)).budget_item_id).toBeNull();

    // A transfer's two sides may both be filed (the budget counts neither) ...
    const transfer = await request(app).post('/api/transfer').send({
      source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 30, transaction_date: '2021-04-11', type: 'transfer', budget_period_uuid: april.uuid,
    });
    const [a, b] = [await side(transfer.body.source_transaction_uuid), await side(transfer.body.destination_transaction_uuid)];
    expect(await commit([['UPDATE transactions SET budget_item_id = $1 WHERE id = ANY($2::int[])', [groceries.id, [a.id, b.id]]]])).toBeNull();
    // ... but not once it is a savings move, nor once one side of it is.
    expect(await commit([['UPDATE transactions SET type = $1 WHERE id = ANY($2::int[])', ['savings move', [a.id, b.id]]]])).toMatchObject({ code: '23514' });
    expect(await commit([['UPDATE transactions SET type = $1 WHERE id = $2', ['savings move', a.id]]])).toMatchObject({ code: '23514' });
    expect((await side(a.uuid)).type).toBe('transfer');

    // A pair written in one transaction, both sides filed: refused; one side filed: kept.
    const writePair = (fromItem: number | null, toItem: number | null): Array<[string, unknown[]]> => [
      [`INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id, description)
          VALUES ($1, -5, '2021-04-12', 'savings move', $2, $3, 'pair-from')`, [checking.id, fromItem, april.id]],
      [`INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id, description, transfer_transaction_id)
          SELECT $1, 5, '2021-04-12', 'savings move', $2, $3, 'pair-to', max(id) FROM transactions WHERE description = 'pair-from'`, [savings.id, toItem, april.id]],
      [`UPDATE transactions f SET transfer_transaction_id = t.id, description = 'pair-done'
          FROM transactions t WHERE f.description = 'pair-from' AND t.description = 'pair-to' AND t.transfer_transaction_id = f.id`, []],
      [`UPDATE transactions SET description = 'pair-done' WHERE description = 'pair-to'`, []],
    ];
    expect(await commit(writePair(savingsLine.id, groceries.id))).toMatchObject({ code: '23514', constraint: 'transactions_savings_move_one_side' });
    expect(await commit(writePair(null, fromSavings.id))).toBeNull();
  });

  it('is only ever a pair: one transaction is never made a savings move on its own', async () => {
    const written = await count();
    const alone = await request(app).post('/api/transactions').send({
      account_uuid: checking.uuid, amount: -77, transaction_date: '2021-04-03', type: 'savings move',
      budget_item_uuid: savingsLine.uuid, budget_period_uuid: april.uuid,
    });
    expect(alone.status).toBe(400);
    expect(alone.body).toMatchObject({ code: 'SAVINGS_MOVE_PAIR_ONLY', field: 'type' });
    const bulk = await request(app).post('/api/transactions/bulk').send({
      transactions: [{ account_uuid: checking.uuid, amount: -77, transaction_date: '2021-04-03', type: 'savings move' }],
    });
    expect(bulk.status).toBe(400);
    expect(bulk.body.code).toBe('VALIDATION_ERROR');
    expect(await count()).toBe(written);

    // A transaction on its own, an expense or a lone transfer, doesn't become one.
    const expense = await request(app).post('/api/transactions').send({ account_uuid: checking.uuid, amount: -9, transaction_date: '2021-04-03', type: 'expense' });
    const loneTransfer = await request(app).post('/api/transactions').send({ account_uuid: checking.uuid, amount: -9, transaction_date: '2021-04-03', type: 'transfer' });
    for (const uuid of [expense.body.transaction.uuid as string, loneTransfer.body.transaction.uuid as string]) {
      const made = await request(app).put(`/api/transactions/${uuid}`).send({ type: 'savings move' });
      expect(made.status).toBe(400);
      expect(made.body.code).toBe('SAVINGS_MOVE_PAIR_ONLY');
      expect((await side(uuid)).type).not.toBe('savings move');
    }
  });

  it('the database keeps it a pair at COMMIT, as the app role: none on its own, and no side on its own filed', async () => {
    const PAIRED = { code: '23514', constraint: 'transactions_savings_move_paired' };
    const lone = (item: number | null): [string, unknown[]] => [
      `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id) VALUES ($1, -6, '2021-04-13', 'savings move', $2, $3)`,
      [checking.id, item, april.id],
    ];
    const written = await count();
    // Inserted on its own, with a budget item or without.
    for (const item of [null, savingsLine.id]) {
      const refused = await commit([lone(item)]);
      expect(refused).toMatchObject(PAIRED);
      expect(refused?.message).toMatch(/is a savings move with no other side/);
    }
    expect(await count()).toBe(written);
    // A transaction on its own made one.
    const plain = await one(`INSERT INTO transactions (account_id, amount, transaction_date, type) VALUES ($1, -6, '2021-04-13', 'transfer') RETURNING id, uuid`, [checking.id]);
    expect(await commit([['UPDATE transactions SET type = $1 WHERE id = $2', ['savings move', plain.id]]])).toMatchObject(PAIRED);
    expect((await side(plain.uuid)).type).toBe('transfer');

    // A pair unlinked, both sides at once, is kept, its filed side with its budget item, as a transfer's would be ...
    const pair = await move({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 6, from_budget_item_uuid: savingsLine.uuid });
    const [from, to] = [await side(pair.body.source_transaction_uuid), await side(pair.body.destination_transaction_uuid)];
    expect(await commit([['UPDATE transactions SET transfer_transaction_id = NULL WHERE id = ANY($1::int[])', [[from.id, to.id]]]])).toBeNull();
    expect(await side(from.uuid)).toMatchObject({ type: 'savings move', transfer_transaction_id: null, budget_item_id: savingsLine.id });
    // ... but a side on its own isn't filed, nor its budget item changed; it may be cleared.
    const filedAlone = await commit([['UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [fromSavings.id, to.id]]]);
    expect(filedAlone).toMatchObject(PAIRED);
    expect(filedAlone?.message).toMatch(/has no other side, so it can't be filed under a budget item/);
    expect(await commit([['UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [groceries.id, from.id]]])).toMatchObject(PAIRED);
    expect([(await side(from.uuid)).budget_item_id, (await side(to.uuid)).budget_item_id]).toEqual([savingsLine.id, null]);
    // Filed and linked again in one transaction: a pair's side by COMMIT, kept.
    const relink: Array<[string, unknown[]]> = [
      ['UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [to.id, from.id]],
      ['UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [from.id, to.id]],
    ];
    expect(await commit([['UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [groceries.id, from.id]], ...relink])).toBeNull();
    expect(await side(from.uuid)).toMatchObject({ budget_item_id: groceries.id, transfer_transaction_id: to.id });
    // Filed and then unlinked in one transaction: a side on its own filed at COMMIT, refused.
    expect(
      await commit([
        ['UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [savingsLine.id, from.id]],
        ['UPDATE transactions SET transfer_transaction_id = NULL WHERE id = ANY($1::int[])', [[from.id, to.id]]],
      ]),
    ).toMatchObject(PAIRED);

    // One side deleted on its own: the foreign key unlinks the other (ON DELETE SET NULL), which is
    // kept with its budget item, as a transfer's side is.
    expect(await commit([['DELETE FROM transactions WHERE id = $1', [to.id]]])).toBeNull();
    expect(await side(from.uuid)).toMatchObject({ type: 'savings move', transfer_transaction_id: null, budget_item_id: groceries.id });
    // The app gives that side no other budget item, one transaction's edit or many at once, nor
    // splits it (its splits would be savings moves with no pair), and says why, writing nothing;
    // saved back as it is, or made an expense, it saves.
    const refiled = await request(app).put(`/api/transactions/${from.uuid}`).send({ budget_item_id: savingsLine.id });
    expect(refiled.status).toBe(400);
    expect(refiled.body).toMatchObject({ code: 'SAVINGS_MOVE_PAIR_ONLY', transaction_uuid: from.uuid });
    const bulkRefiled = await request(app).put('/api/transactions/bulk').send({ transactionUuids: [from.uuid], updates: { budget_item_id: savingsLine.id } });
    expect(bulkRefiled.status, JSON.stringify(bulkRefiled.body)).toBe(400);
    expect(bulkRefiled.body).toMatchObject({ code: 'SAVINGS_MOVE_PAIR_ONLY', transaction_uuid: from.uuid });
    const split = await request(app).post(`/api/transactions/${from.uuid}/split`).send({ splits: [{ amount: -3 }, { amount: -3 }] });
    expect(split.status, JSON.stringify(split.body)).toBe(409);
    expect(split.body).toMatchObject({ code: 'TRANSFER_SPLIT_REFUSED', message: expect.stringMatching(/^This is a savings move/) });
    expect(await side(from.uuid)).toMatchObject({ type: 'savings move', budget_item_id: groceries.id });
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM transactions WHERE parent_transaction_id = $1', [from.id])).n).toBe(0);
    // Nor moves it to another item by merging the one it kept: refused, nothing merged.
    const merged = await request(app).post(`/api/budgets/items/${groceries.uuid}/merge`).send({ into_uuid: savingsLine.uuid });
    expect(merged.status, JSON.stringify(merged.body)).toBe(409);
    expect(merged.body).toMatchObject({ code: 'SAVINGS_MOVE_PAIR_ONLY', transaction_uuid: from.uuid });
    expect(await side(from.uuid)).toMatchObject({ budget_item_id: groceries.id });
    expect((await one<{ status: string | null }>('SELECT status FROM budget_items WHERE id = $1', [groceries.id])).status).not.toBe('archived');
    expect((await request(app).put(`/api/transactions/${from.uuid}`).send({ budget_item_id: groceries.id, description: 'Left alone' })).status).toBe(200);
    expect((await request(app).put(`/api/transactions/${from.uuid}`).send({ type: 'expense', budget_item_id: savingsLine.id })).status).toBe(200);
    expect(await side(from.uuid)).toMatchObject({ type: 'expense', budget_item_id: savingsLine.id });
    await tenant.pool.query('DELETE FROM transactions WHERE id = ANY($1::int[])', [[from.id, plain.id]]);
  });

  it('is filed under an income or an expense line, never a Transfer line, whose actual counts in no budget total', async () => {
    const KIND = {
      code: 'SAVINGS_MOVE_ITEM_KIND',
      message: "A savings move counts in the budget under an income or expense line. Transfer lines don't count in its totals.",
    };
    const written = await count();
    const accounts = { source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 15 };
    // Made with one, either kind, on either side, by id or uuid: refused, naming the field it was named by.
    const asked: Array<[Record<string, unknown>, string]> = [
      [{ from_budget_item_uuid: transferLine.uuid }, 'from_budget_item_uuid'],
      [{ from_budget_item_id: cardPayment.id }, 'from_budget_item_id'],
      [{ to_budget_item_uuid: cardPayment.uuid }, 'to_budget_item_uuid'],
      [{ to_budget_item_id: transferLine.id }, 'to_budget_item_id'],
    ];
    for (const [body, field] of asked) {
      const res = await move({ ...accounts, ...body });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body).toMatchObject({ ...KIND, field });
    }
    expect(await count()).toBe(written);

    // A side given one by an edit, one transaction's or many at once: refused, nothing saved.
    const pair = await move(accounts);
    const [from, to] = [pair.body.source_transaction_uuid as string, pair.body.destination_transaction_uuid as string];
    for (const item of [transferLine, cardPayment]) {
      const res = await request(app).put(`/api/transactions/${from}`).send({ budget_item_id: item.id, budget_period_id: april.id });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body).toMatchObject({ ...KIND, field: 'budget_item_id', transaction_uuid: from });
    }
    const bulk = await request(app).put('/api/transactions/bulk').send({ transactionUuids: [to], updates: { budget_item_id: cardPayment.id } });
    expect(bulk.status).toBe(400);
    expect(bulk.body).toMatchObject({ ...KIND, field: 'budget_item_id', transaction_uuid: to });
    expect([(await side(from)).budget_item_id, (await side(to)).budget_item_id]).toEqual([null, null]);
    // An expense line goes through.
    expect((await request(app).put(`/api/transactions/${from}`).send({ budget_item_id: savingsLine.id })).status).toBe(200);

    // A transfer takes a Transfer line, on one side or many at once ...
    const transfer = await request(app).post('/api/transfer').send({ ...accounts, transaction_date: '2021-04-21', type: 'transfer', budget_period_uuid: april.uuid });
    const [a, b] = [transfer.body.source_transaction_uuid as string, transfer.body.destination_transaction_uuid as string];
    expect((await request(app).put(`/api/transactions/${a}`).send({ budget_item_id: cardPayment.id, budget_period_id: april.id })).status).toBe(200);
    expect((await request(app).put('/api/transactions/bulk').send({ transactionUuids: [a], updates: { budget_item_id: transferLine.id } })).status).toBe(200);
    // ... but isn't made a savings move while a side has one, from either side: both stay transfers.
    for (const uuid of [a, b]) {
      const made = await request(app).put(`/api/transactions/${uuid}`).send({ type: 'savings move' });
      expect(made.status, JSON.stringify(made.body)).toBe(400);
      expect(made.body).toMatchObject({ ...KIND, field: 'budget_item_id', transaction_uuid: a });
    }
    expect([(await side(a)).type, (await side(b)).type]).toEqual(['transfer', 'transfer']);
    // Cleared, it is made one.
    expect((await request(app).put(`/api/transactions/${a}`).send({ budget_item_id: null })).status).toBe(200);
    expect((await request(app).put(`/api/transactions/${b}`).send({ type: 'savings move' })).status).toBe(200);

    // A side filed under one from before (the database doesn't refuse it), saved back as it is in a
    // whole-form save, is left as it is.
    await tenant.pool.query('UPDATE transactions SET budget_item_id = $1 WHERE uuid = $2', [transferLine.id, b]);
    const resaved = await request(app).put(`/api/transactions/${b}`).send({ type: 'savings move', budget_item_id: transferLine.id, description: 'Resaved' });
    expect(resaved.status, JSON.stringify(resaved.body)).toBe(200);
    await tenant.pool.query('UPDATE transactions SET budget_item_id = NULL WHERE uuid = $1', [b]);
  });

  it('the database check holds for two writers filing the two sides at once', async () => {
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < 10; i++) {
      const pair = await move({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 1 + i });
      pairs.push([(await side(pair.body.source_transaction_uuid)).id, (await side(pair.body.destination_transaction_uuid)).id]);
    }
    const [first, second] = [await tenant.pool.connect(), await tenant.pool.connect()];
    try {
      for (const [a, b] of pairs) {
        // Each files its side, and both commit at once: the check of one waits for the other's
        // commit, and sees its side filed.
        await first.query('BEGIN');
        await second.query('BEGIN');
        await first.query('UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [savingsLine.id, a]);
        await second.query('UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [fromSavings.id, b]);
        const outcomes = await Promise.all(
          [first, second].map((client) =>
            client.query('COMMIT').then(
              () => 'committed',
              async (err: { code?: string; constraint?: string }) => {
                await client.query('ROLLBACK').catch(() => undefined);
                return `${err.code}:${err.constraint}`;
              },
            ),
          ),
        );
        expect(outcomes.sort()).toEqual(['23514:transactions_savings_move_one_side', 'committed']);
        const filed = await tenant.pool.query('SELECT count(*)::int AS n FROM transactions WHERE id = ANY($1::int[]) AND budget_item_id IS NOT NULL', [[a, b]]);
        expect(filed.rows[0].n).toBe(1);
      }
    } finally {
      first.release();
      second.release();
    }
  });

  it('lets two writers file sides of two transfers in opposite orders: a transfer’s sides take no turns at COMMIT', async () => {
    const transferPair = async (amount: number) => {
      const res = await request(app).post('/api/transfer').send({
        source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount, transaction_date: '2021-04-22', type: 'transfer', budget_period_uuid: april.uuid,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return [(await side(res.body.source_transaction_uuid)).id, (await side(res.body.destination_transaction_uuid)).id] as const;
    };
    const file = 'UPDATE transactions SET budget_item_id = $1 WHERE id = $2';
    const [first, second] = [await tenant.pool.connect(), await tenant.pool.connect()];
    try {
      for (let i = 0; i < 6; i++) {
        const [a1, b1] = await transferPair(31 + i);
        const [a2, b2] = await transferPair(41 + i);
        await first.query('BEGIN');
        await second.query('BEGIN');
        // Each files one side of each pair, in opposite orders, and both commit at once.
        await first.query(file, [groceries.id, a1]);
        await second.query(file, [groceries.id, b2]);
        await first.query(file, [groceries.id, a2]);
        await second.query(file, [groceries.id, b1]);
        const outcomes = await Promise.all(
          [first, second].map((client) =>
            client.query('COMMIT').then(
              () => 'committed',
              async (err: { code?: string }) => {
                await client.query('ROLLBACK').catch(() => undefined);
                return String(err.code);
              },
            ),
          ),
        );
        expect(outcomes).toEqual(['committed', 'committed']);
        const filed = await tenant.pool.query('SELECT count(*)::int AS n FROM transactions WHERE id = ANY($1::int[]) AND budget_item_id IS NOT NULL', [[a1, b1, a2, b2]]);
        expect(filed.rows[0].n).toBe(4);
      }
    } finally {
      first.release();
      second.release();
    }
  });

  it('keeps the rule in edits: one transaction’s (classify, accept a task), and many at once', async () => {
    const pair = await move({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 60, from_budget_item_uuid: savingsLine.uuid });
    const [from, to] = [pair.body.source_transaction_uuid as string, pair.body.destination_transaction_uuid as string];

    // Classify the other side, or accept it as a task with a budget item: refused, nothing saved.
    for (const body of [{ budget_item_id: groceries.id, budget_period_id: april.id }, { budget_item_id: fromSavings.id, review_status: 'reviewed' }]) {
      const res = await request(app).put(`/api/transactions/${to}`).send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body).toMatchObject({ code: 'SAVINGS_MOVE_ONE_SIDE', field: 'budget_item_id', transaction_uuid: to, other_transaction_uuid: from });
      expect(await side(to)).toMatchObject({ budget_item_id: null });
    }
    // The filed side saved back as it is (a whole-form save), or its item changed: fine.
    expect((await request(app).put(`/api/transactions/${from}`).send({ budget_item_id: savingsLine.id, description: 'Monthly saving' })).status).toBe(200);
    expect((await request(app).put(`/api/transactions/${from}`).send({ budget_item_id: groceries.id })).status).toBe(200);
    // Cleared there, the other side takes one.
    expect((await request(app).put(`/api/transactions/${from}`).send({ budget_item_id: null })).status).toBe(200);
    const moved = await request(app).put(`/api/transactions/${to}`).send({ budget_item_id: fromSavings.id, budget_period_id: april.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await side(to)).toMatchObject({ budget_item_id: fromSavings.id });

    // Many at once: not a side whose other side is filed, nor both sides of one.
    const bulkTo = await request(app).put('/api/transactions/bulk').send({ transactionUuids: [from], updates: { budget_item_id: savingsLine.id } });
    expect(bulkTo.status).toBe(409);
    expect(bulkTo.body).toMatchObject({ code: 'SAVINGS_MOVE_ONE_SIDE', transaction_uuid: from, other_transaction_uuid: to });
    const unfiled = await move({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 7 });
    const [u1, u2] = [unfiled.body.source_transaction_uuid as string, unfiled.body.destination_transaction_uuid as string];
    const bulkBoth = await request(app).put('/api/transactions/bulk').send({ transactionUuids: [u1, u2], updates: { budget_item_id: savingsLine.id } });
    expect(bulkBoth.status).toBe(409);
    expect(bulkBoth.body.code).toBe('SAVINGS_MOVE_ONE_SIDE');
    expect([(await side(u1)).budget_item_id, (await side(u2)).budget_item_id]).toEqual([null, null]);
    // One side of it, and clearing (no budget item set) or another field, go through.
    const bulkOne = await request(app).put('/api/transactions/bulk').send({ transactionUuids: [u1], updates: { budget_item_id: savingsLine.id, budget_period_id: april.id } });
    expect(bulkOne.status, JSON.stringify(bulkOne.body)).toBe(200);
    expect((await side(u1)).budget_item_id).toBe(savingsLine.id);
    expect((await request(app).put('/api/transactions/bulk').send({ transactionUuids: [u1, u2, from, to], updates: { review_status: 'reviewed' } })).status).toBe(200);
    expect((await request(app).put('/api/transactions/bulk').send({ transactionUuids: [u1, u2], updates: { budget_item_id: null } })).status).toBe(200);
  });

  it('changes type on both sides of a pair, between a transfer and a savings move, under the rule', async () => {
    const transfer = await request(app).post('/api/transfer').send({
      source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 90, transaction_date: '2021-04-20', type: 'transfer', budget_period_uuid: april.uuid,
    });
    const [from, to] = [transfer.body.source_transaction_uuid as string, transfer.body.destination_transaction_uuid as string];
    const before = await actual(april.id, savingsLine.id);

    // Filed under the Savings line as a transfer: not counted. Made a savings move: counted.
    expect((await request(app).put(`/api/transactions/${from}`).send({ budget_item_id: savingsLine.id, budget_period_id: april.id })).status).toBe(200);
    expect(await actual(april.id, savingsLine.id)).toBe(before);
    const made = await request(app).put(`/api/transactions/${to}`).send({ type: 'savings move' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect([(await side(from)).type, (await side(to)).type]).toEqual(['savings move', 'savings move']);
    expect(Number(await actual(april.id, savingsLine.id))).toBeCloseTo(Number(before) - 90, 2);

    // Back to a transfer: both sides, and the budget no longer counts it.
    expect((await request(app).put(`/api/transactions/${from}`).send({ type: 'transfer' })).status).toBe(200);
    expect([(await side(from)).type, (await side(to)).type]).toEqual(['transfer', 'transfer']);
    expect(await actual(april.id, savingsLine.id)).toBe(before);

    // A transfer filed on both sides can't become a savings move: the two would cancel out.
    expect((await request(app).put(`/api/transactions/${to}`).send({ budget_item_id: fromSavings.id, budget_period_id: april.id })).status).toBe(200);
    const refused = await request(app).put(`/api/transactions/${from}`).send({ type: 'savings move' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'SAVINGS_MOVE_ONE_SIDE', transaction_uuid: from, other_transaction_uuid: to });
    expect([(await side(from)).type, (await side(to)).type]).toEqual(['transfer', 'transfer']);

    // A pair on one account (a balance carried into the next month) moves nothing between
    // accounts: it isn't made a savings move, and stays a transfer.
    const carried = await request(app).post('/api/transfer/period').send({ account_uuid: checking.uuid, source_period_uuid: april.uuid, amount: 50 });
    expect(carried.status, JSON.stringify(carried.body)).toBe(200);
    const carriedSide = carried.body.source_transaction_uuid as string;
    const sameAccount = await request(app).put(`/api/transactions/${carriedSide}`).send({ type: 'savings move' });
    expect(sameAccount.status).toBe(400);
    expect(sameAccount.body).toMatchObject({ code: 'SAVINGS_MOVE_SAME_ACCOUNT', field: 'type' });
    expect((await side(carriedSide)).type).not.toBe('savings move');

    // A side is never another type than its pair's: not an expense.
    const expense = await request(app).put(`/api/transactions/${from}`).send({ type: 'expense' });
    expect(expense.status).toBe(400);
    expect(expense.body.error).toMatch(/payment, transfer or savings move/);
  });

  it('is money moved in the envelope account’s transfers, whichever side is filed', async () => {
    const before = (await request(app).get(`/api/budgets/periods/${april.uuid}/envelope-transfers`)).body.data;
    expect((await move({ source_account_uuid: checking.uuid, destination_account_uuid: envelope.uuid, amount: 150, from_budget_item_uuid: savingsLine.uuid })).status).toBe(200);
    expect((await move({ source_account_uuid: envelope.uuid, destination_account_uuid: checking.uuid, amount: 25 })).status).toBe(200);
    const after = (await request(app).get(`/api/budgets/periods/${april.uuid}/envelope-transfers`)).body.data;
    expect(after.envelope_account.uuid).toBe(envelope.uuid);
    expect(after.transfer_count).toBe(before.transfer_count + 2);
    expect(after.net_transfer_amount).toBeCloseTo(before.net_transfer_amount + 125, 2);
  });

  it('is no spending with a merchant', async () => {
    // The savings moves above are under their "Savings move: …" merchants; an expense is spending.
    const shop = await one(`INSERT INTO merchants (name) VALUES ('Corner shop') RETURNING id, uuid`);
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, merchant_id) VALUES ($1, -42, '2021-04-15', 'expense', $2)`,
      [checking.id, shop.id],
    );
    const answer = await inTenant(() => spendingByMerchant({ startDate: '2021-04-01', endDate: '2021-05-31', page: 1, limit: 50 }));
    expect(answer.merchants.map((m) => m.name)).toEqual(['Corner shop']);
    expect(answer.top.map((m) => m.name)).toEqual(['Corner shop']);
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM transactions t JOIN merchants m ON m.id = t.merchant_id WHERE m.name LIKE 'Savings move: %'`)).n).toBeGreaterThan(0);
  });

  it('is no spending in the retirement plan: a line filed only with savings moves averages 0 from its history', async () => {
    const lastMonthMove = (body: Record<string, unknown>) => move({ transaction_date: lastMonthDay, budget_period_uuid: lastMonth.uuid, ...body });
    expect((await lastMonthMove({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 500, from_budget_item_uuid: savingsLine.uuid })).status).toBe(200);
    expect((await lastMonthMove({ source_account_uuid: savings.uuid, destination_account_uuid: checking.uuid, amount: 800, to_budget_item_uuid: fromSavings.uuid })).status).toBe(200);
    // Groceries: a savings move filed under it adds nothing; its expense counts.
    expect((await lastMonthMove({ source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 900, from_budget_item_uuid: groceries.uuid })).status).toBe(200);
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id) VALUES ($1, -120, $2, 'expense', $3, $4)`,
      [checking.id, lastMonthDay, groceries.id, lastMonth.id],
    );
    const plan = await one<{ uuid: string }>(`INSERT INTO retirement_plans (name) VALUES ('Savings move plan') RETURNING uuid`);
    const answer = await inTenant(() => buildRetirementModel(plan.uuid));
    const spending = (uuid: string) => answer.spending.find((s) => s.budget_item_uuid === uuid);
    expect(spending(savingsLine.uuid)).toMatchObject({ actual_monthly_cents: 0, actual_source: 'history', planned_monthly_cents: 50_000 });
    const groceriesLine = spending(groceries.uuid);
    expect(groceriesLine).toMatchObject({ actual_source: 'history' });
    expect(groceriesLine?.actual_monthly_cents).toBe(Math.round(12_000 / (groceriesLine?.history_months ?? 1)));
    expect(answer.income_items.find((i) => i.budget_item_uuid === fromSavings.uuid)).toMatchObject({ actual_monthly_cents: 0 });
  });

  it('into a retirement account is tagged by source as a transfer’s side is', async () => {
    const res = await move({
      source_account_uuid: checking.uuid, destination_account_uuid: roth.uuid, amount: 250, transaction_date: lastMonthDay, budget_period_uuid: lastMonth.uuid,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const deposit = res.body.destination_transaction_uuid as string;
    const read = await request(app).get(`/api/retirement-basis/transactions/${deposit}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({ eligible: true, ineligible_reason: null, amount: '250.00' });
    const year = Number(lastMonthDay.slice(0, 4));
    const tagged = await request(app).put(`/api/retirement-basis/transactions/${deposit}`).send({
      entries: [{ kind: 'contribution', source: 'roth', tax_year: year, amount: '250.00' }],
    });
    expect(tagged.status, JSON.stringify(tagged.body)).toBe(200);
    expect(tagged.body.entries).toHaveLength(1);
  });
});
