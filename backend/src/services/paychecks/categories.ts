import { sql } from 'kysely';
import {
  PAYCHECK_CATEGORY_DEFAULTS,
  PAYCHECK_COUNTS_AS_EFFECT,
  fixedTreatment,
  paycheckCategoryPath,
  paycheckCountsAs,
  paycheckEffect,
  paycheckTaxTreatment,
  treatmentAllowed,
  type PaycheckCategoryCreateBody,
  type PaycheckCategoryMergeBody,
  type PaycheckCategoryMergeResponse,
  type PaycheckCategoryNode,
  type PaycheckCategoryOrderBody,
  type PaycheckCategoryRef,
  type PaycheckCategoryTree,
  type PaycheckCategoryUpdateBody,
  type PaycheckCategoryWriteResponse,
  type PaycheckCountsAs,
  type PaycheckEffect,
  type PaycheckGroupNode,
  type PaycheckRestoreDefaultsResponse,
  type PaycheckTaxTreatment,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { errorCode, errorConstraint } from '../../utils/errors.js';
import {
  categoryEffectLocked,
  categoryEffectMismatch,
  categoryInUse,
  categoryNameTaken,
  categoryNotFound,
  categoryNotGroup,
  categoryTreatmentFixed,
  countsAsMismatch,
  groupNotCategory,
  invalidPaycheckField,
  invalidReference,
  treatmentNotAllowed,
} from './PaycheckError.js';

/**
 * A ledger's paycheck categories (/api/paycheck-categories): two levels of its own rows, seeded
 * with the default set (defaults.ts). A group (no parent) has an effect on pay, which decides its
 * line items' arithmetic; a category is under a group, and has its tax treatment and what it
 * counts as. Every query runs on the request's tenant transaction (getDb(), RLS).
 *
 * The rules, checked here first and by the database after (the migration's CHECKs and
 * trg_paycheck_categories_tree):
 *   - a line item or a rule is filed under a category, never a group (400 GROUP_NOT_CATEGORY); a
 *     category's group is a group (400 CATEGORY_NOT_GROUP); nothing goes deeper;
 *   - what a category counts as fits its group's effect (400 CATEGORY_COUNTS_AS_MISMATCH); a tax
 *     treatment only under a group that comes off net pay (400 CATEGORY_TREATMENT_NOT_ALLOWED),
 *     and the one its counts-as fixes where it fixes one (400 CATEGORY_TREATMENT_FIXED; left out,
 *     it is that one);
 *   - while line items are filed under it, a group's effect doesn't change and a category moves
 *     only to a group of the same effect (409 CATEGORY_EFFECT_LOCKED): saved totals would change;
 *   - a name is unique among its siblings: the groups, or one group's categories (409
 *     CATEGORY_NAME_TAKEN);
 *   - a group with categories, or a category with line items, isn't deleted (409 CATEGORY_IN_USE):
 *     it is merged into another of the same effect (400 CATEGORY_EFFECT_MISMATCH otherwise).
 * Every write takes {@link lockPaycheckCategoryTree} first, as the trigger does.
 */

/** The advisory lock class of a ledger's paycheck category tree ('PCAT'), as trg_paycheck_categories_tree takes it. */
const PAYCHECK_CATEGORY_TREE_LOCK_CLASS = 0x50434154;
/** UNIQUE (tenant_id, parent_id, name_key) NULLS NOT DISTINCT. */
const SIBLING_NAME_INDEX = 'uq_paycheck_categories_sibling_name';

const ADDS_TO_GROSS = paycheckEffect.enum.adds_to_gross;

/** One change of a ledger's paycheck category tree at a time, to the end of the transaction. */
export async function lockPaycheckCategoryTree(): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(${PAYCHECK_CATEGORY_TREE_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
}

const asEffect = (value: string | null): PaycheckEffect => paycheckEffect.parse(value);
const asTreatment = (value: string | null): PaycheckTaxTreatment | null => (value === null ? null : paycheckTaxTreatment.parse(value));
const asCountsAs = (value: string | null): PaycheckCountsAs | null => (value === null ? null : paycheckCountsAs.parse(value));

interface CategoryRow {
  id: number;
  uuid: string;
  parent_id: number | null;
  name: string;
  effect: string | null;
  tax_treatment: string | null;
  counts_as: string | null;
  default_key: string | null;
  position: number;
}

const CATEGORY_COLUMNS = ['id', 'uuid', 'parent_id', 'name', 'effect', 'tax_treatment', 'counts_as', 'default_key', 'position'] as const;

async function rowByUuid(uuid: string, lock: 'update' | 'share' | null = null): Promise<CategoryRow | undefined> {
  const query = getDb().selectFrom('paycheck_categories').select(CATEGORY_COLUMNS).where('uuid', '=', uuid);
  return lock === 'update' ? query.forUpdate().executeTakeFirst() : lock === 'share' ? query.forKeyShare().executeTakeFirst() : query.executeTakeFirst();
}

async function rowById(id: number): Promise<CategoryRow> {
  return getDb().selectFrom('paycheck_categories').select(CATEGORY_COLUMNS).where('id', '=', id).executeTakeFirstOrThrow();
}

/** Where a line item or a rule is filed: one of the ledger's categories, and its group's effect. */
export interface FiledCategory {
  category_id: number;
  effect: PaycheckEffect;
}

/**
 * The categories some line items or a rule name, each by `category_uuid` at `field` (a line item's
 * `line_items[2].category_uuid`), locked FOR KEY SHARE until the write that files under them, in
 * one query each way: 400 INVALID_REFERENCE naming the first field that names none of this
 * ledger's (another ledger's row answers as no row), 400 GROUP_NOT_CATEGORY the first that names a
 * group. In the order given.
 */
export async function resolveCategories(refs: readonly { uuid: string; field: string }[]): Promise<FiledCategory[]> {
  if (refs.length === 0) return [];
  const uuids = [...new Set(refs.map((ref) => ref.uuid))];
  const rows = await getDb().selectFrom('paycheck_categories').select(['id', 'uuid', 'parent_id']).where('uuid', 'in', uuids).forKeyShare().execute();
  const byUuid = new Map(rows.map((row) => [row.uuid, row]));
  const groupIds = [...new Set(rows.flatMap((row) => (row.parent_id === null ? [] : [row.parent_id])))];
  const groups = groupIds.length === 0 ? [] : await getDb().selectFrom('paycheck_categories').select(['id', 'effect']).where('id', 'in', groupIds).execute();
  const effectOf = new Map(groups.map((group) => [group.id, asEffect(group.effect)]));
  return refs.map((ref) => {
    const row = byUuid.get(ref.uuid);
    if (!row) throw invalidReference(ref.field, 'paycheck category');
    if (row.parent_id === null) throw groupNotCategory(ref.field);
    const effect = effectOf.get(row.parent_id);
    if (effect === undefined) throw new Error('A paycheck category without its group');
    return { category_id: row.id, effect };
  });
}

/** The one category `uuid` names, as {@link resolveCategories} resolves it. */
export async function resolveCategory(uuid: string, field = 'category_uuid'): Promise<FiledCategory> {
  const [filed] = await resolveCategories([{ uuid, field }]);
  if (!filed) throw invalidReference(field, 'paycheck category');
  return filed;
}

/**
 * The columns a query selects to answer a category reference ({@link categoryRef}), for a table
 * with a category_id: its category `c` and that's group `g` (joined by {@link categoryRefJoins}).
 */
export const categoryRefColumns = () => sql`
  c.uuid AS ref_uuid, c.name AS ref_name, c.tax_treatment AS ref_treatment, c.counts_as AS ref_counts_as, c.position AS ref_position,
  g.uuid AS ref_group_uuid, g.name AS ref_group_name, g.effect AS ref_group_effect, g.position AS ref_group_position`;
export const categoryRefJoins = (alias: string) => sql`
  JOIN paycheck_categories c ON c.id = ${sql.ref(`${alias}.category_id`)}
  JOIN paycheck_categories g ON g.id = c.parent_id`;

export interface CategoryRefColumns {
  ref_uuid: string;
  ref_name: string;
  ref_treatment: string | null;
  ref_counts_as: string | null;
  ref_position: number;
  ref_group_uuid: string;
  ref_group_name: string;
  ref_group_effect: string | null;
  ref_group_position: number;
}

/** A category as a line item, rule or summary row names it: with its group, and its place ("Taxes › Federal income tax"). */
export function categoryRef(row: CategoryRefColumns): PaycheckCategoryRef {
  return {
    uuid: row.ref_uuid,
    name: row.ref_name,
    path: paycheckCategoryPath(row.ref_group_name, row.ref_name),
    group: { uuid: row.ref_group_uuid, name: row.ref_group_name, effect: asEffect(row.ref_group_effect) },
    tax_treatment: asTreatment(row.ref_treatment),
    counts_as: asCountsAs(row.ref_counts_as),
  };
}

/** The tree's order: by position, then name, then id. */
export const byPosition = <T extends { position: number; name: string; id: number }>(a: T, b: T): number => a.position - b.position || a.name.localeCompare(b.name) || a.id - b.id;

/** GET /api/paycheck-categories: every group in order, each with its categories in order, with their line and rule counts. */
export async function categoryTree(): Promise<PaycheckCategoryTree> {
  const rows = await getDb().selectFrom('paycheck_categories').select(CATEGORY_COLUMNS).execute();
  const lines = await sql<{ category_id: number; n: number }>`SELECT category_id, count(*)::int AS n FROM paycheck_line_items GROUP BY category_id`.execute(getDb());
  const rules = await sql<{ category_id: number; n: number }>`SELECT category_id, count(*)::int AS n FROM paycheck_category_rules GROUP BY category_id`.execute(getDb());
  const lineCount = new Map(lines.rows.map((r) => [r.category_id, r.n]));
  const ruleCount = new Map(rules.rows.map((r) => [r.category_id, r.n]));
  const groups: PaycheckGroupNode[] = rows
    .filter((row) => row.parent_id === null)
    .sort(byPosition)
    .map((group) => {
      const effect = asEffect(group.effect);
      const categories: PaycheckCategoryNode[] = rows
        .filter((row) => row.parent_id === group.id)
        .sort(byPosition)
        .map((row) => ({
          level: 'category',
          uuid: row.uuid,
          name: row.name,
          path: paycheckCategoryPath(group.name, row.name),
          group: { uuid: group.uuid, name: group.name, effect },
          tax_treatment: asTreatment(row.tax_treatment),
          counts_as: asCountsAs(row.counts_as),
          default_key: row.default_key,
          position: row.position,
          line_count: lineCount.get(row.id) ?? 0,
          rule_count: ruleCount.get(row.id) ?? 0,
        }));
      return {
        level: 'group',
        uuid: group.uuid,
        name: group.name,
        effect,
        default_key: group.default_key,
        position: group.position,
        line_count: categories.reduce((sum, c) => sum + c.line_count, 0),
        categories,
      };
    });
  return { groups };
}

/** The group or the category `uuid` names, as the tree answers it. */
async function nodeOf(uuid: string): Promise<PaycheckCategoryWriteResponse> {
  for (const group of (await categoryTree()).groups) {
    if (group.uuid === uuid) return group;
    const category = group.categories.find((c) => c.uuid === uuid);
    if (category) return category;
  }
  throw categoryNotFound();
}

/** How many line items a category files (or a group's categories do), and how many categories a group has. */
async function usage(row: CategoryRow): Promise<{ lines: number; categories: number }> {
  const result = await sql<{ lines: number; categories: number }>`
    SELECT (SELECT count(*)::int FROM paycheck_line_items l
             WHERE l.category_id = ${row.id} OR l.category_id IN (SELECT id FROM paycheck_categories WHERE parent_id = ${row.id})) AS lines,
           (SELECT count(*)::int FROM paycheck_categories WHERE parent_id = ${row.id}) AS categories
  `.execute(getDb());
  return result.rows[0] ?? { lines: 0, categories: 0 };
}

/** Whether `name` is taken among the siblings under `parentId` (the groups, for null), leaving out `self`. */
async function nameTaken(parentId: number | null, name: string, self: number | null): Promise<boolean> {
  const taken = await sql<{ id: number }>`
    SELECT id FROM paycheck_categories
     WHERE parent_id IS NOT DISTINCT FROM ${parentId}::int AND name_key = lower(btrim(${name}::text)) AND id IS DISTINCT FROM ${self}::int
     LIMIT 1
  `.execute(getDb());
  return taken.rows.length > 0;
}

async function nextPosition(parentId: number | null): Promise<number> {
  const result = await sql<{ next: number }>`
    SELECT COALESCE(max(position) + 1, 0)::int AS next FROM paycheck_categories WHERE parent_id IS NOT DISTINCT FROM ${parentId}::int
  `.execute(getDb());
  return result.rows[0]?.next ?? 0;
}

/** A sibling's name taken at the write, by a request that raced past the check. */
const isNameTaken = (err: unknown) => errorCode(err) === '23505' && errorConstraint(err) === SIBLING_NAME_INDEX;

/** `write`, a sibling's name taken at the write refused as 409 CATEGORY_NAME_TAKEN. */
async function refusingNameTaken<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isNameTaken(err)) throw categoryNameTaken();
    throw err;
  }
}

