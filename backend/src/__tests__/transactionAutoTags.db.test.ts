import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * A transaction's auto tag, applied by the database once per statement
 * (transactions_apply_auto_tags, from the statement's transition tables): each row inserted gets
 * its merchant's auto tag, else its budget item's; a row whose merchant or budget item an update
 * changes loses its auto tags and gets the new one; an update that changes neither leaves its
 * tags as they are. And the lock a batch of taggings takes on its transactions
 * (lock_referenced_transactions) still refuses one that isn't there, or is another ledger's.
 */
describe('auto tags on transactions, a statement at a time', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let owner: Pool;
  let accountId: number;
  let tagA: number;
  let tagB: number;
  let tagC: number;
  let manualTag: number;

  const q = (text: string, params: unknown[] = []) => tenant.pool.query(text, params);
  const one = async (text: string, params: unknown[] = []) => (await q(text, params)).rows[0].id as number;

  /** Each of `ids`' tags as `tag:type`, in tag order. */
  const tagsOf = async (ids: number[]) => {
    const rows = (
      await q(
        `SELECT t.id, array_remove(array_agg(g.tag_id || ':' || g.type ORDER BY g.tag_id, g.type), NULL) AS tags
           FROM unnest($1::int[]) AS t(id)
           LEFT JOIN taggings g ON g.taggable_type = 'transaction' AND g.taggable_id = t.id
          GROUP BY t.id`,
        [ids]
      )
    ).rows as Array<{ id: number; tags: string[] }>;
    return ids.map((id) => rows.find((row) => row.id === id)?.tags ?? []);
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Auto tags per statement');
    other = await createTestTenant('Auto tags per statement, other ledger');
    owner = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    accountId = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`);
    [tagA, tagB, tagC, manualTag] = [
      await one(`INSERT INTO tags (name) VALUES ('Auto A') RETURNING id`),
      await one(`INSERT INTO tags (name) VALUES ('Auto B') RETURNING id`),
      await one(`INSERT INTO tags (name) VALUES ('Auto C') RETURNING id`),
      await one(`INSERT INTO tags (name) VALUES ('By hand') RETURNING id`),
    ];
  });

  afterAll(async () => {
    await owner?.end();
    await Promise.all([tenant?.cleanup(), other?.cleanup()]);
  });

  it("tags each row of one insert with its merchant's tag, else its budget item's", async () => {
    const tagged = await one(`INSERT INTO merchants (name, transaction_auto_tag_id) VALUES ('Tagged shop', $1) RETURNING id`, [tagA]);
    const plain = await one(`INSERT INTO merchants (name) VALUES ('Plain shop') RETURNING id`);
    const item = await one(`INSERT INTO budget_items (name, transaction_auto_tag_id) VALUES ('Groceries', $1) RETURNING id`, [tagB]);
    const ids = (
      await q(
        `INSERT INTO transactions (account_id, type, amount, transaction_date, description, merchant_id, budget_item_id)
         VALUES ($1, 'expense', -1, app_today(), 'merchant and item', $2, $4),
                ($1, 'expense', -1, app_today(), 'merchant only', $2, NULL),
                ($1, 'expense', -1, app_today(), 'untagged merchant, item', $3, $4),
                ($1, 'expense', -1, app_today(), 'neither', $3, NULL),
                ($1, 'expense', -1, app_today(), 'nothing', NULL, NULL)
         RETURNING id`,
        [accountId, tagged, plain, item]
      )
    ).rows.map((row) => row.id as number);
    expect(await tagsOf(ids)).toEqual([[`${tagA}:auto`], [`${tagA}:auto`], [`${tagB}:auto`], [], []]);
  });

  it('re-tags only the rows whose merchant or budget item an update changes, and keeps tags put on by hand', async () => {
    const shopA = await one(`INSERT INTO merchants (name, transaction_auto_tag_id) VALUES ('Shop A', $1) RETURNING id`, [tagA]);
    const shopC = await one(`INSERT INTO merchants (name, transaction_auto_tag_id) VALUES ('Shop C', $1) RETURNING id`, [tagC]);
    const item = await one(`INSERT INTO budget_items (name, transaction_auto_tag_id) VALUES ('Dining', $1) RETURNING id`, [tagB]);
    const ids = (
      await q(
        `INSERT INTO transactions (account_id, type, amount, transaction_date, description, merchant_id, budget_item_id)
         SELECT $1, 'expense', -1, app_today(), 'row ' || n, $2, $3 FROM generate_series(1, 4) n RETURNING id`,
        [accountId, shopA, item]
      )
    ).rows.map((row) => row.id as number).sort((x, y) => x - y);
    const [moved, cleared, same, untouched] = ids;
    await q(`INSERT INTO taggings (tag_id, taggable_type, taggable_id, type) VALUES ($1, 'transaction', $2, 'manual')`, [manualTag, moved]);
    // An auto tag a person took off stays off until the merchant or budget item changes.
    await q(`DELETE FROM taggings WHERE taggable_type = 'transaction' AND taggable_id = $1`, [untouched]);

    // One statement: a new merchant, no merchant (the budget item's tag), the same merchant
    // written again, and another column only.
    await q(
      `UPDATE transactions t
          SET merchant_id = CASE t.id WHEN $1::int THEN $5::int WHEN $2::int THEN NULL ELSE t.merchant_id END,
              notes = 'touched'
        WHERE t.id = ANY (ARRAY[$1::int, $2::int, $3::int, $4::int])`,
      [moved, cleared, same, untouched, shopC]
    );
    expect(await tagsOf([moved, cleared, same, untouched])).toEqual([
      [`${tagC}:auto`, `${manualTag}:manual`].sort(),
      [`${tagB}:auto`],
      [`${tagA}:auto`],
      [],
    ]);

    // A budget item changed on its own: the merchant's tag still wins.
    await q(`UPDATE transactions SET budget_item_id = NULL WHERE id = $1`, [same]);
    expect(await tagsOf([same])).toEqual([[`${tagA}:auto`]]);
  });

  it("follows a merchant's deletion: the rows it clears get their budget item's tag", async () => {
    const shop = await one(`INSERT INTO merchants (name, transaction_auto_tag_id) VALUES ('Gone shop', $1) RETURNING id`, [tagA]);
    const item = await one(`INSERT INTO budget_items (name, transaction_auto_tag_id) VALUES ('Travel', $1) RETURNING id`, [tagB]);
    const ids = (
      await q(
        `INSERT INTO transactions (account_id, type, amount, transaction_date, description, merchant_id, budget_item_id)
         VALUES ($1, 'expense', -1, app_today(), 'with item', $2, $3), ($1, 'expense', -1, app_today(), 'without', $2, NULL) RETURNING id`,
        [accountId, shop, item]
      )
    ).rows.map((row) => row.id as number);
    await q('DELETE FROM merchants WHERE id = $1', [shop]);
    expect(await tagsOf(ids)).toEqual([[`${tagB}:auto`], []]);
  });

  it("refuses a batch of tags when one's transaction isn't there or is another ledger's", async () => {
    const shop = await one(`INSERT INTO merchants (name) VALUES ('Batch shop') RETURNING id`);
    const ids = (
      await q(
        `INSERT INTO transactions (account_id, type, amount, transaction_date, description, merchant_id)
         SELECT $1, 'expense', -1, app_today(), 'batch ' || n, $2 FROM generate_series(1, 3) n RETURNING id`,
        [accountId, shop]
      )
    ).rows.map((row) => row.id as number);
    const otherAccount = (
      await other.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Theirs', 'checking', 'cash', 'Asset') RETURNING id`)
    ).rows[0].id as number;
    const theirs = (
      await other.pool.query(
        `INSERT INTO transactions (account_id, type, amount, transaction_date, description) VALUES ($1, 'expense', -1, app_today(), 'theirs') RETURNING id`,
        [otherAccount]
      )
    ).rows[0].id as number;
    const missing = Math.max(...ids, theirs) + 1_000_000;

    const tagAll = (pool: Pool, txIds: number[], tenantId?: number) =>
      tenantId === undefined
        ? pool.query(
          `INSERT INTO taggings (tag_id, taggable_type, taggable_id, type) SELECT $1, 'transaction', id, 'manual' FROM unnest($2::int[]) AS id`,
          [manualTag, txIds]
        )
        : pool.query(
          `INSERT INTO taggings (tenant_id, tag_id, taggable_type, taggable_id, type) SELECT $3, $1, 'transaction', id, 'manual' FROM unnest($2::int[]) AS id`,
          [manualTag, txIds, tenantId]
        );
    for (const stray of [missing, theirs]) {
      await expect(tagAll(tenant.pool, [...ids, stray])).rejects.toMatchObject({ code: '23503' });
    }
    // Written past RLS (the owner): a tagging of this ledger naming another ledger's transaction.
    await expect(tagAll(owner, [...ids, theirs], tenant.tenantId)).rejects.toMatchObject({ code: '23503' });
    expect(await tagsOf(ids)).toEqual([[], [], []]);

    await tagAll(tenant.pool, ids);
    expect(await tagsOf(ids)).toEqual(ids.map(() => [`${manualTag}:manual`]));
  });
});
