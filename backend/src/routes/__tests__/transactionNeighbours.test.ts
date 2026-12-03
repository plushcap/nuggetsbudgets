import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { createTransactionsRoutes } from '../transactions.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

// GET /api/transactions/:uuid/neighbours: the rows above and below a transaction in the paged
// list with the same filters, which the detail page's previous and next arrows follow. The
// answer has to be the list's own order, ties and page edges included, for a transaction that
// has left the list too, and never another ledger's row (requires Postgres test DB).
describe('Transaction neighbours in the paged list', () => {
  const stamp = Date.now();
  let app: Express;
  let otherApp: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  const ids: Record<string, { id: number; uuid: string }> = {};
  /** The seeded transactions' uuids, by description. */
  const uuidOf: Record<string, string> = {};
  let otherUuid = '';

  const appFor = (t: TestTenant) => {
    const made = express();
    made.use(express.json());
    made.use(t.context());
    made.use('/api/transactions', createTransactionsRoutes());
    return made;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Transaction neighbours');
    other = await createTestTenant('Transaction neighbours, the other ledger');
    app = appFor(tenant);
    otherApp = appFor(other);
    const pool = tenant.pool;
    const one = async (q: string, params: unknown[]) => (await pool.query(q, params)).rows[0];
    ids.checking = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'checking', 'cash', 'Asset') RETURNING id, uuid`, [`Neighbours checking ${stamp}`]);
    ids.card = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'credit_card', 'credit_cards', 'Liability') RETURNING id, uuid`, [`Neighbours card ${stamp}`]);
    ids.item = await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ($1, 'Expense', 'Monthly') RETURNING id, uuid`, [`Neighbours item ${stamp}`]);

    // Rows that tie on the date, and on the date and created_at (a bulk import's), so the
    // order is only right with every column of it; two written 3 microseconds apart, which a
    // JavaScript Date can't tell from each other; one reviewed, in the middle of the others.
    const rows: Array<[description: string, date: string, createdAt: string, account: 'checking' | 'card', review: string, item: boolean, type: string]> = [
      ['a-newest', '2026-10-09', '2026-10-09T10:00:00Z', 'checking', 'needs review', false, 'expense'],
      ['b-same-day-later', '2026-10-05', '2026-10-06T12:00:00Z', 'card', 'needs review', true, 'expense'],
      ['c-same-instant-1', '2026-10-05', '2026-10-06T08:00:00Z', 'checking', 'needs review', false, 'expense'],
      ['c-same-instant-2', '2026-10-05', '2026-10-06T08:00:00Z', 'checking', 'reviewed', false, 'income'],
      ['c-same-instant-3', '2026-10-05', '2026-10-06T08:00:00Z', 'checking', 'needs review', true, 'expense'],
      ['d-micro-later', '2026-10-03', '2026-10-04T08:00:00.000004Z', 'card', 'needs review', false, 'expense'],
      ['d-micro-earlier', '2026-10-03', '2026-10-04T08:00:00.000001Z', 'checking', 'needs review', false, 'expense'],
      ['e-oldest', '2026-09-30', '2026-10-08T09:00:00Z', 'card', 'needs review', true, 'expense'],
    ];
    for (const [description, date, createdAt, account, review, item, type] of rows) {
      const row = await one(
        `INSERT INTO transactions (description, amount, type, transaction_date, created_at, account_id, review_status, budget_item_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING uuid`,
        [description, type === 'income' ? '5.00' : '-5.00', type, date, createdAt, ids[account].id, review, item ? ids.item.id : null],
      );
      uuidOf[description] = row.uuid;
    }
    // A split: its parent is a row of the list (and has no budget item of its own), its
    // children never are. One statement, since the splits must add up when it commits.
    const split = await one(
      `WITH parent AS (
         INSERT INTO transactions (description, amount, type, transaction_date, created_at, account_id, is_split_parent)
         VALUES ('s-split-parent', -9.00, 'expense', '2026-10-07', '2026-10-07T10:00:00Z', $1, true) RETURNING id, uuid
       ), children AS (
         INSERT INTO transactions (description, amount, type, transaction_date, created_at, account_id, parent_transaction_id, budget_item_id)
         SELECT d, a, 'expense', '2026-10-07', '2026-10-07T10:00:00Z', $1, parent.id, $2
           FROM parent, (VALUES ('s-split-child-1', -4.00), ('s-split-child-2', -5.00)) AS v(d, a)
         RETURNING uuid, description
       )
       SELECT (SELECT uuid FROM parent) AS parent, (SELECT uuid FROM children WHERE description = 's-split-child-1') AS child`,
      [ids.checking.id, ids.item.id],
    );
    uuidOf['s-split-parent'] = split.parent;
    uuidOf['s-split-child-1'] = split.child;

    // The other ledger's rows fall between this one's, on the same days and instants.
    const otherAccount = (await other.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'checking', 'cash', 'Asset') RETURNING id`, [`Neighbours other ${stamp}`])).rows[0];
    for (const [date, createdAt] of [['2026-10-09', '2026-10-09T11:00:00Z'], ['2026-10-05', '2026-10-06T08:00:00Z'], ['2026-10-05', '2026-10-06T10:00:00Z'], ['2026-10-03', '2026-10-04T08:00:00.000002Z'], ['2026-09-29', '2026-10-01T00:00:00Z']]) {
      const row = (await other.pool.query(
        `INSERT INTO transactions (description, amount, type, transaction_date, created_at, account_id) VALUES ('other-ledger', -1.00, 'expense', $1, $2, $3) RETURNING uuid`,
        [date, createdAt, otherAccount.id],
      )).rows[0];
      otherUuid = row.uuid;
    }
  });

  afterAll(async () => {
    await tenant.cleanup();
    await other.cleanup();
  });

  type Query = Record<string, string | number>;

  /** The whole list with these filters, in its order, read two rows a page (so every row but two sits at a page edge). */
  const listed = async (query: Query): Promise<string[]> => {
    const all: string[] = [];
    for (let page = 1; ; page += 1) {
      const res = await request(app).get('/api/transactions/paginated').query({ ...query, page, limit: 2 }).expect(200);
      all.push(...(res.body.transactions as Array<{ uuid: string }>).map((t) => t.uuid));
      if (page >= res.body.pagination.totalPages) return all;
    }
  };

  const neighbours = async (uuid: string, query: Query = {}) =>
    (await request(app).get(`/api/transactions/${uuid}/neighbours`).query(query).expect(200)).body as { previous: string | null; next: string | null; position: number };

  const nameOf = (uuid: string | null) => (uuid === null ? null : (Object.entries(uuidOf).find(([, value]) => value === uuid)?.[0] ?? `unknown ${uuid}`));

  const FILTERS: Array<[name: string, query: () => Query]> = [
    ['no filter', () => ({})],
    ['needs review', () => ({ review_status: 'needs review' })],
    ['uncategorized', () => ({ uncategorized: 'true' })],
    ['one account by id', () => ({ account_id: ids.card.id })],
    ['one account by uuid', () => ({ account_uuid: ids.checking.uuid })],
    ['a budget item', () => ({ budget_item_uuid: ids.item.uuid })],
    ['a type', () => ({ type: 'expense' })],
    ['a search', () => ({ search: 'same' })],
    ['dates', () => ({ date_from: '2026-10-03', date_to: '2026-10-05' })],
    ['mine or nobody’s', () => ({ assigned_to_or_unassigned: 1 })],
    ['needs review, uncategorized, one account', () => ({ review_status: 'needs review', uncategorized: 'true', account_id: ids.checking.id })],
  ];

  it('orders the list by date, then created_at, then id, newest first', async () => {
    expect((await listed({})).map(nameOf)).toEqual([
      'a-newest',
      's-split-parent',
      'b-same-day-later',
      'c-same-instant-3',
      'c-same-instant-2',
      'c-same-instant-1',
      'd-micro-later',
      'd-micro-earlier',
      'e-oldest',
    ]);
  });

  it.each(FILTERS)('walks the whole list in its order, across page edges and ties: %s', async (_name, query) => {
    const list = await listed(query());
    expect(list.length).toBeGreaterThan(1);
    for (const [index, uuid] of list.entries()) {
      expect({ of: nameOf(uuid), ...(await neighbours(uuid, query())) }).toEqual({
        of: nameOf(uuid),
        previous: list[index - 1] ?? null,
        next: list[index + 1] ?? null,
        position: index,
      });
    }
  });

  it.each(FILTERS)('places a transaction that is not in the list where it would be: %s', async (_name, query) => {
    const everything = await listed({});
    const list = await listed(query());
    for (const [index, uuid] of everything.entries()) {
      if (list.includes(uuid)) continue;
      // The list's rows that come before it in the whole list's order, and after.
      const above = everything.slice(0, index).filter((u) => list.includes(u));
      const below = everything.slice(index + 1).filter((u) => list.includes(u));
      expect({ of: nameOf(uuid), ...(await neighbours(uuid, query())) }).toEqual({
        of: nameOf(uuid),
        previous: above.at(-1) ?? null,
        next: below[0] ?? null,
        // The index of the row that took its place: the page Back returns to holds it.
        position: above.length,
      });
    }
  });

  it('keeps a reviewed transaction’s neighbours in a list of what needs review', async () => {
    const answer = await neighbours(uuidOf['c-same-instant-2'], { review_status: 'needs review' });
    expect({ previous: nameOf(answer.previous), next: nameOf(answer.next) }).toEqual({ previous: 'c-same-instant-3', next: 'c-same-instant-1' });
  });

  it('tells rows written microseconds apart from each other', async () => {
    const later = await neighbours(uuidOf['d-micro-later']);
    const earlier = await neighbours(uuidOf['d-micro-earlier']);
    expect([nameOf(later.next), nameOf(earlier.previous)]).toEqual(['d-micro-earlier', 'd-micro-later']);
  });

  it('answers null at each end of the list', async () => {
    expect((await neighbours(uuidOf['a-newest'])).previous).toBeNull();
    expect((await neighbours(uuidOf['e-oldest'])).next).toBeNull();
    // A list nothing is in has no neighbours for anything.
    expect(await neighbours(uuidOf['b-same-day-later'], { search: `nothing-says-this-${stamp}` })).toEqual({ previous: null, next: null, position: 0 });
  });

  it('places a split where its parent is, and never answers a split', async () => {
    expect(await neighbours(uuidOf['s-split-child-1'])).toEqual(await neighbours(uuidOf['s-split-parent']));
    const list = await listed({});
    expect(list).not.toContain(uuidOf['s-split-child-1']);
  });

  it('lists as uncategorized what has no budget item, but not a split’s parent', async () => {
    expect((await listed({ uncategorized: 'true' })).map(nameOf)).toEqual([
      'a-newest',
      'c-same-instant-2',
      'c-same-instant-1',
      'd-micro-later',
      'd-micro-earlier',
    ]);
    // Any other value is no filter, as closed_period reads its own.
    expect(await listed({ uncategorized: 'false' })).toEqual(await listed({}));
  });

  it('never answers another ledger’s transaction, nor places one', async () => {
    const mine = new Set(Object.values(uuidOf));
    for (const uuid of await listed({})) {
      const answer = await neighbours(uuid);
      for (const neighbour of [answer.previous, answer.next]) {
        if (neighbour !== null) expect(mine.has(neighbour)).toBe(true);
      }
    }
    // The other ledger's transaction is no transaction here; and from its own ledger, this
    // ledger's rows are none of its neighbours.
    await request(app).get(`/api/transactions/${otherUuid}/neighbours`).expect(404);
    const res = await request(otherApp).get(`/api/transactions/${otherUuid}/neighbours`).expect(200);
    expect(res.body.next).toBeNull();
    expect(res.body.previous).not.toBeNull();
    expect(mine.has(res.body.previous)).toBe(false);
    await request(otherApp).get(`/api/transactions/${uuidOf['a-newest']}/neighbours`).expect(404);
  });

  it('answers 404 for a transaction that does not exist, and 400 for a filter that is not one', async () => {
    // The transaction's refusal, as every other transaction route answers it: the detail, its
    // neighbours and its attachments alike.
    for (const path of ['', '/neighbours', '/attachments']) {
      const res = await request(app).get(`/api/transactions/00000000-0000-7000-8000-000000000000${path}`).expect(404);
      expect(res.body).toEqual({ error: 'Transaction not found', code: 'NOT_FOUND', message: 'Transaction not found' });
    }
    // Not a uuid at all: no transaction, never a failed cast.
    for (const value of ['abc', '%00', `${uuidOf['a-newest']}%00`, 'x'.repeat(3000)]) {
      await request(app).get(`/api/transactions/${value}/neighbours`).expect(404);
    }
    for (const query of ['account_id=abc', 'date_from=2026-13-40', 'search=a&search=b', 'assigned_to_or_unassigned=x', 'uncategorized=true&uncategorized=true']) {
      const res = await request(app).get(`/api/transactions/${uuidOf['a-newest']}/neighbours?${query}`);
      expect({ query, status: res.status, code: res.body.code }).toEqual({ query, status: 400, code: 'VALIDATION_ERROR' });
    }
  });
});
