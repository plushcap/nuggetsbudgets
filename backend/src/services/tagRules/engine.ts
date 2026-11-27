import { sql } from 'kysely';
import { taggableType, taggingType, tagRuleAppliesTo, tagRuleMode, type TagRuleAppliesTo, type TagRuleMode } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { matchUserPatterns, regexRulesWithinCap } from '../../utils/userRegex.js';
import {
  CATEGORY_PATH_COLUMNS,
  CATEGORY_PATH_JOINS,
  compileConditions,
  parseStoredConditions,
  regexLeavesOf,
  type RegexHits,
  type StoredGroup,
  type StoredTextLeaf,
} from './conditions.js';
import { planTaggings, type PlanRule, type PlanTagging } from './plan.js';
import { lockRowsForReference } from '../transactions/locks.js';

const logger = createLogger({ service: 'TagRuleEngine' });

/**
 * The tag rule engine: works out again, from the rules, the tags of the transactions and budget
 * items it is given, and writes what changed (plan.ts says what the rules mean). Everything on
 * getDb(), the ledger's transaction.
 *
 * Matching is one SQL query a batch: each rule's conditions compiled to a condition on the row
 * (conditions.ts), the rules' matches as (row, rule) pairs. A regex runs in the regex worker
 * first, never in SQL, and the query reads its matches as ids. The changes are three statements
 * a batch: deletes, rewrites, inserts.
 */

/** Rows a batch looks at. */
export const BATCH_SIZE = 2000;

export interface EngineRule extends PlanRule {
  /** A category rule's category (its tagId is then 0, and no tag plan reads it); null for a tag rule. */
  categoryId: number | null;
  appliesTo: TagRuleAppliesTo;
  conditions: StoredGroup;
  regexLeaves: StoredTextLeaf[];
  /** Past the tenant's cap of rules with a regex: its regexes don't run, so it can never tell. */
  regexCapped?: boolean;
}

/** What the engine changed: taggings added, rewritten and removed. */
export interface SettleCounts {
  added: number;
  rewritten: number;
  removed: number;
}

function emptyCounts(): SettleCounts {
  return { added: 0, rewritten: 0, removed: 0 };
}

function addCounts(into: SettleCounts, from: SettleCounts): void {
  into.added += from.added;
  into.rewritten += from.rewritten;
  into.removed += from.removed;
}

/** The ledger's rules that are on, in its order, with the report root of each one's tag. */
export async function readActiveRules(): Promise<EngineRule[]> {
  const result = await sql<{
    id: number;
    tag_id: number | null;
    category_id: number | null;
    root_id: number | null;
    mode: TagRuleMode;
    applies_to: TagRuleAppliesTo;
    conditions: unknown;
  }>`
    SELECT r.id, r.tag_id, r.category_id, CASE WHEN r.tag_id IS NULL THEN NULL ELSE get_tag_report_root(r.tag_id) END AS root_id,
           r.mode, r.applies_to, r.conditions
      FROM tag_rules r
     WHERE r.is_active
     ORDER BY r.sort_order, r.id
  `.execute(getDb());
  const rules: EngineRule[] = [];
  for (const row of result.rows) {
    let conditions: StoredGroup;
    try {
      conditions = parseStoredConditions(row.conditions);
    } catch (err) {
      // Written by this code, so never; a rule that can't be read matches nothing.
      logger.error({ err, tagRuleId: row.id }, 'A tag rule has conditions this code cannot read; it matches nothing');
      continue;
    }
    rules.push({
      id: row.id,
      tagId: row.tag_id ?? 0,
      categoryId: row.category_id,
      rootId: row.root_id,
      mode: row.mode,
      appliesTo: row.applies_to,
      conditions,
      regexLeaves: regexLeavesOf(conditions),
    });
  }
  // A tenant runs at most MAX_REGEX_RULES_PER_TENANT rules with a regex (saving more is refused;
  // one may have them from before). Past them a rule can't tell: it keeps the tags it gave and
  // gives none, as one whose regex ran out of time does (under a "not", no match would be a match).
  const withRegex = rules.filter((rule) => rule.regexLeaves.length > 0);
  const running = new Set(regexRulesWithinCap(withRegex, 'tag'));
  for (const rule of withRegex) {
    if (!running.has(rule)) {
      rule.regexLeaves = [];
      rule.regexCapped = true;
    }
  }
  return rules;
}

/**
 * The regex leaves' outcomes on the transactions `ids` (their bank's description and their
 * own: either matching counts): each leaf's matches, and the rows where a rule couldn't tell
 * (a pattern invalid, out of time, or skipped as slow), which keep what they had.
 */
