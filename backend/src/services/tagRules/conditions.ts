import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import {
  TAG_RULE_AMOUNT_DIRECTIONS,
  TAG_RULE_MATCHES,
  TAG_RULE_REFERENCE_FIELDS,
  TAG_RULE_TEXT_METHODS,
  type TagRuleAmountDirection,
  type TagRuleMatch,
  type TagRuleReferenceField,
  type TagRuleTextMethod,
} from '@nuggets/shared';
import { containsPattern, prefixPattern, suffixPattern, escapeLike } from '../../utils/likePattern.js';

/**
 * A tag rule's conditions as tag_rules.conditions keeps them: the API's tree
 * (@nuggets/shared tagRules.ts) with ids where the API has uuids, and amounts in cents.
 * The top is a group; a group is any node with `conditions`.
 */
export type StoredReferenceLeaf = {
  field: TagRuleReferenceField;
  ids: number[];
  not?: boolean | undefined;
  subcategories?: boolean | undefined;
};
export type StoredAmountLeaf = {
  field: 'amount';
  not?: boolean | undefined;
  direction: TagRuleAmountDirection;
  min_cents?: number | null | undefined;
  max_cents?: number | null | undefined;
};
export type StoredTextLeaf = { field: 'description'; not?: boolean | undefined; method: TagRuleTextMethod; text: string };
export type StoredLeaf = StoredReferenceLeaf | StoredAmountLeaf | StoredTextLeaf;
export type StoredGroup = { field?: 'group' | undefined; not?: boolean | undefined; match: TagRuleMatch; conditions: StoredNode[] };
export type StoredNode = StoredLeaf | StoredGroup;

const optionalFlag = z.boolean().optional();
const storedLeaf = z.union([
  z.object({ field: z.enum(TAG_RULE_REFERENCE_FIELDS), ids: z.array(z.number().int()), not: optionalFlag, subcategories: optionalFlag }),
  z.object({
    field: z.literal('amount'),
    not: optionalFlag,
    direction: z.enum(TAG_RULE_AMOUNT_DIRECTIONS),
    min_cents: z.number().int().nullish(),
    max_cents: z.number().int().nullish(),
  }),
  z.object({ field: z.literal('description'), not: optionalFlag, method: z.enum(TAG_RULE_TEXT_METHODS), text: z.string() }),
]);
const storedGroup: z.ZodType<StoredGroup> = z.lazy(() =>
  z.object({
    field: z.literal('group').optional(),
    not: optionalFlag,
    match: z.enum(TAG_RULE_MATCHES),
    conditions: z.array(z.union([storedLeaf, storedGroup])),
  })
) as z.ZodType<StoredGroup>;

/** tag_rules.conditions read back; throws on a shape this code didn't write. */
export function parseStoredConditions(value: unknown): StoredGroup {
  return storedGroup.parse(value);
}

export function isGroup(node: StoredNode): node is StoredGroup {
  return 'conditions' in node;
}

/** Every leaf of the tree, depth first. */
export function leavesOf(root: StoredGroup): StoredLeaf[] {
  const out: StoredLeaf[] = [];
  const walk = (node: StoredNode) => {
    if (isGroup(node)) node.conditions.forEach(walk);
    else out.push(node);
  };
  walk(root);
  return out;
}

/** The description leaves that are regexes, which run in the regex worker, never in SQL. */
export function regexLeavesOf(root: StoredGroup): StoredTextLeaf[] {
  return leavesOf(root).filter((leaf): leaf is StoredTextLeaf => leaf.field === 'description' && leaf.method === 'regex');
}

/** The rows the tree names, by field. */
export function referencesOf(root: StoredGroup): Record<TagRuleReferenceField, number[]> {
  const out: Record<TagRuleReferenceField, Set<number>> = {
    account: new Set(),
    merchant: new Set(),
    budget_item: new Set(),
    category: new Set(),
  };
  for (const leaf of leavesOf(root)) {
    if (leaf.field !== 'amount' && leaf.field !== 'description') leaf.ids.forEach((id) => out[leaf.field].add(id));
  }
  return {
    account: [...out.account],
    merchant: [...out.merchant],
    budget_item: [...out.budget_item],
    category: [...out.category],
  };
}

/** The tree with every `from` of `field` naming `to` instead (a merge). */
export function repointConditions(root: StoredGroup, field: TagRuleReferenceField, from: number, to: number): StoredGroup {
  const map = (node: StoredNode): StoredNode => {
    if (isGroup(node)) return { ...node, conditions: node.conditions.map(map) };
    if (node.field !== field) return node;
    return { ...node, ids: [...new Set(node.ids.map((id) => (id === from ? to : id)))] };
  };
  return map(root) as StoredGroup;
}

/**
 * The columns a compiled condition reads, of a row `r` the engine builds: for a transaction
 * its own, its budget item's category and the categories above it (`cat_path`, the category
 * first); for a budget item its id as budget_item_id and its category (the others null: a
 * budget_items rule names none of them).
 */
