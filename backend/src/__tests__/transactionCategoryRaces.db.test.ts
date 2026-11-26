import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'kysely';
import { tagRuleWriteSchema, categoryWriteSchema, type CategoryWriteInput } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';
import { CategoryService } from '../services/categories/CategoryService.js';
import { categoriesOfTransactions, setTransactionCategory } from '../services/transactions/categories.js';
import { splitTransaction, unsplitTransaction } from '../services/transactions/splits.js';

/**
 * Categories against a delete under way in another request, which each write waits for and
 * then answers as a refusal or carries on without (never a foreign key's 500); and a split
 * transaction, which answers no category of its own.
 */
describe('transaction categories, at the same time as a delete', () => {
  let tenant: TestTenant;
  const categories = new CategoryService();
  const rules = new TagRuleService();
  let accountId: number;

  const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);
  const category = (input: Record<string, unknown>) =>
    inTenant(() => categories.create(categoryWriteSchema.parse({ icon: 'Tag', ...input }) as CategoryWriteInput));
  // Written in a request, as the app writes one: its rules settle before it commits (a row
  // written outside one would leave the queue to the next request that commits).
  const transaction = (amount: number, description: string) =>
    inTenant(async () => {
      const { rows } = await sql<{ id: number; uuid: string }>`
        INSERT INTO transactions (account_id, type, amount, transaction_date, description)
        VALUES (${accountId}, 'expense', ${amount}, '2026-10-10', ${description}) RETURNING id, uuid`.execute(getDb());
      return rows[0] as { id: number; uuid: string };
    });
  const gate = () => {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => (open = resolve));
    return { promise, open };
  };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Runs `hold` in a request that stays open until `then` has started and had time to wait on it. */
  async function whileHeld<T>(hold: () => Promise<unknown>, then: () => Promise<T>): Promise<PromiseSettledResult<T>> {
    const held = gate();
    const release = gate();
    const first = inTenant(async () => {
      await hold();
      held.open();
      await release.promise;
    });
    await held.promise;
    const second = then();
    await pause(400);
    release.open();
    await first;
    const [result] = await Promise.allSettled([second]);
    return result as PromiseSettledResult<T>;
  }

  beforeAll(async () => {
    tenant = await createTestTenant('Category races');
    accountId = (await tenant.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)).rows[0].id;
  });
  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('writes a new category rule while a transaction it matches is being deleted', async () => {
    const given = await category({ name: 'Race given', designation: 'expense' });
    const doomed = await transaction(-5, 'RACE DOOMED');
    const kept = await transaction(-6, 'RACE KEPT');
    const result = await whileHeld(
      () => sql`DELETE FROM transactions WHERE id = ${doomed.id}`.execute(getDb()),
      () =>
        inTenant(() =>
          rules.create(
            tagRuleWriteSchema.parse({ name: 'Race rule', category_uuid: given.uuid, conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'race ' }] } }),
            tenant.userId
          )
        )
    );
    expect(result.status).toBe('fulfilled');
    expect((await inTenant(() => categoriesOfTransactions([kept.id]))).get(kept.id)?.category_uuid).toBe(given.uuid);
  });

  it("refuses a split's category that is being deleted, 400 INVALID_REFERENCE", async () => {
    const doomed = await category({ name: 'Race split doomed', designation: 'expense' });
    const parent = await transaction(-10, 'RACE SPLIT');
    const result = await whileHeld(
      () => categories.remove(doomed.uuid),
      () => inTenant(() => splitTransaction(parent.uuid, [{ amount: -4, category_uuid: doomed.uuid }, { amount: -6 }], [-400, -600], tenant.userId))
    );
    expect(result).toMatchObject({ status: 'rejected', reason: { status: 400, code: 'INVALID_REFERENCE' } });
  });

  it('refuses a "goes to" that is being deleted, 400 CATEGORY_GOES_TO_INVALID', async () => {
    const income = await category({ name: 'Race income', designation: 'income' });
    const doomed = await category({ name: 'Race goes to', designation: 'expense' });
    const result = await whileHeld(
      () => categories.remove(doomed.uuid),
      () => inTenant(() => categories.update(income.uuid, { name: 'Race income', icon: 'Tag', goes_to_uuid: doomed.uuid }))
    );
    expect(result).toMatchObject({ status: 'rejected', reason: { status: 400, code: 'CATEGORY_GOES_TO_INVALID' } });
  });

  it("answers no category for a split transaction, and a person's again once it is unsplit", async () => {
    const chosen = await category({ name: 'Race chosen', designation: 'expense' });
    const parent = await transaction(-8, 'RACE PARENT');
    await inTenant(() => setTransactionCategory(parent.uuid, chosen.uuid, tenant.userId));
    const split = await inTenant(() => splitTransaction(parent.uuid, [{ amount: -3 }, { amount: -5 }], [-300, -500], tenant.userId));
    expect(split).toMatchObject({ category_uuid: null, category_source: null });
    await inTenant(() => unsplitTransaction(parent.uuid));
    expect((await inTenant(() => categoriesOfTransactions([parent.id]))).get(parent.id)).toMatchObject({ category_uuid: chosen.uuid, category_source: 'manual' });
  });
});