async function regexOutcomes(
  rules: readonly EngineRule[],
  ids: readonly number[],
  options: { rememberSlow: boolean }
): Promise<{ hits: RegexHits; undecided: Map<number, Set<number>> }> {
  const hits: RegexHits = new Map();
  const undecided = new Map<number, Set<number>>();
  const leaves = rules.flatMap((rule) => rule.regexLeaves.map((leaf) => ({ rule, leaf })));
  // A rule whose regexes were capped has none left: its regex leaves read as no match in SQL, and
  // it is undecided for every row (plan.ts reads no match of an undecided rule).
  for (const rule of rules) {
    if (!rule.regexCapped) continue;
    for (const leaf of regexLeavesOf(rule.conditions)) hits.set(leaf, []);
    for (const id of ids) {
      const set = undecided.get(id) ?? new Set<number>();
      set.add(rule.id);
      undecided.set(id, set);
    }
  }
  if (leaves.length === 0 || ids.length === 0) return { hits, undecided };
  for (const { leaf } of leaves) hits.set(leaf, []);
  const rows = await sql<{ id: number; d1: string | null; d2: string | null }>`
    SELECT t.id, t.import_description AS d1, t.description AS d2
      FROM transactions t
     WHERE t.id = ANY (${ids}::int[]) AND NOT t.is_split_parent
  `.execute(getDb());
  const patterns = leaves.map(({ leaf }) => leaf.text);
  for (const row of rows.rows) {
    const subjects = [...new Set([row.d1, row.d2].filter((s): s is string => s !== null && s !== ''))];
    const outcomes: Array<boolean | 'unknown'> = patterns.map(() => false);
    for (const subject of subjects) {
      const answer = await matchUserPatterns(patterns, subject, { rememberSlow: options.rememberSlow });
      answer.forEach((outcome, i) => {
        if (outcome === true) outcomes[i] = true;
        else if (outcome !== false && outcomes[i] === false) outcomes[i] = 'unknown';
      });
    }
    outcomes.forEach((outcome, i) => {
      const entry = leaves[i];
      if (!entry) return;
      if (outcome === true) hits.get(entry.leaf)?.push(row.id);
      else if (outcome === 'unknown') {
        const set = undecided.get(row.id) ?? new Set<number>();
        set.add(entry.rule.id);
        undecided.set(row.id, set);
      }
    });
  }
  return { hits, undecided };
}

/** The (row, rule) pairs the rules match among the transactions `ids` (split parents never match). */
async function matchTransactions(rules: readonly EngineRule[], ids: readonly number[], hits: RegexHits) {
  if (rules.length === 0 || ids.length === 0) return [];
  // A budget_items rule is about the budget items: it tags only what is filed under one (a
  // "not" of its conditions would otherwise take what is filed under none).
  const branches = rules.map((rule) =>
    rule.appliesTo === tagRuleAppliesTo.enum.budget_items
      ? sql`SELECT r.id, ${rule.id}::int AS rule_id FROM r WHERE r.budget_item_id IS NOT NULL AND ${compileConditions(rule.conditions, hits)}`
      : sql`SELECT r.id, ${rule.id}::int AS rule_id FROM r WHERE ${compileConditions(rule.conditions, hits)}`
  );
  const result = await sql<{ id: number; rule_id: number }>`
    WITH r AS MATERIALIZED (
      SELECT t.id, t.account_id, t.merchant_id, t.budget_item_id, ${CATEGORY_PATH_COLUMNS},
             t.amount, t.import_description AS d1, t.description AS d2
        FROM transactions t
        LEFT JOIN budget_items bi ON bi.id = t.budget_item_id
        ${CATEGORY_PATH_JOINS}
       WHERE t.id = ANY (${ids}::int[]) AND NOT t.is_split_parent
    )
    ${sql.join(branches, sql` UNION ALL `)}
  `.execute(getDb());
  return result.rows;
}

