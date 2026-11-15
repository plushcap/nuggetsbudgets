import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { Pool } from 'pg';
import { BULK_TAG_MAX_TAGS, BULK_TAG_MAX_TRANSACTIONS } from '@nuggets/shared';
import { createTransactionsRoutes } from '../transactions.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * POST /api/transactions/bulk/tags: several tags put on several transactions in one request
 * (the transaction list's "Tag" sent one request a tag and transaction). All of them, or,
 * when a uuid names nothing in the ledger, none.
 */
describe('POST /api/transactions/bulk/tags', () => {
  let app: Express;
  let pool: Pool;
  let tenant: TestTenant;
  let other: TestTenant;
  type Ref = { id: number; uuid: string };
  let account: Ref;
  let trip: Ref;
  let kids: Ref;
  let work: Ref;
  let theirTransaction: Ref;
  let theirTag: Ref;

  const NOWHERE = '00000000-0000-0000-0000-000000000000';
  const one = async <T = Ref>(db: Pool, text: string, params: unknown[] = []) => (await db.query(text, params)).rows[0] as T;
  const expense = (db: Pool, accountId: number) =>
    one(
      db,
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description)
       VALUES ($1, -5, '2026-06-12', 'expense', 'Bulk tag fixture') RETURNING id, uuid`,
      [accountId],
    );
  const newAccount = (db: Pool) =>
    one(db, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Bulk tag checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
  /** Each tagging of a transaction in this ledger, as "transaction id:tag name", in order. */
  const taggings = async (db: Pool = pool) =>
    (
      await db.query(
        `SELECT tg.taggable_id || ':' || t.name AS pair FROM taggings tg JOIN tags t ON t.id = tg.tag_id
          WHERE tg.taggable_type = 'transaction' ORDER BY tg.taggable_id, t.name`,
      )
    ).rows.map((r) => r.pair as string);
  const send = (body: unknown) => request(app).post('/api/transactions/bulk/tags').send(body as object);

  beforeAll(async () => {
    tenant = await createTestTenant('Bulk tags');
    other = await createTestTenant('Bulk tags other');
    pool = tenant.pool;
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/transactions', createTransactionsRoutes());

    account = await newAccount(pool);
    trip = await one(pool, `INSERT INTO tags (name) VALUES ('Trip') RETURNING id, uuid`);
    kids = await one(pool, `INSERT INTO tags (name) VALUES ('Kids') RETURNING id, uuid`);
    work = await one(pool, `INSERT INTO tags (name) VALUES ('Work') RETURNING id, uuid`);
    theirTransaction = await expense(other.pool, (await newAccount(other.pool)).id);
    theirTag = await one(other.pool, `INSERT INTO tags (name) VALUES ('Theirs') RETURNING id, uuid`);
  });

  afterAll(async () => {
    await tenant.cleanup();
    await other.cleanup();
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM taggings WHERE taggable_type = 'transaction'`);
  });

  it('puts every tag on every transaction, and answers how many it added', async () => {
    const first = await expense(pool, account.id);
    const second = await expense(pool, account.id);
    const third = await expense(pool, account.id);

    const res = await send({ transactionUuids: [first.uuid, second.uuid, third.uuid], tagUuids: [trip.uuid, kids.uuid] }).expect(200);
    expect(res.body).toEqual({ added: 6 });
    expect(await taggings()).toEqual([
      `${first.id}:Kids`, `${first.id}:Trip`, `${second.id}:Kids`, `${second.id}:Trip`, `${third.id}:Kids`, `${third.id}:Trip`,
    ]);

    // As a tag added by hand: who added it, and its kind.
    const audit = await pool.query(`SELECT DISTINCT user_id, type, tenant_id FROM taggings WHERE taggable_type = 'transaction'`);
    expect(audit.rows).toEqual([{ user_id: tenant.userId, type: 'manual', tenant_id: tenant.tenantId }]);
  });

  it('leaves a tag a transaction already has, counts only the new ones, and adds none when sent again', async () => {
    const first = await expense(pool, account.id);
    const second = await expense(pool, account.id);
    await request(app).post(`/api/transactions/${first.uuid}/tags/${trip.uuid}`).expect(200);
    const existing = await one<{ id: number }>(pool, `SELECT id FROM taggings WHERE taggable_id = $1 AND tag_id = $2`, [first.id, trip.id]);

    const body = { transactionUuids: [first.uuid, second.uuid], tagUuids: [trip.uuid, work.uuid] };
    expect((await send(body).expect(200)).body).toEqual({ added: 3 });
    expect((await send(body).expect(200)).body).toEqual({ added: 0 });
    expect(await taggings()).toEqual([`${first.id}:Trip`, `${first.id}:Work`, `${second.id}:Trip`, `${second.id}:Work`]);
    // The one it had is the same row, not a replacement.
    expect(await one(pool, `SELECT id FROM taggings WHERE taggable_id = $1 AND tag_id = $2`, [first.id, trip.id])).toEqual(existing);
  });

  it('counts a uuid sent twice, or in capitals, once', async () => {
    const first = await expense(pool, account.id);
    const res = await send({ transactionUuids: [first.uuid, first.uuid.toUpperCase()], tagUuids: [trip.uuid, trip.uuid] }).expect(200);
    expect(res.body).toEqual({ added: 1 });
    expect(await taggings()).toEqual([`${first.id}:Trip`]);
  });

  it("answers 400 INVALID_REFERENCE for another ledger's transaction or tag, or one that isn't there, and tags nothing", async () => {
    const mine = await expense(pool, account.id);
    const theirsBefore = await taggings(other.pool);

    for (const [body, field] of [
      [{ transactionUuids: [mine.uuid, theirTransaction.uuid], tagUuids: [trip.uuid] }, 'transactionUuids'],
      [{ transactionUuids: [mine.uuid, NOWHERE], tagUuids: [trip.uuid] }, 'transactionUuids'],
      [{ transactionUuids: [mine.uuid], tagUuids: [trip.uuid, theirTag.uuid] }, 'tagUuids'],
      [{ transactionUuids: [mine.uuid], tagUuids: [trip.uuid, NOWHERE] }, 'tagUuids'],
      // Their transaction with their own tag is refused just the same.
      [{ transactionUuids: [theirTransaction.uuid], tagUuids: [theirTag.uuid] }, 'transactionUuids'],
    ] as const) {
      const res = await send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toMatchObject({ code: 'INVALID_REFERENCE', field });
      // Another ledger's row and no row answer alike.
      expect(res.body.error).toBe(`${field} names ${field === 'tagUuids' ? 'a tag' : 'a transaction'} that isn't in this tenant`);
    }
    expect(await taggings()).toEqual([]);
    expect(await taggings(other.pool)).toEqual(theirsBefore);
    const owner = await other.pool.query(`SELECT count(*)::int AS n FROM taggings WHERE taggable_id = $1 AND taggable_type = 'transaction'`, [theirTransaction.id]);
    expect(owner.rows[0].n).toBe(0);
  });

  // A closed budget period makes its transactions read-only, but for their notes, assignee and
  // tags: tagging several at once is a tag on each, and writes nothing else of them.
  it('tags a transaction of a closed budget period, and changes nothing else of it', async () => {
    const period = await one<{ id: number }>(
      pool,
      `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date, closed_at)
       VALUES ('January 2019', 'January', 2019, 1, '2019-01-01', '2019-01-31', now()) RETURNING id`,
    );
    const closed = await one(
      pool,
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id)
       VALUES ($1, -5, '2019-01-05', 'expense', 'Bulk tag closed month', $2) RETURNING id, uuid`,
      [account.id, period.id],
    );
    const row = () => one<Record<string, unknown>>(pool, 'SELECT * FROM transactions WHERE id = $1', [closed.id]);
    const before = await row();

    const res = await send({ transactionUuids: [closed.uuid], tagUuids: [trip.uuid] }).expect(200);
    expect(res.body).toEqual({ added: 1 });
    expect(await taggings()).toEqual([`${closed.id}:Trip`]);
    expect(await row()).toEqual(before);
  });

  it('answers 400 for an empty or missing list, a value that is not a uuid, and a list past its bound', async () => {
    const mine = await expense(pool, account.id);
    const uuids = (n: number) => Array.from({ length: n }, (_, i) => `0190a000-0000-7000-8000-${String(i).padStart(12, '0')}`);
    for (const body of [
      {},
      { transactionUuids: [mine.uuid] },
      { tagUuids: [trip.uuid] },
      { transactionUuids: [], tagUuids: [trip.uuid] },
      { transactionUuids: [mine.uuid], tagUuids: [] },
      { transactionUuids: mine.uuid, tagUuids: [trip.uuid] },
      { transactionUuids: [mine.uuid], tagUuids: ['../admin'] },
      { transactionUuids: [String(mine.id)], tagUuids: [trip.uuid] },
      { transactionUuids: uuids(BULK_TAG_MAX_TRANSACTIONS + 1), tagUuids: [trip.uuid] },
      { transactionUuids: [mine.uuid], tagUuids: uuids(BULK_TAG_MAX_TAGS + 1) },
    ]) {
      const res = await send(body);
      expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(res.body.code).not.toBe('INVALID_REFERENCE');
    }
    expect(await taggings()).toEqual([]);
  });

  it('takes a list at its bound', async () => {
    const rows = await pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description)
       SELECT $1, -1, '2026-06-13', 'expense', 'Bulk tag bound' FROM generate_series(1, $2::int) RETURNING uuid`,
      [account.id, BULK_TAG_MAX_TRANSACTIONS],
    );
    const res = await send({ transactionUuids: rows.rows.map((r) => r.uuid), tagUuids: [trip.uuid, kids.uuid] }).expect(200);
    expect(res.body).toEqual({ added: BULK_TAG_MAX_TRANSACTIONS * 2 });
  });
});
