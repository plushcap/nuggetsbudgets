import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express } from 'express';
import { syncLogPageResponseSchema } from '@nuggets/shared';
import pool from '../../db.js';
import { createImportRoutes } from '../import.js';
import type { ApplicationLifecycleService } from '../../services/ApplicationLifecycleService.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { ImportService } from '../../services/ImportService.js';

const lifecycleStub = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : async () => undefined) }) as unknown as ApplicationLifecycleService;

/**
 * GET /api/import/sync-log as the sync history page reads it: the server filters the log
 * (status, trigger, account, search), chooses the page (newest first, `id` breaking a tie),
 * counts what matches, and answers the whole log's counts and its statuses and triggers,
 * which no filter changes. Another ledger's entries are in none of them.
 */
describe('GET /api/import/sync-log: filters, paging and counts', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let app: Express;
  let checking: { id: number; uuid: string };
  let savings: { id: number; uuid: string };
  let otherAccount: { id: number; uuid: string };
  /** The ledger's entries' ids, oldest first, as seeded. */
  const ids: number[] = [];

  const account = async (who: TestTenant, name: string) =>
    (
      await who.pool.query<{ id: number; uuid: string }>(
        `INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'checking', 'cash', 'Asset') RETURNING id, uuid`,
        [name]
      )
    ).rows[0];

  const entry = async (
    who: TestTenant,
    over: { status?: string; trigger?: string; type?: string; accountId?: number | null; error?: string | null; minutesAgo: number }
  ) =>
    (
      await who.pool.query<{ id: number }>(
        `INSERT INTO import_sync_log (sync_type, sync_status, sync_trigger, import_provider, account_id, error_message, sync_start_time)
         VALUES ($1, $2, $3, 'simplefin', $4, $5, now() - make_interval(mins => $6)) RETURNING id`,
        [over.type ?? 'automatic', over.status ?? 'completed', over.trigger ?? 'schedule', over.accountId ?? null, over.error ?? null, over.minutesAgo]
      )
    ).rows[0].id;

  const get = (query: string) => request(app).get(`/api/import/sync-log${query}`);
  const idsOf = (body: { syncLogs: { id: number }[] }) => body.syncLogs.map((row) => row.id);

  beforeAll(async () => {
    tenant = await createTestTenant('Sync log list');
    other = await createTestTenant('Sync log list, other ledger');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req, _res, next) => {
      (req as TenantRequest).org = { id: tenant.organizationId, isAdmin: true };
      next();
    });
    app.use('/api/import', createImportRoutes({ lifecycleService: lifecycleStub, importService: new ImportService(pool) }));

    checking = await account(tenant, 'Checking');
    savings = await account(tenant, 'Savings');
    otherAccount = await account(other, 'Other checking');

    // Oldest first, so ids[0] is the oldest and the newest is last.
    ids.push(await entry(tenant, { minutesAgo: 70 })); // 0: completed, schedule
    ids.push(await entry(tenant, { minutesAgo: 60, status: 'failed', error: 'The bank did not answer in time.' })); // 1
    ids.push(await entry(tenant, { minutesAgo: 50, trigger: 'user', type: 'manual' })); // 2: completed, user
    ids.push(await entry(tenant, { minutesAgo: 40, trigger: 'user', type: 'account', accountId: checking.id })); // 3
    ids.push(await entry(tenant, { minutesAgo: 30, trigger: 'user', type: 'account', accountId: savings.id, status: 'failed', error: '100% of 2_accounts failed' })); // 4
    ids.push(await entry(tenant, { minutesAgo: 20, status: 'partial', error: 'One account was skipped.' })); // 5
    ids.push(await entry(tenant, { minutesAgo: 10, status: 'started' })); // 6
    // Another ledger's: a failure, a trigger and a status of its own, and a sync of its own account.
    await entry(other, { minutesAgo: 5, status: 'failed', error: 'The bank did not answer in time.' });
    await entry(other, { minutesAgo: 4, status: 'odd-status', trigger: 'api' });
    await entry(other, { minutesAgo: 3, trigger: 'user', type: 'account', accountId: otherAccount.id });
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it("answers the whole log's counts, statuses and triggers with the newest page, in the shared shape", async () => {
    const res = await get('').expect(200);
    expect(syncLogPageResponseSchema.safeParse(res.body).success).toBe(true);
    expect(idsOf(res.body)).toEqual([...ids].reverse());
    expect(res.body.pagination).toEqual({ limit: 50, offset: 0, total: 7 });
    expect(res.body.counts).toEqual({ total: 7, completed: 3, failed: 2 });
    expect(res.body.statuses).toEqual(['completed', 'failed', 'partial', 'started']);
    expect(res.body.triggers).toEqual(['schedule', 'user']);
  });

  it('filters by status, and by trigger, and by both', async () => {
    const failed = await get('?status=failed').expect(200);
    expect(idsOf(failed.body)).toEqual([ids[4], ids[1]]);
    expect(failed.body.pagination.total).toBe(2);

    const manual = await get('?trigger=user').expect(200);
    expect(idsOf(manual.body)).toEqual([ids[4], ids[3], ids[2]]);

    const both = await get('?status=failed&trigger=user').expect(200);
    expect(idsOf(both.body)).toEqual([ids[4]]);
    expect(both.body.pagination.total).toBe(1);

    // A status the log doesn't have matches nothing (the other ledger has it).
    const none = await get('?status=odd-status').expect(200);
    expect(none.body.syncLogs).toEqual([]);
    expect(none.body.pagination.total).toBe(0);
  });

  it("filters by the account a sync was for, and matches nothing for another ledger's account", async () => {
    const mine = await get(`?account=${checking.uuid}`).expect(200);
    expect(idsOf(mine.body)).toEqual([ids[3]]);
    expect(mine.body.syncLogs[0].account_id).toBe(checking.id);

    const theirs = await get(`?account=${otherAccount.uuid}`).expect(200);
    expect(theirs.body.syncLogs).toEqual([]);
    expect(theirs.body.pagination.total).toBe(0);

    const unknown = await get('?account=00000000-0000-0000-0000-000000000000').expect(200);
    expect(unknown.body.pagination.total).toBe(0);
  });

  it('searches the type, status, trigger, provider and error text, whatever the case, and reads % and _ as themselves', async () => {
    expect(idsOf((await get('?search=DID%20NOT%20answer').expect(200)).body)).toEqual([ids[1]]);
    expect(idsOf((await get('?search=manual').expect(200)).body)).toEqual([ids[2]]);
    expect(idsOf((await get('?search=partial').expect(200)).body)).toEqual([ids[5]]);
    expect((await get('?search=simplefin').expect(200)).body.pagination.total).toBe(7);
    expect(idsOf((await get('?search=100%25').expect(200)).body)).toEqual([ids[4]]);
    expect(idsOf((await get('?search=2_acc').expect(200)).body)).toEqual([ids[4]]);
    // As wildcards these would match every entry, or the 'did not answer' one.
    expect((await get('?search=%25%25').expect(200)).body.pagination.total).toBe(0);
    expect((await get('?search=d_d').expect(200)).body.pagination.total).toBe(0);
    // With a filter: the search narrows what the filter leaves.
    expect(idsOf((await get('?search=account&status=completed').expect(200)).body)).toEqual([ids[3]]);
  });

  it('keeps the counts, statuses and triggers of the whole log under any filter', async () => {
    const res = await get(`?status=failed&trigger=user&account=${savings.uuid}&search=failed`).expect(200);
    expect(idsOf(res.body)).toEqual([ids[4]]);
    expect(res.body.counts).toEqual({ total: 7, completed: 3, failed: 2 });
    expect(res.body.statuses).toEqual(['completed', 'failed', 'partial', 'started']);
    expect(res.body.triggers).toEqual(['schedule', 'user']);
  });

  it('pages what the filters leave, newest first, and answers an empty page past the end', async () => {
    const first = await get('?limit=3').expect(200);
    const second = await get('?limit=3&offset=3').expect(200);
    const third = await get('?limit=3&offset=6').expect(200);
    expect([...idsOf(first.body), ...idsOf(second.body), ...idsOf(third.body)]).toEqual([...ids].reverse());
    expect(third.body.pagination).toEqual({ limit: 3, offset: 6, total: 7 });

    const filtered = await get('?trigger=user&limit=2&offset=2').expect(200);
    expect(idsOf(filtered.body)).toEqual([ids[2]]);
    expect(filtered.body.pagination).toEqual({ limit: 2, offset: 2, total: 3 });

    const past = await get('?limit=3&offset=300').expect(200);
    expect(past.body.syncLogs).toEqual([]);
    expect(past.body.pagination.total).toBe(7);
    expect(past.body.counts.total).toBe(7);
  });

  it('orders entries started at the same moment by id, newest first, so pages never repeat one', async () => {
    const tied = await createTestTenant('Sync log list, ties');
    try {
      const tiedApp = express();
      tiedApp.use(tied.context());
      tiedApp.use('/api/import', createImportRoutes({ lifecycleService: lifecycleStub, importService: new ImportService(pool) }));
      const inserted = (
        await tied.pool.query<{ id: number }>(
          `INSERT INTO import_sync_log (sync_type, sync_status, sync_trigger, sync_start_time)
           SELECT 'automatic', 'completed', 'schedule', '2026-11-01T06:00:00Z' FROM generate_series(1, 5) RETURNING id`
        )
      ).rows.map((row) => row.id);
      const pages = [];
      for (const offset of [0, 2, 4]) {
        pages.push(...idsOf((await request(tiedApp).get(`/api/import/sync-log?limit=2&offset=${offset}`).expect(200)).body));
      }
      expect(pages).toEqual([...inserted].sort((a, b) => b - a));
    } finally {
      await tied.cleanup();
    }
  });

  it('bounds limit and offset as before, never refusing them', async () => {
    const res = await get('?limit=abc&offset=-3').expect(200);
    expect(res.body.pagination).toEqual({ limit: 50, offset: 0, total: 7 });
    expect((await get('?limit=100000').expect(200)).body.pagination.limit).toBe(500);
  });

  it.each([
    ['account=not-a-uuid', 'account'],
    [`account=${'1'.repeat(8)}`, 'account'],
    [`status=${'x'.repeat(51)}`, 'status'],
    [`trigger=${'x'.repeat(51)}`, 'trigger'],
    [`search=${'x'.repeat(201)}`, 'search'],
    ['status=failed&status=completed', 'status'],
    ['search=a&search=b', 'search'],
  ])('refuses ?%s with a 400 naming %s', async (query, field) => {
    const res = await get(`?${query}`).expect(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).toContain(field);
  });

  it('reads an empty filter as no filter', async () => {
    const res = await get('?status=&trigger=&account=&search=').expect(200);
    expect(res.body.pagination.total).toBe(7);
  });

  it("answers the other ledger its own log, counts and choices", async () => {
    const otherApp = express();
    otherApp.use(other.context());
    otherApp.use('/api/import', createImportRoutes({ lifecycleService: lifecycleStub, importService: new ImportService(pool) }));
    const res = await request(otherApp).get('/api/import/sync-log').expect(200);
    expect(res.body.counts).toEqual({ total: 3, completed: 1, failed: 1 });
    expect(res.body.statuses).toEqual(['completed', 'failed', 'odd-status']);
    expect(res.body.triggers).toEqual(['api', 'schedule', 'user']);
    expect((await request(otherApp).get(`/api/import/sync-log?account=${checking.uuid}`).expect(200)).body.pagination.total).toBe(0);
  });
});