/** The group a category goes under, by `field` (`group_uuid`): 400 INVALID_REFERENCE for none of this ledger's, 400 CATEGORY_NOT_GROUP for a category. */
async function groupByUuid(uuid: string, field: string): Promise<CategoryRow & { effect: string }> {
  const row = await rowByUuid(uuid, 'share');
  if (!row) throw invalidReference(field, 'paycheck group');
  if (row.parent_id !== null || row.effect === null) throw categoryNotGroup(field);
  return { ...row, effect: row.effect };
}

/**
 * A category's counts-as and treatment under a group with `effect`: what it counts as must fit the
 * effect; a treatment its counts-as fixes is that one (given otherwise: refused; left out: set);
 * else the one given, or `current` when none is (an update); and a treatment only where the group
 * comes off net pay.
 */
function fitCategory(effect: PaycheckEffect, countsAs: PaycheckCountsAs | null, given: PaycheckTaxTreatment | null | undefined, current: PaycheckTaxTreatment | null): PaycheckTaxTreatment | null {
  if (countsAs !== null && PAYCHECK_COUNTS_AS_EFFECT[countsAs] !== effect) throw countsAsMismatch('counts_as');
  const fixed = fixedTreatment(countsAs);
  if (fixed !== undefined) {
    if (given !== undefined && given !== fixed) throw categoryTreatmentFixed();
    return fixed;
  }
  const treatment = given === undefined ? current : given;
  if (treatment !== null && !treatmentAllowed(effect)) throw treatmentNotAllowed('tax_treatment');
  return treatment;
}

