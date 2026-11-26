import { describe, it, expect } from 'vitest';
import { TAG_RULE_MAX_LEAVES, tagRuleGroupResponseSchema } from '@nuggets/shared';
import {
  checkDraft,
  conditionsForWrite,
  draftFromConditions,
  draftReducer,
  draftToConditions,
  leavesOf,
  leavesOutside,
  mayAddCondition,
  mayNest,
  newGroup,
  newLeaf,
  startingConditions,
  type DraftAmountLeaf,
  type DraftGroup,
  type DraftReferenceLeaf,
  type DraftTextLeaf,
} from '../ruleDraft';
import { describeGroup } from '../ruleText';

const MERCHANT = '0190a000-0021-7000-8000-000000000001';
const ITEM = '0190a000-0024-7000-8000-000000000002';
const CATEGORY = '0190a000-0023-7000-8000-000000000003';

const text = (value: string, extra: Partial<DraftTextLeaf> = {}): DraftTextLeaf => ({ ...(newLeaf('description') as DraftTextLeaf), text: value, ...extra });
const merchant = (uuids: string[], extra: Partial<DraftReferenceLeaf> = {}): DraftReferenceLeaf => ({
  ...(newLeaf('merchant') as DraftReferenceLeaf),
  uuids,
  ...extra,
});
const amount = (extra: Partial<DraftAmountLeaf>): DraftAmountLeaf => ({ ...(newLeaf('amount') as DraftAmountLeaf), ...extra });

describe('the draft tree', () => {
  it('starts empty, or from the row a page named', () => {
    expect(startingConditions().conditions).toEqual([]);
    const fromItem = startingConditions({ field: 'budget_item', uuid: ITEM });
    expect(draftToConditions(fromItem)).toEqual({
      field: 'group',
      not: false,
      match: 'all',
      conditions: [{ field: 'budget_item', not: false, uuids: [ITEM], subcategories: true }],
    });
  });

  it('adds conditions and groups, replaces one, and takes one out', () => {
    let root = newGroup();
    root = draftReducer(root, { type: 'addLeaf', groupKey: root.key, field: 'description' });
    root = draftReducer(root, { type: 'addGroup', groupKey: root.key, field: 'amount' });
    expect(root.conditions.map((child) => child.field)).toEqual(['description', 'group']);
    const nested = root.conditions[1] as DraftGroup;
    expect(nested.conditions.map((child) => child.field)).toEqual(['amount']);

    const leaf = root.conditions[0] as DraftTextLeaf;
    root = draftReducer(root, { type: 'replace', node: { ...leaf, text: 'coffee', not: true } });
    expect(root.conditions[0]).toMatchObject({ text: 'coffee', not: true });

    root = draftReducer(root, { type: 'replace', node: { ...nested, match: 'any' } });
    expect((root.conditions[1] as DraftGroup).match).toBe('any');

    // Taking out a group's last condition takes the group out with it; the top group stays.
    const nestedLeaf = (root.conditions[1] as DraftGroup).conditions[0]!;
    root = draftReducer(root, { type: 'remove', key: nestedLeaf.key });
    expect(root.conditions.map((child) => child.field)).toEqual(['description']);
    root = draftReducer(root, { type: 'remove', key: root.conditions[0]!.key });
    expect(root.conditions).toEqual([]);
  });

  it('drops the conditions a budget items rule can’t compare, and the groups they leave empty', () => {
    const category = { ...(newLeaf('category') as DraftReferenceLeaf), uuids: [CATEGORY] };
    let root = newGroup([merchant([MERCHANT]), category, newGroup([text('x')])]);
    expect(leavesOutside(root, 'budget_items').map((leaf) => leaf.field)).toEqual(['merchant', 'description']);
    expect(leavesOutside(root, 'transactions')).toEqual([]);
    root = draftReducer(root, { type: 'keepFields', keep: ['budget_item', 'category'] });
    expect(root.conditions).toEqual([category]);
  });

  it('nests up to the depth limit and takes up to the leaf limit', () => {
    expect([1, 2, 3].map(mayNest)).toEqual([true, true, false]);
    const full = newGroup(Array.from({ length: TAG_RULE_MAX_LEAVES }, () => text('a')));
    expect(mayAddCondition(full)).toBe(false);
    expect(mayAddCondition(newGroup([text('a')]))).toBe(true);
  });

  it('reads a saved rule’s conditions, deleted rows counted, and writes back the rows still there', () => {
    const saved = tagRuleGroupResponseSchema.parse({
      field: 'group',
      not: true,
      match: 'any',
      conditions: [
        {
          field: 'merchant',
          not: false,
          uuids: [MERCHANT],
          references: [{ uuid: MERCHANT, name: 'Costco' }, { uuid: null, name: null }],
          subcategories: true,
        },
        { field: 'amount', not: false, direction: 'spending', min: '10.50', max: null },
        { field: 'group', not: false, match: 'all', conditions: [{ field: 'description', not: true, method: 'regex', text: '^atm' }] },
      ],
    });
    const draft = draftFromConditions(saved);
    expect(draft).toMatchObject({ not: true, match: 'any' });
    expect(draft.conditions[0]).toMatchObject({ uuids: [MERCHANT], deleted: 1, names: { [MERCHANT]: 'Costco' } });
    expect(draft.conditions[1]).toMatchObject({ min: 10.5, max: null });
    expect(conditionsForWrite(saved)).toEqual({
      field: 'group',
      not: true,
      match: 'any',
      conditions: [
        { field: 'merchant', not: false, uuids: [MERCHANT], subcategories: true },
        { field: 'amount', not: false, direction: 'spending', min: '10.50', max: null },
        { field: 'group', not: false, match: 'all', conditions: [{ field: 'description', not: true, method: 'regex', text: '^atm' }] },
      ],
    });
    expect(describeGroup(saved)).toBe(
      'None of: Merchant is Costco or a deleted merchant; Amount is money out of at least $10.50; (Description does not match the pattern “^atm”)',
    );
  });
});