/** The (row, rule) pairs the budget_items rules match among the budget items `ids`. */
async function matchBudgetItems(rules: readonly EngineRule[], ids: readonly number[]) {
  const itemRules = rules.filter((rule) => rule.appliesTo === tagRuleAppliesTo.enum.budget_items);
  if (itemRules.length === 0 || ids.length === 0) return [];
  const none: RegexHits = new Map();
  const branches = itemRules.map(
    (rule) => sql`SELECT r.id, ${rule.id}::int AS rule_id FROM r WHERE ${compileConditions(rule.conditions, none)}`
  );
  const result = await sql<{ id: number; rule_id: number }>`
    WITH r AS MATERIALIZED (
      SELECT bi.id, NULL::int AS account_id, NULL::int AS merchant_id, bi.id AS budget_item_id, ${CATEGORY_PATH_COLUMNS},
             NULL::numeric AS amount, NULL::text AS d1, NULL::text AS d2
        FROM budget_items bi
        ${CATEGORY_PATH_JOINS}
       WHERE bi.id = ANY (${ids}::int[])
    )
    ${sql.join(branches, sql` UNION ALL `)}
  `.execute(getDb());
  return result.rows;
}

type Taggable = 'transaction' | 'budget_item';

/** Plans and writes the changes to the taggings of `ids`, given the rules' matches. */
async function applyMatches(
  taggable: Taggable,
  rules: readonly EngineRule[],
  ids: readonly number[],
  matches: ReadonlyArray<{ id: number; rule_id: number }>,
  undecided: ReadonlyMap<number, ReadonlySet<number>>
): Promise<SettleCounts> {
  const counts = emptyCounts();
  if (ids.length === 0) return counts;
  const [existingResult, excludedResult] = [
    await sql<{ id: number; taggable_id: number; tag_id: number; type: string | null; tag_rule_id: number | null; report_root_id: number | null }>`
      SELECT tg.id, tg.taggable_id, tg.tag_id, tg.type, tg.tag_rule_id, tg.report_root_id
        FROM taggings tg
       WHERE tg.taggable_type = ${taggable} AND tg.taggable_id = ANY (${ids}::int[])
    `.execute(getDb()),
    await sql<{ taggable_id: number; tag_id: number }>`
      SELECT te.taggable_id, te.tag_id
        FROM tag_exclusions te
       WHERE te.taggable_type = ${taggable} AND te.taggable_id = ANY (${ids}::int[])
    `.execute(getDb()),
  ];

  const matchedBy = new Map<number, Set<number>>();
  for (const m of matches) {
    const set = matchedBy.get(m.id) ?? new Set<number>();
    set.add(m.rule_id);
    matchedBy.set(m.id, set);
  }
  const existingBy = new Map<number, PlanTagging[]>();
  for (const row of existingResult.rows) {
    const list = existingBy.get(row.taggable_id) ?? [];
    list.push({ id: row.id, tagId: row.tag_id, type: row.type, tagRuleId: row.tag_rule_id, rootId: row.report_root_id });
    existingBy.set(row.taggable_id, list);
  }
  const excludedBy = new Map<number, Set<number>>();
  for (const row of excludedResult.rows) {
    const set = excludedBy.get(row.taggable_id) ?? new Set<number>();
    set.add(row.tag_id);
    excludedBy.set(row.taggable_id, set);
  }

  const tagRules = rules.filter((rule) => rule.categoryId === null);
  const forThing = taggable === taggableType.enum.budget_item ? tagRules.filter((rule) => rule.appliesTo === tagRuleAppliesTo.enum.budget_items) : tagRules;
  const empty = new Set<number>();
  const remove: number[] = [];
  const rewriteIds: number[] = [];
  const rewriteTypes: string[] = [];
  const rewriteRules: number[] = [];
  const addIds: number[] = [];
  const addTags: number[] = [];
  const addTypes: string[] = [];
  const addRules: number[] = [];
  const planned = ids.map((id) => ({
    id,
    changes: planTaggings(forThing, matchedBy.get(id) ?? empty, undecided.get(id) ?? empty, existingBy.get(id) ?? [], excludedBy.get(id) ?? empty),
  }));
  // The things whose tags change are locked first, in id order (FOR KEY SHARE, the lock the
  // taggings' insert trigger takes): a delete of one under way (Delete Transactions, a budget
  // item's) is waited for, and its changes are then dropped, where the insert was refused
  // (23503, a 500). Taken before any tag comes off, so the delete never waits for a tag this
  // took off while this waits for the thing it holds (a deadlock).
  const changing = planned
    .filter(({ changes }) => changes.remove.length + changes.rewrite.length + changes.add.length > 0)
    .map(({ id }) => id);
  const locked = new Set(await lockRowsForReference(taggable, changing));
  for (const { id, changes } of planned) {
    if (!locked.has(id)) continue;
    remove.push(...changes.remove);
    for (const r of changes.rewrite) {
      rewriteIds.push(r.id);
      rewriteTypes.push(r.type);
      rewriteRules.push(r.tagRuleId);
    }
    for (const a of changes.add) {
      addIds.push(id);
      addTags.push(a.tagId);
      addTypes.push(a.type);
      addRules.push(a.tagRuleId);
    }
  }

  // Removals first: a tag of a report root comes off before another of the root goes on.
  if (remove.length > 0) {
    // Only while it is still a rule's: a person who made it theirs meanwhile keeps it.
    const removed = await sql`DELETE FROM taggings WHERE id = ANY (${remove}::int[]) AND type = ${taggingType.enum.auto}`.execute(getDb());
    counts.removed = Number(removed.numAffectedRows ?? 0);
  }
  if (rewriteIds.length > 0) {
    const rewritten = await sql`
      UPDATE taggings tg
         SET type = v.type, tag_rule_id = v.tag_rule_id
        FROM unnest(${rewriteIds}::int[], ${rewriteTypes}::text[], ${rewriteRules}::int[]) AS v(id, type, tag_rule_id)
       WHERE tg.id = v.id AND tg.type = ${taggingType.enum.auto}
    `.execute(getDb());
    counts.rewritten = Number(rewritten.numAffectedRows ?? 0);
  }
  if (addIds.length > 0) {
    // A tagging another transaction wrote meanwhile (a person's, or another settle's) wins:
    // DO NOTHING on any unique key, the report root's included.
    const added = await sql`
      INSERT INTO taggings (tag_id, taggable_type, taggable_id, type, tag_rule_id)
      SELECT v.tag_id, ${taggable}, v.taggable_id, v.type, v.tag_rule_id
        FROM unnest(${addIds}::int[], ${addTags}::int[], ${addTypes}::text[], ${addRules}::int[]) AS v(taggable_id, tag_id, type, tag_rule_id)
       ORDER BY v.taggable_id
      ON CONFLICT DO NOTHING
    `.execute(getDb());
    counts.added = Number(added.numAffectedRows ?? 0);
  }
  return counts;
}