/** POST /api/paycheck-categories (ledger admins): a group (`effect`) or a category of one (`group_uuid`). */
export async function createCategory(body: PaycheckCategoryCreateBody, userId: number): Promise<PaycheckCategoryWriteResponse> {
  await lockPaycheckCategoryTree();
  if (body.group_uuid === undefined) {
    if (body.effect === undefined) throw invalidPaycheckField('effect', 'Give a group its effect (effect), or a category its group (group_uuid).');
    if (await nameTaken(null, body.name, null)) throw categoryNameTaken();
    const effect = body.effect;
    const position = await nextPosition(null);
    const row = await refusingNameTaken(() =>
      getDb()
        .insertInto('paycheck_categories')
        .values({ parent_id: null, name: body.name, effect, position, created_by_user_id: userId, updated_by_user_id: userId })
        .returning('uuid')
        .executeTakeFirstOrThrow(),
    );
    return nodeOf(row.uuid);
  }
  if (body.effect !== undefined) throw invalidPaycheckField('effect', 'A category’s effect on pay is its group’s.');
  const group = await groupByUuid(body.group_uuid, 'group_uuid');
  const countsAs = body.counts_as ?? null;
  const treatment = fitCategory(asEffect(group.effect), countsAs, body.tax_treatment, null);
  if (await nameTaken(group.id, body.name, null)) throw categoryNameTaken();
  const position = await nextPosition(group.id);
  const row = await refusingNameTaken(() =>
    getDb()
      .insertInto('paycheck_categories')
      .values({ parent_id: group.id, name: body.name, tax_treatment: treatment, counts_as: countsAs, position, created_by_user_id: userId, updated_by_user_id: userId })
      .returning('uuid')
      .executeTakeFirstOrThrow(),
  );
  return nodeOf(row.uuid);
}

