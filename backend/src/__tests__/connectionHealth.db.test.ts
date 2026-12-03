import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import pg from 'pg';
import { sql } from 'kysely';
import { getDb, withTenant } from '../db/withTenant.js';
import { AccountSyncer } from '../services/import/AccountSyncer.js';
import type { SimplefinAccountSet } from '../services/import/types.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * A sync saves each account's connection error (persistConnectionHealth) in two statements:
 * the feed's accounts, then the connections' errors, which win. What it writes is what an UPDATE
 * per account and per connection wrote: an account's own error, or its connection's, or none
 * (cleared), stamped with the sync's start when it has one (an empty code isn't stamped); an
 * account listed twice takes its last entry's; a connection's error reaches its accounts the
 * feed left out, and the ones the feed lists under another connection; another provider's
 * account with the same bank id, and another connection's, are left as they are.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

let counting = false;
let statements = 0;
const query = pg.Client.prototype.query;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(pg.Client.prototype as any).query = function (this: pg.Client, ...args: any[]) {
  if (counting) statements++;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (query as any).apply(this, args);
};

/** persistConnectionHealth's writes as they were, an UPDATE per account and per connection. */
async function perAccount(accountSet: SimplefinAccountSet): Promise<void> {
  const actByAccount = new Map<string, string>();
  const conByConn = new Map<string, string>();
  for (const e of accountSet.errlist ?? []) {
    if (e.account_id) actByAccount.set(e.account_id, e.code);
    else if (e.conn_id) conByConn.set(e.conn_id, e.code);
  }
  for (const acc of accountSet.accounts) {
    const code = (acc.conn_id ? conByConn.get(acc.conn_id) : undefined) ?? actByAccount.get(acc.id) ?? null;
    await getDb()
      .updateTable('accounts')
      .set({ import_last_error_code: code, import_last_error_at: code ? sql<Date>`CURRENT_TIMESTAMP` : null })
      .where('import_account_id', '=', acc.id)
      .where('import_provider', '=', 'simplefin')
      .execute();
  }
  for (const [connId, code] of conByConn) {
    await getDb()
      .updateTable('accounts')
      .set({ import_last_error_code: code, import_last_error_at: sql<Date>`CURRENT_TIMESTAMP` })
      .where('import_provider', '=', 'simplefin')
      .where(sql<boolean>`import_extra->>'conn_id' = ${connId}`)
      .execute();
  }
}

