import { sql } from 'kysely';
import {
  CATEGORY_MAX_LEVELS,
  TAG_RULE_MAX_RULES,
  categoryPathOfNames,
  taggableType,
  tagRuleGives,
  TAG_RULE_REFERENCE_FIELDS,
  tagRuleConditionsProblem,
  type TagRuleAppliesTo,
  type TagRuleGives,
  type TagRuleConditionInput,
  type TagRuleConditionResponse,
  type TagRuleGroupInput,
  type TagRuleGroupResponse,
  type TagRuleListQuery,
  type TagRuleProblem,
  type TagRuleReferenceField,
  type TagRuleResponse,
  type TagRuleTestInput,
  type TagRuleTestResponse,
  type TagRuleWriteInput,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, toCents } from '../../utils/money.js';
import { isGroup, parseStoredConditions, referencesOf, regexLeavesOf, repointConditions, type StoredGroup, type StoredNode } from './conditions.js';
import { matchingNow, settleTenant } from './engine.js';
import { lockTagRules } from './locks.js';

export { lockTagRules };
import {
  tagRuleInvalidConditions,
  tagRuleInvalidReference,
  tagRuleNotFound,
  tagRuleOrderMismatch,
  tagRuleRootTag,
  tooManyRegexTagRules,
  tooManyTagRules,
} from './TagRuleError.js';
import { MAX_REGEX_RULES_PER_TENANT } from '../../utils/userRegex.js';

const logger = createLogger({ service: 'TagRuleService' });

/** The table and the tag_rule_references column of each field a condition names rows by. */
const FIELD_TABLE = {
  account: { table: 'accounts', column: 'account_id', nameColumn: 'name' },
  merchant: { table: 'merchants', column: 'merchant_id', nameColumn: 'name' },
  budget_item: { table: 'budget_items', column: 'budget_item_id', nameColumn: 'name' },
  category: { table: 'categories', column: 'category_id', nameColumn: 'name' },
} as const satisfies Record<TagRuleReferenceField, { table: string; column: string; nameColumn: string }>;

/**
 * Takes the tag rule lock whole when a rule names any of the rows `ids` of `field`: for a merge
 * or a delete of them, at its start, before it writes anything. The repoint (or the delete's
 * trigger turning the rules off) needs the lock whole; taken there, after the operation's own
 * writes took it shared, two such operations at once deadlocked.
 */
export async function lockTagRulesIfNamed(field: TagRuleReferenceField, ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  const column = FIELD_TABLE[field].column;
  const named = await sql<{ id: number }>`
    SELECT ref.tag_rule_id AS id FROM tag_rule_references ref
     WHERE ${sql.ref(`ref.${column}`)} = ANY (${[...ids]}::int[])
    UNION ALL
    SELECT r.id FROM tag_rules r WHERE ${field === 'category'} AND r.category_id = ANY (${[...ids]}::int[])
    LIMIT 1
  `.execute(getDb());
  if (named.rows.length > 0) await lockTagRules();
}

/** Whether the ledger has a rule on: with none, no rule gives or takes a tag. */
export async function hasActiveTagRules(): Promise<boolean> {
  const row = await getDb().selectFrom('tag_rules').select('id').where('is_active', '=', true).limit(1).executeTakeFirst();
  return row !== undefined;
}

type Rows = Record<TagRuleReferenceField, Map<number, { uuid: string; name: string }>>;

/** The rows `ids` name, by field, with their uuid and name (the ones still there). */
async function rowsById(ids: Record<TagRuleReferenceField, number[]>): Promise<Rows> {
  const out: Rows = { account: new Map(), merchant: new Map(), budget_item: new Map(), category: new Map() };
  for (const field of TAG_RULE_REFERENCE_FIELDS) {
    const wanted = [...new Set(ids[field])];
    if (wanted.length === 0) continue;
    const { table, nameColumn } = FIELD_TABLE[field];
    const result = await sql<{ id: number; uuid: string; name: string | null }>`
      SELECT id, uuid, ${sql.ref(nameColumn)} AS name FROM ${sql.table(table)} WHERE id = ANY (${wanted}::int[])
    `.execute(getDb());
    for (const row of result.rows) out[field].set(row.id, { uuid: row.uuid, name: row.name ?? '' });
  }
  return out;
}

