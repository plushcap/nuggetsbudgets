import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import pg from 'pg';
import { withTenant } from '../db/withTenant.js';
import { BudgetService } from '../services/BudgetService.js';
import { BudgetItemMatcher } from '../services/BudgetItemMatcher.js';
import { BudgetPeriodResolver } from '../services/import/BudgetPeriodResolver.js';
import { MerchantMatcher } from '../services/import/MerchantMatcher.js';
import { TransactionImporter, type SyncStats } from '../services/import/TransactionImporter.js';
import type { SimplefinTransaction } from '../services/import/types.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * A sync reads the rows it locked for the feed's ids once, after the lock and the sweep that
 * gives rows the period made since, instead of looking each one up at its turn. What it writes
 * stays what the lookups gave: a feed listing an id twice (new, or with a row) finds what the
 * first copy wrote; a copy whose savepoint rolled back leaves the row for the next copy as it
 * was; a reconciled row (not locked) is still looked up, and skipped; a split's parent keeps its
 * amount; the sweep's period is kept. Only the rows the lock didn't take, ids with no row, and
 * later copies of an id are looked up one by one.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

let recording = false;
const texts: string[] = [];
const query = pg.Client.prototype.query;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(pg.Client.prototype as any).query = function (this: pg.Client, ...args: any[]) {
  if (recording) texts.push(typeof args[0] === 'string' ? args[0] : String(args[0]?.text ?? ''));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (query as any).apply(this, args);
};

/** A turn's own lookup of the row its id has. */
const isLookup = (text: string) =>
  /^select "id", "is_split_parent", .* from "transactions" where .*"import_transaction_id" = \$\d/.test(text);

describeDb('a sync reads the rows it locked once', () => {
  let t: TestTenant;
  let accountId = 0;
  const posted = (day: number) => Date.parse(`2026-10-${String(day).padStart(2, '0')}T12:00:00Z`) / 1000;
  const row = (id: string, amount: string, day: number): SimplefinTransaction =>
    ({ id, amount, description: `Bank row ${id}`, posted: posted(day) }) as SimplefinTransaction;
  const sync = (feed: SimplefinTransaction[], stats?: SyncStats) => {
    const periods = new BudgetPeriodResolver(new BudgetService());
    const importer = new TransactionImporter(periods, new MerchantMatcher(periods.savepoint), new BudgetItemMatcher());
    return withTenant(t.tenantId, () => importer.importTransactions(accountId, feed, stats));
  };
  const ids = Array.from({ length: 30 }, (_, i) => `E${i + 1}`);

  beforeAll(async () => {
    t = await createTestTenant('Import locked rows');
    accountId = (
      await t.pool.query<{ id: number }>(
        `INSERT INTO accounts (name, account_type, account_group, type, import_account_id, import_provider, import_enabled,
                               import_auto_assign_budget_period, import_auto_assign_budget_item, import_auto_match_merchants)
         VALUES ('Locked rows', 'checking', 'cash', 'Asset', 'SF-locked-rows', 'simplefin', true, false, false, false) RETURNING id`
      )
    ).rows[0]!.id;
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it('writes what each lookup gave, looking up only what the lock left out and later copies', async () => {
    // Thirty rows, imported with no period.
    expect(await sync(ids.map((id, i) => row(id, `-${i + 1}.00`, (i % 25) + 1)))).toMatchObject({ imported: 30, failed: 0 });

    // E5 reconciled, E6 split, and October's period made since, which the account now assigns.
    await t.pool.query(`UPDATE transactions SET status = 'reconciled' WHERE account_id = $1 AND import_transaction_id = 'E5'`, [accountId]);
    await t.pool.query(
      `WITH parent AS (
         UPDATE transactions SET is_split_parent = true WHERE account_id = $1 AND import_transaction_id = 'E6' RETURNING id
       )
       INSERT INTO transactions (account_id, amount, transaction_date, type, parent_transaction_id, description)
       SELECT $1, v.amount, '2026-10-06', 'expense', parent.id, 'Part' FROM parent, (VALUES (-2::numeric), (-4::numeric)) AS v(amount)`,
      [accountId]
    );
    const period = (
      await t.pool.query<{ id: number }>(
        `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
         VALUES ('October 2026', 'October', 10, 2026, '2026-10-01', '2026-10-31') RETURNING id`
      )
    ).rows[0]!.id;
    await t.pool.query(`UPDATE accounts SET import_auto_assign_budget_period = true WHERE id = $1`, [accountId]);

    const feed: SimplefinTransaction[] = [];
    for (const [i, id] of ids.entries()) {
      const day = (i % 25) + 1;
      if (id === 'E7') feed.push(row(id, '-99999999999.99', day)); // numeric(12,2) can't hold it: rolled back
      if (id === 'E8') feed.push({ ...row(id, '-1.00', day), posted: null } as unknown as SimplefinTransaction); // no date: refused before its turn
      feed.push(row(id, i < 10 ? `-${i + 1}.50` : `-${i + 1}.00`, day));
      if (id === 'E2') feed.push(row(id, '-2.75', day)); // listed again: finds the first copy's write
    }
    feed.push(row('N1', '-1.11', 3), row('N1', '-2.22', 3)); // new, listed twice: the second finds the first's insert

    const stats = { reconciledTransactionsSkipped: 0 } as SyncStats;
    texts.length = 0;
    recording = true;
    let result;
    try {
      result = await sync(feed, stats);
    } finally {
      recording = false;
    }
    expect(result).toMatchObject({ imported: 1, updated: 31, failed: 2 });
    expect(stats.reconciledTransactionsSkipped).toBe(1);

    const { rows } = await t.pool.query<{
      import_transaction_id: string; amount: string; import_amount: string; status: string; is_split_parent: boolean; budget_period_id: number | null;
    }>(
      `SELECT import_transaction_id, amount, import_amount, status, is_split_parent, budget_period_id
         FROM transactions WHERE account_id = $1 AND parent_transaction_id IS NULL ORDER BY id`,
      [accountId]
    );
    const byId = new Map(rows.map((r) => [r.import_transaction_id, r]));
    expect(rows).toHaveLength(31);
    for (const [i, id] of ids.entries()) {
      const r = byId.get(id)!;
      if (id === 'E2') expect(r).toMatchObject({ amount: '-2.75', import_amount: '-2.75', budget_period_id: period });
      else if (id === 'E5') expect(r).toMatchObject({ amount: '-5.00', import_amount: '-5.00', status: 'reconciled', budget_period_id: null });
      else if (id === 'E6') expect(r).toMatchObject({ amount: '-6.00', import_amount: '-6.50', is_split_parent: true, budget_period_id: null });
      else {
        const amount = i < 10 ? `-${i + 1}.50` : `-${i + 1}.00`;
        expect(r).toMatchObject({ amount, import_amount: amount, status: 'cleared', budget_period_id: period });
      }
    }
    expect(byId.get('N1')).toMatchObject({ amount: '-2.22', import_amount: '-2.22', budget_period_id: period });

    // Looked up one by one: N1 (no row, then its later copy), E2's and E7's later copies, and E5
    // (reconciled, so not locked); E8's first copy never took its turn.
    expect(texts.filter(isLookup)).toHaveLength(5);
  });
});