/** PUT /api/paycheck-categories/:uuid (ledger admins): a group's name and effect, or a category's name, treatment, counts-as and group. */
export async function updateCategory(uuid: string, body: PaycheckCategoryUpdateBody, userId: number): Promise<PaycheckCategoryWriteResponse> {
  await lockPaycheckCategoryTree();
  const row = await rowByUuid(uuid, 'update');
  if (!row) throw categoryNotFound();
  const name = body.name ?? row.name;

  if (row.parent_id === null) {
    for (const field of ['group_uuid', 'tax_treatment', 'counts_as'] as const) {
      if (body[field] !== undefined) throw invalidPaycheckField(field, 'A group has no group, tax treatment or counts-as of its own: its categories do.');
    }
    const effect = body.effect ?? asEffect(row.effect);
    if (effect !== row.effect) {
      const used = await usage(row);
      if (used.lines > 0) throw categoryEffectLocked(used.lines, 'effect');
      const categories = await getDb().selectFrom('paycheck_categories').select(['counts_as', 'tax_treatment']).where('parent_id', '=', row.id).execute();
      for (const category of categories) {
        const countsAs = asCountsAs(category.counts_as);
        if (countsAs !== null && PAYCHECK_COUNTS_AS_EFFECT[countsAs] !== effect) throw countsAsMismatch('effect');
        if (category.tax_treatment !== null && !treatmentAllowed(effect)) throw treatmentNotAllowed('effect');
      }
    }
    if (body.name !== undefined && (await nameTaken(null, name, row.id))) throw categoryNameTaken();
    await refusingNameTaken(() => getDb().updateTable('paycheck_categories').set({ name, effect, updated_by_user_id: userId }).where('id', '=', row.id).execute());
    return nodeOf(row.uuid);
  }

  if (body.effect !== undefined) throw invalidPaycheckField('effect', 'A category’s effect on pay is its group’s: move it to another group (group_uuid).');
  const effect = asEffect((await rowById(row.parent_id)).effect);
  let parentId = row.parent_id;
  let target = effect;
  if (body.group_uuid !== undefined) {
    const group = await groupByUuid(body.group_uuid, 'group_uuid');
    parentId = group.id;
    target = asEffect(group.effect);
  }
  const moved = parentId !== row.parent_id;
  if (moved && target !== effect) {
    const used = await usage(row);
    if (used.lines > 0) throw categoryEffectLocked(used.lines, 'group_uuid');
  }
  const countsAs = body.counts_as === undefined ? asCountsAs(row.counts_as) : body.counts_as;
  const treatment = fitCategory(target, countsAs, body.tax_treatment, asTreatment(row.tax_treatment));
  if ((body.name !== undefined || moved) && (await nameTaken(parentId, name, row.id))) throw categoryNameTaken();
  const position = moved ? await nextPosition(parentId) : row.position;
  await refusingNameTaken(() =>
    getDb()
      .updateTable('paycheck_categories')
      .set({ name, parent_id: parentId, tax_treatment: treatment, counts_as: countsAs, position, updated_by_user_id: userId })
      .where('id', '=', row.id)
      .execute(),
  );
  return nodeOf(row.uuid);
}

