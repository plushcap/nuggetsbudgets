import { describe, it, expect, afterAll } from 'vitest';
import { sql } from 'kysely';
import { tagRuleWriteSchema, type TagRuleWriteInput } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';
import { TagService } from '../services/tags/TagService.js';
import { addTagsToTransactions } from '../services/transactions/tags.js';

/*
 * Review probes that reproduce bugs (they fail until fixed): a hand tag (tagManyByHand, bare
 * ON CONFLICT DO NOTHING) silently lost against a rule's uncommitted tag or another person's,
 * and a rule's tag made a report root afterwards.
 */
describe('hand tags against rule saves, and a rule tag made a report root', () => {
  const tenants: TestTenant[] = [];
  const rules = new TagRuleService();
  const tagsSvc = new TagService();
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
    const tx = (merchant: number | null) =>
      inTenant(async () => (await sql<{ id: number; uuid: string }>`
          INSERT INTO transactions (account_id, type, amount, transaction_date, description, merchant_id)
          VALUES (${account.id}, 'expense', -10, app_today(), 'A purchase', ${merchant}) RETURNING id, uuid`.execute(getDb())).rows[0] as { id: number; uuid: string });
    const tagsOf = async (id: number) =>
      (await q(`SELECT t.name || ':' || g.type AS tag FROM taggings g JOIN tags t ON t.id = g.tag_id
                 WHERE g.taggable_type = 'transaction' AND g.taggable_id = $1 ORDER BY t.name`, [id])).rows.map((r) => r.tag as string);
    const rule = (input: Record<string, unknown>): TagRuleWriteInput => tagRuleWriteSchema.parse(input);
    return { tenant, q, one, inTenant, tx, tagsOf, rule };
  }
  const gate = () => {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => (open = resolve));
    return { promise, open };
  };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("refuses, never loses, a person's bulk tag of a report root put on while a rule save gives the root another tag", async () => {
    const L = await setUp('bug bulk root');
    const root = await L.one(`INSERT INTO tags (name, is_report_root) VALUES ('Root', true) RETURNING id, uuid`);
    const ruleTag = await L.one(`INSERT INTO tags (name, parent_id) VALUES ('By rule', $1) RETURNING id, uuid`, [root.id]);
    const handTag = await L.one(`INSERT INTO tags (name, parent_id) VALUES ('By hand', $1) RETURNING id, uuid`, [root.id]);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('Shop') RETURNING id, uuid`);
    const x = await L.tx(m.id);
    const held = gate();
    const go = gate();
    const save = L.inTenant(async () => {
      await rules.create(L.rule({ name: 'r', tag_uuid: ruleTag.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } }), L.tenant.userId);
      held.open();
      await go.promise; // the save's transaction still open: its tag on x not committed yet
    });
    await held.promise;
    const hand = L.inTenant(() => addTagsToTransactions([x.uuid], [handTag.uuid], L.tenant.userId)).then(
      (r) => r,
      (err: { status?: number; code?: string }) => ({ refused: err.code })
    );
    await pause(500);
    go.open();
    const [answer] = await Promise.all([hand, save]);
    // The root's tag the rule gave meanwhile stands, and the person is told (409, try again):
    // before, the answer was { added: 0 }, a success, and their tag was lost.
    expect(answer).toEqual({ refused: 'NAMESPACE_CONFLICT' });
    expect(await L.tagsOf(x.id)).toEqual(['By rule:auto']);
    // Tried again, it replaces the rule's.
    await L.inTenant(() => addTagsToTransactions([x.uuid], [handTag.uuid], L.tenant.userId));
    expect(await L.tagsOf(x.id)).toEqual(['By hand:manual']);
  }, 60_000);

  it("makes a tag a person put on by hand theirs when a rule save gave the same tag meanwhile", async () => {
    const L = await setUp('bug bulk same tag');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Same') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('Shop') RETURNING id, uuid`);
    const x = await L.tx(m.id);
    const input = { name: 'r', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } };
    let ruleUuid = '';
    const held = gate();
    const go = gate();
    const save = L.inTenant(async () => {
      ruleUuid = (await rules.create(L.rule(input), L.tenant.userId)).uuid;
      held.open();
      await go.promise;
    });
    await held.promise;
    const hand = L.inTenant(() => addTagsToTransactions([x.uuid], [t.uuid], L.tenant.userId)).then((r) => r, () => 'refused' as const);
    await pause(500);
    go.open();
    const [answer] = await Promise.all([hand, save]);
    await L.inTenant(() => rules.update(ruleUuid, L.rule({ ...input, is_active: false }), L.tenant.userId));
    expect(answer === 'refused' ? ['refused'] : await L.tagsOf(x.id)).toEqual(['Same:manual']);
  }, 60_000);

  it('answers the second of two people bulk-tagging one transaction with tags of one root, or applies it', async () => {
    const L = await setUp('bug two people');
    const root = await L.one(`INSERT INTO tags (name, is_report_root) VALUES ('Root', true) RETURNING id, uuid`);
    const a = await L.one(`INSERT INTO tags (name, parent_id) VALUES ('A', $1) RETURNING id, uuid`, [root.id]);
    const b = await L.one(`INSERT INTO tags (name, parent_id) VALUES ('B', $1) RETURNING id, uuid`, [root.id]);
    const x = await L.tx(null);
    const held = gate();
    const go = gate();
    const first = L.inTenant(async () => {
      await addTagsToTransactions([x.uuid], [a.uuid], L.tenant.userId);
      held.open();
      await go.promise;
    });
    await held.promise;
    const second = L.inTenant(() => addTagsToTransactions([x.uuid], [b.uuid], L.tenant.userId)).then((r) => r, () => 'refused' as const);
    await pause(400);
    go.open();
    const [, answer] = await Promise.all([first, second]);
    expect(answer === 'refused' || (await L.tagsOf(x.id)).includes('B:manual')).toBe(true);
  }, 60_000);

  it("refuses making a rule's tag a report root (a rule's tag can't be one)", async () => {
    const L = await setUp('bug root later');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Later root') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('Shop') RETURNING id, uuid`);
    await L.tx(m.id);
    await L.inTenant(() => rules.create(L.rule({ name: 'r', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } }), L.tenant.userId));
    await expect(L.inTenant(() => tagsSvc.setReportRoot(t.uuid, true, undefined))).rejects.toMatchObject({ status: 409, code: 'TAG_GIVEN_BY_RULES' });
  }, 60_000);
});
