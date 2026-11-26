import { sql } from 'kysely';
import type { CategoryWriteInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { DomainError, defaultErrorCode } from '../domainErrors.js';
import { lockRowsForDelete } from '../transactions/locks.js';
import { errorCode, errorConstraint } from '../../utils/errors.js';
import { lockTagRulesIfNamed, repointTagRules } from '../tagRules/TagRuleService.js';

/**
 * A ledger's categories (/api/categories): the groups its budget items fall in, two levels
 * deep. A top-level category may have subcategories; a subcategory has none. A budget item is in
 * one category, top-level or a subcategory.
 *
 * The tree's rules, checked here first and by the database after (a write that raced another
 * past the check is answered the same):
 *   - a subcategory's parent is a top-level category (409 CATEGORY_PARENT_IS_SUBCATEGORY), and a
 *     category with subcategories can't become one (409 CATEGORY_HAS_SUBCATEGORIES); nor can a
 *     category go under itself (400 CATEGORY_OWN_PARENT) or under its own subcategory (409
 *     CATEGORY_CYCLE). The database's trg_categories_two_levels refuses the first two
 *     (check_violation, {@link CATEGORY_TWO_LEVELS}), chk_categories_not_own_parent the third;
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
/** The constraint trg_categories_two_levels names when it refuses a row. */
export const CATEGORY_TWO_LEVELS = 'categories_two_levels';
/** The key from parent_id to the parent's (tenant_id, id). */
const CATEGORY_PARENT_KEY = 'categories_parent_id_fkey';
const CATEGORY_NOT_OWN_PARENT = 'chk_categories_not_own_parent';

/** The advisory lock class of a ledger's category tree ('CATG'), as trg_categories_two_levels takes it. */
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
  new CategoryError(409, 'Invalid parent category', "A category can't go under one of its own subcategories.", 'CATEGORY_CYCLE', {
    field: 'parent_uuid',
  });
export const categoryParentIsSubcategory = (): CategoryError =>
  new CategoryError(
    409,
    'Invalid parent category',
    'Categories go two levels deep: a subcategory goes under a top-level category, not under another subcategory.',
    'CATEGORY_PARENT_IS_SUBCATEGORY',
    { field: 'parent_uuid' }
  );
/** The category has subcategories: it can't become one (`verb` 'move'), or be deleted ('delete'). */
export const categoryHasSubcategories = (verb: 'move' | 'delete'): CategoryError =>
  new CategoryError(
    409,
    'Category has subcategories',
    verb === 'move'
      ? "A category with subcategories can't become a subcategory: move its subcategories out first."
      : "A category with subcategories can't be deleted: move its subcategories to another category, or delete them, first.",
    'CATEGORY_HAS_SUBCATEGORIES'
  );
/** The database refused the tree a write would leave (a race past the checks here). */
const categoryTreeRefused = (): CategoryError =>
  new CategoryError(
    409,
    'Invalid parent category',
    'Categories go two levels deep, and the categories changed meanwhile: reload them and try again.',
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
  budget_item_count: number;
  created_at: Date;
}

/** The categories with their parent's uuid and their budget items' count, unordered and unfiltered. */
function categoryRows() {
  return getDb()
    .selectFrom('categories as c')
    .leftJoin('categories as p', 'p.id', 'c.parent_id')
    .select([
      'c.id',
      'c.uuid',
      'c.name',
      'c.description',
      'c.notes',
      'c.icon',
      'c.created_at',
      'p.uuid as parent_uuid',
      sql<number>`(SELECT count(*)::int FROM budget_items bi WHERE bi.category_id = c.id)`.as('budget_item_count'),
    ]);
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
 * siblings (the unique index), a parent deleted meanwhile (the key), a tree past two levels (the
 * trigger, the check). Anything else is rethrown.
 */
function refusedWrite(underParent: boolean) {
  return (err: unknown): never => {
    const constraint = errorConstraint(err);
    if (errorCode(err) === '23505' && constraint === CATEGORY_NAME_INDEX) throw categoryNameTaken(underParent);
    if (errorCode(err) === '23503' && constraint === CATEGORY_PARENT_KEY) throw categoryParentMissing();
    if (errorCode(err) === '23514' && constraint === CATEGORY_TWO_LEVELS) throw categoryTreeRefused();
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

/** The category a `parent_uuid` names: its id and its own parent's; refused when it isn't the ledger's. */
async function parentNamed(uuid: string): Promise<{ id: number; parent_id: number | null }> {
  const parent = await getDb().selectFrom('categories').select(['id', 'parent_id']).where('uuid', '=', uuid).executeTakeFirst();
  if (!parent) throw categoryParentMissing();
  return parent;
}

async function hasSubcategories(id: number): Promise<boolean> {
  return (await getDb().selectFrom('categories').select('id').where('parent_id', '=', id).limit(1).executeTakeFirst()) !== undefined;
}

export class CategoryService {
  /** Every category, as a tree shows them: each top-level category by name, then its subcategories by name. */
  list(): Promise<CategoryRow[]> {
    return categoryRows()
      .orderBy(sql`coalesce(${sql.ref('p.name')}, ${sql.ref('c.name')})`)
      .orderBy(sql`coalesce(${sql.ref('p.id')}, ${sql.ref('c.id')})`)
      .orderBy(sql`${sql.ref('c.parent_id')} NULLS FIRST`)
      .orderBy('c.name')
      .orderBy('c.id')
      .execute();
  }

  /** The category `id`, as the list answers it. */
  private async one(id: number): Promise<CategoryRow> {
    const row = await categoryRows().where('c.id', '=', id).executeTakeFirst();
    if (!row) throw categoryNotFound();
    return row;
  }

  /**
   * A new category: top-level, or (`parent_uuid`) a subcategory of a top-level category. Refused
   * when the parent isn't the ledger's or is a subcategory, or the name is taken among its siblings.
   */
  async create(input: CategoryWriteInput): Promise<CategoryRow> {
    await lockCategoryTree();
    let parentId: number | null = null;
    if (input.parent_uuid) {
      const parent = await parentNamed(input.parent_uuid);
      if (parent.parent_id !== null) throw categoryParentIsSubcategory();
      parentId = parent.id;
    }
    if (await nameTaken(input.name, parentId)) throw categoryNameTaken(parentId !== null);
    const created = await getDb()
      .insertInto('categories')
      .values({ ...categoryValues(input), parent_id: parentId })
      .returning('id')
      .executeTakeFirstOrThrow()
      .catch(refusedWrite(parentId !== null));
    return this.one(created.id);
  }

  /**
   * Rewrites the category `uuid` names; fields not sent are cleared, but a `parent_uuid` not sent
   * keeps the parent it has (null moves it to the top level). Moving it checks the tree: not under
   * itself or its own subcategory, only under a top-level category, and not while it has
   * subcategories of its own. Its own name in another case, where it is, is no clash.
   */
  async update(uuid: string, input: CategoryWriteInput): Promise<CategoryRow> {
    await lockCategoryTree();
    const current = await getDb().selectFrom('categories').select(['id', 'name_key', 'parent_id']).where('uuid', '=', uuid).executeTakeFirst();
    if (!current) throw categoryNotFound();

    let parentId = current.parent_id;
    if (input.parent_uuid !== undefined) {
      if (input.parent_uuid === null) {
        parentId = null;
      } else if (input.parent_uuid.toLowerCase() === uuid.toLowerCase()) {
        throw categoryOwnParent();
      } else {
        const parent = await parentNamed(input.parent_uuid);
        if (parent.id === current.id) throw categoryOwnParent();
        if (parent.id !== current.parent_id) {
          if (parent.parent_id === current.id) throw categoryCycle();
          if (parent.parent_id !== null) throw categoryParentIsSubcategory();
          if (await hasSubcategories(current.id)) throw categoryHasSubcategories('move');
        }
        parentId = parent.id;
      }
    }

    if (await nameTaken(input.name, parentId, current.id)) throw categoryNameTaken(parentId !== null);
    const updated = await getDb()
      .updateTable('categories')
      .set({ ...categoryValues(input), parent_id: parentId })
      .where('id', '=', current.id)
      .returning('id')
      .executeTakeFirst()
      .catch(refusedWrite(parentId !== null));
    if (!updated) throw categoryNotFound();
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
      // The tag rules naming it name the category its items moved to (else its delete turns them off).
      if (targetId !== null) await repointTagRules('category', category.id, targetId);
    }

    await getDb()
      .deleteFrom('categories')
      .where('id', '=', category.id)
      .execute()
      .catch((err: unknown) => {
        if (errorCode(err) === '23503' && errorConstraint(err) === CATEGORY_PARENT_KEY) throw categoryHasSubcategories('delete');
        throw err;
      });
    return { id: category.id, moved };
  }
}