/** DELETE /api/paycheck-categories/:uuid (ledger admins): refused (409 CATEGORY_IN_USE) while a group has categories or line items are filed under a category. A category's rules go with it. */
export async function deleteCategory(uuid: string): Promise<void> {
  await lockPaycheckCategoryTree();
  const row = await rowByUuid(uuid, 'update');
  if (!row) throw categoryNotFound();
  const used = await usage(row);
  if (used.lines > 0 || used.categories > 0) throw categoryInUse(used.lines, used.categories);
  await getDb().deleteFrom('paycheck_categories').where('id', '=', row.id).execute();
}

/** A category's line items and rules moved under another category: how many of each. */
async function moveFiled(fromId: number, toId: number): Promise<{ lines: number; rules: number }> {
  const lines = await getDb().updateTable('paycheck_line_items').set({ category_id: toId }).where('category_id', '=', fromId).executeTakeFirst();
  const rules = await getDb().updateTable('paycheck_category_rules').set({ category_id: toId }).where('category_id', '=', fromId).executeTakeFirst();
  return { lines: Number(lines.numUpdatedRows), rules: Number(rules.numUpdatedRows) };
}

/**
 * POST /api/paycheck-categories/:uuid/merge (ledger admins). A category: its line items and rules
 * move into another category whose group has the same effect, and it is deleted. A group: each of
 * its categories is merged into the other group's category of the same name, or moved under it,
 * and the group is deleted. Into a group or category of another effect: 400
 * CATEGORY_EFFECT_MISMATCH; a group into a category or a category into a group: 400
 * CATEGORY_NOT_GROUP or GROUP_NOT_CATEGORY.
 */
