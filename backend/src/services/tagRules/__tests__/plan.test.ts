import { describe, it, expect } from 'vitest';
import { planTaggings, type PlanRule, type PlanTagging } from '../plan.js';

/**
 * What the rules mean for one thing's tags (the engine's pure part): report roots take one tag,
 * the first rule's, unless a manual tag of the root is there; outside them every rule's; an
 * exclusion is never given back; two-way tags follow the rules, one-way ones stay; an undecided
 * rule keeps what it gave.
 */
const ROOT = 100;
const rule = (id: number, tagId: number, extra: Partial<PlanRule> = {}): PlanRule => ({ id, tagId, rootId: null, mode: 'two_way', ...extra });
const auto = (id: number, tagId: number, tagRuleId: number | null, rootId: number | null = null): PlanTagging => ({ id, tagId, type: 'auto', tagRuleId, rootId });
const manual = (id: number, tagId: number, rootId: number | null = null): PlanTagging => ({ id, tagId, type: 'manual', tagRuleId: null, rootId });
const set = (...ids: number[]) => new Set(ids);
const none = set();

describe('planTaggings', () => {
  it("adds every matching rule's tag outside report roots, once each", () => {
    const rules = [rule(1, 10), rule(2, 20), rule(3, 10)];
    expect(planTaggings(rules, set(1, 2, 3), none, [], none)).toEqual({
      remove: [],
      rewrite: [],
      add: [
        { tagId: 10, type: 'auto', tagRuleId: 1 },
        { tagId: 20, type: 'auto', tagRuleId: 2 },
      ],
    });
  });

  it("gives a report root one tag, the first matching rule's", () => {
    const rules = [rule(1, 11, { rootId: ROOT }), rule(2, 12, { rootId: ROOT })];
    expect(planTaggings(rules, set(1, 2), none, [], none).add).toEqual([{ tagId: 11, type: 'auto', tagRuleId: 1 }]);
    expect(planTaggings(rules, set(2), none, [], none).add).toEqual([{ tagId: 12, type: 'auto', tagRuleId: 2 }]);
  });

  it('lets a manual tag of the root win, and takes the rules\' tag of that root off', () => {
    const rules = [rule(1, 11, { rootId: ROOT })];
    expect(planTaggings(rules, set(1), none, [manual(5, 12, ROOT)], none)).toEqual({ remove: [], rewrite: [], add: [] });
  });

  it('takes a two-way tag off when no rule gives it, and keeps a manual one', () => {
    expect(planTaggings([rule(1, 10)], none, none, [auto(5, 10, 1), manual(6, 20)], none)).toEqual({ remove: [5], rewrite: [], add: [] });
  });

  it('never gives back a tag taken off by hand; the next rule of its root may give another', () => {
    const rules = [rule(1, 11, { rootId: ROOT }), rule(2, 12, { rootId: ROOT })];
    expect(planTaggings(rules, set(1, 2), none, [], set(11)).add).toEqual([{ tagId: 12, type: 'auto', tagRuleId: 2 }]);
  });

  it('adds a one-way tag as manual, and makes a two-way tagging of the tag manual', () => {
    const rules = [rule(1, 10, { mode: 'one_way' })];
    expect(planTaggings(rules, set(1), none, [], none).add).toEqual([{ tagId: 10, type: 'manual', tagRuleId: 1 }]);
    expect(planTaggings(rules, set(1), none, [auto(5, 10, 9)], none).rewrite).toEqual([{ id: 5, type: 'manual', tagRuleId: 1 }]);
  });

  it("keeps a one-way rule's tag when a two-way rule gives the same tag first", () => {
    const rules = [rule(1, 10), rule(2, 10, { mode: 'one_way' })];
    expect(planTaggings(rules, set(1, 2), none, [], none).add).toEqual([{ tagId: 10, type: 'manual', tagRuleId: 2 }]);
    expect(planTaggings(rules, set(1, 2), none, [auto(5, 10, 1)], none).rewrite).toEqual([{ id: 5, type: 'manual', tagRuleId: 2 }]);
  });

  it('points a two-way tagging at the first rule that still gives it', () => {
    expect(planTaggings([rule(1, 10), rule(2, 10)], set(2), none, [auto(5, 10, 1)], none)).toEqual({
      remove: [],
      rewrite: [{ id: 5, type: 'auto', tagRuleId: 2 }],
      add: [],
    });
  });

  it("keeps an undecided rule's tag, adds none for it, and never reads it as a match", () => {
    const rules = [rule(1, 10), rule(2, 20)];
    // Rule 1 gave tag 10 and couldn't tell now (a regex out of time): it stays. Rule 2 matched in
    // SQL under a "not" of a regex that couldn't tell: not added.
    expect(planTaggings(rules, set(2), set(1, 2), [auto(5, 10, 1)], none)).toEqual({ remove: [], rewrite: [], add: [] });
  });
});
