import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express, type RequestHandler } from 'express';
import { closeOutStatusResponseSchema, closeEarlierPeriodsResponseSchema, answerProblem } from '@nuggets/shared';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { withTenant } from '../../db/withTenant.js';
import { closePeriod } from '../../services/budgetPeriods/periodClose.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A closed month's close-out statement is the one saved at its close: the checks, the period
 * statement, the zero-balance accounts and the envelope reconciliation as they stood then. It
 * is saved with the close (and with "close all earlier months as they are"), in its
 * transaction, deleted by a reopen and saved again by the next close. What closing doesn't lock
 * (an unfiled transaction dated in the month, the accounts' envelope and zero-balance flags)
 * no longer changes it: the status says what has changed since instead. A month closed before
 * statements were kept has none, and shows today's figures. Another ledger reads none of it.
 *
 * The tests run in order, one month after another of one ledger: periods are closed oldest first.
 */
describe("A closed month's saved close-out statement", () => {
  const YEAR = 2018;
  let tenant: TestTenant;
  let other: TestTenant;
  let app: Express;
  let otherApp: Express;
  let savings: number;
  let card: number;
  let cash: number;
  let vacation: number;
  let groceries: number;
  type Period = { id: number; uuid: string; name: string };
  let january: Period;
  let april: Period;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await tenant.pool.query(text, params)).rows[0] as T;

  const mount = (t: TestTenant): Express => {
    const mounted = express();
    mounted.use(express.json());
    const asAdmin: RequestHandler = (req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: t.tenantId, isAdmin: true };
      next();
    };
    mounted.use(asAdmin);
    mounted.use(t.context());
    mounted.use('/api/budget-periods', createBudgetPeriodRoutes());
    mounted.use('/api/budgets', createBudgetRoutes());
    return mounted;
  };

  /** The period for `month`, with Vacation budgeted `envelope` in it. */
  const period = async (month: number, envelope = 0) => {
    const res = await request(app).post('/api/budget-periods').send({ year: YEAR, month, associate_transactions: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const row = await one<{ id: number; uuid: string; name: string }>('SELECT id, uuid, name FROM budget_period WHERE id = $1', [res.body.period_id]);
    if (envelope !== 0) {
      const item = await one<{ id: number }>('SELECT id FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [row.id, vacation]);
      await tenant.pool.query(
        `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
         VALUES ($1, $2, 'add', 'budget_update', $3)`,
        [item.id, vacation, envelope]
      );
    }
    return row;
  };
  /** A reviewed transaction on `account`, dated `day` of `month`, filed under `periodId` (or none). */
  const post = async (account: number, month: number, day: number, amount: number, periodId: number | null, type = 'transfer') =>
    (await one<{ id: number }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, review_status)
       VALUES ($1, $2, make_date($3, $4, $5), $6, 'Close statement', $7, 'reviewed') RETURNING id`,
      [account, amount, YEAR, month, day, type, periodId]
    )).id;

  const status = async (uuid: string, as: Express = app) => {
    const res = await request(as).get(`/api/budget-periods/${uuid}/close-out`);
    if (res.status === 200) expect(answerProblem(closeOutStatusResponseSchema, res.body)).toBeNull();
    return res;
  };
  const savedRows = async (periodId: number) =>
    (await tenant.pool.query(
      `SELECT s.closed_at = bp.closed_at AS same_close, s.statement
         FROM budget_period_close_statements s JOIN budget_period bp ON bp.id = s.budget_period_id
        WHERE s.budget_period_id = $1`,
      [periodId]
    )).rows as { same_close: boolean | null; statement: Record<string, unknown> }[];

  beforeAll(async () => {
    tenant = await createTestTenant('Close statements');
    other = await createTestTenant('Close statements, another ledger');
    savings = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type, is_envelope_account)
       VALUES ('Savings', 'savings', 'cash', 'Asset', true) RETURNING id`
    )).id;
    card = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type, require_zero_balance)
       VALUES ('Card', 'checking', 'cash', 'Asset', true) RETURNING id`
    )).id;
    cash = (await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Cash', 'checking', 'cash', 'Asset') RETURNING id`
    )).id;
    vacation = (await one<{ id: number }>(
      `INSERT INTO budget_items (name, expense_type, type, rollover, default_budget_amount)
       VALUES ('Vacation', 'Expense', 'Envelope', true, 0) RETURNING id`
    )).id;
    groceries = (await one<{ id: number }>(
      `INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Groceries', 'Expense', 'Monthly', 100) RETURNING id`
    )).id;
    app = mount(tenant);
    otherApp = mount(other);
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('saves the statement with the close, in its transaction, and answers it with nothing changed since', async () => {
    january = await period(1, 50);
    await post(savings, 1, 3, 50, january.id);
    await post(card, 1, 4, -20, january.id, 'expense');
    await post(card, 1, 5, 20, january.id);
    expect(await savedRows(january.id)).toEqual([]);

    const res = await request(app).post(`/api/budget-periods/${january.uuid}/close`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = await savedRows(january.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.same_close).toBe(true);
    expect(res.body.statement).toEqual(rows[0]?.statement);
    expect(res.body.since_close).toEqual({ lines: [], steps: res.body.steps });
    expect(res.body.statement).toMatchObject({
      version: 1,
      steps: [
        { key: 'statement', complete: true, note: 'Nothing overspent' },
        { key: 'accounts', complete: true, note: '1 of 1 balanced' },
        { key: 'envelopes', complete: true, note: 'Balanced' },
      ],
      statement: { envelope_budget_cents: 5000, monthly_actual_cents: 0, savings_budget_cents: 0 },
      zero_balance: [{ name: 'Card', period_balance_cents: 0, balance_cents: 0 }],
      envelope: {
        accounts: [{ name: 'Savings', balance_cents: 5000 }],
        reconciliation: { actual_cents: 5000, expected_cents: 5000, variance_cents: 0, status: 'balanced', envelope_items_count: 1 },
      },
      savings_transfer: {
        account: { name: 'Savings' },
        transferred_cents: 5000,
        transfer_count: 1,
        envelope_budget_cents: 5000,
        envelope_spending_cents: 0,
      },
    });

    const shown = await status(january.uuid);
    expect(shown.body).toMatchObject({ closed: true, statement: res.body.statement, since_close: { lines: [] } });
  });

  it("keeps a closed month's figures when an unfiled transaction dated in it reaches the envelope account, and says what changed", async () => {
    const before = (await status(january.uuid)).body;
    const late = await post(savings, 1, 20, 9, null, 'income');
    try {
      const after = (await status(january.uuid)).body;
      expect(after.statement).toEqual(before.statement);
      expect(after.steps).toEqual(before.steps);
      expect(after.steps[2]).toMatchObject({ key: 'envelopes', complete: true, note: 'Balanced' });
      expect(after.since_close.lines).toEqual([
        "Since January 2018 closed, the envelope account's money through it has changed by $9.00, from $50.00 to $59.00.",
        'Reconcile envelopes: Balanced at the close; $9.00 variance today.',
      ]);
      expect(after.since_close.steps[2]).toMatchObject({ key: 'envelopes', complete: false, note: '$9.00 variance' });
    } finally {
      await tenant.pool.query('DELETE FROM transactions WHERE id = $1', [late]);
    }
    expect((await status(january.uuid)).body.since_close.lines).toEqual([]);
  });

  it("keeps a closed month's figures when accounts stop or start being envelope or zero-balance accounts", async () => {
    const before = (await status(january.uuid)).body;
    await tenant.pool.query('UPDATE accounts SET is_envelope_account = false WHERE id = $1', [savings]);
    await tenant.pool.query('UPDATE accounts SET require_zero_balance = false WHERE id = $1', [card]);
    await tenant.pool.query('UPDATE accounts SET require_zero_balance = true WHERE id = $1', [cash]);
    try {
      const after = (await status(january.uuid)).body;
      expect(after.statement).toEqual(before.statement);
      expect(after.steps.map((step: { note: string }) => step.note)).toEqual(['Nothing overspent', '1 of 1 balanced', 'Balanced']);
      expect(after.since_close.lines).toEqual(expect.arrayContaining([
        'Since January 2018 closed, Savings is no longer counted as an envelope account.',
        'Since January 2018 closed, Cash is now checked as a zero-balance account.',
        'Since January 2018 closed, Card is no longer checked as a zero-balance account.',
        'Reconcile envelopes: Balanced at the close; No envelope account today.',
      ]));
      expect(after.since_close.steps[2]).toMatchObject({ note: 'No envelope account' });

      // Hidden is the same as not one: the account leaves the audit, the statement stays.
      await tenant.pool.query('UPDATE accounts SET require_zero_balance = true WHERE id = $1', [card]);
      await tenant.pool.query('UPDATE accounts SET hide_account = true WHERE id = $1', [card]);
      expect((await status(january.uuid)).body.statement).toEqual(before.statement);
    } finally {
      await tenant.pool.query('UPDATE accounts SET is_envelope_account = true WHERE id = $1', [savings]);
      await tenant.pool.query('UPDATE accounts SET require_zero_balance = true, hide_account = false WHERE id = $1', [card]);
      await tenant.pool.query('UPDATE accounts SET require_zero_balance = false WHERE id = $1', [cash]);
    }
    expect((await status(january.uuid)).body.since_close.lines).toEqual([]);
  });

  it("reads only the statement of the period's current close", async () => {
    // A row of another close (its closed_at not the period's) is not this close's statement.
    await tenant.pool.query(
      `UPDATE budget_period_close_statements SET closed_at = closed_at - interval '1 microsecond' WHERE budget_period_id = $1`,
      [january.id]
    );
    try {
      const shown = (await status(january.uuid)).body;
      expect(shown).toMatchObject({ closed: true, statement: null, since_close: null });
    } finally {
      await tenant.pool.query(
        `UPDATE budget_period_close_statements SET closed_at = closed_at + interval '1 microsecond' WHERE budget_period_id = $1`,
        [january.id]
      );
    }
    expect((await status(january.uuid)).body.statement).not.toBeNull();
  });

  /** Run `check` with January's saved statement changed by `edit` (SQL over `statement`), then put it back. */
  const withSavedStatement = async (edit: string, check: () => Promise<void>) => {
    const { statement } = await one<{ statement: unknown }>('SELECT statement FROM budget_period_close_statements WHERE budget_period_id = $1', [january.id]);
    await tenant.pool.query(`UPDATE budget_period_close_statements SET statement = ${edit} WHERE budget_period_id = $1`, [january.id]);
    try {
      await check();
    } finally {
      await tenant.pool.query('UPDATE budget_period_close_statements SET statement = $2 WHERE budget_period_id = $1', [january.id, statement]);
    }
    expect((await status(january.uuid)).body.since_close.lines).toEqual([]);
  };

  it("says which of the period statement's figures differ from the saved ones", async () => {
    await withSavedStatement(`jsonb_set(statement, '{statement,monthly_actual_cents}', '-1234')`, async () => {
      const shown = (await status(january.uuid)).body;
      expect(shown.statement.statement.monthly_actual_cents).toBe(-1234);
      expect(shown.since_close.lines).toEqual([
        expect.stringMatching(/^Since January 2018 closed, its statement has changed: spent on monthly expenses from \S*12\.34\S* to \$0\.00\.$/),
      ]);
    });
    await withSavedStatement(`jsonb_set(statement, '{statement}', 'null')`, async () => {
      expect((await status(january.uuid)).body.since_close.lines).toEqual([
        "Since January 2018 closed, it has budget items: its statement is today's.",
      ]);
    });
  });

  it("shows today's figures when the saved statement doesn't read as one", async () => {
    await withSavedStatement(`statement - 'zero_balance'`, async () => {
      const shown = (await status(january.uuid)).body;
      expect(shown).toMatchObject({ closed: true, statement: null, since_close: null });
      expect(shown.steps.map((step: { key: string }) => step.key)).toEqual(['statement', 'accounts', 'envelopes']);
    });
  });

  it('deletes the statement on a reopen, and saves the next close its own', async () => {
    const reopened = await request(app).post(`/api/budget-periods/${january.uuid}/reopen`);
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect(reopened.body).toMatchObject({ closed: false, statement: null, since_close: null });
    expect(await savedRows(january.id)).toEqual([]);

    // Open, January is today's figures: five more into the envelope, and into its account.
    const item = await one<{ id: number }>('SELECT id FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2', [january.id, vacation]);
    await tenant.pool.query(
      `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
       VALUES ($1, $2, 'add', 'budget_update', 5)`,
      [item.id, vacation]
    );
    await post(savings, 1, 6, 5, january.id);
    const closed = await request(app).post(`/api/budget-periods/${january.uuid}/close`);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const rows = await savedRows(january.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.same_close).toBe(true);
    expect(rows[0]?.statement).toMatchObject({ envelope: { accounts: [{ name: 'Savings', balance_cents: 5500 }] }, savings_transfer: { transfer_count: 2 } });
    expect((await status(january.uuid)).body.statement).toEqual(rows[0]?.statement);
  });

  it('saves the checks as they stood for each month closed as it was, without enforcing them', async () => {
    const february = await period(2);
    const march = await period(3);
    april = await period(4);
    // February's groceries overspent: closing it alone is refused.
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id, budget_item_id, review_status)
       VALUES ($1, -140, make_date($2, 2, 5), 'expense', 'Shop', $3, $4, 'reviewed')`,
      [cash, YEAR, february.id, groceries]
    );
    expect((await request(app).post(`/api/budget-periods/${february.uuid}/close`)).status).toBe(409);
    expect(await savedRows(february.id)).toEqual([]);

    const res = await request(app).post(`/api/budget-periods/${april.uuid}/close-earlier`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(closeEarlierPeriodsResponseSchema, res.body)).toBeNull();
    expect(res.body.closed_periods.map((p: { name: string }) => p.name)).toEqual(['February 2018', 'March 2018']);
    expect(res.body).toMatchObject({ closed: false, statement: null, since_close: null });

    for (const month of [february, march]) {
      const rows = await savedRows(month.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.same_close).toBe(true);
    }
    const shown = (await status(february.uuid)).body;
    expect(shown.period.closed_unchecked).toBe(true);
    expect(shown.steps[0]).toMatchObject({ key: 'statement', complete: false, note: '1 item overspent' });
    expect(shown.statement.steps).toEqual(shown.steps);
    expect(shown.statement.statement.monthly_actual_cents).toBe(-14000);
  });

  it('saves nothing when the close is rolled back: the statement is written in the transaction that closes', async () => {
    await expect(withTenant(tenant.tenantId, async () => {
      const closed = await closePeriod(april.uuid, tenant.userId);
      expect(closed.closed).toBe(true);
      expect(closed.statement).not.toBeNull();
      throw new Error('roll it back');
    })).rejects.toThrow('roll it back');
    expect((await one<{ closed_at: Date | null }>('SELECT closed_at FROM budget_period WHERE id = $1', [april.id])).closed_at).toBeNull();
    expect(await savedRows(april.id)).toEqual([]);

    expect((await request(app).post(`/api/budget-periods/${april.uuid}/close`)).status).toBe(200);
    expect(await savedRows(april.id)).toHaveLength(1);
  });

  it("shows today's figures for a month closed before statements were kept", async () => {
    const may = await period(5);
    // Closed the way the months closed before this release were: no statement.
    await tenant.pool.query('UPDATE budget_period SET closed_at = now(), closed_by = $2 WHERE id = $1', [may.id, tenant.userId]);
    const shown = (await status(may.uuid)).body;
    expect(shown).toMatchObject({ closed: true, statement: null, since_close: null });
    expect(shown.steps.map((step: { key: string }) => step.key)).toEqual(['statement', 'accounts', 'envelopes']);
    // Reopening it and closing it again saves one.
    expect((await request(app).post(`/api/budget-periods/${may.uuid}/reopen`)).status).toBe(200);
    expect((await request(app).post(`/api/budget-periods/${may.uuid}/close`)).status).toBe(200);
    expect(await savedRows(may.id)).toHaveLength(1);
  });

  it("saves a month whose account has a uuid the strict check refuses, and reads a money format change as no change", async () => {
    // June: $7.00 more in the envelope than its account holds, so its check's note has money in it.
    const june = await period(6, 7);
    const july = await period(7);
    // A uuid Postgres takes but whose version digit (0) RFC 9562 doesn't know, new each run (the
    // uuid is unique across ledgers): the close isn't refused over it.
    const odd = (await one<{ id: number }>(
      `INSERT INTO accounts (uuid, name, account_type, account_group, type, require_zero_balance)
       VALUES (overlay(uuidv7()::text placing '0' from 15 for 1)::uuid, 'Odd', 'checking', 'cash', 'Asset', true) RETURNING id`
    )).id;
    try {
      const res = await request(app).post(`/api/budget-periods/${july.uuid}/close-earlier`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await savedRows(june.id)).toHaveLength(1);
      const shown = (await status(june.uuid)).body;
      expect(shown.statement.zero_balance.map((account: { name: string }) => account.name)).toContain('Odd');
      expect(shown.steps[2]).toMatchObject({ key: 'envelopes', complete: false, note: '$7.00 variance' });
      expect(shown.since_close.lines).toEqual([]);

      // The ledger shows money in euros now: the note's text changes, its figures don't.
      await tenant.pool.query(
        `INSERT INTO tenant_settings (setting_key, setting_value) VALUES ('application_currency', 'EUR'), ('application_locale', 'de-DE')`
      );
      const after = (await status(june.uuid)).body;
      expect(after.since_close.steps[2].note).not.toBe('$7.00 variance');
      expect(after.since_close.lines).toEqual([]);
      expect(after.steps[2].note).toBe('$7.00 variance');
    } finally {
      await tenant.pool.query(`DELETE FROM tenant_settings WHERE setting_key IN ('application_currency', 'application_locale')`);
      await tenant.pool.query('UPDATE accounts SET require_zero_balance = false WHERE id = $1', [odd]);
    }
  });

  it("keeps another ledger's statements from it", async () => {
    expect((await status(january.uuid, otherApp)).status).toBe(404);
    expect((await other.pool.query('SELECT count(*)::int AS n FROM budget_period_close_statements')).rows[0].n).toBe(0);
    expect((await tenant.pool.query('SELECT count(*)::int AS n FROM budget_period_close_statements')).rows[0].n).toBeGreaterThan(0);
    // Nor can it save one against this ledger's period.
    await expect(other.pool.query(
      `INSERT INTO budget_period_close_statements (budget_period_id, closed_at, statement) VALUES ($1, now(), '{}'::jsonb)`,
      [january.id]
    )).rejects.toThrow();
    await expect(other.pool.query(
      `INSERT INTO budget_period_close_statements (tenant_id, budget_period_id, closed_at, statement) VALUES ($1, $2, now(), '{}'::jsonb)`,
      [tenant.tenantId, january.id]
    )).rejects.toThrow(/row-level security/);
  });
});
