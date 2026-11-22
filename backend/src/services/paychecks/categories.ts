import { sql } from 'kysely';
import {
  PAYCHECK_BUILTIN_TYPES,
  PAYCHECK_LINE_GROUPS,
  PAYCHECK_LINE_GROUP_NAMES,
  isTreatedGroup,
  paycheckBuiltinType,
  paycheckLineGroup,
  paycheckTaxTreatment,
  type PaycheckBuiltinType,
  type PaycheckCategoryCreateBody,
  type PaycheckCategoryMergeBody,
  type PaycheckCategoryNode,
  type PaycheckCategoryRef,
  type PaycheckCategoryTree,
  type PaycheckCategoryUpdateBody,
  type PaycheckLineGroup,
  type PaycheckTaxTreatment,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { errorCode, errorConstraint } from '../../utils/errors.js';
import {
  categoryGroupMismatch,
  categoryInUse,
  categoryNameTaken,
  categoryNotFound,
  categoryTreatmentFixed,
  categoryTreatmentRequired,
  invalidPaycheckField,
  invalidReference,
} from './PaycheckError.js';

/**
 * A ledger's paycheck categories (/api/paycheck-categories): a tree of three levels, the group
 * (PAYCHECK_LINE_GROUPS, fixed), the type, and an optional detail. The built-in types
 * (PAYCHECK_BUILTIN_TYPES) are code, never rows; paycheck_categories holds the ledger's own
 * types and the details, each under a built-in key (builtin_parent) or one of its types
 * (parent_id). Every query runs on the request's tenant transaction (getDb(), RLS).
 *
 * The rules, checked here first and by the database after (the migration's CHECKs and
 * trg_paycheck_categories_tree):
 *   - a category never changes group, and a line or rule moves only to one of the same group
 *     (400 CATEGORY_GROUP_MISMATCH); a detail's parent is a type (nothing goes deeper);
 *   - a type in a group with treatments (retirement, health and benefits, other deductions) has
 *     one (400 CATEGORY_TREATMENT_REQUIRED); a detail inherits its type's unless it sets one, and
 *     can't under a built-in type whose treatment is its meaning (400 CATEGORY_TREATMENT_FIXED);
 *     the other groups have none;
 *   - a name is unique among its siblings, a built-in type's name included (409
 *     CATEGORY_NAME_TAKEN);
 *   - a category with lines or details isn't deleted (409 CATEGORY_IN_USE): it is merged into
 *     another of its group, which moves its lines and rules.
 * Every write takes {@link lockPaycheckCategoryTree} first, as the trigger does.
 */

/** The advisory lock class of a ledger's paycheck category tree ('PCAT'), as trg_paycheck_categories_tree takes it. */
const PAYCHECK_CATEGORY_TREE_LOCK_CLASS = 0x50434154;
/** UNIQUE (tenant_id, line_group, parent_id, builtin_parent, name_key) NULLS NOT DISTINCT. */
const SIBLING_NAME_INDEX = 'uq_paycheck_categories_sibling_name';

/** One change of a ledger's paycheck category tree at a time, to the end of the transaction. */
export async function lockPaycheckCategoryTree(): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(${PAYCHECK_CATEGORY_TREE_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
}

/** How the pages name a node's place: "Health & benefits › Medical › Anthem PPO". */
const pathOf = (group: PaycheckLineGroup, ...names: string[]): string => [PAYCHECK_LINE_GROUP_NAMES[group], ...names].join(' › ');

const asGroup = (value: string): PaycheckLineGroup => paycheckLineGroup.parse(value);
const asTreatment = (value: string | null): PaycheckTaxTreatment | null => (value === null ? null : paycheckTaxTreatment.parse(value));

function builtinOf(key: string): PaycheckBuiltinType {
  const type = paycheckBuiltinType(key);
  if (!type) throw new Error(`Unknown built-in paycheck type ${key}`);
  return type;
}

/** Where a line or a rule is filed: a built-in type's key, or one of the ledger's categories, and its group. */
export interface FiledCategory {
  builtin_type: string | null;
  category_id: number | null;
  line_group: PaycheckLineGroup;
}

interface CategoryRow {
  id: number;
  uuid: string;
  line_group: string;
  parent_id: number | null;
  builtin_parent: string | null;
  name: string;
  tax_treatment: string | null;
  position: number;
}

const CATEGORY_COLUMNS = ['id', 'uuid', 'line_group', 'parent_id', 'builtin_parent', 'name', 'tax_treatment', 'position'] as const;

async function categoryByUuid(uuid: string, lock: 'update' | 'share' | null = null): Promise<CategoryRow | undefined> {
  const query = getDb().selectFrom('paycheck_categories').select(CATEGORY_COLUMNS).where('uuid', '=', uuid);
  return lock === 'update' ? query.forUpdate().executeTakeFirst() : lock === 'share' ? query.forKeyShare().executeTakeFirst() : query.executeTakeFirst();
}

/**
 * The category a line, rule or merge names (a built-in `type_key`, or the ledger's `category_uuid`,
 * locked FOR KEY SHARE until the write that files under it), or 400 INVALID_REFERENCE naming the
 * field, under `at` (a line's `lines[2]`) when the body's category is in one of its parts (another
 * ledger's row answers as no row).
 */
export async function resolveCategory(ref: { type_key?: string | undefined; category_uuid?: string | undefined }, at = ''): Promise<FiledCategory> {
  const field = (name: string) => (at === '' ? name : `${at}.${name}`);
  if (ref.type_key !== undefined) {
    const type = paycheckBuiltinType(ref.type_key);
    if (!type) throw invalidReference(field('type_key'), 'built-in paycheck category');
    return { builtin_type: type.key, category_id: null, line_group: type.group };
  }
  const row = ref.category_uuid === undefined ? undefined : await categoryByUuid(ref.category_uuid, 'share');
  if (!row) throw invalidReference(field('category_uuid'), 'paycheck category');
  return { builtin_type: null, category_id: row.id, line_group: asGroup(row.line_group) };
}

/**
 * The columns a query selects to answer a category reference ({@link categoryRef}), for a table
 * aliased `alias` with builtin_type and category_id columns: its category `c` and that's parent `pc`.
 */
export const categoryRefColumns = (alias: string) => sql`
  ${sql.ref(`${alias}.builtin_type`)} AS ref_builtin_type, c.uuid AS ref_uuid, c.name AS ref_name, c.line_group AS ref_group,
  c.tax_treatment AS ref_treatment, c.builtin_parent AS ref_builtin_parent, pc.name AS ref_parent_name, pc.tax_treatment AS ref_parent_treatment`;
export const categoryRefJoins = (alias: string) => sql`
  LEFT JOIN paycheck_categories c ON c.id = ${sql.ref(`${alias}.category_id`)}
  LEFT JOIN paycheck_categories pc ON pc.id = c.parent_id`;

export interface CategoryRefColumns {
  ref_builtin_type: string | null;
  ref_uuid: string | null;
  ref_name: string | null;
  ref_group: string | null;
  ref_treatment: string | null;
  ref_builtin_parent: string | null;
  ref_parent_name: string | null;
  ref_parent_treatment: string | null;
}

/**
 * A category as a line, rule or summary row names it. `key` is set for a built-in type and
 * `uuid` for one of the ledger's rows (exactly one of the two); a detail's `type_name` is its
 * type's, and its `effective_treatment` its own, else its type's.
 */
export function categoryRef(row: CategoryRefColumns): PaycheckCategoryRef {
  if (row.ref_builtin_type !== null) {
    const type = builtinOf(row.ref_builtin_type);
    return { key: type.key, uuid: null, line_group: type.group, type_name: type.name, detail_name: null, path: pathOf(type.group, type.name), effective_treatment: type.treatment };
  }
  if (row.ref_uuid === null || row.ref_name === null || row.ref_group === null) throw new Error('A paycheck line or rule without its category');
  const group = asGroup(row.ref_group);
  const own = asTreatment(row.ref_treatment);
  if (row.ref_builtin_parent !== null) {
    const type = builtinOf(row.ref_builtin_parent);
    return { key: null, uuid: row.ref_uuid, line_group: group, type_name: type.name, detail_name: row.ref_name, path: pathOf(group, type.name, row.ref_name), effective_treatment: own ?? type.treatment };
  }
  if (row.ref_parent_name !== null) {
    return {
      key: null,
      uuid: row.ref_uuid,
      line_group: group,
      type_name: row.ref_parent_name,
      detail_name: row.ref_name,
      path: pathOf(group, row.ref_parent_name, row.ref_name),
      effective_treatment: own ?? asTreatment(row.ref_parent_treatment),
    };
  }
  return { key: null, uuid: row.ref_uuid, line_group: group, type_name: row.ref_name, detail_name: null, path: pathOf(group, row.ref_name), effective_treatment: own };
}

const byPosition = (a: CategoryRow, b: CategoryRow) => a.position - b.position || a.name.localeCompare(b.name) || a.id - b.id;

/** GET /api/paycheck-categories: every node in tree order (group, then its types, each followed by its details), with its line count. */
export async function categoryTree(): Promise<PaycheckCategoryTree> {
  const rows = await getDb().selectFrom('paycheck_categories').select(CATEGORY_COLUMNS).execute();
  const counts = await sql<{ builtin_type: string | null; category_id: number | null; n: number }>`
    SELECT builtin_type, category_id, count(*)::int AS n FROM paycheck_lines GROUP BY builtin_type, category_id
  `.execute(getDb());
  const builtinCount = new Map<string, number>();
  const rowCount = new Map<number, number>();
  for (const c of counts.rows) {
    if (c.builtin_type !== null) builtinCount.set(c.builtin_type, c.n);
    if (c.category_id !== null) rowCount.set(c.category_id, c.n);
  }
  const nodes: PaycheckCategoryNode[] = [];
  const detailNode = (row: CategoryRow, parent: { key: string | null; uuid: string | null; name: string; treatment: PaycheckTaxTreatment | null; fixed: boolean }): PaycheckCategoryNode => {
    const group = asGroup(row.line_group);
    const own = asTreatment(row.tax_treatment);
    return {
      key: null,
      uuid: row.uuid,
      builtin: false,
      level: 'detail',
      line_group: group,
      name: row.name,
      path: pathOf(group, parent.name, row.name),
      tax_treatment: own,
      effective_treatment: own ?? parent.treatment,
      treatment_fixed: parent.fixed,
      parent: { key: parent.key, uuid: parent.uuid },
      line_count: rowCount.get(row.id) ?? 0,
    };
  };
  for (const group of PAYCHECK_LINE_GROUPS) {
    for (const type of PAYCHECK_BUILTIN_TYPES.filter((t) => t.group === group)) {
      nodes.push({
        key: type.key,
        uuid: null,
        builtin: true,
        level: 'type',
        line_group: group,
        name: type.name,
        path: pathOf(group, type.name),
        tax_treatment: type.treatment,
        effective_treatment: type.treatment,
        treatment_fixed: type.treatmentFixed,
        parent: null,
        line_count: builtinCount.get(type.key) ?? 0,
      });
      for (const detail of rows.filter((r) => r.builtin_parent === type.key).sort(byPosition)) {
        nodes.push(detailNode(detail, { key: type.key, uuid: null, name: type.name, treatment: type.treatment, fixed: type.treatmentFixed }));
      }
    }
    for (const type of rows.filter((r) => r.line_group === group && r.parent_id === null && r.builtin_parent === null).sort(byPosition)) {
      const treatment = asTreatment(type.tax_treatment);
      nodes.push({
        key: null,
        uuid: type.uuid,
        builtin: false,
        level: 'type',
        line_group: group,
        name: type.name,
        path: pathOf(group, type.name),
        tax_treatment: treatment,
        effective_treatment: treatment,
        treatment_fixed: false,
        parent: null,
        line_count: rowCount.get(type.id) ?? 0,
      });
      for (const detail of rows.filter((r) => r.parent_id === type.id).sort(byPosition)) {
        nodes.push(detailNode(detail, { key: null, uuid: type.uuid, name: type.name, treatment, fixed: false }));
      }
    }
  }
  return { categories: nodes };
}

async function nodeOf(uuid: string): Promise<PaycheckCategoryNode> {
  const node = (await categoryTree()).categories.find((n) => n.uuid === uuid);
  if (!node) throw categoryNotFound();
  return node;
}

/** A detail's parent as a body names it: a built-in type's key, or the ledger's type's uuid (locked FOR KEY SHARE). */
interface Parent {
  key: string | null;
  id: number | null;
  group: PaycheckLineGroup;
  fixed: boolean;
}

async function parentOf(body: { parent_type_key?: string | undefined; parent_uuid?: string | undefined }): Promise<Parent | null> {
  if (body.parent_type_key !== undefined && body.parent_uuid !== undefined) {
    throw invalidPaycheckField('parent_uuid', 'Give one parent: parent_type_key or parent_uuid.');
  }
  if (body.parent_type_key !== undefined) {
    const type = paycheckBuiltinType(body.parent_type_key);
    if (!type) throw invalidReference('parent_type_key', 'built-in paycheck category');
    return { key: type.key, id: null, group: type.group, fixed: type.treatmentFixed };
  }
  if (body.parent_uuid === undefined) return null;
  const row = await categoryByUuid(body.parent_uuid, 'share');
  if (!row) throw invalidReference('parent_uuid', 'paycheck category');
  if (row.parent_id !== null || row.builtin_parent !== null) throw invalidPaycheckField('parent_uuid', 'A subcategory goes under a category, not under another subcategory.');
  return { key: null, id: row.id, group: asGroup(row.line_group), fixed: false };
}

/** The treatment a category may have where it sits: refused when its group has none, a type in one with them lacks it, or its built-in type fixes it. */
function checkTreatment(group: PaycheckLineGroup, parent: Parent | null, treatment: PaycheckTaxTreatment | null): void {
  if (!isTreatedGroup(group)) {
    if (treatment !== null) throw invalidPaycheckField('tax_treatment', `A category of ${PAYCHECK_LINE_GROUP_NAMES[group]} has no tax treatment.`);
    return;
  }
  if (parent === null && treatment === null) throw categoryTreatmentRequired();
  if (parent?.fixed && treatment !== null) throw categoryTreatmentFixed();
}

/** Whether `name` is taken among the siblings a category would have (a built-in type's name too, for a type), leaving out `self`. */
async function nameTaken(group: PaycheckLineGroup, parent: Parent | null, name: string, self: number | null): Promise<boolean> {
  const key = name.trim().toLowerCase();
  if (parent === null && PAYCHECK_BUILTIN_TYPES.some((t) => t.group === group && t.name.toLowerCase() === key)) return true;
  const taken = await sql<{ id: number }>`
    SELECT id FROM paycheck_categories
     WHERE line_group = ${group} AND parent_id IS NOT DISTINCT FROM ${parent?.id ?? null}::int
       AND builtin_parent IS NOT DISTINCT FROM ${parent?.key ?? null}::varchar AND name_key = lower(btrim(${name}::text))
       AND id IS DISTINCT FROM ${self}::int
     LIMIT 1
  `.execute(getDb());
  return taken.rows.length > 0;
}

async function nextPosition(group: PaycheckLineGroup, parent: Parent | null): Promise<number> {
  const result = await sql<{ next: number }>`
    SELECT COALESCE(max(position) + 1, 0)::int AS next FROM paycheck_categories
     WHERE line_group = ${group} AND parent_id IS NOT DISTINCT FROM ${parent?.id ?? null}::int
       AND builtin_parent IS NOT DISTINCT FROM ${parent?.key ?? null}::varchar
  `.execute(getDb());
  return result.rows[0]?.next ?? 0;
}

/** A sibling's name taken at the write, by a request that raced past the check. */
const isNameTaken = (err: unknown) => errorCode(err) === '23505' && errorConstraint(err) === SIBLING_NAME_INDEX;

/** POST /api/paycheck-categories (ledger admins): a type of the ledger's own, or a detail under a type. */
export async function createCategory(body: PaycheckCategoryCreateBody, userId: number): Promise<PaycheckCategoryNode> {
  await lockPaycheckCategoryTree();
  const parent = await parentOf(body);
  const group = parent?.group ?? body.line_group;
  if (group === undefined) throw invalidPaycheckField('line_group', 'A category needs its group (line_group); a subcategory needs its parent (parent_type_key or parent_uuid).');
  if (parent !== null && body.line_group !== undefined && body.line_group !== parent.group) throw categoryGroupMismatch('line_group');
  const treatment = body.tax_treatment ?? null;
  checkTreatment(group, parent, treatment);
  if (await nameTaken(group, parent, body.name, null)) throw categoryNameTaken();
  let uuid: string;
  try {
    const row = await getDb()
      .insertInto('paycheck_categories')
      .values({
        line_group: group,
        parent_id: parent?.id ?? null,
        builtin_parent: parent?.key ?? null,
        name: body.name,
        tax_treatment: treatment,
        position: await nextPosition(group, parent),
        created_by_user_id: userId,
        updated_by_user_id: userId,
      })
      .returning('uuid')
      .executeTakeFirstOrThrow();
    uuid = row.uuid;
  } catch (err) {
    if (isNameTaken(err)) throw categoryNameTaken();
    throw err;
  }
  return nodeOf(uuid);
}

/** PUT /api/paycheck-categories/:uuid (ledger admins): rename, change the treatment, or move a detail under another type of its group. */
export async function updateCategory(uuid: string, body: PaycheckCategoryUpdateBody, userId: number): Promise<PaycheckCategoryNode> {
  await lockPaycheckCategoryTree();
  const row = await categoryByUuid(uuid, 'update');
  if (!row) throw categoryNotFound();
  const group = asGroup(row.line_group);
  const moving = body.parent_type_key !== undefined || body.parent_uuid !== undefined;
  let parent: Parent | null;
  if (moving) {
    if (row.parent_id === null && row.builtin_parent === null) {
      throw invalidPaycheckField(body.parent_uuid !== undefined ? 'parent_uuid' : 'parent_type_key', 'A category stays a category, never a subcategory: merge it into another instead.');
    }
    parent = await parentOf(body);
    if (parent === null) throw new Error('unreachable: a move names a parent');
    if (parent.id === row.id) throw invalidPaycheckField('parent_uuid', 'A category can’t be its own parent.');
    if (parent.group !== group) throw categoryGroupMismatch(body.parent_uuid !== undefined ? 'parent_uuid' : 'parent_type_key');
  } else if (row.builtin_parent !== null) {
    const type = builtinOf(row.builtin_parent);
    parent = { key: type.key, id: null, group, fixed: type.treatmentFixed };
  } else if (row.parent_id !== null) {
    parent = { key: null, id: row.parent_id, group, fixed: false };
  } else {
    parent = null;
  }
  const treatment = body.tax_treatment !== undefined ? body.tax_treatment : asTreatment(row.tax_treatment);
  checkTreatment(group, parent, treatment);
  const name = body.name ?? row.name;
  const siblingsChange = moving && (parent?.key !== row.builtin_parent || (parent?.id ?? null) !== row.parent_id);
  if ((body.name !== undefined || siblingsChange) && (await nameTaken(group, parent, name, row.id))) throw categoryNameTaken();
  try {
    await getDb()
      .updateTable('paycheck_categories')
      .set({
        name,
        tax_treatment: treatment,
        ...(siblingsChange ? { parent_id: parent?.id ?? null, builtin_parent: parent?.key ?? null, position: await nextPosition(group, parent) } : {}),
        updated_by_user_id: userId,
      })
      .where('id', '=', row.id)
      .execute();
  } catch (err) {
    if (isNameTaken(err)) throw categoryNameTaken();
    throw err;
  }
  return nodeOf(row.uuid);
}

/** How many lines a category files, and how many details it has. */
async function usage(row: CategoryRow): Promise<{ lines: number; details: number }> {
  const result = await sql<{ lines: number; details: number }>`
    SELECT (SELECT count(*)::int FROM paycheck_lines WHERE category_id = ${row.id}) AS lines,
           (SELECT count(*)::int FROM paycheck_categories WHERE parent_id = ${row.id}) AS details
  `.execute(getDb());
  return result.rows[0] ?? { lines: 0, details: 0 };
}

/** DELETE /api/paycheck-categories/:uuid (ledger admins): refused (409 CATEGORY_IN_USE) while lines are filed under it or it has details. Its rules go with it. */
export async function deleteCategory(uuid: string): Promise<void> {
  await lockPaycheckCategoryTree();
  const row = await categoryByUuid(uuid, 'update');
  if (!row) throw categoryNotFound();
  const used = await usage(row);
  if (used.lines > 0 || used.details > 0) throw categoryInUse(used.lines, used.details);
  await getDb().deleteFrom('paycheck_categories').where('id', '=', row.id).execute();
}

/**
 * POST /api/paycheck-categories/:uuid/merge (ledger admins): its lines and rules move into
 * another category of its group (a built-in type or one of the ledger's), and it is deleted. A
 * type with details is refused (409 CATEGORY_IN_USE): its details move or merge first.
 */
export async function mergeCategory(uuid: string, body: PaycheckCategoryMergeBody): Promise<{ merged: true; lines_moved: number; rules_moved: number }> {
  await lockPaycheckCategoryTree();
  const row = await categoryByUuid(uuid, 'update');
  if (!row) throw categoryNotFound();
  const target = await resolveCategory(body);
  if (target.category_id === row.id) throw invalidPaycheckField('category_uuid', 'A category can’t be merged into itself.');
  if (target.line_group !== row.line_group) throw categoryGroupMismatch(body.type_key !== undefined ? 'type_key' : 'category_uuid');
  const used = await usage(row);
  if (used.details > 0) throw categoryInUse(used.lines, used.details);
  const lines = await getDb()
    .updateTable('paycheck_lines')
    .set({ builtin_type: target.builtin_type, category_id: target.category_id })
    .where('category_id', '=', row.id)
    .executeTakeFirst();
  const rules = await getDb()
    .updateTable('paycheck_category_rules')
    .set({ builtin_type: target.builtin_type, category_id: target.category_id })
    .where('category_id', '=', row.id)
    .executeTakeFirst();
  await getDb().deleteFrom('paycheck_categories').where('id', '=', row.id).execute();
  return { merged: true, lines_moved: Number(lines.numUpdatedRows), rules_moved: Number(rules.numUpdatedRows) };
}
