import { describe, it, expect, afterAll } from 'vitest';
import { sql } from 'kysely';
import { tagRuleWriteSchema, type TagRuleWriteInput } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';
import { TaggingService } from '../services/tags/TaggingService.js';
import { TagService } from '../services/tags/TagService.js';

/*
 * Review probes (fail until fixed):
 *  - TagService.setReportRoot checks "a rule gives this tag" before it takes the tag rule lock, so
 *    a rule save under way (holding the lock, not yet committed) is missed: the tag becomes a
 *    report root that a rule gives (what TAG_GIVEN_BY_RULES / TAG_RULE_ROOT_TAG forbid), and the
 *    rule can no longer be saved (PUT is refused 400 TAG_RULE_ROOT_TAG) without changing its tag.
 *  - A person's tag over a rule's (INSERT ... ON CONFLICT DO UPDATE) is an UPDATE, which
 *    trg_update_tag_last_used (AFTER INSERT, transition table) never sees: last_used_at stays.
 */
describe('a tag made a report root while a rule giving it is saved, and a takeover of a rule tag', () => {
  const tenants: TestTenant[] = [];
  const rules = new TagRuleService();
  const taggings = new TaggingService();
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

  it('setReportRoot while a rule giving that tag is being saved: refused, or the rule refused', async () => {
    const L = await setUp('r3 root toctou');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Soon root') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('Shop') RETURNING id, uuid`);
    await L.tx(m.id);
    const held = gate();
    const go = gate();
    const save = L.inTenant(async () => {
      await rules.create(L.rule({ name: 'r', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } }), L.tenant.userId);
      held.open();
      await go.promise;
    }).then(() => 'saved', (err: { code?: string }) => `refused ${err.code}`);
    await held.promise;
    const root = L.inTenant(() => tagsSvc.setReportRoot(t.uuid, true, undefined)).then(() => 'made root', (err: { code?: string }) => `refused ${err.code}`);
    await pause(500);
    go.open();
    const answers = await Promise.all([save, root]);
    const state = (await L.q(`SELECT t.is_report_root FROM tag_rules r JOIN tags t ON t.id = r.tag_id`)).rows;
    expect({ answers, state }).toEqual({ answers: ['saved', 'refused TAG_GIVEN_BY_RULES'], state: [{ is_report_root: false }] });
  }, 60_000);

  it("a person's tag over a rule's moves the tag's last_used_at, as a new hand tag does", async () => {
    const L = await setUp('r3 last used');
    const t = await L.one(`INSERT INTO tags (name) VALUES ('Used') RETURNING id, uuid`);
    const u = await L.one(`INSERT INTO tags (name) VALUES ('Fresh') RETURNING id, uuid`);
    const m = await L.one(`INSERT INTO merchants (name) VALUES ('Shop') RETURNING id, uuid`);
    await L.inTenant(() => rules.create(L.rule({ name: 'r', tag_uuid: t.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [m.uuid] }] } }), L.tenant.userId));
    const x = await L.tx(m.id);
    expect(await L.tagsOf(x.id)).toEqual(['Used:auto']);
    await L.q(`UPDATE tags SET last_used_at = NULL WHERE id = ANY($1::int[])`, [[t.id, u.id]]);
    await L.inTenant(() => taggings.tagTransaction(x.uuid, t.id, L.tenant.userId));
    await L.inTenant(() => taggings.tagTransaction(x.uuid, u.id, L.tenant.userId));
    expect(await L.tagsOf(x.id)).toEqual(['Fresh:manual', 'Used:manual']);
    const used = (await L.q(`SELECT name, last_used_at IS NOT NULL AS used FROM tags WHERE id = ANY($1::int[]) ORDER BY name`, [[t.id, u.id]])).rows;
    expect(used).toEqual([{ name: 'Fresh', used: true }, { name: 'Used', used: true }]);
  }, 60_000);
});
