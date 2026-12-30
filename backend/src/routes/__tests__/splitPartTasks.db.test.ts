import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import express, { Express, type RequestHandler } from 'express';
import { createTransactionsRoutes } from '../transactions.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { withTenant } from '../../db/withTenant.js';
import { loadReviewFacts, loadWeekSummary } from '../../services/notifications/facts.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The parts of a split that need review: what marking the charge reviewed does to them, when one
 * is a task of its own, and what a budget period's close-out counts (and lists) of them. A charge
 * marked reviewed left its parts waiting, which kept its month from closing while Tasks, Home and
 * the reminders all said there was nothing to review.
 */
type Review = 'needs review' | 'reviewed' | 'flagged';
interface Part { amount?: number; review?: Review; period?: number | null; assignee?: number | null }
interface Charge { uuid: string; id: number; parts: string[] }

describe("A split's parts that need review", () => {
  // Long past, so every period here has ended.
  const YEAR = 2018;
  let tenant: TestTenant;
  let app: Express;
  let checking: number;
  let merchant: number;
  let january: { id: number; uuid: string };
  let december: { id: number; uuid: string };

  const one = async <T>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;

  /** A split charge: its parent and its parts, in one statement (they add up when it commits). */
  const charge = async (parent: { review: Review; period?: number | null; date?: string; assignee?: number | null }, parts: Part[]): Promise<Charge> => {
    const rows = parts.map((part, at) => ({
      amount: part.amount ?? -10 - at,
      review: part.review ?? 'needs review',
      period: part.period === undefined ? december.id : part.period,
      assignee: part.assignee ?? null,
      at,
    }));
    return one<Charge>(
      `WITH parent AS (
         INSERT INTO transactions (description, amount, type, transaction_date, account_id, merchant_id, is_split_parent, review_status, budget_period_id, assigned_to)
         VALUES ('Order', $1, 'expense', $2, $3, $4, true, $5, $6, $7) RETURNING id, uuid
       ), children AS (
         INSERT INTO transactions (description, amount, type, transaction_date, account_id, merchant_id, parent_transaction_id, review_status, budget_period_id, assigned_to)
         SELECT 'Part ' || p.at, p.amount, 'expense', $2, $3, $4, parent.id, p.review, p.period, p.assignee
           FROM parent, jsonb_to_recordset($8::jsonb) AS p(amount numeric, review text, period integer, assignee integer, at integer)
          ORDER BY p.at
         RETURNING uuid, description
       )
       SELECT (SELECT id FROM parent) AS id, (SELECT uuid FROM parent) AS uuid, (SELECT array_agg(uuid::text ORDER BY description) FROM children) AS parts`,
      [
        rows.reduce((sum, row) => sum + row.amount, 0), parent.date ?? `${YEAR}-12-10`, checking, merchant, parent.review,
        parent.period === undefined ? december.id : parent.period, parent.assignee ?? null, JSON.stringify(rows),
      ],
    );
  };

  const reviews = async (made: Charge): Promise<string[]> =>
    (await tenant.pool.query<{ review_status: string }>('SELECT review_status FROM transactions WHERE uuid = ANY($1::uuid[]) ORDER BY description', [made.parts])).rows
      .map((row) => row.review_status);
  const reviewOf = async (uuid: string) => (await one<{ review_status: string }>('SELECT review_status FROM transactions WHERE uuid = $1', [uuid])).review_status;

  type Row = { uuid: string; split_of: { uuid: string; amount: number; merchant_name: string | null; description: string | null } | null };
  const list = async (query: Record<string, string | number>): Promise<{ rows: Row[]; total: number }> => {
    const res = await request(app).get('/api/transactions/paginated').query({ limit: 200, ...query });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { rows: res.body.transactions, total: res.body.pagination.total };
  };
  const uuids = async (query: Record<string, string | number>) => (await list(query)).rows.map((row) => row.uuid).sort();
  const closeOut = async (period: { uuid: string }) => {
    const res = await request(app).get(`/api/budget-periods/${period.uuid}/close-out`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { toReview: res.body.to_review as number, note: res.body.steps[0].note as string };
  };
  /** What December's close-out counts, checked against the rows its link lists. */
  const keepsOpen = async (period: { uuid: string }) => {
    const { toReview, note } = await closeOut(period);
    const listed = await uuids({ tasks: 'true', close_out_period: period.uuid });
    expect(listed).toHaveLength(toReview);
    expect(note).toBe(toReview === 0 ? 'Nothing overspent' : `${toReview} ${toReview === 1 ? 'transaction' : 'transactions'} to review`);
    return listed;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Split parts that need review');
    app = express();
    app.use(express.json());
    const asMember: RequestHandler = (req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    };
    app.use(asMember);
    app.use(tenant.context());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use('/api/budget-periods', createBudgetPeriodRoutes());
    checking = (await one<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Parts checking', 'checking', 'cash', 'Asset') RETURNING id`)).id;
    merchant = (await one<{ id: number }>(`INSERT INTO merchants (name) VALUES ('Parts store') RETURNING id`)).id;
    await tenant.pool.query(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount) VALUES ('Parts item', 'Expense', 'Monthly', 1000)`);
    const period = async (month: number) => {
      const res = await request(app).post('/api/budget-periods').send({ year: YEAR, month, associate_transactions: false });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return one<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period WHERE id = $1', [res.body.period_id]);
    };
    january = await period(1);
    december = await period(12);
  });

  afterEach(async () => {
    await tenant.pool.query('UPDATE budget_period SET closed_at = NULL, closed_unchecked = false');
    await tenant.pool.query('DELETE FROM transactions WHERE parent_transaction_id IS NULL');
  });
  afterAll(async () => {
    await tenant?.cleanup();
  });

  describe('marking the charge reviewed', () => {
    const ROUTES: [name: string, mark: (uuid: string, review: Review) => request.Test][] = [
      ['one edit', (uuid, review) => request(app).put(`/api/transactions/${uuid}`).send({ review_status: review })],
      ['a bulk edit', (uuid, review) => request(app).put('/api/transactions/bulk').send({ transactionUuids: [uuid], updates: { review_status: review } })],
    ];

    it.each(ROUTES)('marks its parts that need review with %s, and leaves a flagged one', async (_name, mark) => {
      const made = await charge({ review: 'needs review' }, [{}, { review: 'flagged' }, {}]);
      const bystander = await charge({ review: 'needs review' }, [{}, {}]);
      const res = await mark(made.uuid, 'reviewed');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await reviewOf(made.uuid)).toBe('reviewed');
      expect(await reviews(made)).toEqual(['reviewed', 'flagged', 'reviewed']);
      expect(await reviews(bystander)).toEqual(['needs review', 'needs review']);
    });

    it.each(ROUTES)('goes one way only with %s: put back, or flagged, it leaves its parts', async (_name, mark) => {
      const made = await charge({ review: 'reviewed' }, [{ review: 'reviewed' }, { review: 'needs review' }]);
      for (const review of ['needs review', 'flagged'] as const) {
        expect((await mark(made.uuid, review)).status).toBe(200);
        expect(await reviews(made)).toEqual(['reviewed', 'needs review']);
      }
    });

    it.each(ROUTES)('leaves the charge as it is when a part is marked with %s', async (_name, mark) => {
      const made = await charge({ review: 'needs review' }, [{}, {}]);
      expect((await mark(made.parts[0]!, 'reviewed')).status).toBe(200);
      expect(await reviewOf(made.uuid)).toBe('needs review');
      expect(await reviews(made)).toEqual(['reviewed', 'needs review']);
    });

    it.each(ROUTES)('is refused with %s when a part is in a closed period, nothing saved', async (_name, mark) => {
      const made = await charge({ review: 'needs review' }, [{ period: january.id }, {}]);
      await tenant.pool.query('UPDATE budget_period SET closed_at = now(), closed_unchecked = true WHERE id = $1', [january.id]);
      const res = await mark(made.uuid, 'reviewed');
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('BUDGET_PERIOD_CLOSED');
      expect(await reviewOf(made.uuid)).toBe('needs review');
      expect(await reviews(made)).toEqual(['needs review', 'needs review']);
    });

    it('counts the transactions named, not their parts, in a bulk edit', async () => {
      const made = await charge({ review: 'needs review' }, [{}, {}]);
      const res = await request(app).put('/api/transactions/bulk').send({ transactionUuids: [made.uuid], updates: { review_status: 'reviewed' } });
      expect(res.body.updated).toBe(1);
      expect(res.body.transactions.map((row: { uuid: string }) => row.uuid)).toEqual([made.uuid]);
    });

    // The edit page's Save Changes sends every field back.
    it('leaves a part put back on its own when a reviewed charge is saved as it is', async () => {
      const made = await charge({ review: 'reviewed' }, [{ review: 'needs review' }, { review: 'reviewed' }]);
      const res = await request(app).put(`/api/transactions/${made.uuid}`).send({ review_status: 'reviewed', notes: 'Kept' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await reviews(made)).toEqual(['needs review', 'reviewed']);
    });
  });

  describe('as tasks', () => {
    it('are listed and counted when the charge is reviewed, as its close-out counts them', async () => {
      const made = await charge({ review: 'reviewed' }, [{}, {}, {}]);
      const { rows, total } = await list({ tasks: 'true' });
      expect(rows.map((row) => row.uuid).sort()).toEqual([...made.parts].sort());
      expect(total).toBe(3);
      expect(rows[0]!.split_of).toEqual({ uuid: made.uuid, amount: -33, merchant_name: 'Parts store', description: 'Order' });
      expect(await keepsOpen(december)).toEqual([...made.parts].sort());
    });

    it('are the one task of their charge while it waits too', async () => {
      const made = await charge({ review: 'needs review' }, [{}, {}, {}]);
      const { rows } = await list({ tasks: 'true' });
      expect(rows.map((row) => [row.uuid, row.split_of])).toEqual([[made.uuid, null]]);
      expect(await keepsOpen(december)).toEqual([made.uuid]);
    });

    it('are left out by review_status alone: that list is of whole transactions', async () => {
      const made = await charge({ review: 'reviewed' }, [{}, {}]);
      expect(await uuids({ review_status: 'needs review' })).toEqual([]);
      expect(await uuids({})).toEqual([made.uuid]);
    });

    it('follow their own assignee, in the list and in the reminders', async () => {
      const made = await charge({ review: 'reviewed' }, [{ assignee: tenant.userId }, {}]);
      expect(await uuids({ tasks: 'true', assigned_to: tenant.userId })).toEqual([made.parts[0]]);
      expect(await uuids({ tasks: 'true', assigned_to_or_unassigned: 0 })).toEqual([made.parts[1]]);
      await withTenant(tenant.tenantId, async () => {
        const facts = await loadReviewFacts([tenant.userId], `${YEAR}-12-20`);
        expect(facts.get(tenant.userId)).toEqual({ unreviewed_count: 1, unreviewed_total: 10, oldest_unreviewed_days: 10 });
        expect((await loadWeekSummary(`${YEAR}-12-20`, `${YEAR}-12-20`)).toReview).toBe(2);
      });
    });

    it('are each one step for Previous and Next, a part that has left the list included', async () => {
      const first = await charge({ review: 'reviewed', date: `${YEAR}-12-12` }, [{}, {}]);
      const whole = await charge({ review: 'needs review', date: `${YEAR}-12-11` }, [{}, {}]);
      const last = await charge({ review: 'reviewed', date: `${YEAR}-12-10` }, [{}, { review: 'reviewed' }, {}]);
      for (const query of [{ tasks: 'true' }, { tasks: 'true', close_out_period: december.uuid }]) {
        const listed = (await list(query)).rows.map((row) => row.uuid);
        expect([...listed].sort()).toEqual([...first.parts, whole.uuid, last.parts[0], last.parts[2]].sort());
        const at = async (uuid: string) => (await request(app).get(`/api/transactions/${uuid}/neighbours`).query(query).expect(200)).body;
        for (const [index, uuid] of listed.entries()) {
          expect(await at(uuid)).toEqual({ previous: listed[index - 1] ?? null, next: listed[index + 1] ?? null, position: index });
        }
        // Reviewed: out of the list, and still between the two rows it was between.
        expect(await at(last.parts[1]!)).toEqual({ previous: last.parts[2], next: last.parts[0], position: listed.length - 1 });
      }
    });
  });

  describe('in the close-out of their period', () => {
    it('count when the charge waits in another period', async () => {
      const made = await charge({ review: 'needs review', period: january.id }, [{}, { review: 'reviewed' }]);
      expect(await keepsOpen(december)).toEqual([made.parts[0]]);
      expect(await keepsOpen(january)).toEqual([made.uuid]);
    });

    it('count when the charge waits under no period, beside the charge itself in the month of its day', async () => {
      const elsewhere = await charge({ review: 'needs review', period: null, date: `${YEAR}-06-10` }, [{}, {}]);
      expect(await keepsOpen(december)).toEqual([...elsewhere.parts].sort());
      const here = await charge({ review: 'needs review', period: null }, [{}, {}]);
      expect(await keepsOpen(december)).toEqual([...elsewhere.parts, here.uuid, ...here.parts].sort());
    });

    it('list nothing for a period that is not there, nor count once it is closed', async () => {
      await charge({ review: 'reviewed' }, [{}, {}]);
      expect(await uuids({ tasks: 'true', close_out_period: '00000000-0000-7000-8000-000000000000' })).toEqual([]);
      expect(await uuids({ tasks: 'true', close_out_period: 'december' })).toEqual([]);
      await tenant.pool.query('UPDATE budget_period SET closed_at = now(), closed_unchecked = true');
      expect((await closeOut(december)).toReview).toBe(0);
    });
  });

  it("shows each part's review status on the charge", async () => {
    const made = await charge({ review: 'reviewed' }, [{}, { review: 'reviewed' }, { review: 'flagged' }]);
    const res = await request(app).get(`/api/transactions/${made.uuid}`).expect(200);
    expect(res.body.split_children.map((part: { review_status: string }) => part.review_status)).toEqual(['needs review', 'reviewed', 'flagged']);
  });
});
