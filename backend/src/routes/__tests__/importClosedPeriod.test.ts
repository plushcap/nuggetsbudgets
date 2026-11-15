import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { withTenant } from '../../db/withTenant.js';
import { BudgetService } from '../../services/BudgetService.js';
import { BudgetItemMatcher } from '../../services/BudgetItemMatcher.js';
import { BudgetPeriodResolver } from '../../services/import/BudgetPeriodResolver.js';
import { MerchantMatcher } from '../../services/import/MerchantMatcher.js';
import { TransactionImporter } from '../../services/import/TransactionImporter.js';
import type { SimplefinTransaction } from '../../services/import/types.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A bank sync and a closed budget period. The sync never fails over one: a transaction of a
 * closed month comes in filed under no period and needing review (whatever the account's
 * auto-review says), so the Home page warns about it and a person decides where it goes. A
 * transaction already in the closed period still follows the bank (its account's balance is
 * the sum of its amounts), keeps its period, and is put up for review when the bank changed
 * its amount.
 */
describe('A bank sync and a closed budget period', () => {
  let tenant: TestTenant;
  let n = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const sync = (accountId: number, feed: SimplefinTransaction[]) => {
    const periods = new BudgetPeriodResolver(new BudgetService());
    const importer = new TransactionImporter(periods, new MerchantMatcher(periods.savepoint), new BudgetItemMatcher());
    return withTenant(tenant.tenantId, async () => {
      // As a sync does at its start (ImportService): the cache is where it finds a month's period.
      await periods.loadBudgetPeriodCache();
      return importer.importTransactions(accountId, feed);
    });
  };
  const posted = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000;
  const period = (year: number, month: number) =>
    one<{ id: number }>(
      `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
       SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), $2, $1, d, (d + interval '1 month - 1 day')::date
         FROM (SELECT make_date($1, $2, 1) AS d) m
       RETURNING id`,
      [year, month]
    );
  const close = (periodId: number) => tenant.pool.query('UPDATE budget_period SET closed_at = now(), closed_by = $2 WHERE id = $1', [periodId, tenant.userId]);
  const account = async (settings: { autoReview?: boolean; assignPeriods?: boolean } = {}) => {
    const importId = `SF-closed-${++n}-${Date.now()}`;
    const row = await one<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type, import_account_id, import_provider, import_enabled,
                             import_auto_assign_budget_period, import_auto_assign_budget_item, import_auto_match_merchants, import_auto_review)
       VALUES ($1, 'checking', 'cash', 'Asset', $2, 'simplefin', true, $3, false, false, $4) RETURNING id`,
      [`Closed ${n}`, importId, settings.assignPeriods ?? true, settings.autoReview ?? true]
    );
    return { id: row.id, importId };
  };
  const imported = (importTransactionId: string) =>
    one<{ id: number; amount: string; budget_period_id: number | null; review_status: string | null; status: string | null }>(
      'SELECT id, amount, budget_period_id, review_status, status FROM transactions WHERE import_transaction_id = $1', [importTransactionId]
    );

  beforeAll(async () => {
    tenant = await createTestTenant('Import closed period');
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it("imports a closed month's transaction under no period, for review, and the open month's as the account says", async () => {
    const january = await period(2032, 1);
    const february = await period(2032, 2);
    await close(january.id);
    const acct = await account({ autoReview: true });
    const feed: SimplefinTransaction[] = [
      { id: `${acct.importId}-jan`, amount: '-20.00', description: 'LATE JANUARY', posted: posted('2032-01-15') },
      { id: `${acct.importId}-feb`, amount: '-30.00', description: 'FEBRUARY', posted: posted('2032-02-10') },
    ];
    expect(await sync(acct.id, feed)).toMatchObject({ imported: 2, updated: 0, failed: 0 });
    expect(await imported(feed[0]!.id)).toMatchObject({ amount: '-20.00', budget_period_id: null, review_status: 'needs review' });
    expect(await imported(feed[1]!.id)).toMatchObject({ amount: '-30.00', budget_period_id: february.id, review_status: 'reviewed' });

    // The bank still sends it: every later sync leaves it out of the closed period.
    for (let round = 0; round < 2; round++) {
      expect(await sync(acct.id, feed)).toMatchObject({ imported: 0, updated: 2, failed: 0 });
      expect((await imported(feed[0]!.id)).budget_period_id).toBeNull();
    }

    // Reopened, the next sync files it under its month.
    await tenant.pool.query('UPDATE budget_period SET closed_at = NULL WHERE id = $1', [january.id]);
    expect(await sync(acct.id, feed)).toMatchObject({ updated: 2, failed: 0 });
    expect((await imported(feed[0]!.id)).budget_period_id).toBe(january.id);
  });

  it("follows the bank on a transaction of a closed period, keeps its period, and puts a changed amount up for review", async () => {
    const march = await period(2032, 3);
    const acct = await account({ autoReview: true });
    const feed: SimplefinTransaction[] = [
      { id: `${acct.importId}-tip`, amount: '-20.00', description: 'DINER', posted: posted('2032-03-15'), pending: true },
      { id: `${acct.importId}-same`, amount: '-8.00', description: 'COFFEE', posted: posted('2032-03-16'), pending: true },
    ];
    expect(await sync(acct.id, feed)).toMatchObject({ imported: 2, failed: 0 });
    expect(await imported(feed[0]!.id)).toMatchObject({ budget_period_id: march.id, review_status: 'reviewed', status: 'pending' });
    await close(march.id);

    // Both post; the first for another amount (a tip).
    const postedFeed: SimplefinTransaction[] = [
      { ...feed[0]!, amount: '-23.50', pending: false },
      { ...feed[1]!, pending: false },
    ];
    expect(await sync(acct.id, postedFeed)).toMatchObject({ imported: 0, updated: 2, failed: 0 });
    expect(await imported(feed[0]!.id)).toMatchObject({ amount: '-23.50', budget_period_id: march.id, review_status: 'needs review', status: 'cleared' });
    expect(await imported(feed[1]!.id)).toMatchObject({ amount: '-8.00', budget_period_id: march.id, review_status: 'reviewed', status: 'cleared' });
    // The account's balance is the bank's.
    expect((await one<{ balance: string }>('SELECT calculate_account_balance_as_of($1, $2::date)::text AS balance', [acct.id, '2032-12-31'])).balance).toBe('-31.50');
  });

  it("doesn't give a closed period to a row that never had one", async () => {
    const april = await period(2032, 4);
    const acct = await account({ assignPeriods: false });
    const feed: SimplefinTransaction[] = [{ id: `${acct.importId}-none`, amount: '-12.00', description: 'NO PERIOD', posted: posted('2032-04-12') }];
    expect(await sync(acct.id, feed)).toMatchObject({ imported: 1, failed: 0 });
    expect((await imported(feed[0]!.id)).budget_period_id).toBeNull();
    await close(april.id);
    await tenant.pool.query('UPDATE accounts SET import_auto_assign_budget_period = true WHERE id = $1', [acct.id]);
    expect(await sync(acct.id, feed)).toMatchObject({ updated: 1, failed: 0 });
    expect((await imported(feed[0]!.id)).budget_period_id).toBeNull();
  });

  // A period made after a row was imported is given to it by the next sync's sweep: not one
  // that is closed, nor one that closes while the sweep waits for it.
  it("doesn't sweep a row into a period made since that is closed, or closes meanwhile", async () => {
    const acct = await account({ assignPeriods: false });
    const feed: SimplefinTransaction[] = [
      { id: `${acct.importId}-june`, amount: '-9.00', description: 'JUNE', posted: posted('2032-06-12') },
      { id: `${acct.importId}-july`, amount: '-9.00', description: 'JULY', posted: posted('2032-07-12') },
    ];
    expect(await sync(acct.id, feed)).toMatchObject({ imported: 2, failed: 0 });
    await tenant.pool.query(`UPDATE transactions SET import_imported_at = now() - interval '1 hour', updated_at = now() - interval '1 hour' WHERE account_id = $1`, [acct.id]);
    const june = await period(2032, 6);
    const july = await period(2032, 7);
    await close(june.id);
    await tenant.pool.query('UPDATE accounts SET import_auto_assign_budget_period = true WHERE id = $1', [acct.id]);

    // July closes while the sweep waits for its row.
    const closer = await tenant.pool.connect();
    let running: ReturnType<typeof sync> | undefined;
    try {
      await closer.query('BEGIN');
      const closerPid = (await closer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await closer.query('SELECT id FROM budget_period WHERE id = $1 FOR UPDATE', [july.id]);
      running = sync(acct.id, []);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const waiting = await tenant.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [closerPid]);
        if ((waiting.rowCount ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error('the sweep never waited for the close');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await closer.query('UPDATE budget_period SET closed_at = now() WHERE id = $1', [july.id]);
      await closer.query('COMMIT');
    } finally {
      await closer.query('ROLLBACK').catch(() => undefined);
      closer.release();
    }
    expect(await running!).toMatchObject({ failed: 0 });
    expect((await imported(feed[0]!.id)).budget_period_id).toBeNull();
    expect((await imported(feed[1]!.id)).budget_period_id).toBeNull();

    // Reopened, the next sync's sweep files both.
    await tenant.pool.query('UPDATE budget_period SET closed_at = NULL WHERE id = ANY($1::int[])', [[june.id, july.id]]);
    await sync(acct.id, []);
    expect((await imported(feed[0]!.id)).budget_period_id).toBe(june.id);
    expect((await imported(feed[1]!.id)).budget_period_id).toBe(july.id);
  }, 60_000);

  // The period is being closed right now (its row locked, as periodClose.ts locks it): the sync
  // doesn't fail or wait past the lock timeout's answer; the row comes in under no period.
  it('carries on when the period is locked by a close under way', async () => {
    const may = await period(2032, 5);
    const acct = await account();
    const feed: SimplefinTransaction[] = [{ id: `${acct.importId}-busy`, amount: '-14.00', description: 'BUSY', posted: posted('2032-05-12') }];
    const closer = await tenant.pool.connect();
    try {
      await closer.query('BEGIN');
      await closer.query('SELECT id FROM budget_period WHERE id = $1 FOR UPDATE', [may.id]);
      expect(await sync(acct.id, feed)).toMatchObject({ imported: 1, failed: 0 });
    } finally {
      await closer.query('ROLLBACK').catch(() => undefined);
      closer.release();
    }
    expect(await imported(feed[0]!.id)).toMatchObject({ budget_period_id: null, review_status: 'needs review' });
  }, 60_000);
});