/** Works out again the tags of the transactions `ids`, in batches. */
export async function settleTransactions(
  ids: readonly number[],
  rules?: readonly EngineRule[],
  options: { rememberSlow?: boolean } = {}
): Promise<SettleCounts> {
  const active = rules ?? (await readActiveRules());
  const counts = emptyCounts();
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += BATCH_SIZE) {
    const batch = sorted.slice(i, i + BATCH_SIZE);
    const { hits, undecided } = await regexOutcomes(active, batch, { rememberSlow: options.rememberSlow ?? true });
    const matches = await matchTransactions(active, batch, hits);
    addCounts(counts, await applyMatches('transaction', active, batch, matches, undecided));
    addCounts(counts, await applyCategories(active, batch, matches, undecided));
  }
  return counts;
}

/**
 * Locks the category rows (transaction_categories) of the transactions `ids` that there are, FOR
 * UPDATE, in transaction order: every write of several transactions' categories takes them so,
 * before it writes any (the engine's settle, a rule's matches put in its category, a category's
 * delete or move). A delete takes rows in the table's order, and an insert of a row may wait for
 * another's insert of it: one writer holding a higher transaction's row while it inserted a lower
 * one, and another the other way round, deadlocked. Locked first, whole, the one that waits holds
 * none the other needs.
 */
export async function lockCategoryRowsOf(ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  await sql`
    SELECT tc.id FROM transaction_categories tc
     WHERE tc.transaction_id = ANY (${[...ids]}::int[])
     ORDER BY tc.transaction_id
       FOR UPDATE
  `.execute(getDb());
}

/**
 * Writes the categories the category rules give the transactions `ids`: in the tenant's order,
 * the first that matches gives its category (a one-way rule's as the person's, manual; a two-way
 * rule's auto, kept in step); a person's (manual) is never touched; with none that matches, a
 * rule's goes and the budget item's category stands (transaction_categories has no row). A rule
 * that couldn't tell (a regex out of time, or past the cap), before any that matched, leaves the
 * category as it is.
 */