/**
 * The ids of the rows `uuids` name, by field; refuses one that names nothing in this ledger.
 * With `lock` (a rule written), each row found is locked FOR KEY SHARE, as tag_rule_references'
 * foreign key check locks it, but before the write: a delete of it under way is waited for, and
 * then it's not found (400), where the write's check failed on it, a 500.
 */
async function idsByUuid(
  uuids: Record<TagRuleReferenceField, string[]>,
  lock: boolean
): Promise<Record<TagRuleReferenceField, Map<string, number>>> {
  const out: Record<TagRuleReferenceField, Map<string, number>> = {
    account: new Map(),
    merchant: new Map(),
    budget_item: new Map(),
    category: new Map(),
  };
  for (const field of TAG_RULE_REFERENCE_FIELDS) {
    const wanted = [...new Set(uuids[field])];
    if (wanted.length === 0) continue;
    const { table } = FIELD_TABLE[field];
    const result = await sql<{ id: number; uuid: string }>`
      SELECT id, uuid FROM ${sql.table(table)} WHERE uuid = ANY (${wanted}::uuid[]) ORDER BY id ${lock ? sql`FOR KEY SHARE` : sql``}
    `.execute(getDb());
    for (const row of result.rows) out[field].set(row.uuid, row.id);
    if (out[field].size !== wanted.length) throw tagRuleInvalidReference(`conditions (${field.replace('_', ' ')})`);
  }
  return out;
}

/** The API's conditions as tag_rules keeps them: ids for uuids, cents for dollars; with `lock`, the rows named locked (idsByUuid). */
async function toStored(root: TagRuleGroupInput, { lock }: { lock: boolean }): Promise<StoredGroup> {
  const uuids: Record<TagRuleReferenceField, string[]> = { account: [], merchant: [], budget_item: [], category: [] };
  const collect = (node: TagRuleConditionInput) => {
    if (node.field === 'group') node.conditions.forEach(collect);
    else if (node.field !== 'amount' && node.field !== 'description') uuids[node.field].push(...node.uuids.map((uuid) => uuid.toLowerCase()));
  };
  collect(root);
  const ids = await idsByUuid(uuids, lock);
  const cents = (value: string | null) => (value === null ? null : toCents(value));
  const convert = (node: TagRuleConditionInput): StoredNode => {
    switch (node.field) {
      case 'group':
        return { field: 'group', not: node.not, match: node.match, conditions: node.conditions.map(convert) };
      case 'amount':
        return { field: 'amount', not: node.not, direction: node.direction, min_cents: cents(node.min), max_cents: cents(node.max) };
      case 'description':
        return { field: 'description', not: node.not, method: node.method, text: node.text };
      default: {
        const map = ids[node.field];
        const leaf = { field: node.field, not: node.not, ids: [...new Set(node.uuids.map((uuid) => map.get(uuid.toLowerCase()) ?? 0))] };
        return node.field === 'category' ? { ...leaf, subcategories: node.subcategories } : leaf;
      }
    }
  };
  const stored = convert(root);
  const top = stored as StoredGroup;
  return { match: top.match, not: top.not ?? false, conditions: top.conditions };
}

/** tag_rules.conditions as the API answers it, the rows it names by uuid and name (nulls for one deleted). */
function toResponse(root: StoredGroup, rows: Rows): TagRuleGroupResponse {
  const convert = (node: StoredNode): TagRuleConditionResponse => {
    if (isGroup(node)) {
      return { field: 'group', not: node.not ?? false, match: node.match, conditions: node.conditions.map(convert) };
    }
    switch (node.field) {
      case 'amount':
        return {
          field: 'amount',
          not: node.not ?? false,
          direction: node.direction,
          min: node.min_cents === null || node.min_cents === undefined ? null : centsToAmount(node.min_cents),
          max: node.max_cents === null || node.max_cents === undefined ? null : centsToAmount(node.max_cents),
        };
      case 'description':
        return { field: 'description', not: node.not ?? false, method: node.method, text: node.text };
      default: {
        const references = node.ids.map((id) => rows[node.field].get(id) ?? null);
        return {
          field: node.field,
          not: node.not ?? false,
          uuids: references.filter((r): r is { uuid: string; name: string } => r !== null).map((r) => r.uuid),
          references: references.map((r) => (r ? { uuid: r.uuid, name: r.name } : { uuid: null, name: null })),
          subcategories: node.field === 'category' ? node.subcategories !== false : true,
        };
      }
    }
  };
  return convert({ ...root, field: 'group' }) as TagRuleGroupResponse;
}

