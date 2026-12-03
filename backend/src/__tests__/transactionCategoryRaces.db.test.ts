import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'kysely';
import { tagRuleWriteSchema, categoryWriteSchema, type CategoryWriteInput } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';
import { CategoryService } from '../services/categories/CategoryService.js';
import { categoriesOfTransactions, setTransactionCategory } from '../services/transactions/categories.js';
import { splitTransaction, unsplitTransaction } from '../services/transactions/splits.js';
import { assignCategoryRuleMatches } from '../services/tagRules/categoryReview.js';

/**
 * Categories against a delete under way in another request, which each write waits for and
 * then answers as a refusal or carries on without (never a foreign key's 500); a split
 * transaction, which answers no category of its own; and a category rule's matches put in its
 * category while another write's rules take categories off the same transactions.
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
  /**
   * How a write ended, its handler attached as it starts: a refusal that comes while the test
   * waits on another request (before that one's COMMIT has answered) is no unhandled rejection,
   * which fails the whole run though every test passed.
   */
  const settled = <T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> =>
    promise.then(
      (value) => ({ status: 'fulfilled', value }) as const,
      (reason: unknown) => ({ status: 'rejected', reason }) as const
    );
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
    const second = settled(then());
    await pause(400);
    release.open();
    await first;
    return second;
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

  /** The transactions' category rows in the table's order (a delete without an order takes them so). */
  const tableOrder = async (ids: number[]) =>
    (
      await inTenant(() =>
        sql<{ transaction_id: number }>`SELECT transaction_id FROM transaction_categories WHERE transaction_id = ANY (${ids}::int[]) ORDER BY ctid`.execute(getDb())
      )
    ).rows.map((row) => row.transaction_id);
  /**
   * Runs `first`, stopped at the middle transaction's category row (held in another request), then
   * `second`, then lets them go on; answers how each ended, with a failure's code.
   */
  async function crossing<A, B>(middleId: number, first: () => Promise<A>, second: () => Promise<B>) {
    const held = gate();
    const release = gate();
    const holder = inTenant(async () => {
      await sql`SELECT id FROM transaction_categories WHERE transaction_id = ${middleId} FOR UPDATE`.execute(getDb());
      held.open();
      await release.promise;
    });
    await held.promise;
    const one = settled(first());
    await pause(300);
    const two = settled(second());
    await pause(300);
    release.open();
    await holder;
    const outcome = (result: PromiseSettledResult<unknown>) => (result.status === 'fulfilled' ? 'fulfilled' : ((result.reason as { code?: string }).code ?? 'rejected'));
    const [a, b] = await Promise.all([one, two]);
    return { first: a, second: b, outcomes: [outcome(a), outcome(b)] };
  }

  it("puts a rule's matches in its category while another write's rules take theirs off, neither failing", async () => {
    const top = await category({ name: 'Race order', designation: 'expense' });
    const earlier = await category({ name: 'Race earlier', parent_uuid: top.uuid });
    const given = await category({ name: 'Race assigned', parent_uuid: top.uuid });
    const contains = (text: string) => ({ field: 'group', conditions: [{ field: 'description', method: 'contains', text }] });
    await inTenant(() => rules.create(tagRuleWriteSchema.parse({ name: 'Race earlier rule', category_uuid: earlier.uuid, conditions: contains('ordmix') }), tenant.userId));
    const rule = await inTenant(() =>
      rules.create(tagRuleWriteSchema.parse({ name: 'Race assigned rule', category_uuid: given.uuid, conditions: contains('ordtx') }), tenant.userId)
    );
    const [low, middle, high] = [await transaction(-1, 'ORDTX 1'), await transaction(-2, 'ORDTX 2'), await transaction(-3, 'ORDTX 3')] as const;
    // The earlier rule's rows written newest first, so the table holds them in the other order.
    for (const t of [high, middle, low]) {
      await inTenant(() => sql`UPDATE transactions SET description = ${`ORDTX ORDMIX ${t.id}`} WHERE id = ${t.id}`.execute(getDb()));
    }
    expect(await tableOrder([low.id, middle.id, high.id])).toEqual([high.id, middle.id, low.id]);
    // The middle one's row is held, so the assign stops at it, holding the first.
    const held = gate();
    const release = gate();
    const holder = inTenant(async () => {
      await sql`SELECT id FROM transaction_categories WHERE transaction_id = ${middle.id} FOR UPDATE`.execute(getDb());
      held.open();
      await release.promise;
    });
    await held.promise;
    const assigning = settled(inTenant(() => assignCategoryRuleMatches(rule.uuid, [low.uuid, middle.uuid, high.uuid], tenant.userId)));
    await pause(300);
    // Neither rule matches these two now: their settle takes the earlier rule's categories off.
    const editing = settled(inTenant(() => sql`UPDATE transactions SET description = 'PLAIN' WHERE id = ANY (${[low.id, high.id]}::int[])`.execute(getDb())));
    await pause(300);
    release.open();
    await holder;
    const [assigned, edited] = await Promise.all([assigning, editing]);
    expect(edited.status === 'rejected' ? (edited.reason as { code?: string }).code : 'fulfilled').toBe('fulfilled');
    expect(assigned).toMatchObject({ status: 'fulfilled', value: { assigned: 3, skipped: 0 } });
    const after = await inTenant(() => categoriesOfTransactions([low.id, middle.id, high.id]));
    expect([...after.values()].map((each) => [each.category_uuid, each.category_source])).toEqual([
      [given.uuid, 'manual'],
      [given.uuid, 'manual'],
      [given.uuid, 'manual'],
    ]);
  });

  it("puts a rule's matches in its category while another write's rules give one of them a new row and take another's off", async () => {
    const top = await category({ name: 'Race new rows', designation: 'expense' });
    const earlier = await category({ name: 'Race new earlier', parent_uuid: top.uuid });
    const other = await category({ name: 'Race new other', parent_uuid: top.uuid });
    const given = await category({ name: 'Race new assigned', parent_uuid: top.uuid });
    const contains = (text: string) => ({ field: 'group', conditions: [{ field: 'description', method: 'contains', text }] });
    await inTenant(() => rules.create(tagRuleWriteSchema.parse({ name: 'Race new earlier rule', category_uuid: earlier.uuid, conditions: contains('nrmix') }), tenant.userId));
    await inTenant(() => rules.create(tagRuleWriteSchema.parse({ name: 'Race new other rule', category_uuid: other.uuid, conditions: contains('nrother') }), tenant.userId));
    // Off: it gives its matches nothing, so the lowest has no category row.
    const rule = await inTenant(() =>
      rules.create(tagRuleWriteSchema.parse({ name: 'Race new assigned rule', category_uuid: given.uuid, is_active: false, conditions: contains('nrtx') }), tenant.userId)
    );
    const low = await transaction(-1, 'NRTX 1');
    const middle = await transaction(-2, 'NRTX NRMIX 2');
    const high = await transaction(-3, 'NRTX NRMIX 3');
    expect(await tableOrder([low.id, middle.id, high.id])).toEqual([middle.id, high.id]);
    const { first, outcomes } = await crossing(
      middle.id,
      () => inTenant(() => assignCategoryRuleMatches(rule.uuid, [low.uuid, middle.uuid, high.uuid], tenant.userId)),
      // The lowest gets the other rule's category (a new row), the highest loses the earlier rule's.
      () =>
        inTenant(async () => {
          await sql`UPDATE transactions SET description = 'NRTX NROTHER 1' WHERE id = ${low.id}`.execute(getDb());
          await sql`UPDATE transactions SET description = 'NRTX 3' WHERE id = ${high.id}`.execute(getDb());
        })
    );
    expect(outcomes).toEqual(['fulfilled', 'fulfilled']);
    expect(first).toMatchObject({ value: { assigned: 3, skipped: 0 } });
    const after = await inTenant(() => categoriesOfTransactions([low.id, middle.id, high.id]));
    expect([...after.values()].map((each) => [each.category_uuid, each.category_source])).toEqual([
      [given.uuid, 'manual'],
      [given.uuid, 'manual'],
      [given.uuid, 'manual'],
    ]);
  });

  it("puts a rule's matches in its category while the category they are in is deleted, neither failing", async () => {
    const top = await category({ name: 'Race doomed top', designation: 'expense' });
    const doomed = await category({ name: 'Race doomed', parent_uuid: top.uuid });
    const given = await category({ name: 'Race doomed assigned', parent_uuid: top.uuid });
    const rule = await inTenant(() =>
      rules.create(
        tagRuleWriteSchema.parse({ name: 'Race doomed rule', category_uuid: given.uuid, conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'dmtx' }] } }),
        tenant.userId
      )
    );
    const [low, middle, high] = [await transaction(-1, 'DMTX 1'), await transaction(-2, 'DMTX 2'), await transaction(-3, 'DMTX 3')] as const;
    // Put in the doomed category by hand, newest first: the table holds them in the other order.
    for (const t of [high, middle, low]) await inTenant(() => setTransactionCategory(t.uuid, doomed.uuid, tenant.userId));
    expect(await tableOrder([low.id, middle.id, high.id])).toEqual([high.id, middle.id, low.id]);
    const { outcomes } = await crossing(
      middle.id,
      () => inTenant(() => assignCategoryRuleMatches(rule.uuid, [low.uuid, middle.uuid, high.uuid], tenant.userId)),
      () => inTenant(() => categories.remove(doomed.uuid))
    );
    expect(outcomes).toEqual(['fulfilled', 'fulfilled']);
    const after = await inTenant(() => categoriesOfTransactions([low.id, middle.id, high.id]));
    expect([...after.values()].map((each) => [each.category_uuid, each.category_source])).toEqual([
      [given.uuid, 'manual'],
      [given.uuid, 'manual'],
      [given.uuid, 'manual'],
    ]);
  });

  it('deletes a category while one of its transactions is being deleted, neither failing', async () => {
    const top = await category({ name: 'Race gone top', designation: 'expense' });
    const doomed = await category({ name: 'Race gone', parent_uuid: top.uuid });
    const ruled = await category({ name: 'Race gone ruled', parent_uuid: top.uuid });
    // A rule matches it, so the category's delete looks at it again before it commits.
    await inTenant(() =>
      rules.create(
        tagRuleWriteSchema.parse({ name: 'Race gone rule', category_uuid: ruled.uuid, conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'gonetx' }] } }),
        tenant.userId
      )
    );
    const t = await transaction(-4, 'GONETX 1');
    await inTenant(() => setTransactionCategory(t.uuid, doomed.uuid, tenant.userId));
    // The category's delete is held open before its COMMIT (its settle runs then), the transaction's
    // delete starts meanwhile, then the category's commits.
    const held = gate();
    const release = gate();
    const removing = settled(
      inTenant(async () => {
        await categories.remove(doomed.uuid);
        held.open();
        await release.promise;
      })
    );
    await held.promise;
    const deleting = settled(inTenant(() => sql`DELETE FROM transactions WHERE id = ${t.id}`.execute(getDb())));
    await pause(300);
    release.open();
    const outcome = (result: PromiseSettledResult<unknown>) => (result.status === 'fulfilled' ? 'fulfilled' : ((result.reason as { code?: string }).code ?? 'rejected'));
    expect((await Promise.all([removing, deleting])).map(outcome)).toEqual(['fulfilled', 'fulfilled']);
    expect((await tenant.pool.query('SELECT 1 FROM transactions WHERE id = $1', [t.id])).rowCount).toBe(0);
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
