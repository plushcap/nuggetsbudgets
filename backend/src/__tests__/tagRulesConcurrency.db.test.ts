import { describe, it, expect, afterAll } from 'vitest';
import { sql } from 'kysely';
import { tagRuleWriteSchema, type TagRuleWriteInput } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';
import { TaggingService } from '../services/tags/TaggingService.js';
import { TagService } from '../services/tags/TagService.js';

/**
 * Tag rules against concurrent writes, each test its own ledger: a rule written while a
 * transaction's edit settles (the tag rule lock: a settle takes it shared, a change of the rules
 * whole), hand tags against a rule write, a tag made a report root or deleted meanwhile, and the
 * regex cap.
 */
describe('tag rules under concurrent writes', () => {
  const tenants: TestTenant[] = [];
  const rules = new TagRuleService();
  const taggings = new TaggingService();

  afterAll(async () => {
    for (const t of tenants) await t.cleanup();
  });

  async function setUp(name: string) {
    const tenant = await createTestTenant(name);
    tenants.push(tenant);
    const q = (text: string, params: unknown[] = []) => tenant.pool.query(text, params);
    const one = async (text: string, params: unknown[] = []) => (await q(text, params)).rows[0] as { id: number; uuid: string };
    const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);
    const account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    const tx = (fields: { merchant?: number | null; item?: number | null; amount?: number; description?: string }) =>
      inTenant(async () => {
        const row = await sql<{ id: number; uuid: string }>`
          INSERT INTO transactions (account_id, type, amount, transaction_date, description, merchant_id, budget_item_id)
          VALUES (${account.id}, ${(fields.amount ?? -10) > 0 ? 'income' : 'expense'}, ${fields.amount ?? -10}, app_today(),
                  ${fields.description ?? 'A purchase'}, ${fields.merchant ?? null}, ${fields.item ?? null})
          RETURNING id, uuid`.execute(getDb());
        return row.rows[0] as { id: number; uuid: string };
      });
    const tagsOf = async (id: number, type: 'transaction' | 'budget_item' = 'transaction') =>
      (
        await q(
          `SELECT t.name || ':' || g.type AS tag FROM taggings g JOIN tags t ON t.id = g.tag_id
            WHERE g.taggable_type = $1 AND g.taggable_id = $2 ORDER BY t.name`,
          [type, id]
        )
      ).rows.map((row) => row.tag as string);
    const rule = (input: Record<string, unknown>): TagRuleWriteInput => tagRuleWriteSchema.parse(input);
    const create = (input: Record<string, unknown>) => inTenant(() => rules.create(rule(input), tenant.userId));
    return { tenant, q, one, inTenant, account, tx, tagsOf, rule, create };
  }

  const gate = () => {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => (open = resolve));
    return { promise, open };
  };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('refuses a rule with a regex past the cap, and one there from before never matches more under "not"', async () => {
    const L = await setUp('regex cap');
    const filler = await L.one(`INSERT INTO tags (name) VALUES ('Filler') RETURNING id, uuid`);
    const flagged = await L.one(`INSERT INTO tags (name) VALUES ('Not coffee') RETURNING id, uuid`);
    const coffee = await L.tx({ description: 'Coffee shop' });
    for (let i = 1; i <= 100; i++) {
      await L.q(
        `INSERT INTO tag_rules (name, tag_id, conditions, sort_order) VALUES ($1, $2, $3::jsonb, $4)`,
        [`Filler ${i}`, filler.id, JSON.stringify({ match: 'all', not: false, conditions: [{ field: 'description', not: false, method: 'regex', text: `^zzz${i}$` }] }), i]
      );
    }
    const draft = { field: 'group', conditions: [{ field: 'description', not: true, method: 'regex', text: 'coffee' }] };
    await expect(L.create({ name: 'Not coffee', tag_uuid: flagged.uuid, conditions: draft })).rejects.toMatchObject({ status: 409, code: 'TOO_MANY_REGEX_TAG_RULES' });
    // One there from before the cap (put in by hand): it can't tell, so it gives no tag.
    await L.q(
      `INSERT INTO tag_rules (name, tag_id, conditions, sort_order) VALUES ('Not coffee', $1, $2::jsonb, 101)`,
      [flagged.id, JSON.stringify({ match: 'all', conditions: [{ field: 'description', not: true, method: 'regex', text: 'coffee' }] })]
    );
    await L.inTenant(() => sql`UPDATE transactions SET amount = -11 WHERE id = ${coffee.id}`.execute(getDb()));
    expect(await L.tagsOf(coffee.id)).toEqual([]);
    const preview = await L.inTenant(() => rules.test(tagRuleWriteSchema.parse({ name: 'x', tag_uuid: flagged.uuid, conditions: draft }) as never));
    expect(preview.matches.transactions).toBe(0);
  }, 120_000);

  it("keeps a one-way rule's tag when a two-way rule of the same tag came first", async () => {
    const L = await setUp('one way');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Both') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('Shop B') RETURNING id, uuid`);
    await L.create({ name: 'two way', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } });
    await L.create({ name: 'one way', tag_uuid: t.uuid, mode: 'one_way', conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'onewayprobe' }] } });
    const x = await L.tx({ merchant: m.id, description: 'OneWayProbe' });
    expect(await L.tagsOf(x.id)).toEqual(['Both:manual']);
    await L.inTenant(() => sql`UPDATE transactions SET merchant_id = NULL, description = 'other' WHERE id = ${x.id}`.execute(getDb()));
    const after = await L.tagsOf(x.id);
    expect(after).toEqual(['Both:manual']);
  });

  it('answers the second of two people tagging one transaction with one tag at once 409, not a 500', async () => {
    const L = await setUp('same tag');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Same') RETURNING id, uuid`);
    const x = await L.tx({});
    const g = gate();
    const reached = gate();
    const first = L.inTenant(async () => {
      await taggings.tagTransaction(x.uuid, t.id, L.tenant.userId);
      reached.open();
      await g.promise;
    });
    await reached.promise;
    const second = L.inTenant(() => taggings.tagTransaction(x.uuid, t.id, L.tenant.userId)).then(
      () => ({ ok: true as const }),
      (err: { code?: string; status?: number; constraint?: string; message?: string }) => ({ ok: false as const, code: err.code, status: err.status, constraint: err.constraint, message: err.message })
    );
    await pause(500);
    g.open();
    await first;
    const outcome = await second;
    expect(outcome).toMatchObject({ ok: false, status: 409 });
  });

  it("gives the first rule's tag to a transaction whose edit was under way while the rule was created", async () => {
    const L = await setUp('first rule race');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Race') RETURNING id, uuid`);
    const m1 = await L.one(`INSERT INTO merchants (name) VALUES ('M1') RETURNING id, uuid`);
    const m2 = await L.one(`INSERT INTO merchants (name) VALUES ('M2') RETURNING id, uuid`);
    const x = await L.tx({ merchant: m1.id });
    const g = gate();
    const updated = gate();
    const edit = L.inTenant(async () => {
      await sql`UPDATE transactions SET merchant_id = ${m2.id} WHERE id = ${x.id}`.execute(getDb());
      updated.open();
      await g.promise;
    });
    await updated.promise;
    // The rule's save waits for the edit (its write took the tag rule lock shared), then its run
    // over the tenant sees it.
    const created = L.create({ name: 'M2', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m2.uuid] }] } });
    await pause(300);
    g.open();
    await Promise.all([edit, created]);
    expect((await L.q(`SELECT count(*)::int AS n FROM tag_rule_queue`)).rows[0].n).toBe(0);
    const tags = await L.tagsOf(x.id);
    expect(tags).toEqual(['Race:auto']);
  });

  it("gives a new rule's tag to a transaction edited while the rule was being saved", async () => {
    const L = await setUp('rule race 2');
    const other = await L.one(`INSERT INTO tags (name) VALUES ('Other') RETURNING id, uuid`);
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Race2') RETURNING id, uuid`);
    const m0 = await L.one(`INSERT INTO merchants (name) VALUES ('M0') RETURNING id, uuid`);
    const m1 = await L.one(`INSERT INTO merchants (name) VALUES ('M1') RETURNING id, uuid`);
    const m2 = await L.one(`INSERT INTO merchants (name) VALUES ('M2') RETURNING id, uuid`);
    await L.create({ name: 'M0', tag_uuid: other.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m0.uuid] }] } });
    const x = await L.tx({ merchant: m1.id });
    const editGate = gate();
    const updated = gate();
    const edit = L.inTenant(async () => {
      await sql`UPDATE transactions SET merchant_id = ${m2.id} WHERE id = ${x.id}`.execute(getDb());
      updated.open();
      await editGate.promise;
    });
    await updated.promise;
    const ruleGate = gate();
    const ruled = gate();
    const write = L.inTenant(async () => {
      await rules.create(L.rule({ name: 'M2', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m2.uuid] }] } }), L.tenant.userId);
      ruled.open();
      await ruleGate.promise;
    });
    // The rule's save waits for the edit (its write took the tag rule lock shared), then its run
    // over the tenant sees it.
    await pause(300);
    editGate.open();
    await edit;
    await ruled.promise;
    ruleGate.open();
    await write;
    const tags = await L.tagsOf(x.id);
    expect(tags).toEqual(['Race2:auto']);
  });

  it('lets a transaction edit settle while a rule is deleted, without a foreign key failure', async () => {
    const L = await setUp('rule delete race');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Gone') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('ME') RETURNING id, uuid`);
    const other = await L.one(`INSERT INTO merchants (name) VALUES ('MO') RETURNING id, uuid`);
    const created = await L.create({ name: 'ME', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } });
    const x = await L.tx({ merchant: other.id });
    const g = gate();
    const removed = gate();
    const del = L.inTenant(async () => {
      await rules.remove(created.uuid);
      removed.open();
      await g.promise;
    });
    await removed.promise;
    const edit = L.inTenant(() => sql`UPDATE transactions SET merchant_id = ${m.id} WHERE id = ${x.id}`.execute(getDb())).then(
      () => ({ ok: true as const }),
      (err: { code?: string; constraint?: string; status?: number }) => ({ ok: false as const, code: err.code, constraint: err.constraint, status: err.status })
    );
    await pause(500);
    g.open();
    await del;
    const outcome = await edit;
    expect(outcome).toEqual({ ok: true });
  });

  it("leaves no tag of a rule turned off while a transaction edit settled", async () => {
    const L = await setUp('rule off race');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Off') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('MF') RETURNING id, uuid`);
    const other = await L.one(`INSERT INTO merchants (name) VALUES ('MG') RETURNING id, uuid`);
    const input = { name: 'MF', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } };
    const created = await L.create(input);
    const x = await L.tx({ merchant: other.id });
    const g = gate();
    const off = gate();
    const turnOff = L.inTenant(async () => {
      await rules.update(created.uuid, L.rule({ ...input, is_active: false }), L.tenant.userId);
      off.open();
      await g.promise;
    });
    await off.promise;
    const edit = L.inTenant(() => sql`UPDATE transactions SET merchant_id = ${m.id} WHERE id = ${x.id}`.execute(getDb()));
    await pause(500);
    g.open();
    await turnOff;
    await edit;
    const tags = await L.tagsOf(x.id);
    expect((await L.q(`SELECT is_active FROM tag_rules`)).rows).toEqual([{ is_active: false }]);
    expect(tags).toEqual([]);
  });
  it("keeps a hand tag put on while a rule write takes the rule's tag off", async () => {
    const L = await setUp('lost hand tag');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Keep') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('MK') RETURNING id, uuid`);
    const input = { name: 'MK', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } };
    const created = await L.create(input);
    const x = await L.tx({ merchant: m.id });
    expect(await L.tagsOf(x.id)).toEqual(['Keep:auto']);
    const g = gate();
    const off = gate();
    const turnOff = L.inTenant(async () => {
      await rules.update(created.uuid, L.rule({ ...input, is_active: false }), L.tenant.userId);
      off.open();
      await g.promise;
    });
    await off.promise;
    const hand = L.inTenant(() => taggings.tagTransaction(x.uuid, t.id, L.tenant.userId)).then(
      (tagging) => ({ ok: true as const, tagging }),
      (err: { code?: string; status?: number }) => ({ ok: false as const, code: err.code, status: err.status })
    );
    await pause(500);
    g.open();
    await turnOff;
    const outcome = await hand;
    const tags = await L.tagsOf(x.id);
    expect(outcome.ok ? tags : ['refused']).toEqual(['Keep:manual']);
  });
  it('gives a rule tag written while its tag became a report root that root', async () => {
    const L = await setUp('root race');
    const root = await L.one(`INSERT INTO tags (name) VALUES ('Flow G') RETURNING id, uuid`);
    const a = await L.one(`INSERT INTO tags (name, parent_id) VALUES ('A', $1) RETURNING id, uuid`, [root.id]);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('MG1') RETURNING id, uuid`);
    const other = await L.one(`INSERT INTO merchants (name) VALUES ('MG2') RETURNING id, uuid`);
    await L.create({ name: 'MG1 is A', tag_uuid: a.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } });
    const x = await L.tx({ merchant: other.id });
    const g = gate();
    const made = gate();
    const makeRoot = L.inTenant(async () => {
      await new TagService().setReportRoot(root.uuid, true, undefined);
      made.open();
      await g.promise;
    });
    await made.promise;
    // The sync's settle waits for the root to be made (the tag rule lock), then reads the tree.
    const sync = L.inTenant(() => sql`UPDATE transactions SET merchant_id = ${m.id} WHERE id = ${x.id}`.execute(getDb()));
    await pause(300);
    g.open();
    await Promise.all([makeRoot, sync]);
    const rows = (await L.q(`SELECT tag_id, report_root_id, type FROM taggings WHERE taggable_type = 'transaction' AND taggable_id = $1`, [x.id])).rows;
    expect(rows).toEqual([{ tag_id: a.id, report_root_id: root.id, type: 'auto' }]);
  });
  it("gives the root's rule tag when the hand tag holding the root is deleted", async () => {
    const L = await setUp('tag delete');
    const root = await L.one(`INSERT INTO tags (name, is_report_root) VALUES ('Flow H', true) RETURNING id, uuid`);
    const a = await L.one(`INSERT INTO tags (name, parent_id) VALUES ('Rule tag', $1) RETURNING id, uuid`, [root.id]);
    const byHand = await L.one(`INSERT INTO tags (name, parent_id) VALUES ('Hand tag', $1) RETURNING id, uuid`, [root.id]);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('MH') RETURNING id, uuid`);
    const x = await L.tx({ merchant: m.id });
    await L.inTenant(() => taggings.tagTransaction(x.uuid, byHand.id, L.tenant.userId));
    await L.create({ name: 'MH', tag_uuid: a.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } });
    expect(await L.tagsOf(x.id)).toEqual(['Hand tag:manual']);
    await L.inTenant(() => new TagService().remove(byHand.uuid));
    const tags = await L.tagsOf(x.id);
    expect(tags).toEqual(['Rule tag:auto']);
  });
  it('holds up no other write while a rule save waits for the lock, and saves the rule once it is free', async () => {
    const L = await setUp('waiting rule save');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Waited') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('MW') RETURNING id, uuid`);
    await L.create({ name: 'On', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } });
    const x = await L.tx({ merchant: m.id });
    const y = await L.tx({});
    // A long write holds the lock shared (an import, say).
    const g = gate();
    const written = gate();
    const long = L.inTenant(async () => {
      await sql`UPDATE transactions SET amount = -21 WHERE id = ${x.id}`.execute(getDb());
      written.open();
      await g.promise;
    });
    await written.promise;
    const save = L.create({ name: 'Second', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'amount', direction: 'spending', min: '20' }] } });
    await pause(300);
    // Another write meanwhile goes straight through: the waiting save isn't queued for the lock.
    const started = Date.now();
    await L.inTenant(() => sql`UPDATE transactions SET amount = -22 WHERE id = ${y.id}`.execute(getDb()));
    expect(Date.now() - started).toBeLessThan(2000);
    g.open();
    await Promise.all([long, save]);
    expect(await L.tagsOf(y.id)).toEqual(['Waited:auto']);
  }, 60_000);
});