export const RULE_ROW_COLUMNS = ['id', 'account_id', 'merchant_id', 'budget_item_id', 'category_id', 'cat_path', 'amount', 'd1', 'd2'] as const;

/**
 * The row columns of a budget item's category for the engine's rows: `category_id`, and
 * `cat_path`, it and the categories above it (four levels at most), from the joins
 * {@link CATEGORY_PATH_JOINS} adds on `bi`.
 */
export const CATEGORY_PATH_COLUMNS = sql`c1.id AS category_id, array_remove(ARRAY[c1.id, c2.id, c3.id, c4.id], NULL) AS cat_path`;
export const CATEGORY_PATH_JOINS = sql`
  LEFT JOIN categories c1 ON c1.id = bi.category_id
  LEFT JOIN categories c2 ON c2.id = c1.parent_id
  LEFT JOIN categories c3 ON c3.id = c2.parent_id
  LEFT JOIN categories c4 ON c4.id = c3.parent_id`;

/**
 * The regex leaves' outcomes for the rows being looked at: for each leaf (by identity), the
 * rows it matches. The engine works them out in the worker before the query runs.
 */
export type RegexHits = Map<StoredTextLeaf, number[]>;

function column(name: (typeof RULE_ROW_COLUMNS)[number]): RawBuilder<unknown> {
  return sql.ref(`r.${name}`);
}

function anyOf(col: RawBuilder<unknown>, ids: number[]): RawBuilder<boolean> {
  return sql<boolean>`coalesce(${col} = ANY (${ids}::int[]), false)`;
}

function textCompare(leaf: StoredTextLeaf, hits: RegexHits): RawBuilder<boolean> {
  if (leaf.method === 'regex') return anyOf(column('id'), hits.get(leaf) ?? []);
  const both = (one: (col: RawBuilder<unknown>) => RawBuilder<boolean>) =>
    sql<boolean>`(coalesce(${one(column('d1'))}, false) OR coalesce(${one(column('d2'))}, false))`;
  switch (leaf.method) {
    case 'exact':
      return both((col) => sql<boolean>`${col} ILIKE ${escapeLike(leaf.text)}`);
    case 'contains':
      return both((col) => sql<boolean>`${col} ILIKE ${containsPattern(leaf.text)}`);
    case 'starts_with':
      return both((col) => sql<boolean>`${col} ILIKE ${prefixPattern(leaf.text)}`);
    case 'ends_with':
      return both((col) => sql<boolean>`${col} ILIKE ${suffixPattern(leaf.text)}`);
  }
}

function amountCompare(leaf: StoredAmountLeaf): RawBuilder<boolean> {
  const amount = column('amount');
  const parts: RawBuilder<boolean>[] = [];
  if (leaf.direction === 'spending') parts.push(sql<boolean>`${amount} < 0`);
  if (leaf.direction === 'income') parts.push(sql<boolean>`${amount} > 0`);
  const bound = (cents: number) => sql`(${String(cents)}::numeric / 100)`;
  if (leaf.min_cents !== null && leaf.min_cents !== undefined) parts.push(sql<boolean>`abs(${amount}) >= ${bound(leaf.min_cents)}`);
  if (leaf.max_cents !== null && leaf.max_cents !== undefined) parts.push(sql<boolean>`abs(${amount}) <= ${bound(leaf.max_cents)}`);
  if (parts.length === 0) return sql<boolean>`${amount} IS NOT NULL`;
  return sql<boolean>`coalesce(${sql.join(parts, sql` AND `)}, false)`;
}

function leafCompare(leaf: StoredLeaf, hits: RegexHits): RawBuilder<boolean> {
  switch (leaf.field) {
    case 'account':
      return anyOf(column('account_id'), leaf.ids);
    case 'merchant':
      return anyOf(column('merchant_id'), leaf.ids);
    case 'budget_item':
      return anyOf(column('budget_item_id'), leaf.ids);
    case 'category':
      // With subcategories (the default): the category or any above it is one named.
      return leaf.subcategories === false
        ? anyOf(column('category_id'), leaf.ids)
        : sql<boolean>`coalesce(${column('cat_path')} && ${leaf.ids}::int[], false)`;
    case 'amount':
      return amountCompare(leaf);
    case 'description':
      return textCompare(leaf, hits);
  }
}

/**
 * The tree as one SQL condition on the row `r` (RULE_ROW_COLUMNS): every value a bound
 * parameter, every leaf true or false (never null), so a "not" never lets a null through.
 */
export function compileConditions(node: StoredNode, hits: RegexHits): RawBuilder<boolean> {
  const inner = isGroup(node)
    ? node.conditions.length === 0
      ? sql<boolean>`false`
      : sql<boolean>`(${sql.join(node.conditions.map((child) => compileConditions(child, hits)), node.match === 'all' ? sql` AND ` : sql` OR `)})`
    : leafCompare(node, hits);
  return node.not ? sql<boolean>`(NOT ${inner})` : inner;
}
