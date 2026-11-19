import { z } from 'zod';
import { instant } from './responses.js';
import { queryTextFilter } from './primitives.js';

/**
 * POST /api/categories and PUT /api/categories/:uuid body: name (trimmed, 1 to 100
 * characters) and icon are required; description and notes are optional text. `parent_uuid`
 * puts the category under a top-level category (a subcategory), null at the top level; on a PUT
 * one not sent keeps the parent it has (a PUT of the other fields doesn't move it), on a POST
 * one not sent is the top level. Other fields pass through (looseObject). A field the columns
 * can't hold (an icon longer than its column, a description that isn't text) is a 400 here,
 * where it was a 500 from the database or from `.trim()` on a non-string.
 */
export const categoryWriteSchema = z.looseObject({
  name: z
    .string({ error: 'Name and icon are required' })
    .trim()
    .min(1, 'Name and icon are required')
    .max(100, 'Category name must be 100 characters or less'),
  icon: z
    .string({ error: 'Name and icon are required' })
    .min(1, 'Name and icon are required')
    .max(100, 'Category icon must be 100 characters or less'),
  description: z.string({ error: 'description must be text' }).nullish(),
  notes: z.string({ error: 'notes must be text' }).nullish(),
  parent_uuid: z.uuid({ error: 'parent_uuid must be a category uuid, or null for the top level' }).nullish(),
});
export type CategoryWriteInput = z.infer<typeof categoryWriteSchema>;

/** POST /api/categories body ({@link categoryWriteSchema}). */
export const categoryCreateSchema = categoryWriteSchema;
export type CategoryCreateInput = CategoryWriteInput;

/** PUT /api/categories/:uuid body ({@link categoryWriteSchema}): the whole category, as on create. */
export const categoryUpdateSchema = categoryWriteSchema;
export type CategoryUpdateInput = CategoryWriteInput;

/**
 * A category as the API answers it: GET /api/categories lists them, and a create or an update
 * answers the one written. `parent_uuid` is the top-level category a subcategory is under (null:
 * it is top-level); categories go two levels deep. `budget_item_count` is how many budget items
 * are in the category itself (archived ones too), not in its subcategories. icon may be null on
 * an older row.
 */
export const categoryResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  notes: z.string().nullable(),
  icon: z.string().nullable(),
  parent_uuid: z.uuid().nullable(),
  budget_item_count: z.number().int(),
  created_at: instant,
});
export type CategoryResponse = z.infer<typeof categoryResponseSchema>;

/**
 * GET /api/categories: every category, in the order a tree shows them: each top-level category
 * by name, followed by its subcategories by name.
 */
export const categoryListResponseSchema = z.array(categoryResponseSchema);

/** What separates a subcategory's name from its parent's in a category's path: "Home › Utilities". */
export const CATEGORY_PATH_SEPARATOR = ' › ';

/** A category's path as words: its parent's name, the separator and its own; its own name alone at the top level. */
export function categoryPathText(name: string, parentName: string | null | undefined): string {
  return parentName ? `${parentName}${CATEGORY_PATH_SEPARATOR}${name}` : name;
}

/** What `move_to` must be: another category's uuid, or `none`. */
const MOVE_TO_MESSAGE = "move_to must be another category's uuid, or none";

/**
 * DELETE /api/categories/:uuid query. Without `move_to`, a category budget items are in is
 * refused (409 Category in use). With it, its budget items are moved, in the same transaction
 * as the delete: to the category whose uuid it is, or with `none` to no category. A uuid that
 * is the category itself, or names no category of the ledger, is 400 INVALID_REFERENCE.
 */
export const categoryDeleteQuery = z.object({
  move_to: queryTextFilter(MOVE_TO_MESSAGE, (value) => value === 'none' || z.uuid().safeParse(value).success),
});
export type CategoryDeleteQuery = z.infer<typeof categoryDeleteQuery>;
