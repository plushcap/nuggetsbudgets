import { sql } from 'kysely';
import { CATEGORY_PATH_SEPARATOR } from '@nuggets/shared';

/**
 * A budget item's category seen from its top-level category, for a query that joins the item's
 * category as `c` and its ancestors as `p1` (its parent), `p2` and `p3` (the four levels at most
 * that `trg_categories_levels` allows): the retirement plan's Spending tab groups by the top-level
 * category, then by the category under it.
 *
 * - {@link CATEGORY_TOP_UUID} / {@link CATEGORY_TOP_NAME}: the top-level category it is under, or
 *   null when it is a top-level category itself (or the item has none);
 * - {@link CATEGORY_NAME_BELOW_TOP}: its name, with the names between it and the top before it
 *   ("Budget › Groceries" for Expense › Budget › Groceries), or null without a category.
 */
export const CATEGORY_TOP_UUID = sql<string | null>`COALESCE(p3.uuid, p2.uuid, p1.uuid)`;
export const CATEGORY_TOP_NAME = sql<string | null>`COALESCE(p3.name, p2.name, p1.name)`;
export const CATEGORY_NAME_BELOW_TOP = sql<string | null>`CASE WHEN c.id IS NULL THEN NULL ELSE concat_ws(
  ${CATEGORY_PATH_SEPARATOR}::text,
  CASE WHEN p3.id IS NOT NULL THEN p2.name END,
  CASE WHEN p2.id IS NOT NULL THEN p1.name END,
  c.name
) END`;
