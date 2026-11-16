import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express } from 'express';
import { answerProblem, budgetItemResponseSchema, budgetItemUsageResponseSchema } from '@nuggets/shared';
import { createBudgetRoutes } from '../budgets.js';
import { requestScope } from '../../middleware/requestScope.js';
import { withTenant } from '../../db/withTenant.js';
import { BudgetService } from '../../services/BudgetService.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { addDays } from '../../utils/calendarDate.js';

/**
 * A change of an envelope's starting balance once the month it is in is closed.
 *
 * The starting balance is an event in one period, the origin, and an envelope's balance runs
 * on from month to month. While the origin and every period after it are open, a change is an
 * event of the difference in the origin, as ever. Once the origin, or a period after it, is
 * closed, the difference is filed in the current open period instead (the one today falls in,
 * after every closed period): the closed months, and every month before the correction, keep
 * their figures, and the envelope's balance from that period on is what a change in the
 * origin would have made it. The answer says what was filed where.
 *
 * Five periods: three, two and one month ago, this month's and next month's.
 */
describe("A change of an envelope's starting balance around closed periods", () => {
  type Key = 'm3' | 'm2' | 'm1' | 'now' | 'next';
  const KEYS: Key[] = ['m3', 'm2', 'm1', 'now', 'next'];
  let tenant: TestTenant;
  let app: Express;
  const periods = {} as Record<Key, { id: number; uuid: string; name: string; day: string }>;
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const close = (...keys: Key[]) => tenant.pool.query('UPDATE budget_period SET closed_at = now() WHERE id = ANY($1::int[])', [keys.map((key) => periods[key].id)]);
  const put = (uuid: string, body: Record<string, unknown>) => request(app).put(`/api/budgets/items/${uuid}`).send(body);

  /** An envelope made through the route: `starting` on `day`, and 50.00 planned in each of the four months so far. */
  async function envelope(starting: number, day: string = periods.m3.day) {
    const res = await request(app).post('/api/budgets/items').send({
      name: `Envelope ${++seq}`, expense_type: 'Expense', type: 'Envelope', rollover: true,
      rollover_starting_balance: starting, rollover_starting_balance_date: day,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const item = res.body as { id: number; uuid: string; name: string };
    for (const key of ['m3', 'm2', 'm1', 'now'] as const) {
      await tenant.pool.query(
        `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
         SELECT bpi.id, $1, 'add', 'budget_update', 50 FROM budget_period_items bpi WHERE bpi.budget_item_id = $1 AND bpi.budget_period_id = $2`,
        [item.id, periods[key].id]
      );
    }
    return item;
  }
  /** What the envelope has left in each period, oldest first. */
  const balances = async (itemId: number) => {
    const { rows } = await tenant.pool.query<{ left: string }>(
      `SELECT calculate_remaining_for_period_item(bpi.id)::text AS left
         FROM budget_period_items bpi JOIN budget_period bp ON bp.id = bpi.budget_period_id
        WHERE bpi.budget_item_id = $1 ORDER BY bp.start_date`,
      [itemId]
    );
    return rows.map((row) => row.left);
  };
  /** Its starting-balance events: the period each is in, how it counts, and its amount. */
  const startingEvents = async (itemId: number) => {
    const { rows } = await tenant.pool.query<{ period: string; transaction_type: string; amount: string }>(
      `SELECT bp.name AS period, bpt.transaction_type, bpt.amount::text
         FROM budget_period_transactions bpt
         JOIN budget_period_items bpi ON bpi.id = bpt.budget_period_item_id
         JOIN budget_period bp ON bp.id = bpi.budget_period_id
        WHERE bpt.budget_item_id = $1 AND bpt.type = 'starting_balance' ORDER BY bpt.id`,
      [itemId]
    );
    return rows.map((row) => `${row.period}: ${row.transaction_type} ${row.amount}`);
  };
  const storedStarting = async (itemId: number) => (await one<{ b: string }>('SELECT rollover_starting_balance::text AS b FROM budget_items WHERE id = $1', [itemId])).b;
  const filing = async (uuid: string) => {
    const usage = (await request(app).get(`/api/budgets/items/${uuid}/usage`).expect(200)).body;
    expect(answerProblem(budgetItemUsageResponseSchema, usage)).toBeNull();
    return usage.starting_balance_filing as { closed_period_name: string; filed_in_period_name: string | null } | null;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Starting balance correction');
    app = express();
    app.use(express.json());
    app.use(requestScope);
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    for (const [index, key] of KEYS.entries()) {
      periods[key] = await one(
        `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
         SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int,
                d, (d + interval '1 month - 1 day')::date
           FROM (SELECT (date_trunc('month', app_today()) + make_interval(months => $1))::date AS d) m
         RETURNING id, uuid, name, to_char(start_date + 4, 'YYYY-MM-DD') AS day`,
        [index - 3]
      );
    }
  });

  beforeEach(async () => {
    await tenant.pool.query('UPDATE budget_period SET closed_at = NULL, archived_at = NULL');
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('records the change where the starting balance is while nothing from there on is closed, as before', async () => {
    const e = await envelope(100);
    expect(await balances(e.id)).toEqual(['150.00', '200.00', '250.00', '300.00', '300.00']);
    expect(await filing(e.uuid)).toBeNull();
    const res = await put(e.uuid, { rollover_starting_balance: 250 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(budgetItemResponseSchema, res.body)).toBeNull();
    expect(res.body).not.toHaveProperty('starting_balance_correction');
    expect(await startingEvents(e.id)).toEqual([`${periods.m3.name}: add 100.00`, `${periods.m3.name}: add 150.00`]);
    expect(await balances(e.id)).toEqual(['300.00', '350.00', '400.00', '450.00', '450.00']);
  });

  it('files the difference in the current open period when the origin is closed: the months before it keep their figures', async () => {
    const e = await envelope(100);
    await close('m3');
    expect(await filing(e.uuid)).toEqual({ closed_period_name: periods.m3.name, filed_in_period_name: periods.now.name });
    const before = await balances(e.id);
    expect(before).toEqual(['150.00', '200.00', '250.00', '300.00', '300.00']);

    const res = await put(e.uuid, { name: e.name, rollover: true, type: 'Envelope', rollover_starting_balance: 250 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(budgetItemResponseSchema, res.body)).toBeNull();
    expect(res.body.starting_balance_correction).toEqual({
      amount: '150.00',
      closed_period_name: periods.m3.name,
      closed_period_uuid: periods.m3.uuid,
      filed_in_period_name: periods.now.name,
      filed_in_period_uuid: periods.now.uuid,
    });
    expect(await startingEvents(e.id)).toEqual([`${periods.m3.name}: add 100.00`, `${periods.now.name}: add 150.00`]);
    // Closed and earlier months as they were; this month and the next as a change in the origin would have left them.
    expect(await balances(e.id)).toEqual(['150.00', '200.00', '250.00', '450.00', '450.00']);
    expect(await storedStarting(e.id)).toBe('250.00');
    expect(await one(
      `SELECT description FROM budget_period_transactions WHERE budget_item_id = $1 AND type = 'starting_balance' ORDER BY id DESC LIMIT 1`, [e.id]
    )).toEqual({ description: `Starting balance for ${e.name} changed from 100.00 to 250.00 (${periods.m3.name} is closed, so the correction is recorded here)` });

    // Lowered: an event that takes the difference away, in the same place; then the same value again is no change.
    const lowered = await put(e.uuid, { rollover_starting_balance: 180.5 });
    expect(lowered.body.starting_balance_correction).toMatchObject({ amount: '-69.50', filed_in_period_name: periods.now.name });
    expect(await startingEvents(e.id)).toEqual([`${periods.m3.name}: add 100.00`, `${periods.now.name}: add 150.00`, `${periods.now.name}: remove 69.50`]);
    expect(await balances(e.id)).toEqual(['150.00', '200.00', '250.00', '380.50', '380.50']);
    const same = await put(e.uuid, { rollover_starting_balance: '180.50', name: e.name });
    expect(same.status).toBe(200);
    expect(same.body).not.toHaveProperty('starting_balance_correction');
    expect((await startingEvents(e.id)).length).toBe(3);

    // Reopened, a change goes where the starting balance began again.
    await tenant.pool.query('UPDATE budget_period SET closed_at = NULL');
    expect(await filing(e.uuid)).toBeNull();
    expect((await put(e.uuid, { rollover_starting_balance: 200.5 })).body).not.toHaveProperty('starting_balance_correction');
    expect((await startingEvents(e.id)).at(-1)).toBe(`${periods.m3.name}: add 20.00`);
    expect(await balances(e.id)).toEqual(['170.00', '220.00', '270.00', '400.50', '400.50']);
  });

  // Periods are closed in order (periodOrder.ts), so an open month before a closed one is a
  // state the routes no longer make: it is set by hand here. The filing still keeps every
  // closed month's figures in it, should a ledger ever hold one.
  it('files it after the last closed period when one after the origin is closed (set by hand), naming that one', async () => {
    const e = await envelope(100);
    // The origin is open; the month after it is closed, and its balance runs on from the origin's.
    await close('m2');
    expect(await filing(e.uuid)).toEqual({ closed_period_name: periods.m2.name, filed_in_period_name: periods.now.name });
    const res = await put(e.uuid, { rollover_starting_balance: 130 });
    expect(res.body.starting_balance_correction).toMatchObject({ amount: '30.00', closed_period_name: periods.m2.name, filed_in_period_name: periods.now.name });
    expect(await balances(e.id)).toEqual(['150.00', '200.00', '250.00', '330.00', '330.00']);

    // An open month between two closed ones doesn't take it: the closed one after it would change.
    await tenant.pool.query('UPDATE budget_period SET closed_at = NULL');
    await close('m3', 'm1');
    await put(e.uuid, { rollover_starting_balance: 140 }).expect(200);
    expect((await startingEvents(e.id)).at(-1)).toBe(`${periods.now.name}: add 10.00`);
    expect(await balances(e.id)).toEqual(['150.00', '200.00', '250.00', '340.00', '340.00']);
  });

  it("files it in the latest open period that has started when today's has none to take it, else the next one", async () => {
    const e = await envelope(100);
    await close('m3');
    // An archived period is only hidden from the pickers: it is still this month's.
    await tenant.pool.query('UPDATE budget_period SET archived_at = now() WHERE id = $1', [periods.now.id]);
    expect((await put(e.uuid, { rollover_starting_balance: 105 })).body.starting_balance_correction).toMatchObject({ filed_in_period_name: periods.now.name });
    // The envelope has no row in this month's period (it was archived when the period was made, say).
    await tenant.pool.query(
      `DELETE FROM budget_period_transactions WHERE budget_item_id = $1 AND type = 'budget_update'
          AND budget_period_item_id IN (SELECT id FROM budget_period_items WHERE budget_period_id = $2)`, [e.id, periods.now.id]);
    await tenant.pool.query(
      `UPDATE budget_period_transactions SET budget_period_item_id = (SELECT id FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $3)
        WHERE budget_item_id = $1 AND budget_period_item_id IN (SELECT id FROM budget_period_items WHERE budget_period_id = $2)`,
      [e.id, periods.now.id, periods.m1.id]);
    await tenant.pool.query('DELETE FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [e.id, periods.now.id]);
    expect((await put(e.uuid, { rollover_starting_balance: 110 })).body.starting_balance_correction).toMatchObject({ filed_in_period_name: periods.m1.name });
    await close('m2', 'm1');
    expect((await put(e.uuid, { rollover_starting_balance: 120 })).body.starting_balance_correction).toMatchObject({ filed_in_period_name: periods.next.name });
  });

  it('refuses when no open period can take the correction: 409 NO_OPEN_BUDGET_PERIOD, nothing saved', async () => {
    const e = await envelope(100);
    await close('m3', 'm2', 'm1', 'now', 'next');
    expect(await filing(e.uuid)).toEqual({ closed_period_name: periods.m3.name, filed_in_period_name: null });
    const res = await put(e.uuid, { name: 'Renamed too', rollover_starting_balance: 250 });
    expect([res.status, res.body.code]).toEqual([409, 'NO_OPEN_BUDGET_PERIOD']);
    expect(res.body.error).toBe(
      `${periods.m3.name} is closed, and there is no open budget period after it to record the change in. ` +
      `Create the budget period for this month, or ask an admin to reopen ${periods.m3.name} from Close-out.`
    );
    expect(await one('SELECT name, rollover_starting_balance::text AS b FROM budget_items WHERE id = $1', [e.id])).toEqual({ name: e.name, b: '100.00' });
    expect(await startingEvents(e.id)).toEqual([`${periods.m3.name}: add 100.00`]);
    // The rest of the item still saves while its starting balance is sent back unchanged.
    expect((await put(e.uuid, { name: e.name, rollover_starting_balance: 100, notes: 'kept' })).status).toBe(200);
  });

  it('files a new envelope’s starting balance in the current open period when its date is in a closed month', async () => {
    await close('m3', 'm2');
    const res = await request(app).post('/api/budgets/items').send({
      name: `Envelope ${++seq}`, expense_type: 'Expense', type: 'Envelope', rollover: true,
      rollover_starting_balance: 80, rollover_starting_balance_date: periods.m3.day,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.starting_balance_correction).toMatchObject({ amount: '80.00', closed_period_name: periods.m3.name, filed_in_period_name: periods.now.name });
    expect(await startingEvents(res.body.id)).toEqual([`${periods.now.name}: add 80.00`]);
    // Made after the two were closed, it has no row in them (their lists stay as they were
    // closed): its rows, and what it has left in each, start one month ago.
    const { rows } = await tenant.pool.query<{ period: string }>(
      `SELECT bp.name AS period FROM budget_period_items bpi JOIN budget_period bp ON bp.id = bpi.budget_period_id
        WHERE bpi.budget_item_id = $1 ORDER BY bp.start_date`, [res.body.id]);
    expect(rows.map((row) => row.period)).toEqual([periods.m1.name, periods.now.name, periods.next.name]);
    expect(await balances(res.body.id)).toEqual(['0.00', '80.00', '80.00']);
  });

  it('records it in the first row after its month while nothing is closed and its month has no row of it', async () => {
    // Made with no starting balance while three and two months ago were closed: no row there.
    await close('m3', 'm2');
    const made = await request(app).post('/api/budgets/items').send({
      name: `Envelope ${++seq}`, expense_type: 'Expense', type: 'Envelope', rollover: true,
      rollover_starting_balance: 0, rollover_starting_balance_date: periods.m3.day,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    // Opened again by hand (as before a reopen gave a month a row for each item made meanwhile).
    await tenant.pool.query('UPDATE budget_period SET closed_at = NULL');
    expect(await filing(made.body.uuid)).toBeNull();
    const res = await put(made.body.uuid, { rollover_starting_balance: 30 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).not.toHaveProperty('starting_balance_correction');
    expect(await startingEvents(made.body.id)).toEqual([`${periods.m1.name}: add 30.00`]);
  });

  it("still refuses to move the starting balance's date across a closed period", async () => {
    const e = await envelope(100, periods.m1.day);
    await close('m2');
    // From last month to three months ago: the closed month between them would gain the balance.
    const res = await put(e.uuid, { rollover_starting_balance_date: periods.m3.day });
    expect([res.status, res.body.code]).toEqual([409, 'BUDGET_PERIOD_CLOSED']);
    expect(await startingEvents(e.id)).toEqual([`${periods.m1.name}: add 100.00`]);
    // Within the open months after it, it moves.
    expect((await put(e.uuid, { rollover_starting_balance_date: periods.now.day })).status).toBe(200);
    expect(await startingEvents(e.id)).toEqual([`${periods.now.name}: add 100.00`]);
  });

  /** The usage answer's `starting_balance_date`: which date changes the server allows. */
  const dateRule = async (uuid: string) => {
    const usage = (await request(app).get(`/api/budgets/items/${uuid}/usage`).expect(200)).body;
    expect(answerProblem(budgetItemUsageResponseSchema, usage)).toBeNull();
    return usage.starting_balance_date as { can_set: boolean; can_clear: boolean; earliest: string | null; latest: string | null; closed_period_name: string | null };
  };
  const dayAfter = (day: string) => addDays(day, 1);
  const endOf = async (key: Key) => (await one<{ d: string }>('SELECT end_date AS d FROM budget_period WHERE id = $1', [periods[key].id])).d;

  it('says which starting dates may be set: any while nothing is closed, none while its month is closed, else after the closed months', async () => {
    const e = await envelope(100, periods.m1.day);
    expect(await dateRule(e.uuid)).toEqual({ can_set: true, can_clear: true, earliest: null, latest: null, closed_period_name: null });
    await close('m3', 'm2');
    const after = await dateRule(e.uuid);
    expect(after).toEqual({ can_set: true, can_clear: true, earliest: dayAfter(await endOf('m2')), latest: null, closed_period_name: periods.m2.name });
    // Exactly those: the day before earliest is refused, naming the closed month, and earliest moves it.
    const refused = await put(e.uuid, { rollover_starting_balance_date: await endOf('m2') });
    expect([refused.status, refused.body.code, refused.body.budget_period_name]).toEqual([409, 'BUDGET_PERIOD_CLOSED', periods.m2.name]);
    expect(await startingEvents(e.id)).toEqual([`${periods.m1.name}: add 100.00`]);
    expect((await put(e.uuid, { rollover_starting_balance_date: after.earliest })).status).toBe(200);
    expect((await put(e.uuid, { rollover_starting_balance_date: periods.next.day })).status).toBe(200);
    expect(await startingEvents(e.id)).toEqual([`${periods.next.name}: add 100.00`]);
    // With its own month closed too, no date may be set; the date may still be cleared, which leaves it where it is.
    await tenant.pool.query('UPDATE budget_period SET closed_at = now() WHERE start_date <= $1', [periods.now.day]);
    expect(await dateRule(e.uuid)).toMatchObject({ can_set: true, earliest: dayAfter(await endOf('now')) });
    await close('next');
    expect(await dateRule(e.uuid)).toEqual({ can_set: false, can_clear: true, earliest: null, latest: null, closed_period_name: periods.next.name });
    const moved = await put(e.uuid, { rollover_starting_balance_date: dayAfter(await endOf('next')) });
    expect([moved.status, moved.body.code]).toEqual([409, 'BUDGET_PERIOD_CLOSED']);
    const cleared = await put(e.uuid, { rollover_starting_balance_date: null });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(await one('SELECT rollover_starting_balance_date FROM budget_items WHERE id = $1', [e.id])).toEqual({ rollover_starting_balance_date: null });
    expect(await startingEvents(e.id)).toEqual([`${periods.next.name}: add 100.00`]);
  });

  it('lets an envelope with no starting balance yet take any date, a closed month’s too, with its amount filed as a correction', async () => {
    const e = await envelope(0, periods.now.day);
    await close('m3', 'm2');
    expect(await dateRule(e.uuid)).toEqual({ can_set: true, can_clear: true, earliest: null, latest: null, closed_period_name: null });
    expect((await put(e.uuid, { rollover_starting_balance_date: periods.m3.day })).status).toBe(200);
    expect(await startingEvents(e.id)).toEqual([]);
    // The date and an amount at once: the amount goes where the date says, closed, so it is a correction.
    const both = await put(e.uuid, { rollover_starting_balance_date: periods.m2.day, rollover_starting_balance: 40 });
    expect(both.status, JSON.stringify(both.body)).toBe(200);
    expect(both.body.starting_balance_correction).toMatchObject({ amount: '40.00', closed_period_name: periods.m2.name, filed_in_period_name: periods.now.name });
    expect(await startingEvents(e.id)).toEqual([`${periods.now.name}: add 40.00`]);
    // Now it has one, in an open month after the closed ones, with its date in a closed one: dates after the closed months only.
    expect(await dateRule(e.uuid)).toEqual({ can_set: true, can_clear: true, earliest: dayAfter(await endOf('m2')), latest: null, closed_period_name: periods.m2.name });
  });

  it('holds the period it files in open until it commits: a close meanwhile waits', async () => {
    const e = await envelope(100);
    await close('m3');
    const item = { id: e.id, name: e.name, rollover_starting_balance_date: periods.m3.day };
    await withTenant(tenant.tenantId, async () => {
      const change = await new BudgetService().changeStartingBalance(item, 10000, 12500, tenant.userId);
      expect(change?.correction).toMatchObject({ amountCents: 2500, filedIn: { uuid: periods.now.uuid } });
      // Closing takes the period's row FOR UPDATE; it can't have it while this change is open.
      const client = await tenant.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL lock_timeout = '200ms'`);
        await expect(client.query('SELECT id FROM budget_period WHERE id = $1 FOR UPDATE', [periods.now.id])).rejects.toMatchObject({ code: '55P03' });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
  });
});
