import { categoryPathText } from '@nuggets/shared';

/**
 * A ledger's categories as a tree, two levels deep: top-level categories, each with its
 * subcategories. The server answers them flat, in display order (each top-level category, then
 * its subcategories), each naming its parent by `parent_uuid`.
 */

/** What the tree needs of a category. */
export interface TreeCategory {
  id: number;
  uuid: string;
  name: string;
  parent_uuid: string | null;
}

/** A top-level category and its subcategories, in the order given. */
export interface CategoryBranch<T extends TreeCategory> {
  category: T;
  children: T[];
}

/**
 * The categories as branches: each top-level category with its subcategories, in the order given.
 * A subcategory whose parent isn't in the list (a list fetched mid-change) is shown as top-level
 * rather than lost.
 */
export function categoryBranches<T extends TreeCategory>(categories: readonly T[]): CategoryBranch<T>[] {
  const tops = new Set(categories.filter((c) => c.parent_uuid === null).map((c) => c.uuid));
  const children = new Map<string, T[]>();
  for (const c of categories) {
    if (c.parent_uuid !== null && tops.has(c.parent_uuid)) children.set(c.parent_uuid, [...(children.get(c.parent_uuid) ?? []), c]);
  }
  return categories
    .filter((c) => c.parent_uuid === null || !tops.has(c.parent_uuid))
    .map((category) => ({ category, children: children.get(category.uuid) ?? [] }));
}

/** A category's path in words: "Home › Utilities", or its own name at the top level. */
export function categoryPath(category: TreeCategory, categories: readonly TreeCategory[]): string {
  const parent = category.parent_uuid === null ? undefined : categories.find((c) => c.uuid === category.parent_uuid);
  return categoryPathText(category.name, parent?.name);
}

/** The path of the category `id` names, or null for none (or one not in the list). */
export function categoryPathOfId(id: number | null | undefined, categories: readonly TreeCategory[]): string | null {
  if (id == null) return null;
  const category = categories.find((c) => c.id === id);
  return category ? categoryPath(category, categories) : null;
}

/** Each category with its path, in tree order: what a picker lists. */
export function categoryPaths<T extends TreeCategory>(categories: readonly T[]): { category: T; path: string; depth: 0 | 1 }[] {
  return categoryBranches(categories).flatMap(({ category, children }) => [
    { category, path: category.name, depth: 0 as const },
    ...children.map((child) => ({ category: child, path: categoryPathText(child.name, category.name), depth: 1 as const })),
  ]);
}

/** Whether the category has subcategories. */
export function hasSubcategories(category: Pick<TreeCategory, 'uuid'>, categories: readonly TreeCategory[]): boolean {
  return categories.some((c) => c.parent_uuid === category.uuid);
}

/**
 * The categories `category` may go under, as the server checks a move: top-level categories other
 * than itself, and none at all while it has subcategories of its own (it may only stay top-level).
 * Its current parent is always one. A new category (`category` null) may go under any top-level one.
 */
export function categoryParentChoices<T extends TreeCategory>(categories: readonly T[], category: TreeCategory | null): T[] {
  if (category && hasSubcategories(category, categories)) return [];
  return categories.filter((c) => c.parent_uuid === null && c.uuid !== category?.uuid);
}
