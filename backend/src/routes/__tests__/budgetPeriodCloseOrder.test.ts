import { describe, it, expect, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { Express, type RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { createTransactionsRoutes } from '../transactions.js';
import { withTenant } from '../../db/withTenant.js';
import { BudgetService } from '../../services/BudgetService.js';
import { BudgetItemMatcher } from '../../services/BudgetItemMatcher.js';
import { BudgetPeriodResolver } from '../../services/import/BudgetPeriodResolver.js';
import { MerchantMatcher } from '../../services/import/MerchantMatcher.js';
import { TransactionImporter } from '../../services/import/TransactionImporter.js';
import type { SimplefinTransaction } from '../../services/import/types.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Budget periods are closed in order, oldest first, and reopened newest first: the closed
 * periods of a ledger are always the first ones of its timeline, so no period that can be
 * written comes before a closed one (an envelope's balance runs on from month to month, and a
 * write in an earlier open month would change a closed one's figures). An admin may close
 * every earlier month as it is, without its checks. Each test has a ledger of its own: the
 * order is the whole ledger's.
 */
describe('The order budget periods are closed and reopened in', () => {
  const YEAR = 2019;
  const households: TestTenant[] = [];

  interface Household {
    tenant: TestTenant;
    /** As an admin of the ledger, and as a member who isn't one. */
    app: Express;
    memberApp: Express;
    checking: { id: number; uuid: string };
    groceries: { id: number; uuid: string };
    vacation: { id: number; uuid: string };
    one: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T>;
    many: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
    /** The month's period, made through the route (2019 unless a year is given). */
    period: (month: number, year?: number) => Promise<{ id: number; uuid: string; name: string }>;
    close: (uuid: string, as?: Express) => Promise<request.Response>;
    reopen: (uuid: string, as?: Express) => Promise<request.Response>;
    closeEarlier: (uuid: string, as?: Express) => Promise<request.Response>;
    status: (uuid: string, as?: Express) => Promise<request.Response>;
    /** The names of the closed periods, oldest first. */
    closedNames: () => Promise<string[]>;
    /** Throws unless the closed periods are the first ones of the timeline. */
    expectClosedFirst: () => Promise<void>;
  }

  const mount = (tenant: TestTenant, isAdmin: boolean): Express => {
    const mounted = express();
    mounted.use(express.json());
    const asMember: RequestHandler = (req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin };
      next();
    };
    mounted.use(asMember);
    mounted.use(tenant.context());
    mounted.use('/api/budget-periods', createBudgetPeriodRoutes());
    mounted.use('/api/budgets', createBudgetRoutes());
    mounted.use('/api/transactions', createTransactionsRoutes());
    return mounted;
  };

  async function household(name: string): Promise<Household> {
    const tenant = await createTestTenant(`Close order: ${name}`);
    households.push(tenant);
    const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
    const many = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows as T[];
    const app = mount(tenant, true);
    const memberApp = mount(tenant, false);
    const checking = await one<{ id: number; uuid: string }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Order checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`
    );
    const groceries = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Groceries', 'Expense', 'Monthly', 100) RETURNING id, uuid`
    );
    const vacation = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, type, rollover, default_budget_amount) VALUES ('Vacation', 'Expense', 'Envelope', true, 50) RETURNING id, uuid`
    );
    const closedNames = async () =>
      (await many<{ name: string }>('SELECT name FROM budget_period WHERE closed_at IS NOT NULL ORDER BY start_date, id')).map((row) => row.name);
    return {
      tenant, app, memberApp, checking, groceries, vacation, one, many, closedNames,
      period: async (month, year = YEAR) => {
        const res = await request(app).post('/api/budget-periods').send({ year, month, associate_transactions: false });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        return one('SELECT id, uuid, name FROM budget_period WHERE id = $1', [res.body.period_id]);
      },
      close: (uuid, as = app) => request(as).post(`/api/budget-periods/${uuid}/close`).then((res) => res),
      reopen: (uuid, as = app) => request(as).post(`/api/budget-periods/${uuid}/reopen`).then((res) => res),
      closeEarlier: (uuid, as = app) => request(as).post(`/api/budget-periods/${uuid}/close-earlier`).then((res) => res),
      status: (uuid, as = app) => request(as).get(`/api/budget-periods/${uuid}/close-out`).then((res) => res),
      expectClosedFirst: async () => {
        const out = await many<{ open: string; closed: string }>(
          `SELECT o.name AS open, c.name AS closed
             FROM budget_period o JOIN budget_period c ON (o.start_date, o.id) < (c.start_date, c.id)
            WHERE o.closed_at IS NULL AND c.closed_at IS NOT NULL`
        );
        expect(out, 'an open period before a closed one').toEqual([]);
      },
    };
  }

  const ok = (res: request.Response) => expect(res.status, JSON.stringify(res.body)).toBe(200);
  const inOrder = (period: { uuid: string; name: string }, month: number, year = YEAR) => ({ uuid: period.uuid, name: period.name, year, month_number: month });

  afterAll(async () => {
    for (const tenant of households) await tenant.cleanup();
  });

  it('refuses to close a period while an earlier one is open, naming the one to close first; in order, all three close', async () => {
    const l = await household('closing');
    const january = await l.period(1);
    const february = await l.period(2);
    const march = await l.period(3);

    const before = await l.status(march.uuid);
    expect(before.body).toMatchObject({
      can_close: false,
      steps_complete: true,
      close_first: inOrder(january, 1),
      earlier_open: 2,
      earlier_closable: 2,
      can_close_earlier: true,
      blockers: ['Close January 2019 first: budget periods are closed in order, oldest first.'],
    });
    // A member isn't offered the admin's "close all earlier months".
    expect((await l.status(march.uuid, l.memberApp)).body).toMatchObject({ can_close_earlier: false, close_first: inOrder(january, 1) });

    const refused = await l.close(march.uuid);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'EARLIER_PERIOD_OPEN',
      error: "March 2019 can't be closed yet",
      message: "March 2019 can't be closed yet. Close January 2019 first: budget periods are closed in order, oldest first.",
      close_first: inOrder(january, 1),
      earlier_open: [inOrder(january, 1), inOrder(february, 2)],
    });
    expect(await l.closedNames()).toEqual([]);
    // February names January too, and January has nothing before it.
    expect((await l.close(february.uuid)).body).toMatchObject({ code: 'EARLIER_PERIOD_OPEN', close_first: { uuid: january.uuid } });
    expect((await l.status(january.uuid)).body).toMatchObject({ can_close: true, close_first: null, earlier_open: 0, blockers: [] });

    for (const period of [january, february, march]) ok(await l.close(period.uuid, l.memberApp));
    expect(await l.closedNames()).toEqual(['January 2019', 'February 2019', 'March 2019']);
    await l.expectClosedFirst();
  });

  it('refuses to reopen a period while a later one is closed, naming the one to reopen first; newest first, all three reopen', async () => {
    const l = await household('reopening');
    const january = await l.period(1);
    const february = await l.period(2);
    const march = await l.period(3);
    for (const period of [january, february, march]) ok(await l.close(period.uuid));

    expect((await l.status(january.uuid)).body).toMatchObject({
      closed: true,
      can_reopen: false,
      may_reopen: true,
      reopen_first: inOrder(march, 3),
      reopen_blocker: 'Reopen March 2019 first: budget periods are reopened newest first.',
    });
    expect((await l.status(march.uuid)).body).toMatchObject({ closed: true, can_reopen: true, reopen_first: null, reopen_blocker: null });
    expect((await l.status(march.uuid, l.memberApp)).body).toMatchObject({ can_reopen: false, may_reopen: false });

    const refused = await l.reopen(january.uuid);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'LATER_PERIOD_CLOSED',
      error: "January 2019 can't be reopened yet",
      message: "January 2019 can't be reopened yet. Reopen March 2019 first: budget periods are reopened newest first.",
      reopen_first: inOrder(march, 3),
      later_closed: [inOrder(march, 3), inOrder(february, 2)],
    });
    expect((await l.reopen(february.uuid)).body).toMatchObject({ code: 'LATER_PERIOD_CLOSED', reopen_first: { uuid: march.uuid } });
    expect(await l.closedNames()).toEqual(['January 2019', 'February 2019', 'March 2019']);

    ok(await l.reopen(march.uuid));
    await l.expectClosedFirst();
    ok(await l.reopen(february.uuid));
    await l.expectClosedFirst();
    ok(await l.reopen(january.uuid));
    expect(await l.closedNames()).toEqual([]);
  });

  it('says each period\'s place in the order on the settings list, as its close-out does', async () => {
    const l = await household('list');
    const january = await l.period(1);
    const february = await l.period(2);
    const march = await l.period(3);
    const april = await l.period(4);
    ok(await l.close(january.uuid));
    ok(await l.closeEarlier(march.uuid));

    const list = await request(l.app).get('/api/budget-periods/management');
    ok(list);
    const rows = new Map((list.body.periods as { uuid: string }[]).map((row) => [row.uuid, row]));
    expect(rows.get(january.uuid)).toMatchObject({ closed_unchecked: false, reopen_first: inOrder(february, 2), close_first: null, ended: true });
    expect(rows.get(february.uuid)).toMatchObject({ closed_unchecked: true, reopen_first: null, close_first: null });
    expect(rows.get(march.uuid)).toMatchObject({ closed_unchecked: false, close_first: null, reopen_first: null, earlier_closable: 0 });
    expect(rows.get(april.uuid)).toMatchObject({ close_first: inOrder(march, 3), reopen_first: null, earlier_closable: 1 });
    // The open ones alone still read the order of every period.
    const open = await request(l.app).get('/api/budget-periods/management?open=true');
    expect((open.body.periods as { uuid: string }[]).find((row) => row.uuid === april.uuid)).toMatchObject({ close_first: inOrder(march, 3) });
  });

  describe('archived periods', () => {
    it('count in the order like any other: an open archived one is closed first, and a closed archived one is reopened first', async () => {
      const l = await household('archived');
      const january = await l.period(1);
      const february = await l.period(2);
      ok(await request(l.app).post(`/api/budget-periods/${january.uuid}/archive`));

      // Archived and open, it can still be written, so February waits for it.
      const item = await l.one<{ uuid: string }>('SELECT uuid FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [january.id, l.groceries.id]);
      ok(await request(l.app).put(`/api/budgets/period-items/${item.uuid}/budget`).send({ amount: 120 }));
      expect((await l.close(february.uuid)).body).toMatchObject({ code: 'EARLIER_PERIOD_OPEN', close_first: inOrder(january, 1) });

      // Closed while archived; restoring and archiving leave it closed, and the order as it is.
      ok(await l.close(january.uuid));
      ok(await l.close(february.uuid));
      ok(await request(l.app).post(`/api/budget-periods/${january.uuid}/restore`));
      ok(await request(l.app).post(`/api/budget-periods/${february.uuid}/archive`));
      expect(await l.closedNames()).toEqual(['January 2019', 'February 2019']);
      expect((await l.reopen(january.uuid)).body).toMatchObject({ code: 'LATER_PERIOD_CLOSED', reopen_first: inOrder(february, 2) });
      ok(await l.reopen(february.uuid));
      // Restoring an archived open period can't put an open one before a closed one: none was closed after it.
      ok(await request(l.app).post(`/api/budget-periods/${february.uuid}/restore`));
      await l.expectClosedFirst();
    });
  });

  describe('a period created before a closed one', () => {
    it('is refused by both create routes, naming the closed periods after it; reopened, it is created', async () => {
      const l = await household('create');
      const february = await l.period(2);
      const april = await l.period(4);
      ok(await l.close(february.uuid));
      ok(await l.close(april.uuid));

      // January (before every closed one) and March (a gap between two).
      for (const [month, later] of [[1, [inOrder(april, 4), inOrder(february, 2)]], [3, [inOrder(april, 4)]]] as const) {
        for (const res of [
          await request(l.app).post('/api/budget-periods').send({ year: YEAR, month, associate_transactions: false }),
          await request(l.app).post('/api/budgets/periods').send({ year: YEAR, month }),
        ]) {
          expect(res.status, JSON.stringify(res.body)).toBe(409);
          expect(res.body).toMatchObject({
            code: 'PERIOD_BEFORE_CLOSED',
            error: "A budget period can't be added before a closed one",
            reopen_first: inOrder(april, 4),
            later_closed: later,
          });
        }
      }
      expect((await request(l.app).post('/api/budget-periods').send({ year: YEAR, month: 3, associate_transactions: false })).body.message)
        .toBe("April 2019 is closed, so a budget period can't be added before it: an earlier month's budget would change its figures. An admin can reopen it from Close-out, then create this period.");
      expect((await l.many('SELECT id FROM budget_period')).length).toBe(2);

      // The service every creator calls refuses it, and a bank sync that would make the month
      // gets no period for it (its rows come in under none).
      await expect(withTenant(l.tenant.tenantId, () => new BudgetService().createBudgetPeriod(YEAR, 3, l.tenant.userId)))
        .rejects.toMatchObject({ status: 409, code: 'PERIOD_BEFORE_CLOSED' });
      await l.tenant.pool.query(
        `INSERT INTO tenant_settings (setting_key, setting_value) VALUES ('import_user_id', $1)
         ON CONFLICT (tenant_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
        [String(l.tenant.userId)]
      );
      const found = await withTenant(l.tenant.tenantId, async () => {
        const periods = new BudgetPeriodResolver(new BudgetService());
        await periods.loadBudgetPeriodCache();
        return periods.findBudgetPeriodForDate('2019-03-10', { create: 'wait' });
      });
      expect(found).toBeNull();
      expect((await l.many('SELECT id FROM budget_period')).length).toBe(2);

      // After the closed ones, a period is created as ever.
      const may = await l.period(5);
      expect(may.name).toBe('May 2019');
      // April reopened, March can be added (February, before it, stays closed).
      ok(await l.reopen(april.uuid));
      const march = await l.period(3);
      expect(march.name).toBe('March 2019');
      await l.expectClosedFirst();
      // January still can't: February is closed.
      expect((await request(l.app).post('/api/budget-periods').send({ year: YEAR, month: 1 })).body).toMatchObject({
        code: 'PERIOD_BEFORE_CLOSED', later_closed: [inOrder(february, 2)],
      });
    });
  });

  describe('closing every earlier month as it is', () => {
    /** An expense on Groceries in the month, filed under `periodId`. */
    const spend = (l: Household, month: number, periodId: number | null, amount: number, review = 'reviewed') =>
      l.one<{ id: number; uuid: string }>(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, budget_item_id, review_status)
         VALUES ($1, $2, make_date($3, $4, 5), 'expense', 'Shop', $5, $6, $7) RETURNING id, uuid`,
        [l.checking.id, amount, YEAR, month, periodId, periodId === null ? null : l.groceries.id, review]
      );
    const reviewCount = async (l: Household) => (await request(l.app).get('/api/budget-periods/closed-review-count')).body.count as number;
    const closedTasks = async (l: Household) =>
      ((await request(l.app).get('/api/transactions?closed_period=true&review_status=needs%20review&limit=100')).body as { uuid: string }[])
        .map((row) => row.uuid);

    it('is an admin\'s: a member is refused, and another ledger\'s period is not found', async () => {
      const l = await household('bulk access');
      const stranger = await household('bulk access, another ledger');
      await l.period(1);
      const february = await l.period(2);
      const refused = await l.closeEarlier(february.uuid, l.memberApp);
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      expect(refused.body.code).toBe('TENANT_ADMIN_REQUIRED');
      expect((await l.closeEarlier(february.uuid, stranger.app)).status).toBe(404);
      expect(await l.closedNames()).toEqual([]);
    });

    it('closes the ended months before the chosen one without their checks, marks them, and leaves the chosen one to its own checks', async () => {
      const l = await household('bulk');
      const january = await l.period(1);
      const february = await l.period(2);
      const march = await l.period(3);
      const april = await l.period(4);
      // January is overspent, February has transactions nobody reviewed (one filed, one not),
      // March is archived: none would close on its own checks.
      await spend(l, 1, january.id, -500);
      const old = await spend(l, 2, february.id, -10, 'needs review');
      const oldLoose = await spend(l, 2, null, -5, 'needs review');
      ok(await request(l.app).post(`/api/budget-periods/${march.uuid}/archive`));
      expect((await l.close(january.uuid)).body.code).toBe('CLOSE_OUT_INCOMPLETE');

      expect((await l.status(april.uuid)).body).toMatchObject({ earlier_open: 3, earlier_closable: 3, can_close_earlier: true, can_close: false });
      const res = await l.closeEarlier(april.uuid);
      ok(res);
      expect(res.body.closed_periods).toEqual([
        { uuid: january.uuid, name: 'January 2019' }, { uuid: february.uuid, name: 'February 2019' }, { uuid: march.uuid, name: 'March 2019' },
      ]);
      // The chosen month is open, and now the next to close.
      expect(res.body).toMatchObject({ closed: false, close_first: null, earlier_open: 0, earlier_closable: 0, can_close_earlier: false, can_close: true });
      const rows = await l.many<{ name: string; closed_unchecked: boolean; closed_by: number | null; closed: boolean }>(
        'SELECT name, closed_unchecked, closed_by, closed_at IS NOT NULL AS closed FROM budget_period ORDER BY start_date'
      );
      expect(rows).toEqual([
        { name: 'January 2019', closed_unchecked: true, closed_by: l.tenant.userId, closed: true },
        { name: 'February 2019', closed_unchecked: true, closed_by: l.tenant.userId, closed: true },
        { name: 'March 2019', closed_unchecked: true, closed_by: l.tenant.userId, closed: true },
        { name: 'April 2019', closed_unchecked: false, closed_by: null, closed: false },
      ]);
      expect((await l.status(january.uuid)).body.period).toMatchObject({ closed_unchecked: true });
      // They are closed like any other: read-only.
      const item = await l.one<{ uuid: string }>('SELECT uuid FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [january.id, l.groceries.id]);
      expect((await request(l.app).put(`/api/budgets/period-items/${item.uuid}/budget`).send({ amount: 900 })).body.code).toBe('BUDGET_PERIOD_CLOSED');

      // What was left unreviewed in them is not news: the Home page's warning stays at 0, and
      // its list is empty. The rows still show in the ordinary lists.
      expect(await reviewCount(l)).toBe(0);
      expect(await closedTasks(l)).toEqual([]);
      const everything = await request(l.app).get('/api/transactions?review_status=needs%20review&limit=100');
      expect((everything.body as { uuid: string }[]).map((row) => row.uuid).sort()).toEqual([old.uuid, oldLoose.uuid].sort());

      // Again, there is nothing to close.
      const again = await l.closeEarlier(april.uuid);
      ok(again);
      expect(again.body.closed_periods).toEqual([]);

      // The chosen month closes on its own checks, and isn't marked.
      ok(await l.close(april.uuid, l.memberApp));
      expect((await l.status(april.uuid)).body.period).toMatchObject({ closed_unchecked: false });
      // Reopening clears the mark (newest first: April, then March).
      ok(await l.reopen(april.uuid));
      ok(await l.reopen(march.uuid));
      expect(await l.one('SELECT closed_unchecked, closed_at FROM budget_period WHERE id = $1', [march.id])).toEqual({ closed_unchecked: false, closed_at: null });
      await l.expectClosedFirst();
    });

    it("stops at a month that hasn't ended: it and everything after it stay open", async () => {
      const l = await household('bulk running');
      const today = (await l.one<{ today: string }>('SELECT app_today()::text AS today')).today;
      const [year, month] = today.split('-').map(Number) as [number, number];
      const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
      const january = await l.period(1);
      const current = await l.period(month, year);
      const upcoming = await l.period(next.month, next.year);

      expect((await l.status(upcoming.uuid)).body).toMatchObject({ earlier_open: 2, earlier_closable: 1 });
      const res = await l.closeEarlier(upcoming.uuid);
      ok(res);
      expect(res.body.closed_periods).toEqual([{ uuid: january.uuid, name: 'January 2019' }]);
      expect(res.body).toMatchObject({ close_first: { uuid: current.uuid }, earlier_open: 1, earlier_closable: 0, can_close_earlier: false });
      expect(await l.closedNames()).toEqual(['January 2019']);
      // With only a running month before it, there is nothing to close.
      expect((await l.closeEarlier(upcoming.uuid)).body.closed_periods).toEqual([]);
    });

    it('warns on the Home page only about what came into a closed month after it was closed', async () => {
      const l = await household('warning');
      const january = await l.period(1);
      const february = await l.period(2);
      const march = await l.period(3);
      const acct = await l.one<{ id: number }>(
        `INSERT INTO accounts (name, account_type, account_group, type, import_account_id, import_provider, import_enabled,
                               import_auto_assign_budget_period, import_auto_assign_budget_item, import_auto_match_merchants, import_auto_review)
         VALUES ('Warning bank', 'checking', 'cash', 'Asset', 'SF-warning', 'simplefin', true, true, false, false, true) RETURNING id`
      );
      const sync = (feed: SimplefinTransaction[]) => {
        const periods = new BudgetPeriodResolver(new BudgetService());
        const importer = new TransactionImporter(periods, new MerchantMatcher(periods.savepoint), new BudgetItemMatcher());
        return withTenant(l.tenant.tenantId, async () => {
          await periods.loadBudgetPeriodCache();
          return importer.importTransactions(acct.id, feed);
        });
      };
      const posted = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000;
      const uuidOf = async (importId: string) => (await l.one<{ uuid: string }>('SELECT uuid FROM transactions WHERE import_transaction_id = $1', [importId])).uuid;

      // In the months before they are closed: old rows nobody reviewed, filed and not, and a
      // pending row the bank brought in (reviewed on arrival, as the account says).
      await spend(l, 1, january.id, -10, 'needs review');
      await spend(l, 1, null, -5, 'needs review');
      const pending: SimplefinTransaction = { id: 'SF-warning-tip', amount: '-20.00', description: 'DINER', posted: posted('2019-02-15'), pending: true };
      const hold: SimplefinTransaction = { id: 'SF-warning-hold', amount: '-9.00', description: 'HOLD', posted: posted('2019-02-16'), pending: true };
      expect(await sync([pending, hold])).toMatchObject({ imported: 2, failed: 0 });

      // (a) Closed as they are: nothing came in since, so there is nothing to warn about.
      ok(await l.closeEarlier(march.uuid));
      expect(await l.closedNames()).toEqual(['January 2019', 'February 2019']);
      expect(await reviewCount(l)).toBe(0);
      expect(await closedTasks(l)).toEqual([]);

      // (b) A sync brings in a row dated in a closed month: under no period, for review, counted.
      const late: SimplefinTransaction = { id: 'SF-warning-late', amount: '-7.00', description: 'LATE', posted: posted('2019-01-20') };
      expect(await sync([pending, hold, late])).toMatchObject({ imported: 1, failed: 0 });
      const lateUuid = await uuidOf(late.id);
      expect(await l.one('SELECT budget_period_id, review_status FROM transactions WHERE uuid = $1', [lateUuid]))
        .toEqual({ budget_period_id: null, review_status: 'needs review' });
      expect(await reviewCount(l)).toBe(1);
      expect(await closedTasks(l)).toEqual([lateUuid]);

      // (c) The bank changes the amount of a row filed under a closed month: counted too.
      expect(await sync([{ ...pending, amount: '-23.50', pending: false }, hold, late])).toMatchObject({ updated: 3, failed: 0 });
      const tipUuid = await uuidOf(pending.id);
      expect(await l.one('SELECT amount::text, budget_period_id, review_status FROM transactions WHERE uuid = $1', [tipUuid]))
        .toEqual({ amount: '-23.50', budget_period_id: february.id, review_status: 'needs review' });
      expect(await reviewCount(l)).toBe(2);
      expect((await closedTasks(l)).sort()).toEqual([lateUuid, tipUuid].sort());
      // A sync that changes nothing doesn't stamp the row again, and the count stays.
      expect(await sync([{ ...pending, amount: '-23.50', pending: false }, hold, late])).toMatchObject({ updated: 3, failed: 0 });
      expect(await reviewCount(l)).toBe(2);

      // A pending row of a closed month leaves the bank's feed: the sync puts it up for
      // review, and that is counted too (it was reviewed when the month was closed).
      const holdUuid = await uuidOf(hold.id);
      expect(await sync([{ ...pending, amount: '-23.50', pending: false }, late])).toMatchObject({ pendingFlagged: 1, failed: 0 });
      expect(await l.one('SELECT budget_period_id, review_status FROM transactions WHERE uuid = $1', [holdUuid]))
        .toEqual({ budget_period_id: february.id, review_status: 'needs review' });
      expect(await reviewCount(l)).toBe(3);
      expect((await closedTasks(l)).sort()).toEqual([holdUuid, lateUuid, tipUuid].sort());

      // (d) Reopened (newest first), they are reviewed: gone from the warning, and they stay gone
      // once the months are closed again.
      ok(await l.reopen(february.uuid));
      ok(await l.reopen(january.uuid));
      expect(await reviewCount(l)).toBe(0);
      for (const uuid of [tipUuid, lateUuid, holdUuid]) {
        ok(await request(l.app).put(`/api/transactions/${uuid}`).send({ review_status: 'reviewed' }));
      }
      ok(await l.closeEarlier(march.uuid));
      expect(await reviewCount(l)).toBe(0);
      expect(await closedTasks(l)).toEqual([]);
    });
  });

  describe('at the same time', () => {
    /** A connection of the ledger holding the order lock, in a transaction: what a close, a reopen or a new period holds. */
    const holdOrderLock = async (l: Household): Promise<{ client: PoolClient; pid: number }> => {
      const client = await l.tenant.pool.connect();
      await client.query('BEGIN');
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await client.query(`SELECT pg_advisory_xact_lock(${0x42504f52}, current_tenant_id())`);
      return { client, pid };
    };
    const waitsFor = async (l: Household, pid: number) => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const waiting = await l.tenant.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid]);
        if ((waiting.rowCount ?? 0) > 0) return;
        if (Date.now() > deadline) throw new Error('nothing waited for the order lock');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    // Without the order lock the close reads February as closed (the reopening isn't
    // committed), locks only March's row, and closes it: March closed after an open February.
    it('a close waits for a reopening under way of the period before it, then is refused', async () => {
      const l = await household('close and reopen');
      const january = await l.period(1);
      const february = await l.period(2);
      const march = await l.period(3);
      ok(await l.close(january.uuid));
      ok(await l.close(february.uuid));

      const { client, pid } = await holdOrderLock(l);
      let closing: Promise<request.Response>;
      try {
        await client.query('UPDATE budget_period SET closed_at = NULL, closed_by = NULL WHERE id = $1', [february.id]);
        closing = l.close(march.uuid);
        await waitsFor(l, pid);
        await client.query('COMMIT');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      const res = await closing;
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body).toMatchObject({ code: 'EARLIER_PERIOD_OPEN', close_first: { uuid: february.uuid } });
      expect(await l.closedNames()).toEqual(['January 2019']);
    });

    // Without it the reopening reads March as open and reopens February under a March that closes.
    it('a reopening waits for a close under way of the period after it, then is refused', async () => {
      const l = await household('reopen and close');
      const january = await l.period(1);
      const february = await l.period(2);
      const march = await l.period(3);
      ok(await l.close(january.uuid));
      ok(await l.close(february.uuid));

      const { client, pid } = await holdOrderLock(l);
      let reopening: Promise<request.Response>;
      try {
        await client.query('UPDATE budget_period SET closed_at = now() WHERE id = $1', [march.id]);
        reopening = l.reopen(february.uuid);
        await waitsFor(l, pid);
        await client.query('COMMIT');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      const res = await reopening;
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body).toMatchObject({ code: 'LATER_PERIOD_CLOSED', reopen_first: { uuid: march.uuid } });
      expect(await l.closedNames()).toEqual(['January 2019', 'February 2019', 'March 2019']);
    });

    // Without it the new period reads February as open and is created before a February that closes.
    it('a new period waits for a close under way of a later one, then is refused; and a close-earlier waits too', async () => {
      const l = await household('create and close');
      const february = await l.period(2);
      const march = await l.period(3);

      const { client, pid } = await holdOrderLock(l);
      let creating: Promise<request.Response>;
      let closingEarlier: Promise<request.Response>;
      try {
        await client.query('UPDATE budget_period SET closed_at = now() WHERE id = $1', [february.id]);
        creating = request(l.app).post('/api/budget-periods').send({ year: YEAR, month: 1, associate_transactions: false }).then((res) => res);
        closingEarlier = l.closeEarlier(march.uuid);
        await waitsFor(l, pid);
        await client.query('COMMIT');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      const created = await creating;
      expect(created.status, JSON.stringify(created.body)).toBe(409);
      expect(created.body).toMatchObject({ code: 'PERIOD_BEFORE_CLOSED', later_closed: [{ uuid: february.uuid }] });
      // February was closed by the time it looked: nothing left for it to close.
      const bulk = await closingEarlier;
      ok(bulk);
      expect(bulk.body.closed_periods).toEqual([]);
      await l.expectClosedFirst();
    });

    it('closes, reopenings, bulk closes and new periods sent together never leave an open period before a closed one', async () => {
      const l = await household('race');
      const periods = [];
      for (const month of [2, 3, 4, 5, 6]) periods.push(await l.period(month));
      const [february, march, april, may, june] = periods as [typeof periods[0], typeof periods[0], typeof periods[0], typeof periods[0], typeof periods[0]];
      const create = (month: number) =>
        request(l.app).post('/api/budget-periods').send({ year: YEAR, month, associate_transactions: false }).then((res) => res);
      const remove = async (month: number) => {
        const row = await l.one<{ uuid: string } | undefined>('SELECT uuid FROM budget_period WHERE year = $1 AND month_number = $2', [YEAR, month]);
        if (row) await request(l.app).delete(`/api/budget-periods/${row.uuid}`);
      };

      for (let round = 0; round < 6; round += 1) {
        const answers = await Promise.all([
          l.close(february.uuid), l.close(march.uuid), l.close(april.uuid), l.close(may.uuid),
          l.closeEarlier(june.uuid), l.reopen(april.uuid), l.reopen(march.uuid), l.reopen(february.uuid),
          create(1), l.close(june.uuid), l.reopen(may.uuid),
        ]);
        // Each answered: done, refused over the order, or told to try again; never a failure.
        for (const res of answers) {
          expect([200, 201, 409], JSON.stringify(res.body)).toContain(res.status);
          if (res.status === 409) {
            expect(['EARLIER_PERIOD_OPEN', 'LATER_PERIOD_CLOSED', 'PERIOD_BEFORE_CLOSED', 'RECORD_BUSY', 'CONFLICT']).toContain(res.body.code);
          }
        }
        await l.expectClosedFirst();
        // Start the next round from all open, with no January.
        for (const period of [...periods].reverse()) await l.reopen(period.uuid);
        const january = await l.one<{ uuid: string } | undefined>('SELECT uuid FROM budget_period WHERE year = $1 AND month_number = 1', [YEAR]);
        if (january) await l.reopen(january.uuid);
        await remove(1);
        expect(await l.closedNames()).toEqual([]);
      }
    }, 60_000);
  });

  // Random closes, reopenings, bulk closes, new periods, archives, deletes and writes: after
  // each one the closed periods are still the first ones, and no closed period's figures moved.
  it('keeps the closed periods first, and their figures, through random sequences of everything', async () => {
    const l = await household('random');
    // A small generator with a fixed seed: the sequence is the same on every run.
    let seed = 20190101;
    const random = (below: number) => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return Math.floor((seed / 4294967296) * below);
    };
    const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8];
    for (const month of [2, 3, 4, 6]) await l.period(month);

    const all = () => l.many<{ id: number; uuid: string; month_number: number; closed: boolean; archived: boolean }>(
      'SELECT id, uuid, month_number, closed_at IS NOT NULL AS closed, archived_at IS NOT NULL AS archived FROM budget_period ORDER BY start_date'
    );
    /** Every figure the budget computes for the closed periods' items, by period item. */
    const closedFigures = async () => new Map((await l.many<{ key: string; figures: string }>(
      `SELECT bp.id || ':' || bi.name AS key,
              concat_ws('/', calculate_budget_for_period_item(bpi.id), calculate_actual_for_period_item(bpi.id),
                        calculate_transfers_for_period_item(bpi.id), calculate_remaining_for_period_item(bpi.id)) AS figures
         FROM budget_period bp
         JOIN budget_period_items bpi ON bpi.budget_period_id = bp.id
         JOIN budget_items bi ON bi.id = bpi.budget_item_id
        WHERE bp.closed_at IS NOT NULL`
    )).map((row) => [row.key, row.figures]));

    const done: Record<string, number> = {};
    for (let step = 0; step < 90; step += 1) {
      const periods = await all();
      const pick = periods[random(periods.length)];
      const closedBefore = new Set(periods.filter((period) => period.closed).map((period) => period.id));
      const before = await closedFigures();
      const action = ['close', 'close', 'reopen', 'closeEarlier', 'create', 'archive', 'restore', 'delete', 'budget', 'budget', 'spend', 'spend', 'move'][random(13)] as string;
      let res: request.Response | undefined;
      if (action === 'create') {
        res = await request(l.app).post('/api/budget-periods').send({ year: YEAR, month: MONTHS[random(MONTHS.length)], associate_transactions: random(2) === 0 });
      } else if (!pick) {
        continue;
      } else if (action === 'close') {
        res = await l.close(pick.uuid, l.memberApp);
      } else if (action === 'reopen') {
        res = await l.reopen(pick.uuid);
      } else if (action === 'closeEarlier') {
        res = await l.closeEarlier(pick.uuid);
      } else if (action === 'archive' || action === 'restore') {
        res = await request(l.app).post(`/api/budget-periods/${pick.uuid}/${action}`);
      } else if (action === 'delete') {
        res = await request(l.app).delete(`/api/budget-periods/${pick.uuid}`);
      } else if (action === 'budget') {
        const item = await l.one<{ uuid: string }>(
          'SELECT uuid FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [pick.id, random(2) === 0 ? l.groceries.id : l.vacation.id]
        );
        res = await request(l.memberApp).put(`/api/budgets/period-items/${item.uuid}/budget`).send({ amount: 60 + random(200) });
      } else if (action === 'spend') {
        // Filed under the period picked, or under none, on a day of the period's month.
        const filed = random(3) > 0;
        res = await request(l.memberApp).post('/api/transactions').send({
          account_uuid: l.checking.uuid, amount: -(1 + random(30)), type: 'expense', description: 'Random',
          transaction_date: `${YEAR}-${String(pick.month_number).padStart(2, '0')}-1${random(9)}`,
          budget_item_id: random(2) === 0 ? l.groceries.id : l.vacation.id,
          ...(filed ? { budget_period_uuid: pick.uuid } : {}),
          review_status: 'reviewed',
        });
      } else {
        // An existing transaction moved to the period picked, or its amount changed.
        const tx = (await l.many<{ uuid: string }>('SELECT uuid FROM transactions WHERE parent_transaction_id IS NULL ORDER BY id'))[random(8)];
        if (!tx) continue;
        res = await request(l.memberApp).put(`/api/transactions/${tx.uuid}`).send(random(2) === 0 ? { budget_period_id: pick.id } : { amount: -(1 + random(40)) });
      }
      const outcome = `${action}:${res.status}`;
      done[outcome] = (done[outcome] ?? 0) + 1;
      expect(res.status, `${outcome} ${JSON.stringify(res.body)}`).toBeLessThan(500);

      await l.expectClosedFirst();
      // The periods closed before and after this step (not the ones it closed or reopened) keep every figure.
      const after = await closedFigures();
      const stillClosed = new Set((await all()).filter((period) => period.closed && closedBefore.has(period.id)).map((period) => String(period.id)));
      for (const [key, figures] of before) {
        if (stillClosed.has(key.split(':')[0] as string)) expect(after.get(key), `${outcome} changed ${key}`).toBe(figures);
      }
    }
    // The sequence did close, reopen, bulk-close and write, and was refused over the order too.
    expect(done['close:200']).toBeGreaterThan(0);
    expect(done['reopen:200']).toBeGreaterThan(0);
    expect(done['closeEarlier:200']).toBeGreaterThan(0);
    expect(done['budget:200']).toBeGreaterThan(0);
    expect((done['spend:201'] ?? 0) + (done['spend:200'] ?? 0)).toBeGreaterThan(0);
    expect((done['close:409'] ?? 0) + (done['reopen:409'] ?? 0) + (done['create:409'] ?? 0)).toBeGreaterThan(0);
  }, 120_000);
});
