import { describe, it, expect } from 'vitest';
import { ACCOUNT_GROUPS, ACCOUNT_TYPES, ASSET_TYPES, accountCreateSchema, accountGroup, accountType, assetType } from '@nuggets/shared';
import {
  ACCOUNT_GROUP_CHOICES,
  ACCOUNT_KINDS,
  ACCOUNT_KIND_SECTIONS,
  accountKindOf,
  groupAfterKindChange,
  groupFollowsKind,
  groupIsChosen,
  kindKey,
  storedKindLabel,
} from '../accountKinds';

/**
 * The one "Type" picker stands for three columns. These hold it to the shared lists: every
 * value the server takes can still be chosen, and every choice is one it takes.
 */
describe('the account Type picker', () => {
  it('reaches every account type, and both classes', () => {
    expect(new Set(ACCOUNT_KINDS.map((kind) => kind.account_type))).toEqual(new Set(ACCOUNT_TYPES));
    expect(new Set(ACCOUNT_KINDS.map((kind) => kind.type))).toEqual(new Set(ASSET_TYPES));
  });

  // The form it replaced offered six types for an asset and five for a liability ('other' in both).
  it('lists each class and type the three-field form offered, once', () => {
    const { Asset, Liability } = assetType.enum;
    const types = accountType.enum;
    const offered = [
      ...[types.checking, types.savings, types.investment, types.business, types.cash, types.other].map((type) => kindKey(Asset, type)),
      ...[types.credit_card, types.loan, types.mortgage, types.line_of_credit, types.other].map((type) => kindKey(Liability, type)),
    ];
    expect(ACCOUNT_KINDS.map((kind) => kind.key).sort()).toEqual([...offered].sort());
    expect(new Set(ACCOUNT_KINDS.map((kind) => kind.label)).size).toBe(ACCOUNT_KINDS.length);
    expect(ACCOUNT_KIND_SECTIONS.flatMap((section) => section.kinds)).toEqual(ACCOUNT_KINDS);
  });

  it('with the group under "More", reaches every group but the older spelling of the credit-card one', () => {
    expect([...ACCOUNT_GROUP_CHOICES, accountGroup.enum['credit cards'], accountGroup.enum.other].sort()).toEqual([...ACCOUNT_GROUPS].sort());
    // 'other' doesn't last an update (mappedAccountGroup), so it isn't offered.
    expect(ACCOUNT_GROUP_CHOICES).not.toContain(accountGroup.enum.other);
  });

  // An update files an account saved with the group 'other' under another (the server's
  // mappedAccountGroup): a type whose own group it was would move at the account's next save.
  it("gives no type the group 'other' as its own", () => {
    expect(ACCOUNT_KINDS.filter((kind) => kind.account_group === accountGroup.enum.other)).toEqual([]);
    expect(accountKindOf('Asset', 'other')?.account_group).toBe('cash');
    expect(accountKindOf('Liability', 'other')?.account_group).toBe('loans');
  });

  it('makes only accounts the server accepts: every choice, in every group', () => {
    for (const kind of ACCOUNT_KINDS) {
      for (const group of [kind.account_group, ...ACCOUNT_GROUP_CHOICES]) {
        const parsed = accountCreateSchema.safeParse({ name: 'An account', type: kind.type, account_type: kind.account_type, account_group: group });
        expect(parsed.success, `${kind.label} in ${group}`).toBe(true);
        expect(parsed.data).toMatchObject({ type: kind.type, account_type: kind.account_type, account_group: group });
      }
    }
  });

  it('finds the choice for a class and type, and none for a pair it does not list', () => {
    expect(accountKindOf('Liability', 'credit_card')?.label).toBe('Credit card');
    expect(accountKindOf('Asset', 'other')?.label).toBe('Other asset');
    expect(accountKindOf('Liability', 'other')?.label).toBe('Other liability');
    expect(accountKindOf('Asset', 'credit_card')).toBeUndefined();
    expect(accountKindOf('Asset', 'Checking')).toBeUndefined();
  });

  it('names a stored pair it does not list by what it is', () => {
    expect(storedKindLabel('Asset', 'credit_card')).toBe('Credit Card · Asset');
    expect(storedKindLabel('Asset', 'Checking')).toBe('Checking (legacy value) · Asset');
    expect(storedKindLabel('asset', 'constructor')).toBe('constructor (legacy value) · asset (legacy value)');
  });
});

describe('the group, as the type changes', () => {
  const card = accountKindOf('Liability', 'credit_card')!;

  it('follows the type while nobody chose another, and keeps one someone chose', () => {
    expect(groupAfterKindChange('cash', false, card)).toBe('credit_cards');
    expect(groupAfterKindChange('Banking', false, card)).toBe('credit_cards');
    expect(groupAfterKindChange('investments', true, card)).toBe('investments');
  });

  it("counts a group as chosen when it is another than the type's own", () => {
    expect(groupIsChosen('Asset', 'savings', 'investments')).toBe(true);
    expect(groupIsChosen('Asset', 'savings', 'cash')).toBe(false);
    // The older spelling is the credit-card group too.
    expect(groupIsChosen('Liability', 'credit_card', 'credit cards')).toBe(false);
    expect(groupIsChosen('Asset', 'Checking', 'cash')).toBe(true);
  });

  it('says whether an account sits in its type’s own group', () => {
    expect(groupFollowsKind('Asset', 'savings', 'cash')).toBe(true);
    expect(groupFollowsKind('Liability', 'credit_card', 'credit cards')).toBe(true);
    expect(groupFollowsKind('Asset', 'savings', 'investments')).toBe(false);
    expect(groupFollowsKind('Asset', 'Checking', 'cash')).toBe(false);
  });
});
