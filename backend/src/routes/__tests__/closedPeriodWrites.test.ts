import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { Express, type RequestHandler } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { createTransactionsRoutes } from '../transactions.js';
import { createTransferRoutes } from '../transfer.js';
import { withTenant } from '../../db/withTenant.js';
import { BudgetService } from '../../services/BudgetService.js';
import { BalanceRebalanceService } from '../../services/BalanceRebalanceService.js';
import { MerchantRuleService } from '../../services/merchants/MerchantRuleService.js';
import { deleteAccount } from '../../services/accounts/AccountService.js';
import { accountRegister } from '../../services/accounts/AccountQueries.js';
import { closedPeriodNamesOfTransactions } from '../../services/budgetPeriods/closedPeriods.js';
import { fixMissingBudgetPeriodItemIds } from '../../services/maintenance/budgetPeriodItemRepair.js';
import { checkRangeUnchanged, deleteRange, previewRangeDeletion } from '../../services/transactions/rangeDeletion.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A closed budget period is read-only, and the server enforces it: every write that would
 * change its budget or one of its transactions, or file a transaction under it, answers 409
 * BUDGET_PERIOD_CLOSED and saves nothing (a write of many rows leaves the closed ones out
 * instead). A transaction's notes, assignee and tags still change. Reopened, everything
 * works again.
 */
