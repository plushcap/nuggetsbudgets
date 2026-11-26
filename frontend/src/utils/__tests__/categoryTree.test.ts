import { describe, it, expect } from 'vitest';
import {
  categoryAncestors,
  categoryMoveProblem,
  categoryParentChoices,
  categoryPath,
  categoryPathOfId,
  categoryPaths,
  categoryRows,
  descendantUuids,
  hasSubcategories,
  subtreeHeight,
  topCategoryOf,
} from '../categoryTree';

// In the server's order: depth first, each category followed by the ones under it.
//   Food › Groceries
//   Home › Utilities › Water › Bottled   (four levels: as deep as categories go)
//   Loner
const food = { id: 1, uuid: 'c-1', name: 'Food', parent_uuid: null };
const groceries = { id: 5, uuid: 'c-5', name: 'Groceries', parent_uuid: 'c-1' };
const home = { id: 3, uuid: 'c-3', name: 'Home', parent_uuid: null };
const utilities = { id: 4, uuid: 'c-4', name: 'Utilities', parent_uuid: 'c-3' };
const water = { id: 6, uuid: 'c-6', name: 'Water', parent_uuid: 'c-4' };
const bottled = { id: 7, uuid: 'c-7', name: 'Bottled', parent_uuid: 'c-6' };
const loner = { id: 2, uuid: 'c-2', name: 'Loner', parent_uuid: null };
const categories = [food, groceries, home, utilities, water, bottled, loner];
const names = (rows: { category: { name: string } }[]) => rows.map((row) => row.category.name);

describe('categoryTree', () => {
  it('lists the tree depth first, four levels deep, with each one’s depth and path', () => {
    expect(categoryRows(categories).map(({ path, depth }) => [path, depth])).toEqual([
      ['Food', 0],
      ['Food › Groceries', 1],
      ['Home', 0],
      ['Home › Utilities', 1],
      ['Home › Utilities › Water', 2],
      ['Home › Utilities › Water › Bottled', 3],
      ['Loner', 0],
    ]);
    expect(categoryPaths(categories)).toEqual(categoryRows(categories));
  });

  it('puts each category under its parent whatever order the list comes in', () => {
    expect(names(categoryRows([bottled, loner, water, home, utilities]))).toEqual(['Loner', 'Home', 'Utilities', 'Water', 'Bottled']);
  });

  it('shows a category whose parent is missing at the top rather than lose it, and breaks a loop of parents', () => {
    expect(categoryRows([groceries, loner]).map(({ path, depth }) => [path, depth])).toEqual([
      ['Groceries', 0],
      ['Loner', 0],
    ]);
    const a = { id: 10, uuid: 'a', name: 'A', parent_uuid: 'b' };
    const b = { id: 11, uuid: 'b', name: 'B', parent_uuid: 'a' };
    expect(categoryRows([a, b])).toHaveLength(2);
    expect(categoryPath(a, [a, b])).toBe('B › A');
  });

  it('names a category by its whole path', () => {
    expect(categoryPath(bottled, categories)).toBe('Home › Utilities › Water › Bottled');
    expect(categoryPath(home, categories)).toBe('Home');
    expect(categoryPathOfId(5, categories)).toBe('Food › Groceries');
    expect(categoryPathOfId(null, categories)).toBeNull();
    expect(categoryPathOfId(99, categories)).toBeNull();
    expect(names(categoryAncestors(water, categories).map((category) => ({ category })))).toEqual(['Home', 'Utilities']);
    expect(topCategoryOf(bottled, categories)).toBe(home);
    expect(topCategoryOf(loner, categories)).toBe(loner);
  });

  it('knows what is below a category and how many levels it takes', () => {
    expect(hasSubcategories(home, categories)).toBe(true);
    expect(hasSubcategories(loner, categories)).toBe(false);
    expect([...descendantUuids(home, categories)]).toEqual(['c-4', 'c-6', 'c-7']);
    expect(subtreeHeight(home, categories)).toBe(4);
    expect(subtreeHeight(utilities, categories)).toBe(3);
    expect(subtreeHeight(loner, categories)).toBe(1);
  });

  it('offers a new category any parent above the deepest level', () => {
    expect(names(categoryParentChoices(categories, null))).toEqual(['Food', 'Groceries', 'Home', 'Utilities', 'Water', 'Loner']);
  });

  it('offers a move only where the server takes it: not itself, not below it, not past four levels', () => {
    // A leaf goes anywhere above the deepest level, its own parent included.
    expect(names(categoryParentChoices(categories, loner))).toEqual(['Food', 'Groceries', 'Home', 'Utilities', 'Water']);
    expect(names(categoryParentChoices(categories, groceries))).toEqual(['Food', 'Home', 'Utilities', 'Water', 'Loner']);
    // Utilities takes three levels with what is below it: only under a top-level category.
    expect(names(categoryParentChoices(categories, utilities))).toEqual(['Food', 'Home', 'Loner']);
    // Home takes four: it stays at the top.
    expect(categoryParentChoices(categories, home)).toEqual([]);
    // Water (two levels) may go two levels down, not under itself or what is below it.
    expect(names(categoryParentChoices(categories, water))).toEqual(['Food', 'Groceries', 'Home', 'Utilities', 'Loner']);
  });

  it('says why a move is refused', () => {
    expect(categoryMoveProblem(categories, home, home)).toBe('A category can’t go under itself.');
    expect(categoryMoveProblem(categories, home, water)).toBe('A category can’t go under one of the categories below it.');
    expect(categoryMoveProblem(categories, utilities, groceries)).toBe(
      'Categories go 4 levels deep, and “Utilities” with the categories below it would go deeper under “Groceries”.',
    );
    expect(categoryMoveProblem(categories, loner, bottled)).toBe('Categories go 4 levels deep, and “Loner” would go deeper under “Bottled”.');
    expect(categoryMoveProblem(categories, bottled, null)).toBeNull();
    expect(categoryMoveProblem(categories, bottled, water)).toBeNull();
  });
});
