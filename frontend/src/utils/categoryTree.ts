import { CATEGORY_MAX_LEVELS, categoryPathOfNames } from '@nuggets/shared';

/**
 * A ledger's categories as a tree, up to CATEGORY_MAX_LEVELS (four) levels deep. The server
 * answers them flat, in display order (depth first, each category by name, followed by the ones
 * under it), each naming its parent by `parent_uuid`.
 */

/** What the tree needs of a category. */
export interface TreeCategory {
  id: number;
  uuid: string;
  name: string;
  parent_uuid: string | null;
}

/** A category in the tree's order: how deep it sits (0 at the top) and its path ("Home › Utilities"). */
export interface CategoryRow<T extends TreeCategory> {
  category: T;
  /** 0 for a top-level category, 1 for one under it, and so on. */
  depth: number;
  path: string;
}

/** Each category's children, in the order given, and the categories with no parent in the list. */
function childrenOf<T extends TreeCategory>(categories: readonly T[]): { roots: T[]; children: Map<string, T[]> } {
  const known = new Set(categories.map((c) => c.uuid));
  const roots: T[] = [];
  const children = new Map<string, T[]>();
  for (const c of categories) {
    if (c.parent_uuid !== null && c.parent_uuid !== c.uuid && known.has(c.parent_uuid)) {
      children.set(c.parent_uuid, [...(children.get(c.parent_uuid) ?? []), c]);
    } else {
      roots.push(c);
    }
  }
  return { roots, children };
}

/**
 * The categories in tree order (each followed by the ones under it, depth first, siblings in the
 * order given), with their depth and path. One whose parent isn't in the list (a list fetched
 * mid-change) is shown at the top rather than lost, and so is one in a loop of parents (which
 * the server never answers).
 */
export function categoryRows<T extends TreeCategory>(categories: readonly T[]): CategoryRow<T>[] {
  const { roots, children } = childrenOf(categories);
  const rows: CategoryRow<T>[] = [];
  const seen = new Set<string>();
  const visit = (category: T, names: readonly string[]) => {
    if (seen.has(category.uuid)) return;
    seen.add(category.uuid);
    const own = [...names, category.name];
    rows.push({ category, depth: names.length, path: categoryPathOfNames(own) });
    for (const child of children.get(category.uuid) ?? []) visit(child, own);
  };
  for (const root of roots) visit(root, []);
  for (const category of categories) visit(category, []);
  return rows;
}

/** The categories above `category`, top first (none for a top-level one). */
export function categoryAncestors<T extends TreeCategory>(category: TreeCategory, categories: readonly T[]): T[] {
  const byUuid = new Map(categories.map((c) => [c.uuid, c]));
  const chain: T[] = [];
  const seen = new Set<string>([category.uuid]);
  let parent = category.parent_uuid ? byUuid.get(category.parent_uuid) : undefined;
  while (parent && !seen.has(parent.uuid)) {
    seen.add(parent.uuid);
    chain.unshift(parent);
    parent = parent.parent_uuid ? byUuid.get(parent.parent_uuid) : undefined;
  }
  return chain;
}

/** The top-level category `category` is under (itself, at the top level). */
export function topCategoryOf<T extends TreeCategory>(category: T, categories: readonly T[]): T {
  return categoryAncestors(category, categories)[0] ?? category;
}

/** How deep the category sits: 0 at the top level. */
export function categoryDepth(category: TreeCategory, categories: readonly TreeCategory[]): number {
  return categoryAncestors(category, categories).length;
}

/** A category's path in words: "Expense › Home › Utilities", or its own name at the top level. */
export function categoryPath(category: TreeCategory, categories: readonly TreeCategory[]): string {
  return categoryPathOfNames([...categoryAncestors(category, categories).map((c) => c.name), category.name]);
}

/** The path of the category `id` names, or null for none (or one not in the list). */
export function categoryPathOfId(id: number | null | undefined, categories: readonly TreeCategory[]): string | null {
  if (id == null) return null;
  const category = categories.find((c) => c.id === id);
  return category ? categoryPath(category, categories) : null;
}

/** Each category with its path and depth, in tree order: what a picker lists. */
export function categoryPaths<T extends TreeCategory>(categories: readonly T[]): CategoryRow<T>[] {
  return categoryRows(categories);
}

/** Whether the category has categories under it. */
export function hasSubcategories(category: Pick<TreeCategory, 'uuid'>, categories: readonly TreeCategory[]): boolean {
  return categories.some((c) => c.parent_uuid === category.uuid);
}

/** The uuids of every category below `category` (not itself). */
export function descendantUuids(category: Pick<TreeCategory, 'uuid'>, categories: readonly TreeCategory[]): Set<string> {
  const { children } = childrenOf(categories);
  const below = new Set<string>();
  const queue = [category.uuid];
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    for (const child of children.get(at) ?? []) {
      if (below.has(child.uuid) || child.uuid === category.uuid) continue;
      below.add(child.uuid);
      queue.push(child.uuid);
    }
  }
  return below;
}

/** How many levels the category and the ones below it take: 1 for a category with none. */
export function subtreeHeight(category: Pick<TreeCategory, 'uuid'>, categories: readonly TreeCategory[]): number {
  const { children } = childrenOf(categories);
  const seen = new Set<string>();
  const height = (uuid: string): number => {
    if (seen.has(uuid)) return 0;
    seen.add(uuid);
    return 1 + Math.max(0, ...(children.get(uuid) ?? []).map((child) => height(child.uuid)));
  };
  return height(category.uuid);
}

/**
 * Why `category` can't go under `target` (null: the top level), as the server checks a move
 * (CategoryService.update); null when it can. Not under itself, nor under a category below it,
 * and not where it, with the categories below it, would go past four levels.
 */
export function categoryMoveProblem(categories: readonly TreeCategory[], category: TreeCategory, target: TreeCategory | null): string | null {
  if (target === null) return null;
  if (target.uuid === category.uuid) return 'A category can’t go under itself.';
  if (descendantUuids(category, categories).has(target.uuid)) return 'A category can’t go under one of the categories below it.';
  if (target.uuid === category.parent_uuid) return null;
  if (categoryDepth(target, categories) + 1 + subtreeHeight(category, categories) > CATEGORY_MAX_LEVELS) {
    const below = hasSubcategories(category, categories) ? ' with the categories below it' : '';
    return `Categories go ${CATEGORY_MAX_LEVELS} levels deep, and “${category.name}”${below} would go deeper under “${target.name}”.`;
  }
  return null;
}

/**
 * The categories `category` may go under, in tree order with their paths: not itself, not one
 * below it, and not one where it (with what is below it) would pass four levels. Its current
 * parent is always one. A new category (`category` null) may go under any category above the
 * deepest level.
 */
export function categoryParentChoices<T extends TreeCategory>(categories: readonly T[], category: TreeCategory | null): CategoryRow<T>[] {
  const rows = categoryRows(categories);
  if (category === null) return rows.filter(({ depth }) => depth + 1 < CATEGORY_MAX_LEVELS);
  return rows.filter(({ category: target }) => categoryMoveProblem(categories, category, target) === null);
}
