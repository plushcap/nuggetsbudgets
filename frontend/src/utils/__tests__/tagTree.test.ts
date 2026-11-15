import { describe, it, expect } from 'vitest';
import type { Tag } from '../../services/api/types';
import { branchIds, buildTagTree, filterTagTree, isBelow, isUnused, showsEveryBranch, tagTreeRows, type TagTreeFilter } from '../tagTree';

const tag = (id: number, name: string, parentId: number | null = null, more: Partial<Tag> = {}): Tag => ({
  id,
  uuid: `00000000-0000-7000-8000-${String(id).padStart(12, '0')}`,
  name,
  color: null,
  icon: null,
  parent_id: parentId,
  level: 0,
  sort_order: 0,
  is_active: true,
  transaction_count: 0,
  budget_item_count: 0,
  ...more,
});

// Home > Utilities > Water; Home > Garden; Trips; an inactive Old.
const tags = [
  tag(4, 'Garden', 1, { budget_item_count: 2 }),
  tag(1, 'Home', null, { is_report_root: true }),
  tag(2, 'Utilities', 1, { sort_order: 1 }),
  tag(3, 'Water', 2, { transaction_count: 5 }),
  tag(5, 'Trips'),
  tag(6, 'Old', null, { is_active: false }),
];
const everything: TagTreeFilter = { search: '', activity: 'any', view: 'all' };
const names = (filter: TagTreeFilter) => tagTreeRows(filterTagTree(buildTagTree(tags), filter), new Set(), true).map((row) => `${'  '.repeat(row.depth)}${row.tag.name}`);

describe('buildTagTree', () => {
  it('puts each tag under its parent, siblings by order then name', () => {
    expect(names(everything)).toEqual(['Home', '  Garden', '  Utilities', '    Water', 'Old', 'Trips']);
  });

  it('leaves out a tag whose parent is not in the list', () => {
    expect(buildTagTree([tag(9, 'Orphan', 404)])).toEqual([]);
  });
});

describe('tagTreeRows', () => {
  const tree = buildTagTree(tags);

  it('shows only the open branches', () => {
    expect(tagTreeRows(tree, new Set()).map((row) => row.tag.name)).toEqual(['Home', 'Old', 'Trips']);
    expect(tagTreeRows(tree, new Set([1])).map((row) => [row.tag.name, row.depth, row.expanded])).toEqual([
      ['Home', 0, true],
      ['Garden', 1, false],
      ['Utilities', 1, false],
      ['Old', 0, false],
      ['Trips', 0, false],
    ]);
  });

  it('lists the tags that have tags under them', () => {
    expect(branchIds(tree)).toEqual([1, 2]);
  });
});

describe('filterTagTree', () => {
  it('keeps the tags above a tag whose name matches', () => {
    expect(names({ ...everything, search: ' WAT ' })).toEqual(['Home', '  Utilities', '    Water']);
    expect(names({ ...everything, search: 'nothing' })).toEqual([]);
  });

  it('filters on the active flag', () => {
    expect(names({ ...everything, activity: 'activeOnly' })).toEqual(['Home', '  Garden', '  Utilities', '    Water', 'Trips']);
    expect(names({ ...everything, activity: 'inactiveOnly' })).toEqual(['Old']);
  });

  it('shows the report namespaces with the tags under them', () => {
    expect(names({ ...everything, view: 'namespaces' })).toEqual(['Home', '  Garden', '  Utilities', '    Water']);
  });

  it('shows the tags nothing carries, themselves or below them', () => {
    // Water tags transactions and Garden budget items, so Utilities and Home are used too.
    expect(names({ ...everything, view: 'unused' })).toEqual(['Old', 'Trips']);
    const [home] = buildTagTree(tags);
    expect(home && isUnused(home)).toBe(false);
  });

  it('combines the search, the active flag and the view', () => {
    expect(names({ search: 'o', activity: 'activeOnly', view: 'unused' })).toEqual([]);
    expect(names({ search: 'o', activity: 'inactiveOnly', view: 'unused' })).toEqual(['Old']);
  });
});

describe('isBelow and showsEveryBranch', () => {
  it('finds a tag anywhere under another', () => {
    const [home] = buildTagTree(tags);
    expect(home && isBelow(home, { id: 3 })).toBe(true);
    expect(home && isBelow(home, { id: 5 })).toBe(false);
    expect(home && isBelow(home, { id: 1 })).toBe(false);
  });

  it('opens every branch for a filter whose matches may sit deep', () => {
    expect(showsEveryBranch({ search: '', activity: 'activeOnly', view: 'all' })).toBe(false);
    expect(showsEveryBranch({ search: '', activity: 'any', view: 'namespaces' })).toBe(false);
    expect(showsEveryBranch({ search: 'x', activity: 'activeOnly', view: 'all' })).toBe(true);
    expect(showsEveryBranch({ search: '', activity: 'activeOnly', view: 'unused' })).toBe(true);
    expect(showsEveryBranch({ search: '', activity: 'inactiveOnly', view: 'all' })).toBe(true);
  });
});
