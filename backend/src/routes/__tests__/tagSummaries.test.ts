import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { answerProblem, tagSummaryResponseSchema } from '@nuggets/shared';
import { createTagsRoutes } from '../tags.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * GET /api/tags/summaries: every tag's count and totals in a range, in one answer, for the
 * figures of the tag list. Each row is what GET /api/tags/:uuid/summary answers for that
 * tag: a parent rolls up the tags below it, a transaction counts once however many of
 * those tags it carries, and the range is on the transaction's own date.
 */
describe('Tag summaries, every tag at once', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let foodUuid = '';
  let restaurantsUuid = '';
  let emptyUuid = '';

  interface SummaryRow {
    tag_uuid: string;
    tag_name: string;
    transaction_count: string;
    total_amount: string;
    income_amount: string;
    expense_amount: string;
  }
  const summaries = async (query: Record<string, string> = {}): Promise<SummaryRow[]> =>
    (await request(app).get('/api/tags/summaries').query(query).expect(200)).body as SummaryRow[];
  const of = (rows: SummaryRow[], uuid: string) => rows.find((row) => row.tag_uuid === uuid);

  beforeAll(async () => {
    tenant = await createTestTenant('Tag summaries');
    other = await createTestTenant('Tag summaries, another ledger');
    const tagOf = async (pool: TestTenant['pool'], name: string, parentId: number | null = null) =>
      (await pool.query<{ id: number; uuid: string }>(`INSERT INTO tags (name, parent_id) VALUES ($1, $2) RETURNING id, uuid`, [name, parentId])).rows[0];
    const accountOf = async (pool: TestTenant['pool']) =>
      (
        await pool.query<{ id: number }>(
          `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`
        )
      ).rows[0].id;
    const transactionOf = async (pool: TestTenant['pool'], accountId: number, amount: string, day: string, tagIds: number[]) => {
      const id = (
        await pool.query<{ id: number }>(
          `INSERT INTO transactions (account_id, amount, description, transaction_date, type, status)
           VALUES ($1, $2, 'Fixture', $3, $4, 'cleared') RETURNING id`,
          [accountId, amount, day, amount.startsWith('-') ? 'expense' : 'income']
        )
      ).rows[0].id;
      for (const tagId of tagIds) {
        await pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [tagId, id]);
      }
    };

    const food = await tagOf(tenant.pool, 'Food');
    const restaurants = await tagOf(tenant.pool, 'Restaurants', food.id);
    const empty = await tagOf(tenant.pool, 'Empty');
    foodUuid = food.uuid;
    restaurantsUuid = restaurants.uuid;
    emptyUuid = empty.uuid;
    const accountId = await accountOf(tenant.pool);
    // March: a dinner and a refund carrying the tag and its sub-tag, groceries carrying only
    // the parent. April: a lunch carrying only the sub-tag.
    await transactionOf(tenant.pool, accountId, '-200.00', '2026-03-15', [food.id, restaurants.id]);
    await transactionOf(tenant.pool, accountId, '15.00', '2026-03-16', [food.id, restaurants.id]);
    await transactionOf(tenant.pool, accountId, '-30.00', '2026-03-17', [food.id]);
    await transactionOf(tenant.pool, accountId, '-40.00', '2026-04-02', [restaurants.id]);

    // Another ledger's tag, with a transaction of its own in March.
    const theirs = await tagOf(other.pool, 'Theirs');
    await transactionOf(other.pool, await accountOf(other.pool), '-99.00', '2026-03-15', [theirs.id]);

    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/tags', createTagsRoutes());
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('answers every tag of the ledger, by level then name, as the summary schema says', async () => {
    const rows = await summaries();
    expect(rows.map((row) => row.tag_name)).toEqual(['Empty', 'Food', 'Restaurants']);
    expect(answerProblem(tagSummaryResponseSchema.array(), rows)).toBeNull();
  });

  it('rolls a sub-tag up into its parent, each transaction once', async () => {
    const rows = await summaries();
    expect(of(rows, foodUuid)).toMatchObject({ transaction_count: '4', total_amount: '-255.00', income_amount: '15.00', expense_amount: '-270.00' });
    expect(of(rows, restaurantsUuid)).toMatchObject({ transaction_count: '3', total_amount: '-225.00' });
    expect(of(rows, emptyUuid)).toMatchObject({ transaction_count: '0', total_amount: '0.00', income_amount: '0.00', expense_amount: '0.00' });
  });

  it('keeps to the range, by transaction date', async () => {
    const march = await summaries({ start_date: '2026-03-01', end_date: '2026-03-31' });
    expect(of(march, foodUuid)).toMatchObject({ transaction_count: '3', total_amount: '-215.00' });
    expect(of(march, restaurantsUuid)).toMatchObject({ transaction_count: '2', total_amount: '-185.00' });

    const april = await summaries({ start_date: '2026-04-01', end_date: '2026-04-30' });
    expect(of(april, foodUuid)).toMatchObject({ transaction_count: '1', total_amount: '-40.00' });
    expect(of(april, restaurantsUuid)).toMatchObject({ transaction_count: '1', total_amount: '-40.00' });
    // A tag nothing in the range carries is still listed, at zero.
    expect(of(april, emptyUuid)).toMatchObject({ transaction_count: '0', total_amount: '0.00' });
  });

  it("answers each tag what the tag's own summary answers", async () => {
    const range = { start_date: '2026-03-01', end_date: '2026-03-31' };
    const rows = await summaries(range);
    for (const uuid of [foodUuid, restaurantsUuid, emptyUuid]) {
      const one = await request(app).get(`/api/tags/${uuid}/summary`).query(range).expect(200);
      expect(of(rows, uuid)).toEqual(one.body);
    }
  });

  it("leaves out another ledger's tags", async () => {
    const rows = await summaries();
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.tag_name)).not.toContain('Theirs');
  });

  it('answers 400 for a date that is not YYYY-MM-DD', async () => {
    await request(app).get('/api/tags/summaries').query({ start_date: 'not-a-date' }).expect(400);
    await request(app).get('/api/tags/summaries').query({ end_date: '2026-02-30' }).expect(400);
  });

  it('is not taken for a tag named "summaries"', async () => {
    // GET /:uuid answers one tag, not a list.
    const res = await request(app).get('/api/tags/summaries').expect(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});
