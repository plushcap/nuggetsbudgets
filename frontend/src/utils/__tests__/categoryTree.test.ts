import { describe, it, expect } from 'vitest';
import { categoryBranches, categoryParentChoices, categoryPath, categoryPathOfId, categoryPaths, hasSubcategories } from '../categoryTree';

const food = { id: 1, uuid: 'c-1', name: 'Food', parent_uuid: null };
const groceries = { id: 5, uuid: 'c-5', name: 'Groceries', parent_uuid: 'c-1' };
const home = { id: 3, uuid: 'c-3', name: 'Home', parent_uuid: null };
const utilities = { id: 4, uuid: 'c-4', name: 'Utilities', parent_uuid: 'c-3' };
const loner = { id: 2, uuid: 'c-2', name: 'Loner', parent_uuid: null };
const categories = [food, groceries, home, utilities, loner];

describe('categoryTree', () => {
  it('makes branches of top-level categories and their subcategories, in the order given', () => {
    expect(categoryBranches(categories)).toEqual([
      { category: food, children: [groceries] },
      { category: home, children: [utilities] },
      { category: loner, children: [] },
    ]);
  });

  it('shows a subcategory whose parent is missing as top-level rather than lose it', () => {
    expect(categoryBranches([groceries, loner]).map((b) => b.category.name)).toEqual(['Groceries', 'Loner']);
  });

  it('names a category by its path', () => {
    expect(categoryPath(utilities, categories)).toBe('Home › Utilities');
    expect(categoryPath(home, categories)).toBe('Home');
    expect(categoryPathOfId(5, categories)).toBe('Food › Groceries');
    expect(categoryPathOfId(null, categories)).toBeNull();
    expect(categoryPathOfId(99, categories)).toBeNull();
  });

  it('lists the paths in tree order, with their depth', () => {
    expect(categoryPaths(categories).map(({ path, depth }) => [path, depth])).toEqual([
      ['Food', 0],
      ['Food › Groceries', 1],
      ['Home', 0],
      ['Home › Utilities', 1],
      ['Loner', 0],
    ]);
  });

  it('offers as parents the top-level categories but itself, and none while it has subcategories', () => {
    expect(hasSubcategories(home, categories)).toBe(true);
    expect(hasSubcategories(loner, categories)).toBe(false);
    expect(categoryParentChoices(categories, home)).toEqual([]);
    expect(categoryParentChoices(categories, loner).map((c) => c.name)).toEqual(['Food', 'Home']);
    expect(categoryParentChoices(categories, utilities).map((c) => c.name)).toEqual(['Food', 'Home', 'Loner']);
    expect(categoryParentChoices(categories, null).map((c) => c.name)).toEqual(['Food', 'Home', 'Loner']);
  });
});
