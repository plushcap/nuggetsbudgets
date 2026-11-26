import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { rollBackMigrationsAfter } from '../test/newerMigrations.js';

/**
 * The savings move migration, inside one transaction that is rolled back (a migration's test, so
 * it runs alone): a ledger's savings move, its checking side filed under a budget item, counts
 * in the item's actual; DOWN turns both sides into transfers and takes the budget item off (the
 * row's auto tag with it, re-tagged under the ledger), so the actual no longer counts it, and
 * 'savings move' is no type a transaction may have; UP takes the type back, counts a filed side
 * again, and refuses both sides filed, and a savings move on its own, at COMMIT.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261123161712_savings_move.sql');

describeDb('the savings move migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('savings move migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('DOWN makes savings moves transfers without their budget item, and UP counts a filed side again', async () => {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    const asTenant = () => client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
    /** The error a statement raises, in a savepoint so the transaction goes on; null when it runs. */
    const refusal = async (text: string, params: unknown[] = []) => {
      await client.query('SAVEPOINT probe');
      try {
        await client.query(text, params);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        await client.query('RELEASE SAVEPOINT probe');
        return null;
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT probe');
        return err as { code?: string; constraint?: string };
      } finally {
        await client.query('SET CONSTRAINTS ALL DEFERRED');
      }
    };
    try {
      await client.query('BEGIN');
      // From the schema this migration was the newest of.
      await rollBackMigrationsAfter(client, '20261123161712');
      await asTenant();
      const [checking] = await q<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Migration checking', 'checking', 'cash', 'Asset') RETURNING id`);
      const [savings] = await q<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Migration savings', 'savings', 'cash', 'Asset') RETURNING id`);
      const [tag] = await q<{ id: number }>(`INSERT INTO tags (name) VALUES ('Saved') RETURNING id`);
      const [item] = await q<{ id: number }>(
        `INSERT INTO budget_items (name, expense_type, type, transaction_auto_tag_id) VALUES ('Migration savings line', 'Expense', 'Monthly', $1) RETURNING id`,
        [tag!.id],
      );
      const [period] = await q<{ id: number }>(
        `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date) VALUES ('June 2020', 'June', 2020, 6, '2020-06-01', '2020-06-30') RETURNING id`,
      );
      const [periodItem] = await q<{ id: number }>(`INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id`, [period!.id, item!.id]);
      const [from] = await q<{ id: number }>(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id) VALUES ($1, -100, '2020-06-10', 'savings move', $2, $3) RETURNING id`,
        [checking!.id, item!.id, period!.id],
      );
      const [to] = await q<{ id: number }>(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_period_id, transfer_transaction_id) VALUES ($1, 100, '2020-06-10', 'savings move', $2, $3) RETURNING id`,
        [savings!.id, period!.id, from!.id],
      );
      await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [to!.id, from!.id]);
      // The pair's checks at COMMIT run now, so DOWN drops its trigger with nothing left to fire.
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      const actual = async () => (await q<{ actual: string }>('SELECT calculate_actual_for_period_item($1)::text AS actual', [periodItem!.id]))[0]!.actual;
      const autoTags = async () => (await q(`SELECT tag_id FROM taggings WHERE taggable_type = 'transaction' AND taggable_id = $1 AND type = 'auto'`, [from!.id])).length;
      const sides = () =>
        q(`SELECT id, type, budget_item_id, budget_period_item_id, transfer_transaction_id FROM transactions WHERE id = ANY($1::int[]) ORDER BY id`, [[from!.id, to!.id]]);
      expect(await actual()).toBe('-100.00');
      expect(await autoTags()).toBe(1);

      await client.query(down);
      await asTenant();
      expect(await sides()).toEqual([
        { id: from!.id, type: 'transfer', budget_item_id: null, budget_period_item_id: null, transfer_transaction_id: to!.id },
        { id: to!.id, type: 'transfer', budget_item_id: null, budget_period_item_id: null, transfer_transaction_id: from!.id },
      ]);
      expect(await actual()).toBe('0.00');
      expect(await autoTags()).toBe(0);
      expect(await q(`SELECT tgname FROM pg_trigger WHERE tgname LIKE 'trigger\\_transactions\\_savings\\_move\\_%'`)).toEqual([]);
      expect(
        await q(
          `SELECT proname FROM pg_proc WHERE proname IN ('assert_savings_move_one_side', 'check_savings_move_one_side', 'assert_savings_move_paired', 'check_savings_move_paired')`,
        ),
      ).toEqual([]);
      expect(await refusal(`INSERT INTO transactions (account_id, amount, transaction_date, type) VALUES ($1, -1, '2020-06-11', 'savings move')`, [checking!.id]))
        .toMatchObject({ code: '23514' });
      // The functions as they were: an expense counts, a transfer filed under the item doesn't.
      await client.query(`UPDATE transactions SET budget_item_id = $1 WHERE id = $2`, [item!.id, from!.id]);
      expect(await actual()).toBe('0.00');

      await client.query(up);
      await asTenant();
      expect(await refusal(`UPDATE transactions SET type = 'savings move' WHERE id = ANY($1::int[])`, [[from!.id, to!.id]])).toBeNull();
      expect(await actual()).toBe('-100.00');
      const [remaining] = await q<{ one: string; many: string }>(
        `SELECT calculate_remaining_for_period_item($1)::text AS one, (SELECT remaining::text FROM calculate_remaining_for_period_items(ARRAY[$1::int])) AS many`,
        [periodItem!.id],
      );
      expect(remaining).toEqual({ one: '-100.00', many: '-100.00' });
      expect(await refusal(`UPDATE transactions SET budget_item_id = $1 WHERE id = $2`, [item!.id, to!.id])).toMatchObject({
        code: '23514',
        constraint: 'transactions_savings_move_one_side',
      });
      expect(await refusal(`INSERT INTO transactions (account_id, amount, transaction_date, type) VALUES ($1, -1, '2020-06-11', 'savings move')`, [checking!.id]))
        .toMatchObject({ code: '23514', constraint: 'transactions_savings_move_paired' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
