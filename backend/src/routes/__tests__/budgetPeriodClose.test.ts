import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express, type RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Closing a budget period, and reopening it. A member closes a period once every close-out
 * check is done and its last day has passed; the server works the checks out itself and
 * refuses otherwise (409, naming what is left). Only an admin of the ledger reopens it.
 * A period of another ledger is not found.
 */
describe('Closing and reopening a budget period', () => {
  // Long past, so every period here has ended.
  const YEAR = 2019;
  let tenant: TestTenant;
  let other: TestTenant;
  let app: Express;
  let memberApp: Express;
  let otherApp: Express;
  let checking: number;
  let groceries: number;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await tenant.pool.query(text, params)).rows[0] as T;

  /** The app as routes.ts mounts it, with the caller an admin of the ledger or not (requireTenantMember sets req.tenant). */
  const mount = (t: TestTenant, isAdmin: boolean): Express => {
    const mounted = express();
    mounted.use(express.json());
    const asMember: RequestHandler = (req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: t.tenantId, isAdmin };
      next();
    };
    mounted.use(asMember);
    mounted.use(t.context());
    mounted.use('/api/budget-periods', createBudgetPeriodRoutes());
    mounted.use('/api/budgets', createBudgetRoutes());
    return mounted;
  };

  /** A period for `month`, with Groceries budgeted 100 in it: its id and uuid. */
  const period = async (month: number) => {
    const res = await request(app).post('/api/budget-periods').send({ year: YEAR, month, associate_transactions: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return one<{ id: number; uuid: string; name: string }>('SELECT id, uuid, name FROM budget_period WHERE id = $1', [res.body.period_id]);
  };
  const periodItem = async (periodId: number, itemId: number) =>
    (await one<{ id: number }>('SELECT id FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [periodId, itemId])).id;
  /** A reviewed expense on Groceries in the period. */
  const spend = async (month: number, periodId: number | null, amount: number, fields: { review?: string; account?: number; item?: number | null } = {}) =>
    (await one<{ id: number; uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, budget_item_id, review_status)
       VALUES ($1, $2, make_date($3, $4, 5), 'expense', 'Shop', $5, $6, $7) RETURNING id, uuid`,
      [fields.account ?? checking, amount, YEAR, month, periodId, fields.item === undefined ? groceries : fields.item, fields.review ?? 'reviewed']
    ));
  const status = async (uuid: string, as: Express = app) => request(as).get(`/api/budget-periods/${uuid}/close-out`);
  const closedAt = async (id: number) => (await one<{ closed_at: Date | null }>('SELECT closed_at FROM budget_period WHERE id = $1', [id])).closed_at;

  beforeAll(async () => {
    tenant = await createTestTenant('Budget period close');
    other = await createTestTenant('Budget period close, another ledger');
    checking = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Close checking', 'checking', 'cash', 'Asset') RETURNING id`
    )).id;
    groceries = (await one<{ id: number }>(
      `INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Groceries', 'Expense', 'Monthly', 100) RETURNING id`
    )).id;
    app = mount(tenant, true);
    memberApp = mount(tenant, false);
    otherApp = mount(other, true);
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  // Periods are closed in order (budgetPeriodCloseOrder.test.ts), and each test here is about
  // one month's own checks: the ended months the tests before it left open are closed first,
  // as an admin's "close all earlier months" leaves them, so its month is the next to close.
  beforeEach(async () => {
    await tenant.pool.query(
      `UPDATE budget_period SET closed_at = now(), closed_unchecked = true WHERE closed_at IS NULL AND end_date < app_today()`
    );
  });

  it('closes a period whose checks are done, as a member, and says who closed it', async () => {
    const january = await period(1);
    await spend(1, january.id, -40);

    const before = await status(january.uuid, memberApp);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect(before.body).toMatchObject({
      closed: false,
      ended: true,
      steps_complete: true,
      can_close: true,
      can_reopen: false,
      blockers: [],
      steps: [
        { key: 'statement', title: 'Review statement', complete: true, note: 'Nothing overspent' },
        { key: 'accounts', title: 'Balance accounts', complete: true, note: 'No zero-balance accounts' },
        { key: 'envelopes', title: 'Reconcile envelopes', complete: true, note: 'No envelope account' },
      ],
    });

    const res = await request(memberApp).post(`/api/budget-periods/${january.uuid}/close`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ closed: true, can_close: false, can_reopen: false, blockers: [] });
    expect(res.body.period.closed_at).toEqual(expect.any(String));
    expect(res.body.period.closed_by_name).toEqual(expect.any(String));
    const row = await one<{ closed_at: Date | null; closed_by: number | null }>('SELECT closed_at, closed_by FROM budget_period WHERE id = $1', [january.id]);
    expect(row.closed_at).toBeInstanceOf(Date);
    expect(row.closed_by).toBe(tenant.userId);

    // Closing it again changes nothing: it keeps when it was closed.
    const again = await request(memberApp).post(`/api/budget-periods/${january.uuid}/close`);
    expect(again.status).toBe(200);
    expect(await closedAt(january.id)).toEqual(row.closed_at);
    // An admin is told they may reopen it.
    expect((await status(january.uuid)).body).toMatchObject({ closed: true, can_reopen: true });
  });

  it('refuses to close a period with an overspent item, naming the step, and closes nothing', async () => {
    const february = await period(2);
    await spend(2, february.id, -140);

    const before = await status(february.uuid);
    expect(before.body).toMatchObject({
      can_close: false,
      steps_complete: false,
      blockers: ['Review statement: 1 item overspent'],
    });
    const res = await request(app).post(`/api/budget-periods/${february.uuid}/close`);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject({
      code: 'CLOSE_OUT_INCOMPLETE',
      unmet_steps: [{ key: 'statement', title: 'Review statement', complete: false, note: '1 item overspent' }],
    });
    expect(res.body.message).toContain("February 2019 can't be closed yet");
    expect(await closedAt(february.id)).toBeNull();
  });

  it('refuses to close a period that has a transaction to review: one filed under it, or one of its days filed under none', async () => {
    const march = await period(3);
    const filed = await spend(3, march.id, -10, { review: 'needs review' });
    const res = await request(app).post(`/api/budget-periods/${march.uuid}/close`);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject({
      code: 'CLOSE_OUT_INCOMPLETE',
      unmet_steps: [{ key: 'statement', note: '1 transaction to review' }],
    });

    await tenant.pool.query(`UPDATE transactions SET review_status = 'reviewed' WHERE id = $1`, [filed.id]);
    const loose = await spend(3, null, -5, { review: 'needs review', item: null });
    expect((await status(march.uuid)).body.blockers).toEqual(['Review statement: 1 transaction to review']);
    expect((await request(app).post(`/api/budget-periods/${march.uuid}/close`)).status).toBe(409);

    await tenant.pool.query(`UPDATE transactions SET review_status = 'reviewed' WHERE id = $1`, [loose.id]);
    expect((await request(app).post(`/api/budget-periods/${march.uuid}/close`)).status).toBe(200);
    expect(await closedAt(march.id)).toBeInstanceOf(Date);
  });

  it('refuses to close a period with no budget items', async () => {
    const empty = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
       VALUES ('April 2019', 'April', 4, $1, make_date($1, 4, 1), make_date($1, 4, 30)) RETURNING id, uuid`,
      [YEAR]
    );
    const res = await request(app).post(`/api/budget-periods/${empty.uuid}/close`);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject({ code: 'CLOSE_OUT_INCOMPLETE', unmet_steps: [{ key: 'statement', note: 'No budget items this period' }] });
    expect(await closedAt(empty.id)).toBeNull();
  });

  it('refuses to close a period while a zero-balance account is off, and closes it once it is balanced', async () => {
    const may = await period(5);
    const clearing = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type, require_zero_balance)
       VALUES ('Clearing', 'checking', 'cash', 'Asset', true) RETURNING id`
    )).id;
    try {
      await spend(5, may.id, -12, { account: clearing, item: null });
      const res = await request(app).post(`/api/budget-periods/${may.uuid}/close`);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body).toMatchObject({
        code: 'CLOSE_OUT_INCOMPLETE',
        unmet_steps: [{ key: 'accounts', title: 'Balance accounts', note: '0 of 1 balanced' }],
      });
      expect(await closedAt(may.id)).toBeNull();

      await tenant.pool.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, review_status)
         VALUES ($1, 12, make_date($2, 5, 6), 'transfer', 'Back', $3, 'reviewed')`,
        [clearing, YEAR, may.id]
      );
      expect((await status(may.uuid)).body.steps[1]).toMatchObject({ complete: true, note: '1 of 1 balanced' });
      expect((await request(app).post(`/api/budget-periods/${may.uuid}/close`)).status).toBe(200);
    } finally {
      // Not a zero-balance account for the tests after this one.
      await tenant.pool.query('UPDATE accounts SET require_zero_balance = false WHERE id = $1', [clearing]);
    }
  });

  it("refuses to close a period while the envelope account doesn't hold what the envelopes say", async () => {
    const june = await period(6);
    const envelopes = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type, is_envelope_account)
       VALUES ('Envelopes', 'savings', 'cash', 'Asset', true) RETURNING id`
    )).id;
    const vacation = (await one<{ id: number }>(
      `INSERT INTO budget_items (name, expense_type, type, rollover, default_budget_amount)
       VALUES ('Vacation', 'Expense', 'Envelope', true, 0) RETURNING id`
    )).id;
    try {
      const vacationItem = (await one<{ id: number }>(
        'INSERT INTO budget_period_items (budget_period_id, budget_item_id, starting) VALUES ($1, $2, 0) RETURNING id', [june.id, vacation]
      )).id;
      await tenant.pool.query(
        `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
         VALUES ($1, $2, 'add', 'budget_update', 50)`,
        [vacationItem, vacation]
      );
      const res = await request(app).post(`/api/budget-periods/${june.uuid}/close`);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code).toBe('CLOSE_OUT_INCOMPLETE');
      expect(res.body.unmet_steps).toHaveLength(1);
      expect(res.body.unmet_steps[0]).toMatchObject({ key: 'envelopes', title: 'Reconcile envelopes', complete: false });
      expect(res.body.unmet_steps[0].note).toMatch(/50\.00 variance$/);
      expect(await closedAt(june.id)).toBeNull();

      // The money arrives in the envelope account: balanced.
      await tenant.pool.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, review_status)
         VALUES ($1, 50, make_date($2, 6, 7), 'transfer', 'Fund', $3, 'reviewed')`,
        [envelopes, YEAR, june.id]
      );
      expect((await status(june.uuid)).body.steps[2]).toMatchObject({ key: 'envelopes', complete: true, note: 'Balanced' });
      expect((await request(app).post(`/api/budget-periods/${june.uuid}/close`)).status).toBe(200);
    } finally {
      await tenant.pool.query('UPDATE accounts SET is_envelope_account = false WHERE id = $1', [envelopes]);
      await tenant.pool.query(`UPDATE budget_items SET status = 'archived' WHERE id = $1`, [vacation]);
    }
  });

  it("refuses to close a period whose last day hasn't passed", async () => {
    const today = (await one<{ today: string }>(`SELECT app_today()::text AS today`)).today;
    const [year, month] = today.split('-').map(Number) as [number, number];
    const res = await request(app).post('/api/budget-periods').send({ year, month, associate_transactions: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const current = await one<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period WHERE id = $1', [res.body.period_id]);

    const before = await status(current.uuid);
    expect(before.body).toMatchObject({ ended: false, steps_complete: true, can_close: false });
    expect(before.body.blockers).toHaveLength(1);
    expect(before.body.blockers[0]).toContain("hasn't ended yet");

    const close = await request(app).post(`/api/budget-periods/${current.uuid}/close`);
    expect(close.status, JSON.stringify(close.body)).toBe(409);
    expect(close.body.code).toBe('BUDGET_PERIOD_NOT_ENDED');
    expect(await closedAt(current.id)).toBeNull();
  });

  it('lets only an admin reopen a closed period, and records who did', async () => {
    const july = await period(7);
    expect((await request(memberApp).post(`/api/budget-periods/${july.uuid}/close`)).status).toBe(200);

    const refused = await request(memberApp).post(`/api/budget-periods/${july.uuid}/reopen`);
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(refused.body.code).toBe('TENANT_ADMIN_REQUIRED');
    expect(await closedAt(july.id)).toBeInstanceOf(Date);

    const res = await request(app).post(`/api/budget-periods/${july.uuid}/reopen`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ closed: false, can_close: true, can_reopen: false });
    expect(res.body.period.closed_at).toBeNull();
    expect(res.body.period.reopened_at).toEqual(expect.any(String));
    const row = await one<{ closed_at: Date | null; closed_by: number | null; reopened_at: Date | null; reopened_by: number | null }>(
      'SELECT closed_at, closed_by, reopened_at, reopened_by FROM budget_period WHERE id = $1', [july.id]
    );
    expect(row).toMatchObject({ closed_at: null, closed_by: null, reopened_by: tenant.userId });
    expect(row.reopened_at).toBeInstanceOf(Date);

    // Open again, its budget changes; closing it again checks the steps again.
    const item = await one<{ uuid: string }>('SELECT uuid FROM budget_period_items WHERE id = $1', [await periodItem(july.id, groceries)]);
    expect((await request(app).put(`/api/budgets/period-items/${item.uuid}/budget`).send({ amount: 10 })).status).toBe(200);
    await spend(7, july.id, -30);
    const again = await request(app).post(`/api/budget-periods/${july.uuid}/close`);
    expect(again.status, JSON.stringify(again.body)).toBe(409);
    expect(again.body).toMatchObject({ code: 'CLOSE_OUT_INCOMPLETE', unmet_steps: [{ key: 'statement', note: '1 item overspent' }] });
    // The last reopening is kept through a later close.
    expect((await request(app).put(`/api/budgets/period-items/${item.uuid}/budget`).send({ amount: 100 })).status).toBe(200);
    expect((await request(app).post(`/api/budget-periods/${july.uuid}/close`)).status).toBe(200);
    expect((await one<{ reopened_by: number | null }>('SELECT reopened_by FROM budget_period WHERE id = $1', [july.id])).reopened_by).toBe(tenant.userId);
  });

  it("doesn't find another ledger's period: not its checks, nor to close or reopen it", async () => {
    const august = await period(8);
    for (const call of [
      request(otherApp).get(`/api/budget-periods/${august.uuid}/close-out`),
      request(otherApp).post(`/api/budget-periods/${august.uuid}/close`),
      request(otherApp).post(`/api/budget-periods/${august.uuid}/reopen`),
    ]) {
      const res = await call;
      expect(res.status, JSON.stringify(res.body)).toBe(404);
    }
    expect(await closedAt(august.id)).toBeNull();
  });

  it('keeps a closed period: it is not deleted, and it can still be archived and restored', async () => {
    const september = await period(9);
    expect((await request(app).post(`/api/budget-periods/${september.uuid}/close`)).status).toBe(200);

    const del = await request(app).delete(`/api/budget-periods/${september.uuid}`);
    expect(del.status, JSON.stringify(del.body)).toBe(409);
    expect(del.body).toMatchObject({ code: 'BUDGET_PERIOD_CLOSED', budget_period_uuid: september.uuid });
    expect(await one('SELECT id FROM budget_period WHERE id = $1', [september.id])).toEqual({ id: september.id });

    expect((await request(app).post(`/api/budget-periods/${september.uuid}/archive`)).status).toBe(200);
    expect((await request(app).post(`/api/budget-periods/${september.uuid}/restore`)).status).toBe(200);
    expect(await closedAt(september.id)).toBeInstanceOf(Date);
  });

  it('lists only the open periods with ?open=true, and says which are closed otherwise', async () => {
    const october = await period(10);
    const november = await period(11);
    const december = await period(12);
    expect((await request(app).post(`/api/budget-periods/${october.uuid}/close`)).status).toBe(200);
    expect((await request(app).post(`/api/budget-periods/${november.uuid}/archive`)).status).toBe(200);

    const all = await request(app).get('/api/budgets/periods');
    const byUuid = new Map((all.body as { uuid: string; closed_at: string | null }[]).map((p) => [p.uuid, p]));
    expect(byUuid.get(october.uuid)?.closed_at).toEqual(expect.any(String));
    expect(byUuid.get(december.uuid)?.closed_at).toBeNull();

    const open = await request(app).get('/api/budgets/periods?open=true');
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    const openUuids = (open.body as { uuid: string }[]).map((p) => p.uuid);
    expect(openUuids).toContain(december.uuid);
    expect(openUuids).not.toContain(october.uuid);
    expect(openUuids).not.toContain(november.uuid);
    expect((open.body as { closed_at: string | null; archived_at: string | null }[]).every((p) => p.closed_at === null && p.archived_at === null)).toBe(true);

    const managed = await request(app).get('/api/budget-periods/management?open=true');
    const managedUuids = (managed.body.periods as { uuid: string }[]).map((p) => p.uuid);
    expect(managedUuids).toContain(december.uuid);
    expect(managedUuids).not.toContain(october.uuid);
    const everything = await request(app).get('/api/budget-periods/management');
    expect((everything.body.periods as { uuid: string; closed_at: string | null }[]).find((p) => p.uuid === october.uuid)?.closed_at).toEqual(expect.any(String));

    expect((await request(app).get('/api/budgets/periods?open=maybe')).status).toBe(400);
  });

  // A write under way when the close starts: the close waits for it, then counts what it wrote.
  it('waits for a write to the period that is under way, then checks the steps with it', async () => {
    const other2020 = await request(app).post('/api/budget-periods').send({ year: 2020, month: 1, associate_transactions: false });
    const target = await one<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period WHERE id = $1', [other2020.body.period_id]);
    const writer: PoolClient = await tenant.pool.connect();
    let closing: Promise<request.Response> | undefined;
    try {
      await writer.query('BEGIN');
      const writerPid = (await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      // As a write through the services does: the period's row FOR SHARE, then the row.
      await writer.query('SELECT id FROM budget_period WHERE id = $1 FOR SHARE', [target.id]);
      await writer.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, budget_item_id, review_status)
         VALUES ($1, -500, '2020-01-05', 'expense', 'Late', $2, $3, 'reviewed')`,
        [checking, target.id, groceries]
      );
      closing = request(app).post(`/api/budget-periods/${target.uuid}/close`).then((r) => r);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const waiting = await tenant.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [writerPid]);
        if ((waiting.rowCount ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error('the close never waited for the write');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      writer.release();
    }
    const res = await closing!;
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject({ code: 'CLOSE_OUT_INCOMPLETE', unmet_steps: [{ key: 'statement', note: '1 item overspent' }] });
    expect(await closedAt(target.id)).toBeNull();
  });
});