interface RuleRow {
  id: number;
  uuid: string;
  name: string;
  applies_to: TagRuleAppliesTo;
  mode: 'two_way' | 'one_way';
  is_active: boolean;
  problem: TagRuleProblem | null;
  sort_order: number;
  conditions: unknown;
  created_at: string;
  updated_at: string;
  tag_uuid: string | null;
  tag_name: string | null;
  tag_color: string | null;
  hierarchy_path: string | null;
  root_uuid: string | null;
  root_name: string | null;
  category_id: number | null;
  category_uuid: string | null;
  category_name: string | null;
}

/** The answers for `rows`: their conditions with names, and what each tags now. */
async function answers(rows: readonly RuleRow[]): Promise<TagRuleResponse[]> {
  if (rows.length === 0) return [];
  const stored = rows.map((row) => parseStoredConditions(row.conditions));
  const ids: Record<TagRuleReferenceField, number[]> = { account: [], merchant: [], budget_item: [], category: [] };
  for (const tree of stored) {
    const refs = referencesOf(tree);
    for (const field of TAG_RULE_REFERENCE_FIELDS) ids[field].push(...refs[field]);
  }
  const named = await rowsById(ids);
  const counts = await sql<{ tag_rule_id: number; taggable_type: string; count: string }>`
    SELECT tg.tag_rule_id, tg.taggable_type, count(*)::text AS count
      FROM taggings tg
     WHERE tg.tag_rule_id = ANY (${rows.map((row) => row.id)}::int[])
     GROUP BY tg.tag_rule_id, tg.taggable_type
  `.execute(getDb());
  // A category rule's: the transactions it gave their category.
  const categorized = await sql<{ tag_rule_id: number; count: string }>`
    SELECT tc.tag_rule_id, count(*)::text AS count
      FROM transaction_categories tc
     WHERE tc.tag_rule_id = ANY (${rows.map((row) => row.id)}::int[])
     GROUP BY tc.tag_rule_id
  `.execute(getDb());
  const tagged = new Map<number, { transactions: number; budget_items: number }>();
  for (const row of categorized.rows) tagged.set(row.tag_rule_id, { transactions: Number(row.count), budget_items: 0 });
  const paths = rows.some((row) => row.category_id !== null) ? await categoryPaths() : new Map<number, string>();
  for (const row of counts.rows) {
    const entry = tagged.get(row.tag_rule_id) ?? { transactions: 0, budget_items: 0 };
    if (row.taggable_type === taggableType.enum.transaction) entry.transactions = Number(row.count);
    else entry.budget_items = Number(row.count);
    tagged.set(row.tag_rule_id, entry);
  }
  return rows.map((row, i) => ({
    uuid: row.uuid,
    name: row.name,
    tag:
      row.tag_uuid !== null && row.tag_name !== null
        ? {
            uuid: row.tag_uuid,
            name: row.tag_name,
            color: row.tag_color,
            hierarchy_path: row.hierarchy_path,
            report_root: row.root_uuid && row.root_name ? { uuid: row.root_uuid, name: row.root_name } : null,
          }
        : null,
    category:
      row.category_id !== null && row.category_uuid !== null
        ? { uuid: row.category_uuid, name: row.category_name ?? '', path: paths.get(row.category_id) ?? '' }
        : null,
    applies_to: row.applies_to,
    mode: row.mode,
    is_active: row.is_active,
    problem: row.problem,
    sort_order: row.sort_order,
    conditions: toResponse(stored[i] as StoredGroup, named),
    tagged: tagged.get(row.id) ?? { transactions: 0, budget_items: 0 },
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

/** The ledger's rules (those naming one row, or with one tag, when `filter` says), in the ledger's order. */
async function readRules(
  filter: { ruleIds?: number[] | undefined; uuid?: string | undefined; gives?: 'tag' | 'category' | undefined } = {}
): Promise<RuleRow[]> {
  const gives = filter.gives ?? null;
  const result = await sql<RuleRow>`
    SELECT r.id, r.uuid, r.name, r.applies_to, r.mode, r.is_active, r.problem, r.sort_order, r.conditions,
           r.created_at, r.updated_at,
           t.uuid AS tag_uuid, t.name AS tag_name, t.color AS tag_color,
           CASE WHEN t.id IS NULL THEN NULL ELSE get_tag_hierarchy_path(t.id) END AS hierarchy_path,
           root.uuid AS root_uuid, root.name AS root_name,
           r.category_id, cat.uuid AS category_uuid, cat.name AS category_name
      FROM tag_rules r
      LEFT JOIN tags t ON t.id = r.tag_id
      LEFT JOIN tags root ON t.id IS NOT NULL AND root.id = get_tag_report_root(t.id)
      LEFT JOIN categories cat ON cat.id = r.category_id
     WHERE (${filter.ruleIds ?? null}::int[] IS NULL OR r.id = ANY (${filter.ruleIds ?? null}::int[]))
       AND (${filter.uuid ?? null}::uuid IS NULL OR r.uuid = ${filter.uuid ?? null}::uuid)
       AND (${gives}::text IS NULL OR (${gives}::text = 'tag') = (r.tag_id IS NOT NULL))
     ORDER BY r.sort_order, r.id
  `.execute(getDb());
  return result.rows;
}

/** Each category's path, top first ("Expense › Home › Utilities"), by id. */
export async function categoryPaths(): Promise<Map<number, string>> {
  const rows = await getDb().selectFrom('categories').select(['id', 'name', 'parent_id']).execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const paths = new Map<number, string>();
  for (const row of rows) {
    const names: string[] = [];
    for (let at: typeof row | undefined = row; at && names.length < CATEGORY_MAX_LEVELS + 1; at = at.parent_id === null ? undefined : byId.get(at.parent_id)) {
      names.unshift(at.name);
    }
    paths.set(row.id, categoryPathOfNames(names));
  }
  return paths;
}

/** Rewrites what the rule names, from its conditions. */
async function writeReferences(ruleId: number, conditions: StoredGroup): Promise<void> {
  await getDb().deleteFrom('tag_rule_references').where('tag_rule_id', '=', ruleId).execute();
  const refs = referencesOf(conditions);
  const values = TAG_RULE_REFERENCE_FIELDS.flatMap((field) =>
    refs[field].map((id) => ({ tag_rule_id: ruleId, [FIELD_TABLE[field].column]: id }))
  );
  if (values.length > 0) await getDb().insertInto('tag_rule_references').values(values).execute();
}

/** The id of the rule's tag, locked FOR KEY SHARE as tag_rules' foreign key locks it (see idsByUuid); refused when it isn't there. */
/**
 * The rule's target, its tag or its category, locked FOR KEY SHARE as the foreign keys lock
 * them; refused when it isn't there.
 */
async function targetOf(input: TagRuleWriteInput): Promise<{ tag_id: number | null; category_id: number | null }> {
  if (input.category_uuid) {
    const category = await getDb().selectFrom('categories').select('id').where('uuid', '=', input.category_uuid).forKeyShare().executeTakeFirst();
    if (!category) throw tagRuleInvalidReference('category_uuid');
    return { tag_id: null, category_id: category.id };
  }
  return { tag_id: await tagIdOf(input.tag_uuid ?? ''), category_id: null };
}

async function tagIdOf(uuid: string): Promise<number> {
  const tag = await getDb().selectFrom('tags').select(['id', 'is_report_root']).where('uuid', '=', uuid).forKeyShare().executeTakeFirst();
  if (!tag) throw tagRuleInvalidReference('tag_uuid');
  if (tag.is_report_root) throw tagRuleRootTag();
  return tag.id;
}

/**
 * Refuses a rule turned on with a regex when the tenant has as many others on as it runs
 * (MAX_REGEX_RULES_PER_TENANT): past them a rule's regexes wouldn't run.
 */
async function refuseRegexOverCap(conditions: StoredGroup, isActive: boolean, exceptId: number | null): Promise<void> {
  if (!isActive || regexLeavesOf(conditions).length === 0) return;
  const others = await getDb().selectFrom('tag_rules').select(['id', 'conditions']).where('is_active', '=', true).execute();
  const withRegex = others.filter((rule) => rule.id !== exceptId && regexLeavesOf(parseStoredConditions(rule.conditions)).length > 0);
  if (withRegex.length >= MAX_REGEX_RULES_PER_TENANT) throw tooManyRegexTagRules(MAX_REGEX_RULES_PER_TENANT);
}

/**
 * Points every rule naming row `from` of `field` at `to` instead: a merge, which moves what
 * was `from`'s to `to` (merchants, budget items), or a category removed with its items moved.
 * Before `from` is deleted, so the rules stay on. The caller's write notes the transactions
 * that moved; the rules' tags follow when the transaction commits.
 */
export async function repointTagRules(field: TagRuleReferenceField, from: number, to: number): Promise<void> {
  if (from === to) return;
  const column = FIELD_TABLE[field].column;
  const named = await sql<{ id: number }>`
    SELECT ref.tag_rule_id AS id FROM tag_rule_references ref WHERE ${sql.ref(`ref.${column}`)} = ${from}
    UNION ALL
    SELECT r.id FROM tag_rules r WHERE ${field === 'category'} AND r.category_id = ${from}
    LIMIT 1
  `.execute(getDb());
  if (named.rows.length === 0) return;
  await lockTagRules();
  // A category rule giving `from` gives `to` (a category removed with its transactions moved).
  const retargeted =
    field === 'category'
      ? Number((await sql`UPDATE tag_rules SET category_id = ${to} WHERE category_id = ${from}`.execute(getDb())).numAffectedRows ?? 0)
      : 0;
  const rules = await sql<{ id: number; conditions: unknown }>`
    SELECT r.id, r.conditions
      FROM tag_rules r
     WHERE r.id IN (SELECT ref.tag_rule_id FROM tag_rule_references ref WHERE ${sql.ref(`ref.${column}`)} = ${from})
     ORDER BY r.id
       FOR UPDATE
  `.execute(getDb());
  for (const rule of rules.rows) {
    const conditions = repointConditions(parseStoredConditions(rule.conditions), field, from, to);
    await getDb().updateTable('tag_rules').set({ conditions: JSON.stringify(conditions) }).where('id', '=', rule.id).execute();
    await writeReferences(rule.id, conditions);
  }
  if (rules.rows.length > 0 || retargeted > 0) {
    logger.info({ field, from, to, rules: rules.rows.length, retargeted }, 'Tag rules pointed at the row a merge kept');
    await settleTenant();
  }
}

/** The ids of the rules naming one row (the list query's filter). */
async function ruleIdsNaming(query: TagRuleListQuery): Promise<number[] | undefined> {
  const pick = (
    [
      ['account', query.account_uuid],
      ['merchant', query.merchant_uuid],
      ['budget_item', query.budget_item_uuid],
      ['category', query.category_uuid],
    ] as const
  ).filter(([, uuid]) => uuid !== undefined);
  let ids: number[] | undefined;
  for (const [field, uuid] of pick) {
    const { table, column } = FIELD_TABLE[field];
    const result = await sql<{ id: number }>`
      SELECT DISTINCT ref.tag_rule_id AS id
        FROM tag_rule_references ref
       WHERE ${sql.ref(`ref.${column}`)} = (SELECT x.id FROM ${sql.table(table)} x WHERE x.uuid = ${uuid as string}::uuid)
    `.execute(getDb());
    const found = result.rows.map((row) => row.id);
    // A category's rules are also those giving it.
    if (field === 'category') {
      const giving = await sql<{ id: number }>`
        SELECT r.id FROM tag_rules r WHERE r.category_id = (SELECT c.id FROM categories c WHERE c.uuid = ${uuid as string}::uuid)
      `.execute(getDb());
      for (const row of giving.rows) if (!found.includes(row.id)) found.push(row.id);
    }
    ids = ids === undefined ? found : ids.filter((id) => found.includes(id));
  }
  if (query.tag_uuid !== undefined) {
    const result = await sql<{ id: number }>`
      SELECT r.id FROM tag_rules r WHERE r.tag_id = (SELECT t.id FROM tags t WHERE t.uuid = ${query.tag_uuid}::uuid)
    `.execute(getDb());
    const found = result.rows.map((row) => row.id);
    ids = ids === undefined ? found : ids.filter((id) => found.includes(id));
  }
  return ids;
}

/**
 * Tag rules (services/tagRules): the rules' own rows. Every change runs the rules again over
 * the ledger in the same transaction (settleTenant), under the ledger's tag rule lock, so the
 * tags agree with the rules when it commits.
 */
export class TagRuleService {
  async list(query: TagRuleListQuery = {}): Promise<TagRuleResponse[]> {
    const ruleIds = await ruleIdsNaming(query);
    if (ruleIds !== undefined && ruleIds.length === 0) return [];
    return answers(await readRules({ ruleIds, gives: query.gives }));
  }

  async get(uuid: string): Promise<TagRuleResponse> {
    const [rule] = await answers(await readRules({ uuid }));
    if (!rule) throw tagRuleNotFound();
    return rule;
  }

  async create(input: TagRuleWriteInput, userId: number): Promise<TagRuleResponse> {
    await lockTagRules();
    const problem = tagRuleConditionsProblem(input.conditions, input.applies_to);
    if (problem) throw tagRuleInvalidConditions(problem);
    const count = await getDb().selectFrom('tag_rules').select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
    if (Number(count.n) >= TAG_RULE_MAX_RULES) throw tooManyTagRules(TAG_RULE_MAX_RULES);
    const target = await targetOf(input);
    const conditions = await toStored(input.conditions, { lock: true });
    await refuseRegexOverCap(conditions, input.is_active, null);
    const last = await getDb().selectFrom('tag_rules').select((eb) => eb.fn.max('sort_order').as('max')).executeTakeFirst();
    const created = await getDb()
      .insertInto('tag_rules')
      .values({
        name: input.name,
        ...target,
        applies_to: input.applies_to,
        mode: input.mode,
        is_active: input.is_active,
        conditions: JSON.stringify(conditions),
        sort_order: (last?.max ?? 0) + 1,
        created_by_user_id: userId,
        updated_by_user_id: userId,
      })
      .returning(['id', 'uuid'])
      .executeTakeFirstOrThrow();
    await writeReferences(created.id, conditions);
    await settleTenant();
    logger.info({ tagRuleId: created.id }, 'Tag rule created');
    return this.get(created.uuid);
  }

  async update(uuid: string, input: TagRuleWriteInput, userId: number): Promise<TagRuleResponse> {
    await lockTagRules();
    const problem = tagRuleConditionsProblem(input.conditions, input.applies_to);
    if (problem) throw tagRuleInvalidConditions(problem);
    // The tag and the rows the conditions name are locked before the rule's row: a merge (or a
    // delete with a replacement) holds the row it deletes, then takes the rules naming it
    // (repointTagRules), so the other order deadlocked with it.
    const target = await targetOf(input);
    const conditions = await toStored(input.conditions, { lock: true });
    const current = await getDb().selectFrom('tag_rules').select('id').where('uuid', '=', uuid).forUpdate().executeTakeFirst();
    if (!current) throw tagRuleNotFound();
    await refuseRegexOverCap(conditions, input.is_active, current.id);
    await getDb()
      .updateTable('tag_rules')
      .set({
        name: input.name,
        ...target,
        applies_to: input.applies_to,
        mode: input.mode,
        is_active: input.is_active,
        conditions: JSON.stringify(conditions),
        problem: null,
        updated_by_user_id: userId,
      })
      .where('id', '=', current.id)
      .execute();
    await writeReferences(current.id, conditions);
    await settleTenant();
    logger.info({ tagRuleId: current.id }, 'Tag rule updated');
    return this.get(uuid);
  }

  async remove(uuid: string): Promise<void> {
    await lockTagRules();
    const deleted = await getDb().deleteFrom('tag_rules').where('uuid', '=', uuid).returning('id').executeTakeFirst();
    if (!deleted) throw tagRuleNotFound();
    await settleTenant();
    logger.info({ tagRuleId: deleted.id }, 'Tag rule deleted');
  }

  /**
   * Puts the ledger's rules in the order `uuids` gives (every rule, once). With `gives`, `uuids`
   * names every rule of that kind, once, and they take the places they hold between them in the
   * order, first to last: the other kind's rules keep theirs, so a page of one kind moves its rules
   * without naming the others. Answers the rules it named (every rule, or that kind's).
   */
  async reorder(asked: readonly string[], gives?: TagRuleGives): Promise<TagRuleResponse[]> {
    await lockTagRules();
    const uuids = asked.map((uuid) => uuid.toLowerCase());
    let query = getDb().selectFrom('tag_rules').select(['id', 'uuid', 'sort_order']).orderBy('sort_order').orderBy('id');
    if (gives === tagRuleGives.enum.tag) query = query.where('tag_id', 'is not', null);
    if (gives === tagRuleGives.enum.category) query = query.where('category_id', 'is not', null);
    const rules = await query.forUpdate().execute();
    const byUuid = new Map(rules.map((rule) => [rule.uuid, rule.id]));
    if (new Set(uuids).size !== uuids.length || uuids.length !== rules.length || uuids.some((u) => !byUuid.has(u))) {
      throw tagRuleOrderMismatch();
    }
    const ids = uuids.map((u) => byUuid.get(u) ?? 0);
    // Every rule: places 1 to n. One kind: the places its rules hold now, in order.
    const orders = gives === undefined ? ids.map((_, i) => i + 1) : rules.map((rule) => rule.sort_order);
    await sql`
      UPDATE tag_rules r SET sort_order = v.sort_order
        FROM unnest(${ids}::int[], ${orders}::int[]) AS v(id, sort_order)
       WHERE r.id = v.id AND r.sort_order IS DISTINCT FROM v.sort_order
    `.execute(getDb());
    await settleTenant();
    return this.list(gives === undefined ? {} : { gives });
  }

  /** What a draft rule's conditions match now, with the latest transactions among them. */
  async test(input: TagRuleTestInput): Promise<TagRuleTestResponse> {
    const problem = tagRuleConditionsProblem(input.conditions, input.applies_to);
    if (problem) throw tagRuleInvalidConditions(problem);
    const conditions = await toStored(input.conditions, { lock: false });
    const { transactionIds, budgetItemIds } = await matchingNow(input.applies_to, conditions);
    const sample =
      transactionIds.length === 0
        ? []
        : (
            await sql<TagRuleTestResponse['sample'][number]>`
              SELECT t.uuid, t.transaction_date::text AS transaction_date, t.description, t.amount::text AS amount,
                     a.name AS account_name, m.name AS merchant_name, bi.name AS budget_item_name
                FROM transactions t
                LEFT JOIN accounts a ON a.id = t.account_id
                LEFT JOIN merchants m ON m.id = t.merchant_id
                LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
               WHERE t.id = ANY (${transactionIds}::int[])
               ORDER BY t.transaction_date DESC, t.id DESC
               LIMIT 20
            `.execute(getDb())
          ).rows;
    const items =
      budgetItemIds.length === 0
        ? []
        : await getDb().selectFrom('budget_items').select(['uuid', 'name']).where('id', 'in', budgetItemIds).orderBy('name').limit(100).execute();
    return {
      matches: { transactions: transactionIds.length, budget_items: budgetItemIds.length },
      sample,
      budget_items: items,
    };
  }
}