async function applyCategories(
  rules: readonly EngineRule[],
  ids: readonly number[],
  matches: ReadonlyArray<{ id: number; rule_id: number }>,
  undecided: ReadonlyMap<number, ReadonlySet<number>>
): Promise<SettleCounts> {
  const counts = emptyCounts();
  const categoryRules = rules.filter((rule) => rule.categoryId !== null);
  if (ids.length === 0) return counts;
  const existing = await sql<{ id: number; transaction_id: number; category_id: number; type: string; tag_rule_id: number | null }>`
    SELECT tc.id, tc.transaction_id, tc.category_id, tc.type, tc.tag_rule_id
      FROM transaction_categories tc
     WHERE tc.transaction_id = ANY (${ids}::int[])
  `.execute(getDb());
  if (categoryRules.length === 0 && existing.rows.every((row) => row.type === taggingType.enum.manual)) return counts;
  const existingBy = new Map(existing.rows.map((row) => [row.transaction_id, row]));
  const matchedBy = new Map<number, Set<number>>();
  for (const m of matches) {
    const set = matchedBy.get(m.id) ?? new Set<number>();
    set.add(m.rule_id);
    matchedBy.set(m.id, set);
  }
  const remove: number[] = [];
  const removeFrom: number[] = [];
  const setIds: number[] = [];
  const setCategories: number[] = [];
  const setTypes: string[] = [];
  const setRules: number[] = [];
  for (const id of ids) {
    const current = existingBy.get(id);
    if (current?.type === taggingType.enum.manual) continue;
    let wanted: EngineRule | null = null;
    let keep = false;
    for (const rule of categoryRules) {
      if (undecided.get(id)?.has(rule.id)) {
        keep = true;
        break;
      }
      if (matchedBy.get(id)?.has(rule.id)) {
        wanted = rule;
        break;
      }
    }
    if (keep) continue;
    if (!wanted) {
      if (current) {
        remove.push(current.id);
        removeFrom.push(id);
      }
      continue;
    }
    const type = wanted.mode === tagRuleMode.enum.one_way ? taggingType.enum.manual : taggingType.enum.auto;
    if (current && current.category_id === wanted.categoryId && current.tag_rule_id === wanted.id && current.type === type) continue;
    setIds.push(id);
    setCategories.push(wanted.categoryId ?? 0);
    setTypes.push(type);
    setRules.push(wanted.id);
  }
  // The transactions whose category changes are locked first, in id order (FOR KEY SHARE, as
  // the insert's foreign key check would): a delete of one under way is waited for, and its
  // change dropped, where the insert was refused (23503, a 500). Taken before any row goes, so a
  // delete never waits for a row this took off while this waits for the transaction it holds.
  const locked = new Set(await lockRowsForReference('transaction', [...removeFrom, ...setIds]));
  const removeLocked = remove.filter((_, i) => locked.has(removeFrom[i] ?? 0));
  const setKept = setIds.map((id) => locked.has(id));
  const pick = <T>(values: readonly T[]) => values.filter((_, i) => setKept[i]);
  // Then their category rows, before any is written (lockCategoryRowsOf).
  await lockCategoryRowsOf([...removeFrom.filter((id) => locked.has(id)), ...pick(setIds)]);
  if (removeLocked.length > 0) {
    // Only while it is still a rule's: a person who set one meanwhile keeps it.
    const removed = await sql`
      DELETE FROM transaction_categories WHERE id = ANY (${removeLocked}::int[]) AND type = ${taggingType.enum.auto}
    `.execute(getDb());
    counts.removed += Number(removed.numAffectedRows ?? 0);
  }
  if (setKept.some(Boolean)) {
    const written = await sql`
      INSERT INTO transaction_categories (transaction_id, category_id, type, tag_rule_id)
      SELECT v.transaction_id, v.category_id, v.type, v.tag_rule_id
        FROM unnest(${pick(setIds)}::int[], ${pick(setCategories)}::int[], ${pick(setTypes)}::text[], ${pick(setRules)}::int[])
             AS v(transaction_id, category_id, type, tag_rule_id)
       ORDER BY v.transaction_id
      ON CONFLICT (tenant_id, transaction_id)
      DO UPDATE SET category_id = EXCLUDED.category_id, type = EXCLUDED.type, tag_rule_id = EXCLUDED.tag_rule_id
       WHERE transaction_categories.type = ${taggingType.enum.auto}
    `.execute(getDb());
    counts.added += Number(written.numAffectedRows ?? 0);
  }
  return counts;
}

/** Works out again the tags of the budget items `ids`, and of every transaction filed under them. */
export async function settleBudgetItems(ids: readonly number[], rules?: readonly EngineRule[]): Promise<SettleCounts> {
  const active = rules ?? (await readActiveRules());
  const counts = emptyCounts();
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += BATCH_SIZE) {
    const batch = sorted.slice(i, i + BATCH_SIZE);
    const matches = await matchBudgetItems(active, batch);
    addCounts(counts, await applyMatches('budget_item', active, batch, matches, new Map()));
  }
  if (sorted.length > 0) {
    const filed = await sql<{ id: number }>`
      SELECT t.id FROM transactions t WHERE t.budget_item_id = ANY (${sorted}::int[]) ORDER BY t.id
    `.execute(getDb());
    addCounts(counts, await settleTransactions(filed.rows.map((row) => row.id), active));
  }
  return counts;
}