describe('checking a draft', () => {
  it('says what isn’t finished, marked as unfinished, and has no test body', () => {
    const empty = checkDraft(newGroup(), 'transactions');
    expect(empty.tree).toEqual({ message: 'Add a condition', incomplete: true });
    expect(empty.test).toBeNull();

    const leaf = merchant([]);
    const blank = text('  ');
    const check = checkDraft(newGroup([leaf, blank]), 'transactions');
    expect(check.nodes.get(leaf.key)).toEqual({ message: 'Choose at least one merchant', incomplete: true });
    expect(check.nodes.get(blank.key)).toEqual({ message: 'Enter the text to look for', incomplete: true });
    expect(check.tree).toBeNull();
    expect(check.test).toBeNull();
  });

  it('marks at each condition what the server would refuse', () => {
    const deleted = merchant([MERCHANT], { deleted: 2 });
    const backwards = amount({ min: 50, max: 10 });
    const unreadable = amount({ minUnreadable: true });
    const pattern = text('(a+)+', { method: 'regex' });
    const negative = amount({ min: -5 });
    const check = checkDraft(newGroup([deleted, backwards, unreadable, pattern, negative]), 'transactions');
    expect(check.nodes.get(deleted.key)?.message).toBe('Remove the deleted merchants first');
    expect(check.nodes.get(backwards.key)?.message).toBe('The smallest amount is more than the largest');
    expect(check.nodes.get(unreadable.key)?.message).toBe('Enter an amount, or leave the box empty');
    expect(check.nodes.get(pattern.key)?.incomplete).toBe(false);
    expect(check.nodes.get(negative.key)?.message).toMatch(/no sign/);
    expect(check.test).toBeNull();
  });

  it('marks an unfinished condition a budget items rule can’t compare for its field, at the condition', () => {
    const leaf = merchant([]);
    const blank = text('');
    const check = checkDraft(newGroup([leaf, blank]), 'budget_items');
    const outside = { message: 'A rule for budget items compares only budget items and categories', incomplete: false };
    expect(check.nodes.get(leaf.key)).toEqual(outside);
    expect(check.nodes.get(blank.key)).toEqual(outside);
    expect(check.tree).toBeNull();
  });

  it('checks a text as the server reads it: as typed, spaces at its ends included', () => {
    // 'AMZN\\ ' is a pattern that ends in an escaped space: as typed, it is a fine one.
    const escapedSpace = text('AMZN\\ ', { method: 'regex' });
    expect(checkDraft(newGroup([escapedSpace]), 'transactions').test).not.toBeNull();
    // 200 characters is as long as a pattern may be, its spaces counted.
    const long = text(`${'a'.repeat(200)} `, { method: 'regex' });
    expect(checkDraft(newGroup([long]), 'transactions').test).toBeNull();
    const blank = text('   ');
    expect(checkDraft(newGroup([blank]), 'transactions').nodes.get(blank.key)?.message).toBe('Enter the text to look for');
  });

  it('names more than one deleted category, and an amount too large or with a sign', () => {
    const categories = { ...(newLeaf('category') as DraftReferenceLeaf), uuids: [CATEGORY], deleted: 2 };
    const large = amount({ max: 12_345_678_901 });
    const check = checkDraft(newGroup([categories, large, amount({ min: -1 })]), 'transactions');
    expect(check.nodes.get(categories.key)?.message).toBe('Remove the deleted categories first');
    expect(check.nodes.get(large.key)?.message).toBe('An amount here is at most 9,999,999,999.99');
    expect([...check.nodes.values()].map((problem) => problem.message)).toContain('An amount here has no sign: choose Money out or Money in instead');
  });

  it('marks the conditions a budget items rule can’t compare', () => {
    const leaf = merchant([MERCHANT]);
    const check = checkDraft(newGroup([leaf]), 'budget_items');
    expect(check.nodes.get(leaf.key)).toEqual({ message: 'A rule for budget items compares only budget items and categories', incomplete: false });
    expect(check.test).toBeNull();
  });

  it('gives the test body once the server would take the conditions', () => {
    const root = newGroup([merchant([MERCHANT]), newGroup([text(' coffee '), amount({ max: 20 })])]);
    const check = checkDraft(root, 'transactions');
    expect(check.nodes.size).toBe(0);
    expect(check.test).toEqual({
      applies_to: 'transactions',
      conditions: {
        field: 'group',
        not: false,
        match: 'all',
        conditions: [
          { field: 'merchant', not: false, uuids: [MERCHANT], subcategories: true },
          {
            field: 'group',
            not: false,
            match: 'all',
            conditions: [
              { field: 'description', not: false, method: 'contains', text: ' coffee ' },
              { field: 'amount', not: false, direction: 'spending', min: null, max: '20.00' },
            ],
          },
        ],
      },
    });
    expect(leavesOf(root)).toHaveLength(3);
  });

  it('says so of a tree too deep, at the tree', () => {
    const deepest = newGroup([newGroup([newGroup([text('a')])])]);
    const check = checkDraft(newGroup([deepest]), 'transactions');
    expect(check.tree?.message).toBe('Groups can be nested at most 3 deep');
    expect(check.test).toBeNull();
  });
});