export async function mergeCategory(uuid: string, body: PaycheckCategoryMergeBody, userId: number): Promise<PaycheckCategoryMergeResponse> {
  await lockPaycheckCategoryTree();
  const row = await rowByUuid(uuid, 'update');
  if (!row) throw categoryNotFound();
  const into = await rowByUuid(body.into_uuid, 'update');
  if (!into) throw invalidReference('into_uuid', 'paycheck group or category');
  if (into.id === row.id) throw invalidPaycheckField('into_uuid', 'A group or category can’t be merged into itself.');

  if (row.parent_id !== null) {
    if (into.parent_id === null) throw groupNotCategory('into_uuid');
    const [from, to] = [await rowById(row.parent_id), await rowById(into.parent_id)];
    if (from.effect !== to.effect) throw categoryEffectMismatch('into_uuid');
    const moved = await moveFiled(row.id, into.id);
    await getDb().deleteFrom('paycheck_categories').where('id', '=', row.id).execute();
    return { merged: true, line_items_moved: moved.lines, rules_moved: moved.rules, categories_moved: 0 };
  }

  if (into.parent_id !== null) throw categoryNotGroup('into_uuid');
  if (into.effect !== row.effect) throw categoryEffectMismatch('into_uuid');
  const theirs = await getDb().selectFrom('paycheck_categories').select(['id', 'name_key']).where('parent_id', '=', into.id).execute();
  const byName = new Map(theirs.map((c) => [c.name_key, c.id]));
  const ours = (await getDb().selectFrom('paycheck_categories').select([...CATEGORY_COLUMNS, 'name_key']).where('parent_id', '=', row.id).execute()).sort(byPosition);
  let position = await nextPosition(into.id);
  const totals = { lines: 0, rules: 0 };
  for (const category of ours) {
    const same = byName.get(category.name_key);
    if (same !== undefined) {
      const moved = await moveFiled(category.id, same);
      totals.lines += moved.lines;
      totals.rules += moved.rules;
      await getDb().deleteFrom('paycheck_categories').where('id', '=', category.id).execute();
    } else {
      await getDb().updateTable('paycheck_categories').set({ parent_id: into.id, position: position++, updated_by_user_id: userId }).where('id', '=', category.id).execute();
      const filed = await sql<{ lines: number; rules: number }>`
        SELECT (SELECT count(*)::int FROM paycheck_line_items WHERE category_id = ${category.id}) AS lines,
               (SELECT count(*)::int FROM paycheck_category_rules WHERE category_id = ${category.id}) AS rules
      `.execute(getDb());
      totals.lines += filed.rows[0]?.lines ?? 0;
      totals.rules += filed.rows[0]?.rules ?? 0;
    }
  }
  await getDb().deleteFrom('paycheck_categories').where('id', '=', row.id).execute();
  return { merged: true, line_items_moved: totals.lines, rules_moved: totals.rules, categories_moved: ours.length };
}

