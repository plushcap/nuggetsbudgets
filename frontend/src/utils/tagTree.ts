import type { Tag } from '../services/api/types';

/** A tag with the tags under it, in the order the tree shows them. */
export interface TagTreeNode extends Tag {
  children: TagTreeNode[];
}

/** Which tags the Tags page shows by their active flag (the page's own choices, not a stored value). */
export type TagActivityFilter = 'activeOnly' | 'inactiveOnly' | 'any';

/** The Tags page's chips: every tag, the report namespaces and the tags under them, or the tags nothing carries. */
export type TagViewFilter = 'all' | 'namespaces' | 'unused';

export interface TagTreeFilter {
  search: string;
  activity: TagActivityFilter;
  view: TagViewFilter;
}

/** A row of the tree as it is drawn: the tag, and how deep it sits among the rows shown. */
export interface TagTreeRow {
  tag: TagTreeNode;
  depth: number;
  /** Whether its children are among the rows. */
  expanded: boolean;
}

const byOrderThenName = (a: Tag, b: Tag) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name);

/**
 * The tags as a tree: each under its parent, siblings by their order and then by name. A tag
 * whose parent isn't in the list is left out, as the page always did.
 */
export function buildTagTree(tags: readonly Tag[]): TagTreeNode[] {
  const nodes = new Map<number, TagTreeNode>(tags.map((tag) => [tag.id, { ...tag, children: [] }]));
  const roots: TagTreeNode[] = [];
  for (const node of nodes.values()) {
    if (node.parent_id === null) roots.push(node);
    else nodes.get(node.parent_id)?.children.push(node);
  }
  const sort = (level: TagTreeNode[]) => {
    level.sort(byOrderThenName);
    level.forEach((node) => sort(node.children));
  };
  sort(roots);
  return roots;
}

/** Whether `candidate` is somewhere under `tag`. */
export function isBelow(tag: TagTreeNode, candidate: Pick<Tag, 'id'>): boolean {
  return tag.children.some((child) => child.id === candidate.id || isBelow(child, candidate));
}

/**
 * Whether nothing carries the tag or any tag under it: no transaction and no budget item, ever
 * (the list's own counts, not a period's).
 */
export function isUnused(tag: TagTreeNode): boolean {
  return (tag.transaction_count ?? 0) === 0 && (tag.budget_item_count ?? 0) === 0 && tag.children.every(isUnused);
}

/** Whether the filter narrows the tree to tags that may sit deep in it, so every branch is shown open. */
export function showsEveryBranch(filter: TagTreeFilter): boolean {
  return filter.search.trim() !== '' || filter.view === 'unused' || filter.activity === 'inactiveOnly';
}

/**
 * The tree narrowed to the tags the filter picks, each with the tags above it kept so it
 * stays in its place. A tag is picked when its name holds the search text, its active flag is
 * the one asked for, and it is in the chosen view: under a report namespace, or carried by
 * nothing.
 */
export function filterTagTree(roots: readonly TagTreeNode[], filter: TagTreeFilter): TagTreeNode[] {
  const text = filter.search.trim().toLowerCase();
  const picked = (node: TagTreeNode, inNamespace: boolean) =>
    (text === '' || node.name.toLowerCase().includes(text)) &&
    (filter.activity === 'any' || (filter.activity === 'activeOnly') === (node.is_active ?? true)) &&
    (filter.view === 'all' || (filter.view === 'namespaces' ? inNamespace : isUnused(node)));
  const prune = (node: TagTreeNode, inNamespace: boolean): TagTreeNode | null => {
    const children = node.children.map((child) => prune(child, inNamespace)).filter((child) => child !== null);
    return picked(node, inNamespace) || children.length > 0 ? { ...node, children } : null;
  };
  return roots.map((root) => prune(root, root.is_report_root === true)).filter((root) => root !== null);
}

/** The rows to draw, top to bottom: each tag, then its children when it is open (`everyBranch` opens them all). */
export function tagTreeRows(roots: readonly TagTreeNode[], expandedIds: ReadonlySet<number>, everyBranch = false): TagTreeRow[] {
  const rows: TagTreeRow[] = [];
  const walk = (level: readonly TagTreeNode[], depth: number) => {
    for (const tag of level) {
      const expanded = tag.children.length > 0 && (everyBranch || expandedIds.has(tag.id));
      rows.push({ tag, depth, expanded });
      if (expanded) walk(tag.children, depth + 1);
    }
  };
  walk(roots, 0);
  return rows;
}

/** The ids of every tag that has tags under it. */
export function branchIds(roots: readonly TagTreeNode[]): number[] {
  return roots.flatMap((node) => (node.children.length > 0 ? [node.id, ...branchIds(node.children)] : []));
}
