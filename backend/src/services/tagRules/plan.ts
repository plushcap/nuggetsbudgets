import { taggingType, tagRuleMode, type TagRuleMode } from '@nuggets/shared';

/**
 * What the rules mean for one thing's tags: the pure part of the engine, given what the rules
 * matched, the thing's taggings and the tags a person took off it.
 *
 * - The rules are tried in the ledger's order. Inside a report root a thing has one tag: the
 *   first matching rule's, unless a manual tag of the root is there already (a person's, or a
 *   one-way rule's), which wins. Outside report roots every matching rule's tag.
 * - A tag a person took off (an exclusion) isn't given back; the next rule of its root may give
 *   another.
 * - A two-way rule's tag is an auto tagging, kept while some rule still gives it and removed
 *   when none does. A one-way rule's is a manual tagging, which no rule removes; a one-way rule
 *   matching an auto tagging of its tag makes it manual (it stays from now on), even when a
 *   two-way rule gives the same tag first.
 * - A manual tagging is never touched. An undecided rule (a regex that didn't finish) keeps the
 *   tagging it gave and adds none.
 */

export interface PlanRule {
  id: number;
  tagId: number;
  /** The report root the tag is under, or null. */
  rootId: number | null;
  mode: TagRuleMode;
}

export interface PlanTagging {
  id: number;
  tagId: number;
  type: string | null;
  tagRuleId: number | null;
  rootId: number | null;
}

export interface PlanChanges {
  /** Taggings to delete. */
  remove: number[];
  /** Taggings to rewrite: their type and rule. */
  rewrite: Array<{ id: number; type: 'auto' | 'manual'; tagRuleId: number }>;
  /** Taggings to add. */
  add: Array<{ tagId: number; type: 'auto' | 'manual'; tagRuleId: number }>;
}

/**
 * The changes to one thing's taggings. `rules` is every active rule in order; `matched` and
 * `undecided` the ids of those that matched it, or couldn't tell.
 */
export function planTaggings(
  rules: readonly PlanRule[],
  matched: ReadonlySet<number>,
  undecided: ReadonlySet<number>,
  existing: readonly PlanTagging[],
  excluded: ReadonlySet<number>
): PlanChanges {
  const manualTags = new Set<number>();
  const rootsTaken = new Set<number>();
  const autoByTag = new Map<number, PlanTagging>();
  for (const tagging of existing) {
    if (tagging.type === taggingType.enum.auto) {
      autoByTag.set(tagging.tagId, tagging);
    } else {
      manualTags.add(tagging.tagId);
      if (tagging.rootId !== null) rootsTaken.add(tagging.rootId);
    }
  }

  const wanted = new Map<number, PlanRule>();
  for (const rule of rules) {
    // Undecided (a regex that didn't finish, whatever the rest of the rule says: under a "not"
    // it would read as a match): as it was. Its tag stays if it was this rule's, and isn't added.
    const isUndecided = undecided.has(rule.id);
    const isMatch = !isUndecided && matched.has(rule.id);
    const keeps = isUndecided && autoByTag.get(rule.tagId)?.tagRuleId === rule.id;
    if (!isMatch && !keeps) continue;
    if (excluded.has(rule.tagId)) continue;
    if (rule.rootId !== null) {
      if (rootsTaken.has(rule.rootId)) continue;
      rootsTaken.add(rule.rootId);
    }
    // One tagging a tag: the first rule's, unless a later one-way rule (outside a root: inside
    // one only the first rule gives its tag) matched too, whose tag stays from now on.
    const first = wanted.get(rule.tagId);
    if (!first || (first.mode !== tagRuleMode.enum.one_way && rule.mode === tagRuleMode.enum.one_way && isMatch)) {
      wanted.set(rule.tagId, rule);
    }
  }

  const changes: PlanChanges = { remove: [], rewrite: [], add: [] };
  for (const [tagId, rule] of wanted) {
    if (manualTags.has(tagId)) continue;
    const auto = autoByTag.get(tagId);
    const type = rule.mode === tagRuleMode.enum.one_way ? taggingType.enum.manual : taggingType.enum.auto;
    if (!auto) {
      changes.add.push({ tagId, type, tagRuleId: rule.id });
    } else if (type === taggingType.enum.manual || auto.tagRuleId !== rule.id) {
      changes.rewrite.push({ id: auto.id, type, tagRuleId: rule.id });
    }
  }
  for (const [tagId, auto] of autoByTag) {
    if (!wanted.has(tagId)) changes.remove.push(auto.id);
  }
  return changes;
}
