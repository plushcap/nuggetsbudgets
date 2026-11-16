import { sql } from 'kysely';
import type { CategoryWriteInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { DomainError, defaultErrorCode } from '../domainErrors.js';
import { lockRowsForDelete } from '../transactions/locks.js';
import { errorCode, errorConstraint } from '../../utils/errors.js';

/**
 * A ledger's categories (/api/categories): the groups its budget items fall in. A name is
 * unique in the ledger ignoring case and the spaces around it: checked here first, and by
 * the unique index {@link CATEGORY_NAME_INDEX}, which a write that raced another past the
 * check hits (answered with the same 409). Every query runs on the request's tenant
 * transaction (getDb(), RLS).
 */

/**
 * UNIQUE (tenant_id, name_key), name_key being lower(btrim(name)), stored: the comparison
 * {@link nameTaken} makes.
 */
export const CATEGORY_NAME_INDEX = 'uq_categories_tenant_name_key';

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
export const categoryNameTaken = (): CategoryError =>
  new CategoryError(409, 'Category exists', 'A category with this name already exists');
export const categoryInUse = (): CategoryError =>
  new CategoryError(409, 'Category in use', 'Cannot delete category that is assigned to budget items');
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

const CATEGORY_COLUMNS = ['id', 'uuid', 'name', 'description', 'priority', 'notes', 'icon', 'created_at'] as const;

/** The columns a write sets from its (validated) body. */
function categoryValues(input: CategoryWriteInput) {
  return {
    name: input.name,
    description: input.description?.trim() || null,
    priority: input.priority || 'Undefined',
    notes: input.notes?.trim() || null,
    icon: input.icon,
  };
}

/** A write that hit {@link CATEGORY_NAME_INDEX} answers the 409 the check does; anything else is rethrown. */
function nameTakenOnWrite(err: unknown): never {
  if (errorCode(err) === '23505' && errorConstraint(err) === CATEGORY_NAME_INDEX) throw categoryNameTaken();
  throw err;
}

/**
 * Whether another category than `exceptUuid` has `name`, ignoring case and surrounding spaces.
 * On the stored name_key: an = on a plain column, which the unique index serves under RLS,
 * where lower(btrim(name)), not leakproof, was filtered on every category of the ledger.
 */
async function nameTaken(name: string, exceptUuid?: string): Promise<boolean> {
  let query = getDb().selectFrom('categories').select('id').where('name_key', '=', sql<string>`lower(btrim(${name}::text))`);
  if (exceptUuid !== undefined) query = query.where('uuid', '!=', exceptUuid);
  return (await query.executeTakeFirst()) !== undefined;
}

export class CategoryService {
  /** Every category, by name. */
  list() {
    return getDb().selectFrom('categories').select(CATEGORY_COLUMNS).orderBy('name', 'asc').execute();
  }

  /** A new category, unless its name is taken. */
  async create(input: CategoryWriteInput) {
    if (await nameTaken(input.name)) throw categoryNameTaken();
    return getDb()
      .insertInto('categories')
      .values(categoryValues(input))
      .returning(CATEGORY_COLUMNS)
      .executeTakeFirstOrThrow()
      .catch(nameTakenOnWrite);
  }

  /** Rewrites the category `uuid` names; fields not sent are cleared. Its own name in another case is no clash. */
  async update(uuid: string, input: CategoryWriteInput) {
    const current = await getDb().selectFrom('categories').select(['id', 'name']).where('uuid', '=', uuid).executeTakeFirst();
    if (!current) throw categoryNotFound();
    if (input.name.toLowerCase() !== current.name.toLowerCase() && (await nameTaken(input.name, uuid))) throw categoryNameTaken();
    const updated = await getDb()
      .updateTable('categories')
      .set(categoryValues(input))
      .where('id', '=', current.id)
      .returning(CATEGORY_COLUMNS)
      .executeTakeFirst()
      .catch(nameTakenOnWrite);
    if (!updated) throw categoryNotFound();
    return updated;
  }

  /**
   * Deletes the category `uuid` names, and answers its id and how many budget items it moved.
   *
   * Without `moveTo`, as before: refused (409 Category in use) while a budget item is in it.
   * With `moveTo`, its budget items are moved first, in the same transaction (the request's):
   * to the category `moveTo` names, or with 'none' to no category. A `moveTo` that is the
   * category itself, or names no category of this ledger (another ledger's is not visible
   * under RLS), is a 400 INVALID_REFERENCE before anything is written.
   *
   * The category, and the one moved to, are locked first (FOR UPDATE, in one statement in id
   * order, so two deletes moving each one's items to the other wait in turn rather than
   * deadlock): a budget item put in either meanwhile (its foreign key check takes the row FOR
   * KEY SHARE) is either waited for and moved, or waits for the delete and then fails its
   * check; and the category moved to can't be deleted under the move. Without the lock the
   * delete emptied its category (ON DELETE SET NULL). A wait past the pool's lock_timeout, or
   * a deadlock, is a 409 RECORD_BUSY.
   */
  async remove(uuid: string, moveTo?: CategoryMoveTo): Promise<{ id: number; moved: number }> {
    const target = moveTo === undefined || moveTo === 'none' ? null : moveTo;
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (target !== null && same(target, uuid)) throw categoryMoveTargetInvalid(true);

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
    }

    await getDb().deleteFrom('categories').where('id', '=', category.id).execute();
    return { id: category.id, moved };
  }
}