describeDb("a sync's connection health", () => {
  let t: TestTenant;
  const syncer = new AccountSyncer(undefined as never, undefined as never);

  /** [bank id, provider, stored connection] of each account. */
  const ACCOUNTS: Array<[string, string, string]> = [
    ['A1', 'simplefin', 'X'],
    ['A2', 'simplefin', 'Y'],
    ['A3', 'simplefin', 'Y'],
    ['A4', 'simplefin', 'Y'],
    ['A5', 'simplefin', 'X'],
    ['A6', 'simplefin', 'Z'],
    ['A7', 'simplefin', 'X'],
    ['A8', 'simplefin', 'Y'],
    ['A2', 'manual', 'Y'],
  ];

  const accountSet = {
    accounts: [
      { id: 'A1', conn_id: 'X' },
      { id: 'A2', conn_id: 'Y' },
      { id: 'A3', conn_id: 'Y' },
      { id: 'A4', conn_id: 'X' },
      { id: 'A4', conn_id: 'Y' },
      // Listed under Y, stored under X: its connection's error comes last.
      { id: 'A7', conn_id: 'Y' },
      { id: 'A8', conn_id: 'Y' },
      { id: 'NOT-STORED', conn_id: 'Y' },
    ],
    errlist: [
      { code: 'con.auth', conn_id: 'X' },
      { code: 'act.closed', account_id: 'A2' },
      { code: 'act.stale', account_id: 'A4' },
      { code: 'act.other', account_id: 'A7' },
      { code: '', account_id: 'A8' },
    ],
  } as unknown as SimplefinAccountSet;

  /** Every account back to an old error, stamped long ago. */
  const reset = () =>
    t.pool.query(`UPDATE accounts SET import_last_error_code = 'old', import_last_error_at = '2020-01-01T00:00:00Z'`);

  /** Each account's code and stamp: 'start' when it is the writing transaction's start. */
  const state = async (start: Date) =>
    (
      await t.pool.query<{ import_account_id: string; import_provider: string; code: string | null; at: Date | null }>(
        `SELECT import_account_id, import_provider, import_last_error_code AS code, import_last_error_at AS at FROM accounts ORDER BY id`
      )
    ).rows.map((row) => ({
      account: `${row.import_provider} ${row.import_account_id}`,
      code: row.code,
      at: row.at === null ? null : row.at.getTime() === start.getTime() ? 'start' : row.at.toISOString(),
    }));

  /** Run `write` in a tenant transaction, and the transaction's start. */
  const run = async (write: () => Promise<void>) => {
    counting = true;
    statements = 0;
    try {
      return await withTenant(t.tenantId, async () => {
        const [{ start }] = (await sql<{ start: Date }>`SELECT now() AS start`.execute(getDb())).rows as [{ start: Date }];
        await write();
        return start;
      });
    } finally {
      counting = false;
    }
  };

  beforeAll(async () => {
    t = await createTestTenant('Connection health');
    for (const [id, provider, conn] of ACCOUNTS) {
      await t.pool.query(
        `INSERT INTO accounts (name, account_type, account_group, type, import_provider, import_account_id, import_extra)
         VALUES ($1, 'checking', 'cash', 'Asset', $2, $3, $4)`,
        [`${provider} ${id}`, provider, id, JSON.stringify({ conn_id: conn })]
      );
    }
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('writes what an UPDATE per account and per connection wrote, in a fixed number of statements', async () => {
    await reset();
    const before = await run(() => perAccount(accountSet));
    const reference = await state(before);
    const perAccountStatements = statements;

    await reset();
    const after = await run(() => syncer.persistConnectionHealth(accountSet));
    expect(await state(after)).toEqual(reference);
    // The lock, then one statement for the feed's accounts and one for the connections' errors.
    expect(statements).toBe(perAccountStatements - (accountSet.accounts.length + 1) + 3);

    expect(reference).toEqual([
      { account: 'simplefin A1', code: 'con.auth', at: 'start' },
      { account: 'simplefin A2', code: 'act.closed', at: 'start' },
      { account: 'simplefin A3', code: null, at: null },
      { account: 'simplefin A4', code: 'act.stale', at: 'start' },
      { account: 'simplefin A5', code: 'con.auth', at: 'start' },
      { account: 'simplefin A6', code: 'old', at: '2020-01-01T00:00:00.000Z' },
      { account: 'simplefin A7', code: 'con.auth', at: 'start' },
      { account: 'simplefin A8', code: '', at: null },
      { account: 'manual A2', code: 'old', at: '2020-01-01T00:00:00.000Z' },
    ]);
  });

  it('writes nothing for an empty answer, and only the connections\' errors without accounts', async () => {
    await reset();
    const empty = { accounts: [], errlist: [] } as unknown as SimplefinAccountSet;
    const start = await run(() => syncer.persistConnectionHealth(empty));
    expect((await state(start)).every((row) => row.code === 'old')).toBe(true);

    const onlyConnection = { accounts: [], errlist: [{ code: 'con.down', conn_id: 'Z' }] } as unknown as SimplefinAccountSet;
    await reset();
    const reference = await state(await run(() => perAccount(onlyConnection)));
    await reset();
    expect(await state(await run(() => syncer.persistConnectionHealth(onlyConnection)))).toEqual(reference);
    expect(reference.filter((row) => row.code === 'con.down')).toEqual([{ account: 'simplefin A6', code: 'con.down', at: 'start' }]);
  });
});