/**
 * Works out again every tag the rules give in the ledger: after a rule is written, reordered,
 * turned on or off or deleted, or a tag moves in or out of a report root. Every budget item and
 * transaction, in id order, in batches; besides them, only the taggings that are auto.
 */
export async function settleTenant(): Promise<SettleCounts> {
  const rules = await readActiveRules();
  const counts = emptyCounts();
  const items = await sql<{ id: number }>`SELECT id FROM budget_items ORDER BY id`.execute(getDb());
  for (let i = 0; i < items.rows.length; i += BATCH_SIZE) {
    const batch = items.rows.slice(i, i + BATCH_SIZE).map((row) => row.id);
    addCounts(counts, await applyMatches('budget_item', rules, batch, await matchBudgetItems(rules, batch), new Map()));
  }
  let after = 0;
  for (;;) {
    const page = await sql<{ id: number }>`
      SELECT id FROM transactions WHERE id > ${after} ORDER BY id LIMIT ${BATCH_SIZE}
    `.execute(getDb());
    if (page.rows.length === 0) break;
    const ids = page.rows.map((row) => row.id);
    addCounts(counts, await settleTransactions(ids, rules));
    after = ids[ids.length - 1] ?? after;
  }
  logger.info({ ...counts, rules: rules.length }, 'Tag rules applied across the tenant');
  return counts;
}

/** A rule of `conditions` alone, to ask what they match. */
function conditionsRule(appliesTo: TagRuleAppliesTo, conditions: StoredGroup): EngineRule {
  return { id: 0, tagId: 0, categoryId: null, rootId: null, mode: 'two_way', appliesTo, conditions, regexLeaves: regexLeavesOf(conditions) };
}

/**
 * Which of the transactions `ids` the conditions (of a transactions rule) match now, in id order:
 * never a split parent, nor one a regex couldn't tell about (the rule wouldn't give it anything).
 * A preview, a review: a slow pattern isn't put on the skip list.
 */
export async function transactionsMatching(conditions: StoredGroup, ids: readonly number[]): Promise<number[]> {
  const rule = conditionsRule(tagRuleAppliesTo.enum.transactions, conditions);
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  const matching: number[] = [];
  for (let i = 0; i < sorted.length; i += BATCH_SIZE) {
    const batch = sorted.slice(i, i + BATCH_SIZE);
    const { hits, undecided } = await regexOutcomes([rule], batch, { rememberSlow: false });
    for (const m of await matchTransactions([rule], batch, hits)) if (!undecided.has(m.id)) matching.push(m.id);
  }
  return matching.sort((a, b) => a - b);
}

/** What the conditions match now: transactions (and for a budget_items rule, budget items). */
export async function matchingNow(
  appliesTo: TagRuleAppliesTo,
  conditions: StoredGroup
): Promise<{ transactionIds: number[]; budgetItemIds: number[] }> {
  const rule = conditionsRule(appliesTo, conditions);
  const transactionIds: number[] = [];
  let after = 0;
  for (;;) {
    const page = await sql<{ id: number }>`
      SELECT id FROM transactions WHERE id > ${after} ORDER BY id LIMIT ${BATCH_SIZE}
    `.execute(getDb());
    if (page.rows.length === 0) break;
    const ids = page.rows.map((row) => row.id);
    // A preview reports; it doesn't put a slow pattern on the skip list.
    const { hits, undecided } = await regexOutcomes([rule], ids, { rememberSlow: false });
    // What a regex couldn't tell isn't counted: the rule wouldn't tag it.
    for (const m of await matchTransactions([rule], ids, hits)) if (!undecided.has(m.id)) transactionIds.push(m.id);
    after = ids[ids.length - 1] ?? after;
  }
  let budgetItemIds: number[] = [];
  if (appliesTo === tagRuleAppliesTo.enum.budget_items) {
    const items = await sql<{ id: number }>`SELECT id FROM budget_items ORDER BY id`.execute(getDb());
    budgetItemIds = (await matchBudgetItems([rule], items.rows.map((row) => row.id))).map((m) => m.id);
  }
  return { transactionIds, budgetItemIds };
}