describe('Writes to a closed budget period', () => {
  const YEAR = 2019;
  let tenant: TestTenant;
  let app: Express;
  let checking: number;
  let checkingUuid: string;
  let savings: number;
  let groceries: { id: number; uuid: string };
  let dining: { id: number; uuid: string };
  let december: { id: number; uuid: string };
  let january: { id: number; uuid: string };
  let february: { id: number; uuid: string };
  /** In January (closed): an expense, a split one, and the source side of a transfer whose other side is February's. */
  let closedTx: { id: number; uuid: string };
  let closedSplit: { id: number; uuid: string };
  let transferJan: { id: number; uuid: string };
  let transferFeb: { id: number; uuid: string };
  /** In February (open). */
  let openTx: { id: number; uuid: string };
  /** In February (open), split in two: one part filed under January (closed), the other under February. */
  let openParent: { id: number; uuid: string };

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await tenant.pool.query(text, params)).rows[0] as T;
  const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);
  const period = async (year: number, month: number) => {
    const res = await request(app).post('/api/budget-periods').send({ year, month, associate_transactions: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return one<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period WHERE id = $1', [res.body.period_id]);
  };
  const expense = async (day: string, periodId: number | null, amount: number, itemId: number | null = groceries.id) =>
    one<{ id: number; uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, budget_item_id, review_status, status)
       VALUES ($1, $2, $3, 'expense', 'Shop', $4, $5, 'reviewed', 'pending') RETURNING id, uuid`,
      [checking, amount, day, periodId, itemId]
    );
  const row = (id: number) =>
    one<{ amount: string; transaction_date: string; budget_period_id: number | null; budget_item_id: number | null; review_status: string | null; notes: string | null; merchant_id: number | null; assigned_to: number | null }>(
      `SELECT amount, transaction_date::text, budget_period_id, budget_item_id, review_status, notes, merchant_id, assigned_to FROM transactions WHERE id = $1`, [id]
    );
  const periodItemUuid = async (periodId: number, itemId: number) =>
    (await one<{ uuid: string }>('SELECT uuid FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [periodId, itemId])).uuid;
  const periodItemId = async (periodId: number, itemId: number) =>
    (await one<{ id: number }>('SELECT id FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [periodId, itemId])).id;
  const eventCount = async (periodId: number) =>
    (await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM budget_period_transactions bpt JOIN budget_period_items bpi ON bpi.id = bpt.budget_period_item_id WHERE bpi.budget_period_id = $1`,
      [periodId]
    )).n;
  /** The answer is the closed period's refusal, naming January. */
  const expectClosed = (res: request.Response) => {
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject({
      code: 'BUDGET_PERIOD_CLOSED',
      error: 'January 2019 is closed',
      message: "January 2019 is closed, so its budget and its transactions can't be changed. An admin can reopen it from Close-out.",
      budget_period_uuid: january.uuid,
      budget_period_name: 'January 2019',
    });
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Closed period writes');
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

    const account = await one<{ id: number; uuid: string }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Writes checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`
    );
    checking = account.id;
    checkingUuid = account.uuid;
    savings = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Writes savings', 'savings', 'cash', 'Asset') RETURNING id`
    )).id;
    groceries = await one(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Groceries', 'Expense', 'Monthly', 100) RETURNING id, uuid`);
    dining = await one(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Dining', 'Expense', 'Monthly', 100) RETURNING id, uuid`);
    december = await period(2018, 12);
    january = await period(YEAR, 1);
    february = await period(YEAR, 2);

    closedTx = await expense('2019-01-05', january.id, -10);
    closedSplit = await expense('2019-01-06', january.id, -20, null);
    const split = await request(app).post(`/api/transactions/${closedSplit.uuid}/split`).send({
      splits: [
        { amount: -12, budget_item_id: groceries.id, budget_period_id: january.id },
        { amount: -8, budget_item_id: dining.id, budget_period_id: january.id },
      ],
    });
    expect(split.status, JSON.stringify(split.body)).toBe(200);
    const transfer = await request(app).post('/api/transfer').send({
      source_account_id: checking, destination_account_id: savings, amount: 15, transaction_date: '2019-01-10', type: 'transfer', budget_period_id: january.id,
    });
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);
    transferJan = await one('SELECT id, uuid FROM transactions WHERE uuid = $1', [transfer.body.source_transaction_uuid]);
    transferFeb = await one('SELECT id, uuid FROM transactions WHERE uuid = $1', [transfer.body.destination_transaction_uuid]);
    await tenant.pool.query('UPDATE transactions SET budget_period_id = $1 WHERE id = $2', [february.id, transferFeb.id]);
    openTx = await expense('2019-02-05', february.id, -10);
    openParent = await expense('2019-02-01', february.id, -30, null);
    const acrossMonths = await request(app).post(`/api/transactions/${openParent.uuid}/split`).send({
      splits: [
        { amount: -10, budget_item_id: groceries.id, budget_period_id: january.id },
        { amount: -20, budget_item_id: dining.id, budget_period_id: february.id },
      ],
    });
    expect(acrossMonths.status, JSON.stringify(acrossMonths.body)).toBe(200);

    // Periods are closed in order, oldest first: December, then January.
    for (const each of [december, january]) {
      const close = await request(app).post(`/api/budget-periods/${each.uuid}/close`);
      expect(close.status, JSON.stringify(close.body)).toBe(200);
    }
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  describe('its budget', () => {
    it('keeps an item\'s planned amount', async () => {
      const before = await eventCount(january.id);
      expectClosed(await request(app).put(`/api/budgets/period-items/${await periodItemUuid(january.id, groceries.id)}/budget`).send({ amount: 250 }));
      expect(await eventCount(january.id)).toBe(before);
    });

    it('moves no money between its items', async () => {
      const before = await eventCount(january.id);
      expectClosed(await request(app).post(`/api/budget-periods/${january.uuid}/transfer`).send({
        fromBudgetPeriodItemId: await periodItemId(january.id, groceries.id),
        toBudgetPeriodItemId: await periodItemId(january.id, dining.id),
        amount: 5,
      }));
      expect(await eventCount(january.id)).toBe(before);
    });

    it('takes no starting balance (the change is filed in the open period after it), and none is moved into it', async () => {
      const envelope = await one<{ id: number; name: string }>(
        `INSERT INTO budget_items (name, expense_type, type, rollover, default_budget_amount) VALUES ('Gifts', 'Expense', 'Envelope', true, 0) RETURNING id, name`
      );
      await tenant.pool.query(
        'INSERT INTO budget_period_items (budget_period_id, budget_item_id, starting) VALUES ($1, $3, 0), ($2, $3, 0)', [january.id, february.id, envelope.id]
      );
      const service = new BudgetService();
      const before = await eventCount(january.id);
      const februaryBefore = await eventCount(february.id);
      // Dated in January: its event would be January's. January is closed, so the balance is
      // filed in February instead (startingBalanceCorrection.test.ts has the figures).
      const change = await inTenant(() => service.changeStartingBalance({ ...envelope, rollover_starting_balance_date: '2019-01-10' }, 0, 5000, tenant.userId));
      expect(change?.correction).toMatchObject({ amountCents: 5000, closed: { uuid: january.uuid }, filedIn: { uuid: february.uuid } });
      expect(await eventCount(january.id)).toBe(before);
      expect(await eventCount(february.id)).toBe(februaryBefore + 1);

      // Recorded in February (open), it isn't moved to January.
      await expect(inTenant(() => service.moveStartingBalance({ ...envelope, rollover_starting_balance_date: '2019-02-10' }, '2019-01-10', tenant.userId)))
        .rejects.toMatchObject({ status: 409, code: 'BUDGET_PERIOD_CLOSED' });
      expect(await eventCount(january.id)).toBe(before);
      await tenant.pool.query(`UPDATE budget_items SET status = 'archived' WHERE id = $1`, [envelope.id]);
    });

    it("isn't deleted", async () => {
      expectClosed(await request(app).delete(`/api/budget-periods/${january.uuid}`));
    });
  });

  describe('a transaction filed under it', () => {
    it('keeps its amount, day, budget item, period and review status', async () => {
      const before = await row(closedTx.id);
      for (const body of [
        { amount: -11 },
        { transaction_date: '2019-01-07' },
        { budget_item_id: dining.id },
        { review_status: 'needs review' },
        { budget_period_id: february.id },
        { budget_period_id: null },
        { description: 'Renamed' },
        { status: 'cleared' },
      ]) {
        expectClosed(await request(app).put(`/api/transactions/${closedTx.uuid}`).send(body));
      }
      expect(await row(closedTx.id)).toEqual(before);
    });

    it('still takes a note and an assignee, alone or with the form\'s unchanged fields', async () => {
      const notes = await request(app).put(`/api/transactions/${closedTx.uuid}`).send({ notes: 'Receipt in the drawer' });
      expect(notes.status, JSON.stringify(notes.body)).toBe(200);
      const whole = await request(app).put(`/api/transactions/${closedTx.uuid}`).send({
        amount: -10, type: 'expense', transaction_date: '2019-01-05', description: 'Shop', budget_item_id: groceries.id,
        budget_period_id: january.id, review_status: 'reviewed', notes: 'Receipt filed', assigned_to: tenant.userId,
      });
      expect(whole.status, JSON.stringify(whole.body)).toBe(200);
      expect(await row(closedTx.id)).toMatchObject({ notes: 'Receipt filed', assigned_to: tenant.userId, amount: '-10.00', budget_period_id: january.id });
    });

    // Sent back unchanged, the budget item and period aren't written: writing them had the
    // database work the period item out again, on a row the repair leaves alone.
    it('keeps its period item through a whole-form save', async () => {
      const item = await one<{ id: number }>(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Linked late', 'Expense', 'Monthly', 0) RETURNING id`);
      const unlinked = await expense('2019-01-09', january.id, -3, item.id);
      await tenant.pool.query('INSERT INTO budget_period_items (budget_period_id, budget_item_id, starting) VALUES ($1, $2, 0)', [january.id, item.id]);
      const res = await request(app).put(`/api/transactions/${unlinked.uuid}`).send({
        amount: -3, type: 'expense', transaction_date: '2019-01-09', description: 'Shop', budget_item_id: item.id,
        budget_period_id: january.id, review_status: 'reviewed', notes: 'whole form',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await one('SELECT budget_period_item_id, notes FROM transactions WHERE id = $1', [unlinked.id])).toEqual({ budget_period_item_id: null, notes: 'whole form' });
      // With nothing that changes, it answers the transaction as it is.
      const same = await request(app).put(`/api/transactions/${unlinked.uuid}`).send({ amount: -3, budget_period_id: january.id });
      expect(same.status, JSON.stringify(same.body)).toBe(200);
      await tenant.pool.query('DELETE FROM transactions WHERE id = $1', [unlinked.id]);
    });

    it('keeps its splits where they are when a new period takes in its month\'s transactions', async () => {
      // A January transaction dated in March 2019, its splits under no period.
      // One statement: the database checks the splits add up when it commits.
      const parent = await one<{ id: number }>(
        `WITH parent AS (
           INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, review_status, is_split_parent)
           VALUES ($1, -6, '2019-03-05', 'expense', 'Dated ahead', $2, 'reviewed', true) RETURNING id
         ), parts AS (
           INSERT INTO transactions (account_id, amount, transaction_date, type, description, parent_transaction_id, budget_item_id, review_status)
           SELECT $1, part.amount, '2019-03-05', 'expense', 'Part', parent.id, part.item, 'reviewed'
             FROM parent, (VALUES (-2::numeric, $3::int), (-4::numeric, $4::int)) AS part(amount, item)
         )
         SELECT id FROM parent`,
        [checking, january.id, groceries.id, dining.id]
      );
      const loose = await expense('2019-03-06', null, -1);
      const march = await request(app).post('/api/budget-periods').send({ year: YEAR, month: 3 });
      expect(march.status, JSON.stringify(march.body)).toBe(201);
      const periods = await tenant.pool.query('SELECT budget_period_id FROM transactions WHERE parent_transaction_id = $1', [parent.id]);
      expect(periods.rows.map((r) => r.budget_period_id)).toEqual([null, null]);
      expect((await row(loose.id)).budget_period_id).toBe(march.body.period_id);
    });

    it('still takes a tag', async () => {
      const tag = await one<{ uuid: string }>(`INSERT INTO tags (name) VALUES ('Closed month tag') RETURNING uuid`);
      const res = await request(app).post(`/api/transactions/${closedTx.uuid}/tags/${tag.uuid}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });

    it("isn't deleted", async () => {
      expectClosed(await request(app).delete(`/api/transactions/${closedTx.uuid}`));
      expect(await one('SELECT id FROM transactions WHERE id = $1', [closedTx.id])).toEqual({ id: closedTx.id });
    });

    it("isn't split, re-split or unsplit", async () => {
      const splits = { splits: [{ amount: -4, budget_item_id: groceries.id, budget_period_id: february.id }, { amount: -6, budget_item_id: dining.id, budget_period_id: february.id }] };
      expectClosed(await request(app).post(`/api/transactions/${closedTx.uuid}/split`).send(splits));
      expectClosed(await request(app).post(`/api/transactions/${closedSplit.uuid}/split`).send({
        splits: [{ amount: -10, budget_item_id: groceries.id, budget_period_id: february.id }, { amount: -10, budget_item_id: dining.id, budget_period_id: february.id }],
      }));
      expectClosed(await request(app).delete(`/api/transactions/${closedSplit.uuid}/unsplit`));
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM transactions WHERE parent_transaction_id = $1', [closedSplit.id])).n).toBe(2);
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM transactions WHERE parent_transaction_id = $1', [closedTx.id])).n).toBe(0);
    });

    it('keeps a split filed under it when the split transaction itself is in an open period', async () => {
      const parts = (await tenant.pool.query<{ id: number; uuid: string; budget_period_id: number }>(
        'SELECT id, uuid, budget_period_id FROM transactions WHERE parent_transaction_id = $1 ORDER BY amount DESC', [openParent.id]
      )).rows;
      expect(parts.map((part) => part.budget_period_id)).toEqual([january.id, february.id]);
      // The whole transaction changes its parts, January's among them: unsplit, split again, deleted.
      expectClosed(await request(app).delete(`/api/transactions/${openParent.uuid}/unsplit`));
      expectClosed(await request(app).post(`/api/transactions/${openParent.uuid}/split`).send({
        splits: [{ amount: -15, budget_item_id: groceries.id, budget_period_id: february.id }, { amount: -15, budget_item_id: dining.id, budget_period_id: february.id }],
      }));
      expectClosed(await request(app).delete(`/api/transactions/${openParent.uuid}`));
      expectClosed(await request(app).put('/api/transactions/bulk').send({ transactionUuids: [openParent.uuid], updates: { budget_period_id: december.id } }));
      // January's part keeps its budget item; and so does February's, whose transaction reaches into January.
      expectClosed(await request(app).put(`/api/transactions/${parts[0].uuid}`).send({ budget_item_id: dining.id }));
      expectClosed(await request(app).put(`/api/transactions/${parts[1].uuid}`).send({ budget_item_id: groceries.id }));
      const after = (await tenant.pool.query<{ amount: string; budget_item_id: number; budget_period_id: number }>(
        'SELECT amount, budget_item_id, budget_period_id FROM transactions WHERE parent_transaction_id = $1 ORDER BY amount DESC', [openParent.id]
      )).rows;
      expect(after).toEqual([
        { amount: '-10.00', budget_item_id: groceries.id, budget_period_id: january.id },
        { amount: '-20.00', budget_item_id: dining.id, budget_period_id: february.id },
      ]);
    });

    it("isn't changed by a bulk edit, which saves none of its rows", async () => {
      expectClosed(await request(app).put('/api/transactions/bulk').send({
        transactionUuids: [openTx.uuid, closedTx.uuid], updates: { review_status: 'needs review' },
      }));
      expect((await row(openTx.id)).review_status).toBe('reviewed');
      expect((await row(closedTx.id)).review_status).toBe('reviewed');

      // Who it is assigned to isn't part of the closed month.
      const assigned = await request(app).put('/api/transactions/bulk').send({ transactionUuids: [closedTx.uuid], updates: { assigned_to: tenant.userId } });
      expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    });

    it('keeps the other side of its transfer, filed under an open period, from changing or being deleted', async () => {
      expectClosed(await request(app).put(`/api/transactions/${transferFeb.uuid}`).send({ amount: 16 }));
      expectClosed(await request(app).delete(`/api/transactions/${transferFeb.uuid}`));
      expectClosed(await request(app).delete(`/api/transactions/${transferJan.uuid}`));
      expect((await row(transferJan.id)).amount).toBe('-15.00');
      expect((await row(transferFeb.id)).amount).toBe('15.00');
    });

    it('keeps its merchant when a rule is applied to many rows, which carries on with the others', async () => {
      const merchant = await one<{ id: number; uuid: string }>(`INSERT INTO merchants (name) VALUES ('Closed month shop') RETURNING id, uuid`);
      const result = await inTenant(() => new MerchantRuleService().apply(merchant.uuid, [closedTx.id, openTx.id]));
      expect(result).toMatchObject({ updatedCount: 1, skippedClosedCount: 1 });
      expect((await row(closedTx.id)).merchant_id).toBeNull();
      expect((await row(openTx.id)).merchant_id).toBe(merchant.id);
    });

    it("isn't deleted by Delete Transactions: the preview refuses the range", async () => {
      await expect(inTenant(() => previewRangeDeletion({ dateFrom: '2019-01-01', dateTo: '2019-02-28', excludeBudgetPeriod: false })))
        .rejects.toMatchObject({ status: 409, code: 'BUDGET_PERIOD_CLOSED' });
      // A range without it previews.
      await expect(inTenant(() => previewRangeDeletion({ dateFrom: '2019-02-02', dateTo: '2019-02-28', excludeBudgetPeriod: false })))
        .resolves.toMatchObject({ selectionKey: expect.any(String) });
    });

    it('is left without its period item by the repair, which fixes the open ones', async () => {
      const item = await one<{ id: number }>(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Late item', 'Expense', 'Monthly', 0) RETURNING id`);
      const closed = await expense('2019-01-20', january.id, -1, item.id);
      const open = await expense('2019-02-20', february.id, -1, item.id);
      await tenant.pool.query(
        'INSERT INTO budget_period_items (budget_period_id, budget_item_id, starting) VALUES ($1, $3, 0), ($2, $3, 0)', [january.id, february.id, item.id]
      );
      const result = await inTenant(() => fixMissingBudgetPeriodItemIds());
      expect(result).toEqual({ updated: 1, errors: 0 });
      const links = async (id: number) => (await one<{ budget_period_item_id: number | null }>('SELECT budget_period_item_id FROM transactions WHERE id = $1', [id])).budget_period_item_id;
      expect(await links(closed.id)).toBeNull();
      expect(await links(open.id)).toBe(await periodItemId(february.id, item.id));
    });

    it('keeps an opening balance filed under it: its account is not deleted', async () => {
      const account = await one<{ id: number; uuid: string }>(
        `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Opened in January', 'checking', 'cash', 'Asset') RETURNING id, uuid`
      );
      // Filed under January before it closed (written as the owner would have left it).
      await tenant.pool.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, review_status)
         VALUES ($1, 100, '2019-01-02', 'starting balance', 'Starting Balance', $2, 'reviewed')`,
        [account.id, january.id]
      );
      await expect(inTenant(() => deleteAccount(account.uuid))).rejects.toMatchObject({ status: 409, code: 'BUDGET_PERIOD_CLOSED' });
      expect(await one('SELECT id FROM accounts WHERE id = $1', [account.id])).toEqual({ id: account.id });
    });
  });

  describe('filing a transaction under it', () => {
    it('refuses a new transaction, named by id or by uuid', async () => {
      const base = { account_uuid: checkingUuid, amount: -3, transaction_date: '2019-01-15', type: 'expense', description: 'Late' };
      expectClosed(await request(app).post('/api/transactions').send({ ...base, budget_period_id: january.id }));
      expectClosed(await request(app).post('/api/transactions').send({ ...base, budget_period_uuid: january.uuid }));
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM transactions WHERE description = 'Late'`)).n).toBe(0);

      // Of its days but under no period, or under an open one, it is saved.
      const loose = await request(app).post('/api/transactions').send(base);
      expect(loose.status, JSON.stringify(loose.body)).toBe(201);
      expect(loose.body.transaction.budget_period_id).toBeNull();
    });

    it('refuses to move a transaction into it: an edit, a bulk edit, a split', async () => {
      expectClosed(await request(app).put(`/api/transactions/${openTx.uuid}`).send({ budget_period_id: january.id }));
      expectClosed(await request(app).put('/api/transactions/bulk').send({ transactionUuids: [openTx.uuid], updates: { budget_period_id: january.id } }));
      expectClosed(await request(app).post(`/api/transactions/${openTx.uuid}/split`).send({
        splits: [{ amount: -4, budget_item_id: groceries.id, budget_period_id: january.id }, { amount: -6, budget_item_id: dining.id, budget_period_id: february.id }],
      }));
      expect((await row(openTx.id)).budget_period_id).toBe(february.id);
    });

    // What the MCP accept_task tool sends: the budget item, the period and "reviewed" in one PUT.
    it('refuses a classification that names it, as the MCP tools send one', async () => {
      const task = await one<{ id: number; uuid: string }>(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, review_status)
         VALUES ($1, -7, '2019-01-22', 'expense', 'Imported late', 'needs review') RETURNING id, uuid`,
        [checking]
      );
      expectClosed(await request(app).put(`/api/transactions/${task.uuid}`).send({
        budget_item_id: groceries.id, budget_period_id: january.id, review_status: 'reviewed',
      }));
      expect(await row(task.id)).toMatchObject({ budget_period_id: null, budget_item_id: null, review_status: 'needs review' });

      // Filed under an open period instead, it is accepted.
      const accepted = await request(app).put(`/api/transactions/${task.uuid}`).send({
        budget_item_id: groceries.id, budget_period_id: february.id, review_status: 'reviewed',
      });
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    });

    it('refuses a transfer filed under it, and a balance moved out of it or into it', async () => {
      expectClosed(await request(app).post('/api/transfer').send({
        source_account_id: checking, destination_account_id: savings, amount: 5, transaction_date: '2019-01-11', type: 'transfer', budget_period_uuid: january.uuid,
      }));
      // Out of January (to February), and out of December, closed before it (into January).
      expectClosed(await request(app).post('/api/transfer/period').send({ account_uuid: checkingUuid, source_period_uuid: january.uuid, amount: 5 }));
      const fromDecember = await request(app).post('/api/transfer/period').send({ account_uuid: checkingUuid, source_period_uuid: december.uuid, amount: 5 });
      expect(fromDecember.status, JSON.stringify(fromDecember.body)).toBe(409);
      expect(fromDecember.body.code).toBe('BUDGET_PERIOD_CLOSED');
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM transactions WHERE transaction_date = '2019-01-11'`)).n).toBe(0);
    });

    it('fails that row of a bulk create, and creates the others', async () => {
      const rows = [
        { account_uuid: checkingUuid, amount: -2, transaction_date: '2019-01-25', type: 'expense', description: 'Bulk closed', budget_period_uuid: january.uuid },
        { account_uuid: checkingUuid, amount: -2, transaction_date: '2019-02-25', type: 'expense', description: 'Bulk open', budget_period_uuid: february.uuid },
      ];
      const dry = await request(app).post('/api/transactions/bulk').send({ transactions: rows, dry_run: true });
      expect(dry.body).toMatchObject({ created: 1, failed: 1 });
      const res = await request(app).post('/api/transactions/bulk').send({ transactions: rows });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ created: 1, failed: 1 });
      expect(res.body.results[0]).toMatchObject({ index: 0, status: 'failed', reason: 'budget period January 2019 is closed (an admin can reopen it)' });
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM transactions WHERE description = 'Bulk closed'`)).n).toBe(0);
    });

    it('files a balance adjustment under no period instead', async () => {
      const { uuid } = await inTenant(() => new BalanceRebalanceService().createBalanceAdjustmentTransaction(checking, 1, 100, january.id));
      expect((await one<{ budget_period_id: number | null }>('SELECT budget_period_id FROM transactions WHERE uuid = $1', [uuid])).budget_period_id).toBeNull();
      const open = await inTenant(() => new BalanceRebalanceService().createBalanceAdjustmentTransaction(checking, 1, 100, february.id));
      expect((await one<{ budget_period_id: number | null }>('SELECT budget_period_id FROM transactions WHERE uuid = $1', [open.uuid])).budget_period_id).toBe(february.id);
    });
  });

  it('counts what needs review in a closed month, and lists it', async () => {
    const before = (await request(app).get('/api/budget-periods/closed-review-count')).body.count as number;
    // Of January's days and filed under none (what a sync brings in after the close), and one
    // filed under January that a sync put up for review; February's doesn't count.
    const loose = await one<{ uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, review_status)
       VALUES ($1, -9, '2019-01-28', 'expense', 'After the close', 'needs review') RETURNING uuid`,
      [checking]
    );
    const flagged = await one<{ uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, review_status, budget_period_id)
       VALUES ($1, -9, '2019-01-29', 'expense', 'Flagged by a sync', 'needs review', $2) RETURNING uuid`,
      [checking, january.id]
    );
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, review_status, budget_period_id)
       VALUES ($1, -9, '2019-02-27', 'expense', 'Open month task', 'needs review', $2)`,
      [checking, february.id]
    );
    const res = await request(app).get('/api/budget-periods/closed-review-count');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ count: before + 2 });

    const list = await request(app).get('/api/transactions/paginated?review_status=needs%20review&closed_period=true&limit=200');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const uuids = (list.body.transactions as { uuid: string; description: string }[]).map((t) => t.uuid);
    expect(uuids).toEqual(expect.arrayContaining([loose.uuid, flagged.uuid]));
    expect((list.body.transactions as { description: string }[]).some((t) => t.description === 'Open month task')).toBe(false);
    expect(list.body.pagination.total).toBe(before + 2);
  });

  // The lists say which rows are locked, from the definition the writes refuse by, so a page
  // can show the lock before the click instead of the refusal after it.
  it('marks the rows a closed period locks in the lists, and only those', async () => {
    const page = await request(app).get('/api/transactions/paginated?limit=200');
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    const paged = new Map((page.body.transactions as { uuid: string; closed_period_name: string | null }[]).map((t) => [t.uuid, t.closed_period_name]));
    // Its own period; its splits'; the other side of its transfer's; one split of an open
    // month's transaction.
    for (const locked of [closedTx, closedSplit, transferJan, transferFeb, openParent]) {
      expect(paged.get(locked.uuid), locked.uuid).toBe('January 2019');
    }
    expect(paged.get(openTx.uuid)).toBeNull();
    // Dated in January but filed under no period: nothing refuses a change to it.
    const loose = await one<{ uuid: string }>(`SELECT uuid FROM transactions WHERE description = 'After the close'`);
    expect(paged.get(loose.uuid)).toBeNull();

    // The flag is the refusal's: each row marked answers 409 to a review change, the others save.
    for (const [uuid, name] of paged) {
      const stored = await one<{ review_status: string }>('SELECT review_status FROM transactions WHERE uuid = $1', [uuid]);
      const res = await request(app).put(`/api/transactions/${uuid}`).send({ review_status: stored.review_status === 'flagged' ? 'reviewed' : 'flagged' });
      expect({ uuid, name, status: res.status }).toEqual({ uuid, name, status: name === null ? 200 : 409 });
      if (name === null) await tenant.pool.query('UPDATE transactions SET review_status = $1 WHERE uuid = $2', [stored.review_status, uuid]);
    }

    // The plain list, with the splits: the February part of the split transaction is locked
    // with it (its other part is January's).
    const list = await request(app).get('/api/transactions?include_children=true');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const listed = list.body as { id: number; uuid: string; parent_transaction_id: number | null; closed_period_name: string | null }[];
    expect(listed.find((t) => t.uuid === closedTx.uuid)?.closed_period_name).toBe('January 2019');
    expect(listed.find((t) => t.uuid === openTx.uuid)?.closed_period_name).toBeNull();
    const parts = listed.filter((t) => t.parent_transaction_id === openParent.id);
    expect(parts).toHaveLength(2);
    expect(parts.map((t) => t.closed_period_name)).toEqual(['January 2019', 'January 2019']);

    // An account's register.
    const register = await inTenant(() => accountRegister(checkingUuid, {}, { page: 1, limit: 200, offset: 0 }));
    const registered = new Map(register.transactions.map((t) => [t.uuid, t.closed_period_name]));
    expect(registered.get(closedTx.uuid)).toBe('January 2019');
    expect(registered.get(transferJan.uuid)).toBe('January 2019');
    expect(registered.get(openTx.uuid)).toBeNull();

    // One transaction's own answer says the same: the open-month side of a transfer is locked
    // by its other side, which its own period doesn't show.
    for (const [tx, name] of [[closedTx, 'January 2019'], [transferFeb, 'January 2019'], [openTx, null]] as const) {
      const detail = await request(app).get(`/api/transactions/${tx.uuid}`);
      expect(detail.status, JSON.stringify(detail.body)).toBe(200);
      expect(detail.body.closed_period_name).toBe(name);
    }

    expect(await inTenant(() => closedPeriodNamesOfTransactions([]))).toEqual(new Map());
  });

  it('takes every one of these writes again once an admin reopens it', async () => {
    const reopen = await request(app).post(`/api/budget-periods/${january.uuid}/reopen`);
    expect(reopen.status, JSON.stringify(reopen.body)).toBe(200);

    expect((await request(app).put(`/api/budgets/period-items/${await periodItemUuid(january.id, groceries.id)}/budget`).send({ amount: 250 })).status).toBe(200);
    expect((await request(app).put(`/api/transactions/${closedTx.uuid}`).send({ amount: -11 })).status).toBe(200);
    expect((await row(closedTx.id)).amount).toBe('-11.00');
    expect((await request(app).delete(`/api/transactions/${closedSplit.uuid}/unsplit`)).status).toBe(200);
    const created = await request(app).post('/api/transactions').send({
      account_uuid: checkingUuid, amount: -3, transaction_date: '2019-01-15', type: 'expense', description: 'Reopened', budget_period_id: january.id,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await request(app).delete(`/api/transactions/${transferFeb.uuid}`)).status).toBe(200);
    expect((await request(app).get('/api/budget-periods/closed-review-count')).body).toEqual({ count: 0 });
  });

  it('keeps the transactions of a month closed between a deletion\'s preview and the deletion', async () => {
    // January is open again (the test above): a deletion of one of its days is previewed and checked ...
    const range = { dateFrom: '2019-01-15', dateTo: '2019-01-15', excludeBudgetPeriod: false };
    const preview = await inTenant(() => previewRangeDeletion(range));
    expect(preview.count).toBeGreaterThan(0);
    const candidates = await checkRangeUnchanged(tenant.tenantId, range, preview.selectionKey);
    // ... and the month is closed before it deletes (the preview's key doesn't change with that).
    await tenant.pool.query('UPDATE budget_period SET closed_at = CURRENT_TIMESTAMP WHERE id = $1', [january.id]);
    await expect(deleteRange(tenant.tenantId, range, preview.selectionKey, candidates))
      .rejects.toMatchObject({ status: 409, code: 'BUDGET_PERIOD_CLOSED' });
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM transactions WHERE description = 'Reopened'`)).n).toBe(1);
  });
});