/** PUT /api/paycheck-categories/order (ledger admins): every group, or every category of one group, numbered in the order given. Answers the tree. */
export async function reorderCategories(body: PaycheckCategoryOrderBody, userId: number): Promise<PaycheckCategoryTree> {
  await lockPaycheckCategoryTree();
  const rows = await getDb().selectFrom('paycheck_categories').select(['id', 'uuid', 'parent_id']).where('uuid', 'in', body.uuids).forUpdate().execute();
  const byUuid = new Map(rows.map((row) => [row.uuid, row]));
  const ordered = body.uuids.map((uuid, i) => {
    const row = byUuid.get(uuid);
    if (!row) throw invalidReference(`uuids[${i}]`, 'paycheck group or category');
    return row;
  });
  const parentId = ordered[0]?.parent_id ?? null;
  if (ordered.some((row) => row.parent_id !== parentId)) throw invalidPaycheckField('uuids', 'Give the groups, or the categories of one group: not both.');
  const siblings = await sql<{ n: number }>`SELECT count(*)::int AS n FROM paycheck_categories WHERE parent_id IS NOT DISTINCT FROM ${parentId}::int`.execute(getDb());
  if ((siblings.rows[0]?.n ?? 0) !== ordered.length) {
    throw invalidPaycheckField('uuids', parentId === null ? 'Give every group, in its new order.' : 'Give every category of the group, in its new order.');
  }
  for (const [position, row] of ordered.entries()) {
    await getDb().updateTable('paycheck_categories').set({ position, updated_by_user_id: userId }).where('id', '=', row.id).execute();
  }
  return categoryTree();
}

/**
 * POST /api/paycheck-categories/restore-defaults (ledger admins): each default whose default_key
 * isn't in the ledger, added after the others; nothing there changes. A missing group goes back
 * unless a group has its name (then its missing categories go under that one, when its effect is
 * the default's); a missing category goes under its default group (by key, else the one of its
 * name, else the one just added back), unless a category of the group has its name or the group's
 * effect isn't the default's any more. Those left out are answered, with why.
 */
export async function restoreDefaults(userId: number): Promise<PaycheckRestoreDefaultsResponse> {
  await lockPaycheckCategoryTree();
  const rows = await getDb().selectFrom('paycheck_categories').select([...CATEGORY_COLUMNS, 'name_key']).execute();
  const keys = new Set(rows.flatMap((row) => (row.default_key === null ? [] : [row.default_key])));
  const groupsNamed = new Map(rows.filter((row) => row.parent_id === null).map((row) => [row.name_key, row]));
  const answer: PaycheckRestoreDefaultsResponse = { groups_added: 0, categories_added: 0, skipped: [] };
  let groupPosition = await nextPosition(null);
  for (const defaults of PAYCHECK_CATEGORY_DEFAULTS) {
    let group: { id: number; effect: string | null } | undefined = rows.find((row) => row.parent_id === null && row.default_key === defaults.default_key);
    const missing = defaults.categories.filter((category) => !keys.has(category.default_key));
    if (!group) {
      const named = groupsNamed.get(defaults.name.toLowerCase());
      if (named) {
        answer.skipped.push({ default_key: defaults.default_key, name: defaults.name, reason: 'name_taken' });
        group = named;
      } else {
        group = await getDb()
          .insertInto('paycheck_categories')
          .values({ parent_id: null, name: defaults.name, effect: defaults.effect, default_key: defaults.default_key, position: groupPosition++, created_by_user_id: userId, updated_by_user_id: userId })
          .returning(['id', 'effect'])
          .executeTakeFirstOrThrow();
        answer.groups_added += 1;
      }
    }
    if (missing.length === 0) continue;
    const groupId = group.id;
    if (group.effect !== defaults.effect) {
      for (const category of missing) answer.skipped.push({ default_key: category.default_key, name: category.name, reason: 'effect_differs' });
      continue;
    }
    const taken = new Set(rows.filter((row) => row.parent_id === groupId).map((row) => row.name_key));
    let position = await nextPosition(groupId);
    for (const category of missing) {
      if (taken.has(category.name.toLowerCase())) {
        answer.skipped.push({ default_key: category.default_key, name: category.name, reason: 'name_taken' });
        continue;
      }
      await getDb()
        .insertInto('paycheck_categories')
        .values({
          parent_id: groupId,
          name: category.name,
          tax_treatment: category.tax_treatment,
          counts_as: category.counts_as,
          default_key: category.default_key,
          position: position++,
          created_by_user_id: userId,
          updated_by_user_id: userId,
        })
        .execute();
      answer.categories_added += 1;
    }
  }
  return answer;
}

/** Whether a line item filed under a category of `effect` may state hours and a rate: only when it adds to gross pay. */
export const takesHours = (effect: PaycheckEffect): boolean => effect === ADDS_TO_GROSS;
