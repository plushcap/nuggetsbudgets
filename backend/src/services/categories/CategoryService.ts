import { sql } from 'kysely';
import { CATEGORY_MAX_LEVELS, categoryDesignation, type CategoryDesignation, type CategoryWriteInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { DomainError, defaultErrorCode } from '../domainErrors.js';
import { lockRowsForDelete, lockRowsForReference } from '../transactions/locks.js';
import { errorCode, errorConstraint } from '../../utils/errors.js';
import { lockTagRulesIfNamed, repointTagRules } from '../tagRules/TagRuleService.js';
import { queueTransactions } from '../tagRules/queue.js';

/**
 * A ledger's categories (/api/categories): the groups its budget items and transactions fall
 * in, four levels deep. A budget item is in one category, at any level; a transaction is in the
 * one a person or a rule gave it, else its budget item's (transaction_categories).
 *
 * A top-level category has a designation, its side of the money flow (expense, income or other),
 * which every category under it shares; any number may share one. A category on the income side
 * may name one on the expense side its money goes to (goes_to): the money flow draws it on both
 * sides. A move or a change of designation that leaves a "goes to" naming the wrong side clears it.
 *
 * The tree's rules, checked here first and by the database after (a write that raced another
 * past the check is answered the same):
 *   - no category deeper than four levels, its own subtree counted when it moves (409
 *     CATEGORY_TOO_DEEP); not under itself (400 CATEGORY_OWN_PARENT) or under a category below
 *     it (409 CATEGORY_CYCLE). The database's trg_categories_levels refuses the first and last
 *     (check_violation, {@link CATEGORY_LEVELS}), chk_categories_not_own_parent the second;
 *   - a name is unique among its siblings (the same parent, or the top level), ignoring case and
 *     the spaces around it: {@link CATEGORY_NAME_INDEX};
 *   - a category with subcategories isn't deleted (409 CATEGORY_HAS_SUBCATEGORIES): its
 *     subcategories are moved or deleted first. The key from parent_id is NO ACTION.
 *
 * Every write that may change the tree takes {@link lockCategoryTree} first, as the trigger
 * does, so two moves at once are checked one after the other. Every query runs on the request's
 * tenant transaction (getDb(), RLS).
 */

/**
 * UNIQUE (tenant_id, parent_id, name_key) NULLS NOT DISTINCT, name_key being lower(btrim(name)),
 * stored: the comparison {@link nameTaken} makes, among a parent's subcategories or the top level.
 */
export const CATEGORY_NAME_INDEX = 'uq_categories_tenant_parent_name_key';
/** The constraint trg_categories_levels names when it refuses a row. */
export const CATEGORY_LEVELS = 'categories_levels';
/** The key from parent_id to the parent's (tenant_id, id). */
const CATEGORY_PARENT_KEY = 'categories_parent_id_fkey';
const CATEGORY_NOT_OWN_PARENT = 'chk_categories_not_own_parent';
/** The key from a category to the one its money goes to: deleted meanwhile. */
const CATEGORY_GOES_TO_KEY = 'categories_goes_to_category_id_fkey';

/** The advisory lock class of a ledger's category tree ('CATG'), as trg_categories_levels takes it. */
const CATEGORY_TREE_LOCK_CLASS = 0x43415447;

/** One change of a ledger's category tree at a time, to the end of the transaction. */
async function lockCategoryTree(): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(${CATEGORY_TREE_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
}

/** A category request refused: answered with its status, `{ error: heading, code, message }` (and what it names). */
export class CategoryError extends DomainError {
  constructor(
    status: 400 | 404 | 409,
    heading: string,
    message: string,
    code: string = defaultErrorCode(status),
    details: Readonly<Record<string, unknown>> = {}
  ) {
    super(status, code, message, details, { heading });
  }
}

export const categoryNotFound = (): CategoryError =>
  new CategoryError(404, 'Category not found', 'The specified category does not exist');
/** The name is taken among the category's siblings: under its parent, or (`underParent` false) at the top level. */
export const categoryNameTaken = (underParent = false): CategoryError =>
  new CategoryError(
    409,
    'Category exists',
    underParent ? 'A subcategory with this name already exists under that category' : 'A category with this name already exists'
  );
export const categoryInUse = (): CategoryError =>
  new CategoryError(409, 'Category in use', 'Cannot delete category that is assigned to budget items');
/** `parent_uuid` names no category of this ledger (another ledger's answers the same). 400 INVALID_REFERENCE. */
export const categoryParentMissing = (): CategoryError =>
  new CategoryError(400, 'Invalid parent category', "The parent category isn't there: choose another, or the top level.", 'INVALID_REFERENCE', {
    field: 'parent_uuid',
  });
export const categoryOwnParent = (): CategoryError =>
  new CategoryError(400, 'Invalid parent category', "A category can't be its own parent.", 'CATEGORY_OWN_PARENT', { field: 'parent_uuid' });
export const categoryCycle = (): CategoryError =>
  new CategoryError(409, 'Invalid parent category', "A category can't go under one of the categories below it.", 'CATEGORY_CYCLE', {
    field: 'parent_uuid',
  });
/** It, with the categories below it, would go past the deepest level there. */
export const categoryTooDeep = (): CategoryError =>
  new CategoryError(
    409,
    'Invalid parent category',
    `Categories go ${CATEGORY_MAX_LEVELS} levels deep, and this one (with the categories below it) would go deeper there. Choose a category higher up.`,
    'CATEGORY_TOO_DEEP',
    { field: 'parent_uuid' }
  );
/** A designation sent for a category below the top level: only a top-level category has one. */
export const categoryDesignationTopOnly = (): CategoryError =>
  new CategoryError(400, 'Invalid designation', 'Only a top-level category has a designation: the ones under it share it.', 'CATEGORY_DESIGNATION_TOP_ONLY', {
    field: 'designation',
  });
/** A "goes to" on a category that isn't on the income side, or naming one that isn't on the expense side, or none. */
/**
 * A new "goes to" on a category with categories under it: it would count only the category's
 * own money, not theirs, so it is set on the category the money is in. 400 CATEGORY_GOES_TO_INVALID.
 */
export const categoryGoesToHasSubcategories = (): CategoryError =>
  new CategoryError(
    400,
    'Invalid "goes to" category',
    'Only a category with no categories under it can say where its money goes. Set it on the category the money is in.',
    'CATEGORY_GOES_TO_INVALID',
    { field: 'goes_to_uuid' }
  );

export const categoryGoesToInvalid = (): CategoryError =>
  new CategoryError(
    400,
    'Invalid "goes to" category',
    'Only a category on the income side can say where its money goes, and only to another category, on the expense side.',
    'CATEGORY_GOES_TO_INVALID',
    { field: 'goes_to_uuid' }
  );
/** The category has subcategories: it can't be deleted until they are moved or deleted. */
export const categoryHasSubcategories = (_verb: 'delete' = 'delete'): CategoryError =>
  new CategoryError(
    409,
    'Category has subcategories',
    "A category with subcategories can't be deleted: move its subcategories to another category, or delete them, first.",
    'CATEGORY_HAS_SUBCATEGORIES'
  );
/** The database refused the tree a write would leave (a race past the checks here). */
const categoryTreeRefused = (): CategoryError =>
  new CategoryError(
    409,
    'Invalid parent category',
    `Categories go ${CATEGORY_MAX_LEVELS} levels deep, and the categories changed meanwhile: reload them and try again.`,
    'CATEGORY_TOO_DEEP',
    { field: 'parent_uuid' }
  );
/**
 * A delete's `move_to` names no other category of this ledger: itself, or a category that isn't
 * there (another ledger's answers the same, so nothing about it shows). 400 INVALID_REFERENCE.
 */
export const categoryMoveTargetInvalid = (itself: boolean): CategoryError =>
  new CategoryError(
    400,
    'Invalid category to move to',
    itself
      ? "A category's budget items can't be moved to the category being deleted: choose another category, or none."
      : "The category chosen to move them to isn't there any more: choose another category, or none.",
    'INVALID_REFERENCE',
    { field: 'move_to' }
  );

/** Where a delete puts the category's budget items: another category (its uuid), 'none', or (not given) nowhere: refused while it has any. */
export type CategoryMoveTo = string | undefined;

/** A category as the API answers it (categoryResponseSchema). */
export interface CategoryRow {
  id: number;
  uuid: string;
  name: string;
  description: string | null;
  notes: string | null;
  icon: string | null;
  parent_uuid: string | null;
  level: number;
  designation: CategoryDesignation | null;
  side: CategoryDesignation;
  goes_to_uuid: string | null;
  budget_item_count: number;
  created_at: Date;
}

/** The categories with their parent's uuid and their budget items' count, unordered and unfiltered. */
function categoryRows() {
  return getDb()
    .selectFrom('categories as c')
    .leftJoin('categories as p', 'p.id', 'c.parent_id')
    .leftJoin('categories as g', 'g.id', 'c.goes_to_category_id')
    .select([
      'c.id',
      'c.uuid',
      'c.name',
      'c.description',
      'c.notes',
      'c.icon',
      'c.created_at',
      'p.uuid as parent_uuid',
      'c.parent_id',
      'c.designation',
      'g.uuid as goes_to_uuid',
      sql<number>`(SELECT count(*)::int FROM budget_items bi WHERE bi.category_id = c.id)`.as('budget_item_count'),
    ]);
}

type RawCategory = Awaited<ReturnType<ReturnType<typeof categoryRows>['execute']>>[number];

/**
 * The tree of `rows`: each in display order (by name, then id, each category followed by the
 * ones under it), with its level and the side it shares with its top-level category.
 */
function asTree(rows: readonly RawCategory[]): CategoryRow[] {
  const children = new Map<number | null, RawCategory[]>();
  for (const row of rows) {
    const list = children.get(row.parent_id) ?? [];
    list.push(row);
    children.set(row.parent_id, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const out: CategoryRow[] = [];
  const visit = (parentId: number | null, level: number, side: CategoryDesignation | null) => {
    for (const row of children.get(parentId) ?? []) {
      const own = (row.designation as CategoryDesignation | null) ?? side ?? categoryDesignation.enum.expense;
      const { parent_id: _parent, ...rest } = row;
      out.push({ ...rest, designation: row.designation as CategoryDesignation | null, level, side: own });
      if (level < CATEGORY_MAX_LEVELS + 1) visit(row.id, level + 1, own);
    }
  };
  visit(null, 1, null);
  return out;
}

/** Every category of the tenant as a tree ({@link asTree}). */
async function tree(): Promise<CategoryRow[]> {
  return asTree(await categoryRows().execute());
}

/** The ids of `id` and every category below it. */
function subtreeIds(rows: readonly { id: number; parent_uuid: string | null; uuid: string }[], id: number): number[] {
  const byUuid = new Map(rows.map((row) => [row.uuid, row]));
  const out: number[] = [];
  for (const row of rows) {
    for (let at: (typeof rows)[number] | undefined = row; at; at = at.parent_uuid ? byUuid.get(at.parent_uuid) : undefined) {
      if (at.id === id) {
        out.push(row.id);
        break;
      }
    }
  }
  return out;
}

/** How many levels `id` and the categories below it make (1: none below it). */
function heightOf(rows: readonly CategoryRow[], id: number): number {
  const all = subtreeIds(rows, id);
  const own = rows.find((row) => row.id === id);
  if (!own) return 1;
  return Math.max(...rows.filter((row) => all.includes(row.id)).map((row) => row.level - own.level + 1));
}

/**
 * Clears every "goes to" the tree no longer allows: on a category that isn't on the income
 * side, or naming one that isn't on the expense side.
 */
async function clearWrongGoesTo(): Promise<void> {
  const rows = await tree();
  const byUuid = new Map(rows.map((row) => [row.uuid, row]));
  const wrong = rows
    .filter((row) => row.goes_to_uuid !== null && (row.side !== categoryDesignation.enum.income || byUuid.get(row.goes_to_uuid)?.side !== categoryDesignation.enum.expense))
    .map((row) => row.id);
  if (wrong.length > 0) await getDb().updateTable('categories').set({ goes_to_category_id: null }).where('id', 'in', wrong).execute();
}

/**
 * The id of the category `goes_to_uuid` names, checked against the side the category will be on:
 * it must be on the expense side, and not the category itself or one below it (`branch`, which
 * shares the category's side, income, whatever side it is on now).
 */
async function goesToId(goesToUuid: string | null, side: CategoryDesignation, branch: readonly number[]): Promise<number | null> {
  if (goesToUuid === null) return null;
  if (side !== categoryDesignation.enum.income) throw categoryGoesToInvalid();
  const target = (await tree()).find((row) => row.uuid === goesToUuid.toLowerCase());
  if (!target || branch.includes(target.id) || target.side !== categoryDesignation.enum.expense) throw categoryGoesToInvalid();
  return target.id;
}

/** The columns a write sets from its (validated) body, the parent aside. */
function categoryValues(input: CategoryWriteInput) {
  return {
    name: input.name,
    description: input.description?.trim() || null,
    notes: input.notes?.trim() || null,
    icon: input.icon,
  };
}

/**
 * A write the database refused, answered as the check here would have: a name taken among the
 * siblings (the unique index), a parent or a "goes to" deleted meanwhile (the keys), a tree past
 * four levels or a cycle (the trigger, the check). Anything else is rethrown.
 */
function refusedWrite(underParent: boolean) {
  return (err: unknown): never => {
    const constraint = errorConstraint(err);
    if (errorCode(err) === '23505' && constraint === CATEGORY_NAME_INDEX) throw categoryNameTaken(underParent);
    if (errorCode(err) === '23503' && constraint === CATEGORY_PARENT_KEY) throw categoryParentMissing();
    if (errorCode(err) === '23503' && constraint === CATEGORY_GOES_TO_KEY) throw categoryGoesToInvalid();
    if (errorCode(err) === '23514' && constraint === CATEGORY_LEVELS) throw categoryTreeRefused();
    if (errorCode(err) === '23514' && constraint === CATEGORY_NOT_OWN_PARENT) throw categoryOwnParent();
    throw err;
  };
}

/**
 * Whether another category than `exceptId` under `parentId` (null: at the top level) has `name`,
 * ignoring case and surrounding spaces. On the stored name_key: an = on plain columns, which the
 * unique index serves under RLS, where lower(btrim(name)), not leakproof, was filtered on every
 * category of the ledger.
 */
async function nameTaken(name: string, parentId: number | null, exceptId?: number): Promise<boolean> {
  let query = getDb().selectFrom('categories').select('id').where('name_key', '=', sql<string>`lower(btrim(${name}::text))`);
  query = parentId === null ? query.where('parent_id', 'is', null) : query.where('parent_id', '=', parentId);
  if (exceptId !== undefined) query = query.where('id', '!=', exceptId);
  return (await query.executeTakeFirst()) !== undefined;
}

async function hasSubcategories(id: number): Promise<boolean> {
  return (await getDb().selectFrom('categories').select('id').where('parent_id', '=', id).limit(1).executeTakeFirst()) !== undefined;
}

export class CategoryService {
  /** Every category, as a tree shows them: each by name, followed by the ones under it, depth first. */
  list(): Promise<CategoryRow[]> {
    return tree();
  }

  /** The category `id`, as the list answers it. */
  private async one(id: number): Promise<CategoryRow> {
    const row = (await tree()).find((category) => category.id === id);
    if (!row) throw categoryNotFound();
    return row;
  }

  /**
   * A new category: top-level (with its designation, expense when not sent), or (`parent_uuid`)
   * under another, at most four levels deep. Refused when the parent isn't the ledger's or is
   * at the deepest level, a designation is sent for one below the top, a "goes to" names the
   * wrong side, or the name is taken among its siblings.
   */
  async create(input: CategoryWriteInput): Promise<CategoryRow> {
    await lockCategoryTree();
    const rows = await tree();
    let parent: CategoryRow | null = null;
    if (input.parent_uuid) {
      parent = rows.find((row) => row.uuid === input.parent_uuid?.toLowerCase()) ?? null;
      if (!parent) throw categoryParentMissing();
      if (parent.level >= CATEGORY_MAX_LEVELS) throw categoryTooDeep();
      if (input.designation !== undefined) throw categoryDesignationTopOnly();
    }
    const side = parent ? parent.side : (input.designation ?? categoryDesignation.enum.expense);
    const goesTo = await goesToId(input.goes_to_uuid ?? null, side, []);
    const parentId = parent?.id ?? null;
    if (await nameTaken(input.name, parentId)) throw categoryNameTaken(parentId !== null);
    const created = await getDb()
      .insertInto('categories')
      .values({ ...categoryValues(input), parent_id: parentId, designation: parent ? null : side, goes_to_category_id: goesTo })
      .returning('id')
      .executeTakeFirstOrThrow()
      .catch(refusedWrite(parentId !== null));
    return this.one(created.id);
  }

  /**
   * Rewrites the category `uuid` names; fields not sent are cleared, but a `parent_uuid`,
   * `designation` or `goes_to_uuid` not sent keeps what it has (a null parent moves it to the top
   * level, taking its old side as its designation unless one is sent). It moves with every
   * category below it: not under itself or a category below it, and not past four levels. Its own
   * name in another case, where it is, is no clash. A "goes to" the move leaves on the wrong side
   * is cleared, on it and on the categories naming it.
   */
  async update(uuid: string, input: CategoryWriteInput): Promise<CategoryRow> {
    await lockCategoryTree();
    const rows = await tree();
    const current = rows.find((row) => row.uuid === uuid.toLowerCase());
    if (!current) throw categoryNotFound();
    const currentParentId = current.parent_uuid ? (rows.find((row) => row.uuid === current.parent_uuid)?.id ?? null) : null;

    let parent: CategoryRow | null = current.parent_uuid ? (rows.find((row) => row.uuid === current.parent_uuid) ?? null) : null;
    if (input.parent_uuid !== undefined) {
      if (input.parent_uuid === null) {
        parent = null;
      } else if (input.parent_uuid.toLowerCase() === current.uuid) {
        throw categoryOwnParent();
      } else {
        const named = rows.find((row) => row.uuid === input.parent_uuid?.toLowerCase());
        if (!named) throw categoryParentMissing();
        if (named.id !== currentParentId) {
          if (subtreeIds(rows, current.id).includes(named.id)) throw categoryCycle();
          if (named.level + heightOf(rows, current.id) > CATEGORY_MAX_LEVELS) throw categoryTooDeep();
        }
        parent = named;
      }
    }
    if (parent && input.designation !== undefined) throw categoryDesignationTopOnly();
    const designation: CategoryDesignation | null = parent ? null : (input.designation ?? current.designation ?? current.side);
    const side = parent ? parent.side : (designation ?? categoryDesignation.enum.expense);
    const branch = subtreeIds(rows, current.id);
    // A new one only on a category with none under it (one it has stays: its own money still goes there).
    const newGoesTo = input.goes_to_uuid !== undefined && input.goes_to_uuid !== null && input.goes_to_uuid.toLowerCase() !== current.goes_to_uuid;
    if (newGoesTo && branch.length > 1) throw categoryGoesToHasSubcategories();
    const goesTo =
      input.goes_to_uuid === undefined
        ? current.goes_to_uuid === null || side !== categoryDesignation.enum.income
          ? null
          : await goesToId(current.goes_to_uuid, side, branch).catch(() => null)
        : await goesToId(input.goes_to_uuid, side, branch);

    const parentId = parent?.id ?? null;
    if (await nameTaken(input.name, parentId, current.id)) throw categoryNameTaken(parentId !== null);
    const updated = await getDb()
      .updateTable('categories')
      .set({ ...categoryValues(input), parent_id: parentId, designation, goes_to_category_id: goesTo })
      .where('id', '=', current.id)
      .returning('id')
      .executeTakeFirst()
      .catch(refusedWrite(parentId !== null));
    if (!updated) throw categoryNotFound();
    await clearWrongGoesTo();
    return this.one(updated.id);
  }

  /**
   * Deletes the category `uuid` names, and answers its id and how many budget items it moved.
   * A category with subcategories is refused (409 CATEGORY_HAS_SUBCATEGORIES): they are moved
   * or deleted first, so none is left without its parent.
   *
   * Without `moveTo`, as before: refused (409 Category in use) while a budget item is in it.
   * With `moveTo`, its budget items are moved first, in the same transaction (the request's):
   * to the category `moveTo` names (top-level or a subcategory), or with 'none' to no category. A
   * `moveTo` that is the category itself, or names no category of this ledger (another ledger's
   * is not visible under RLS), is a 400 INVALID_REFERENCE before anything is written.
   *
   * The category, and the one moved to, are locked first (FOR UPDATE, in one statement in id
   * order, so two deletes moving each one's items to the other wait in turn rather than
   * deadlock): a budget item put in either meanwhile, or a subcategory put under it (its foreign
   * key check takes the row FOR KEY SHARE), is either waited for and seen, or waits for the
   * delete and then fails its check; and the category moved to can't be deleted under the move.
   * A wait past the pool's lock_timeout, or a deadlock, is a 409 RECORD_BUSY.
   */
  async remove(uuid: string, moveTo?: CategoryMoveTo): Promise<{ id: number; moved: number }> {
    const target = moveTo === undefined || moveTo === 'none' ? null : moveTo;
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (target !== null && same(target, uuid)) throw categoryMoveTargetInvalid(true);
    // The tag rules naming it are repointed or turned off: their lock first, before any write.
    const named = await getDb().selectFrom('categories').select('id').where('uuid', '=', uuid).executeTakeFirst();
    if (named) await lockTagRulesIfNamed('category', [named.id]);

    const locked = await lockRowsForDelete('this category', () =>
      getDb()
        .selectFrom('categories')
        .select(['id', 'uuid'])
        .where('uuid', 'in', target === null ? [uuid] : [uuid, target])
        .orderBy('id')
        .forUpdate()
        .execute()
    );
    const category = locked.find((row) => same(row.uuid, uuid));
    if (!category) throw categoryNotFound();
    if (await hasSubcategories(category.id)) throw categoryHasSubcategories('delete');

    let moved = 0;
    // The transactions a person or a rule put in it, when they don't go with it to another
    // category: their row goes with the category (and the rules giving it), so the rules look at
    // them again before the request commits (another rule may give them one).
    // Their transactions are locked first (FOR KEY SHARE, in id order), as every other writer of
    // their categories takes them before the rows: the rules look at them again before COMMIT,
    // which takes them, and a delete of one (holding it, then wanting its row) deadlocked with
    // this. Then the rows, in transaction order, as every write of several transactions'
    // categories takes them (lockCategoryRowsOf): the move's update and the delete's cascade take
    // them in the table's order, and deadlocked with a rule's matches put in a category. No row
    // comes into it meanwhile: a write into it takes it FOR KEY SHARE, and it is locked.
    const theirs = await getDb().selectFrom('transaction_categories').select('transaction_id').where('category_id', '=', category.id).execute();
    await lockRowsForReference('transaction', theirs.map((row) => row.transaction_id));
    const inIt = await sql<{ transaction_id: number }>`
      SELECT tc.transaction_id FROM transaction_categories tc
       WHERE tc.category_id = ${category.id}
       ORDER BY tc.transaction_id
         FOR UPDATE
    `.execute(getDb());
    let recategorize: number[] = [];
    if (moveTo === undefined || target === null) recategorize = inIt.rows.map((row) => row.transaction_id);
    if (moveTo === undefined) {
      const inUse = await getDb().selectFrom('budget_items').select('id').where('category_id', '=', category.id).limit(1).executeTakeFirst();
      if (inUse) throw categoryInUse();
    } else {
      let targetId: number | null = null;
      if (target !== null) {
        const found = locked.find((row) => same(row.uuid, target));
        if (!found) throw categoryMoveTargetInvalid(false);
        if (found.id === category.id) throw categoryMoveTargetInvalid(true);
        targetId = found.id;
      }
      const result = await getDb()
        .updateTable('budget_items')
        .set({ category_id: targetId })
        .where('category_id', '=', category.id)
        .executeTakeFirst();
      moved = Number(result.numUpdatedRows);
      if (targetId !== null) {
        // The transactions a person or a rule put in it go with its budget items.
        await getDb().updateTable('transaction_categories').set({ category_id: targetId }).where('category_id', '=', category.id).execute();
        // The rules naming it, or giving it, name the category its items moved to (else its
        // delete turns them off, or deletes the ones giving it).
        await repointTagRules('category', category.id, targetId);
      }
    }

    await getDb()
      .deleteFrom('categories')
      .where('id', '=', category.id)
      .execute()
      .catch((err: unknown) => {
        if (errorCode(err) === '23503' && errorConstraint(err) === CATEGORY_PARENT_KEY) throw categoryHasSubcategories('delete');
        throw err;
      });
    await queueTransactions(recategorize);
    return { id: category.id, moved };
  }
}
