import { z } from 'zod';
import { instant } from './responses.js';
import { queryTextFilter } from './primitives.js';

/** Categories go this many levels deep. */
export const CATEGORY_MAX_LEVELS = 4;

/**
 * categories.designation: a top-level category's side of the money flow, which every category
 * under it shares. Nothing is built in: any number of top-level categories may share one.
 */
export const CATEGORY_DESIGNATIONS = ['expense', 'income', 'other'] as const;
export const categoryDesignation = z.enum(CATEGORY_DESIGNATIONS, { error: "designation must be 'expense', 'income' or 'other'" });
export type CategoryDesignation = z.infer<typeof categoryDesignation>;

export const CATEGORY_DESIGNATION_LABELS: Record<CategoryDesignation, string> = {
  expense: 'Expense',
  income: 'Income',
  other: 'Other',
};

/**
 * POST /api/categories and PUT /api/categories/:uuid body: name (trimmed, 1 to 100
 * characters) and icon are required; description and notes are optional text. `parent_uuid`
 * puts the category under another (four levels at most), null at the top level; on a PUT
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
  /**
   * A top-level category's side of the money flow (everything under it shares it): expense,
   * income or other (left out). Only a top-level category has one; on a create at the top level
   * one not sent is expense, on a PUT one not sent keeps what it has (a category moved to the
   * top level takes its old top-level category's).
   */
  designation: categoryDesignation.optional(),
  /**
   * An income category's money goes to this expense category too (the money flow draws it on
   * both sides); null for none. On a PUT one not sent keeps what it has.
   */
  goes_to_uuid: z.uuid({ error: 'goes_to_uuid must be a category uuid, or null for none' }).nullish(),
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
 * answers the one written. `parent_uuid` is the category it is under (null: it is top-level);
 * categories go four levels deep, `level` 1 at the top. `designation` is a top-level category's
 * own (null below), `side` the one it shares with its top-level category. `budget_item_count` is
 * how many budget items are in the category itself (archived ones too), not in the ones under
 * it. icon may be null on an older row.
 */
export const categoryResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  notes: z.string().nullable(),
  icon: z.string().nullable(),
  parent_uuid: z.uuid().nullable(),
  level: z.number().int().min(1).max(CATEGORY_MAX_LEVELS),
  designation: categoryDesignation.nullable(),
  side: categoryDesignation,
  goes_to_uuid: z.uuid().nullable(),
  budget_item_count: z.number().int(),
  created_at: instant,
});
export type CategoryResponse = z.infer<typeof categoryResponseSchema>;

/**
 * GET /api/categories: every category, in the order a tree shows them: each category by name,
 * followed by the ones under it, depth first.
 */
export const categoryListResponseSchema = z.array(categoryResponseSchema);

/** What separates a category's name from its parent's in a category's path: "Home › Utilities". */
export const CATEGORY_PATH_SEPARATOR = ' › ';

/** A category's path as words: its parent's name, the separator and its own; its own name alone at the top level. */
export function categoryPathText(name: string, parentName: string | null | undefined): string {
  return parentName ? `${parentName}${CATEGORY_PATH_SEPARATOR}${name}` : name;
}

/** A path of names, top first, as words: "Expense › Home › Utilities". */
export function categoryPathOfNames(names: readonly string[]): string {
  return names.join(CATEGORY_PATH_SEPARATOR);
}

/**
 * PUT /api/transactions/:uuid/category body: the category a person gives the transaction (its
 * uuid), or null to let the rules (and, with none, its budget item) decide again.
 */
export const transactionCategorySetSchema = z.object({
  category_uuid: z.uuid({ error: 'category_uuid must be a category uuid, or null' }).nullable(),
});
export type TransactionCategorySetInput = z.infer<typeof transactionCategorySetSchema>;

/**
 * Where a transaction's category came from: a person (`manual`, a one-way rule's too), a two-way
 * rule (`rule`), its budget item (`budget_item`, when nothing else gave one), or none.
 */
export const TRANSACTION_CATEGORY_SOURCES = ['manual', 'rule', 'budget_item'] as const;
export const transactionCategorySource = z.enum(TRANSACTION_CATEGORY_SOURCES);
export type TransactionCategorySource = z.infer<typeof transactionCategorySource>;

/** A transaction's category as the answers carry it: null fields for none. */
export const transactionCategoryFields = {
  category_uuid: z.uuid().nullable(),
  category_name: z.string().nullable(),
  category_source: transactionCategorySource.nullable(),
  category_rule_name: z.string().nullable(),
};

/** PUT /api/transactions/:uuid/category answer. */
export const transactionCategoryResponseSchema = z.object(transactionCategoryFields);
export type TransactionCategoryResponse = z.infer<typeof transactionCategoryResponseSchema>;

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
