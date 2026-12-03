import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { createTagsRoutes } from '../tags.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

// GET /api/tags/:uuid/transactions/:transactionUuid/neighbours: the rows above and below a
// transaction in a tag's transaction list (the tag and the tags under it; splits, never their
// parents; newest first by date, then id), which the transaction page's arrows follow when it
// was opened from the tag's page. Ties and page edges, a range, a split's parent (its page is
// the one its splits open), a transaction that isn't in the list, and the other ledger
// (requires Postgres test DB).
describe('Transaction neighbours in a tag’s list', () => {
  const stamp = Date.now();
  let app: Express;
  let otherApp: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  const uuidOf: Record<string, string> = {};
  let rootTag = '';
  let otherTag = '';
  let otherTransaction = '';

  const appFor = (t: TestTenant) => {
    const made = express();
    made.use(express.json());
    made.use(t.context());
    made.use('/api/tags', createTagsRoutes());
    return made;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Tag transaction neighbours');
    other = await createTestTenant('Tag transaction neighbours, the other ledger');
    app = appFor(tenant);
    otherApp = appFor(other);
    const pool = tenant.pool;
    const one = async (q: string, params: unknown[]) => (await pool.query(q, params)).rows[0];
    const account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'checking', 'cash', 'Asset') RETURNING id`, [`Tag neighbours ${stamp}`]);
    const root = await one(`INSERT INTO tags (name) VALUES ($1) RETURNING id, uuid`, [`Neighbours root ${stamp}`]);
    const child = await one(`INSERT INTO tags (name, parent_id) VALUES ($1, $2) RETURNING id, uuid`, [`Neighbours child ${stamp}`, root.id]);
    const elsewhere = await one(`INSERT INTO tags (name) VALUES ($1) RETURNING id`, [`Neighbours elsewhere ${stamp}`]);
    rootTag = root.uuid;
    const tag = (transactionId: number, tagId: number) =>
      pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [tagId, transactionId]);

    // In insert order, so ids rise as the rows go: rows of one day are listed by id, the
    // highest first.
    const rows: Array<[description: string, date: string, tags: number[]]> = [
      ['a-newest', '2026-10-09', [root.id]],
      ['b-same-day-1', '2026-10-05', [child.id]],
      ['b-same-day-2', '2026-10-05', [root.id, child.id]],
      ['b-same-day-3', '2026-10-05', [root.id]],
      ['n-not-tagged', '2026-10-05', [elsewhere.id]],
      ['c-older', '2026-10-01', [child.id]],
      ['e-oldest', '2026-09-20', [root.id]],
    ];
    for (const [description, date, tags] of rows) {
      const row = await one(
        `INSERT INTO transactions (description, amount, type, transaction_date, account_id) VALUES ($1, -5.00, 'expense', $2, $3) RETURNING id, uuid`,
        [description, date, account.id],
      );
      uuidOf[description] = row.uuid;
      for (const tagId of tags) await tag(row.id, tagId);
    }
    // A split between c-older and e-oldest: two of its three splits carry the tag. One
    // statement, since the splits must add up when it commits.
    const split = (
      await pool.query(
        `WITH parent AS (
           INSERT INTO transactions (description, amount, type, transaction_date, account_id, is_split_parent)
           VALUES ('s-split-parent', -9.00, 'expense', '2026-09-25', $1, true) RETURNING id, uuid
         ), children AS (
           INSERT INTO transactions (description, amount, type, transaction_date, account_id, parent_transaction_id)
           SELECT d, a, 'expense', '2026-09-25', $1, parent.id
             FROM parent, (VALUES (1, 's-split-1', -4.00), (2, 's-split-2', -3.00), (3, 's-split-3', -2.00)) AS v(n, d, a)
            ORDER BY v.n
           RETURNING id, uuid, description
         )
         SELECT description, id, uuid FROM children
         UNION ALL SELECT 's-split-parent', id, uuid FROM parent`,
        [account.id],
      )
    ).rows as Array<{ description: string; id: number; uuid: string }>;
    for (const row of split) {
      uuidOf[row.description] = row.uuid;
      if (row.description === 's-split-1' || row.description === 's-split-3') await tag(row.id, child.id);
    }

    // The other ledger: a tagged transaction on the same days.
    const otherAccount = (await other.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'checking', 'cash', 'Asset') RETURNING id`, [`Tag neighbours other ${stamp}`])).rows[0];
    const otherTagRow = (await other.pool.query(`INSERT INTO tags (name) VALUES ($1) RETURNING id, uuid`, [`Neighbours other ${stamp}`])).rows[0];
    otherTag = otherTagRow.uuid;
    for (const date of ['2026-10-06', '2026-10-05']) {
      const row = (await other.pool.query(
        `INSERT INTO transactions (description, amount, type, transaction_date, account_id) VALUES ('other-ledger', -1.00, 'expense', $1, $2) RETURNING id, uuid`,
        [date, otherAccount.id],
      )).rows[0];
      await other.pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [otherTagRow.id, row.id]);
      otherTransaction = row.uuid;
    }
  });

  afterAll(async () => {
    await tenant.cleanup();
    await other.cleanup();
  });

  type Range = { start_date?: string; end_date?: string };

  /** The tag's whole list, in its order, read two rows a page. */
  const listed = async (range: Range = {}): Promise<string[]> => {
    const all: string[] = [];
    for (let offset = 0; ; offset += 2) {
      const res = await request(app).get(`/api/tags/${rootTag}/transactions`).query({ ...range, limit: 2, offset }).expect(200);
      all.push(...(res.body.transactions as Array<{ uuid: string }>).map((t) => t.uuid));
      if (offset + 2 >= res.body.total) return all;
    }
  };

  const neighbours = async (uuid: string, range: Range = {}) =>
    (await request(app).get(`/api/tags/${rootTag}/transactions/${uuid}/neighbours`).query(range).expect(200)).body as {
      previous: string | null;
      next: string | null;
      position: number;
    };

  const nameOf = (uuid: string | null) => (uuid === null ? null : (Object.entries(uuidOf).find(([, value]) => value === uuid)?.[0] ?? `unknown ${uuid}`));
  const named = (answer: { previous: string | null; next: string | null; position: number }) => ({
    previous: nameOf(answer.previous),
    next: nameOf(answer.next),
    position: answer.position,
  });

  const RANGES: Array<[name: string, range: Range]> = [
    ['no range', {}],
    ['a range', { start_date: '2026-09-25', end_date: '2026-10-05' }],
  ];

  it('lists the tag’s transactions, its sub-tags’ too, each once, splits and not their parent', async () => {
    expect((await listed()).map(nameOf)).toEqual([
      'a-newest',
      'b-same-day-3',
      'b-same-day-2',
      'b-same-day-1',
      'c-older',
      's-split-3',
      's-split-1',
      'e-oldest',
    ]);
  });

  it.each(RANGES)('walks the list in its order, across page edges and ties: %s', async (_name, range) => {
    const list = await listed(range);
    expect(list.length).toBeGreaterThan(2);
    for (const [index, uuid] of list.entries()) {
      // A split's own page is its parent's, which the arrows step from (below).
      if (nameOf(uuid)?.startsWith('s-split')) continue;
      expect({ of: nameOf(uuid), ...named(await neighbours(uuid, range)) }).toEqual({
        of: nameOf(uuid),
        previous: nameOf(list[index - 1] ?? null),
        next: nameOf(list[index + 1] ?? null),
        position: index,
      });
    }
  });

  it('places a split’s parent where its splits are, and never steps to them', async () => {
    expect(named(await neighbours(uuidOf['s-split-parent']))).toEqual({ previous: 'c-older', next: 'e-oldest', position: 5 });
    // From a split itself (its page moves to its parent's), the same.
    expect(named(await neighbours(uuidOf['s-split-2']))).toEqual({ previous: 's-split-3', next: 's-split-1', position: 6 });
  });

  it('places a transaction that is not in the list where it would be', async () => {
    // Written after the day's tagged rows: above them.
    expect(named(await neighbours(uuidOf['n-not-tagged']))).toEqual({ previous: 'a-newest', next: 'b-same-day-3', position: 1 });
    // Outside the range: its place among the range's rows.
    expect(named(await neighbours(uuidOf['a-newest'], { start_date: '2026-09-25', end_date: '2026-10-05' }))).toEqual({
      previous: null,
      next: 'b-same-day-3',
      position: 0,
    });
    expect(named(await neighbours(uuidOf['e-oldest'], { start_date: '2026-09-25', end_date: '2026-10-05' }))).toEqual({
      previous: 's-split-1',
      next: null,
      position: 6,
    });
  });

  it('answers 404 for another ledger’s tag or transaction, and never another ledger’s row', async () => {
    await request(app).get(`/api/tags/${otherTag}/transactions/${uuidOf['a-newest']}/neighbours`).expect(404);
    await request(app).get(`/api/tags/${rootTag}/transactions/${otherTransaction}/neighbours`).expect(404);
    await request(otherApp).get(`/api/tags/${rootTag}/transactions/${otherTransaction}/neighbours`).expect(404);
    const theirs = await request(otherApp).get(`/api/tags/${otherTag}/transactions/${otherTransaction}/neighbours`).expect(200);
    expect(theirs.body).toEqual({ previous: expect.any(String), next: null, position: 1 });
    expect(Object.values(uuidOf)).not.toContain(theirs.body.previous);
    const mine = new Set(Object.values(uuidOf));
    for (const uuid of await listed()) {
      const answer = await neighbours(uuid);
      for (const neighbour of [answer.previous, answer.next]) if (neighbour !== null) expect(mine.has(neighbour)).toBe(true);
    }
  });

  it('answers 404 for what is not a uuid, and 400 for a range that is not one', async () => {
    await request(app).get(`/api/tags/not-a-uuid/transactions/${uuidOf['a-newest']}/neighbours`).expect(404);
    await request(app).get(`/api/tags/${rootTag}/transactions/not-a-uuid/neighbours`).expect(404);
    const none = await request(app).get(`/api/tags/${rootTag}/transactions/00000000-0000-7000-8000-000000000000/neighbours`).expect(404);
    expect(none.body).toEqual({ error: 'Transaction not found', code: 'NOT_FOUND', message: 'Transaction not found' });
    const res = await request(app).get(`/api/tags/${rootTag}/transactions/${uuidOf['a-newest']}/neighbours?start_date=2026-13-40`);
    expect(res.status).toBe(400);
  });
});
