import {
  ACCOUNT_GROUPS,
  ACCOUNT_TYPE_LABELS,
  ASSET_TYPE_LABELS,
  accountGroup,
  accountType,
  assetType,
  type AccountGroup,
  type AccountType,
  type AssetType,
} from '@nuggets/shared';

/**
 * The account forms' one "Type" picker.
 *
 * An account is classified by three columns: `type` (an asset or a liability), `account_type`
 * (checking, credit card, …) and `account_group` (the section of the Accounts list it sits
 * under). The forms used to ask for each; nearly always the second decides the other two, so
 * they ask one question, and each answer here sets all three. This table is the only place
 * that says which: the forms, and the tests that every value of the three lists is reachable
 * and every choice is one the server accepts, read it.
 *
 * The group stays a field of its own under "More", for the account that belongs in another
 * section (a savings account kept with the investments): it follows the type until someone
 * chooses otherwise (`groupAfterKindChange`).
 */
export interface AccountKind {
  /** The picker's value for it: its class and account type (`kindKey`). */
  key: string;
  /** As the picker names it. */
  label: string;
  /** accounts.type */
  type: AssetType;
  /** accounts.account_type */
  account_type: AccountType;
  /** accounts.account_group: the group the type goes in unless another is chosen. */
  account_group: AccountGroup;
}

/** The picker's value for a class and an account type. They are stored values, so any text. */
export const kindKey = (type: string, accountTypeValue: string): string => `${type}:${accountTypeValue}`;

const kind = (label: string, type: AssetType, account_type: AccountType, account_group: AccountGroup): AccountKind => ({
  key: kindKey(type, account_type),
  label,
  type,
  account_type,
  account_group,
});

const { Asset, Liability } = assetType.enum;
const types = accountType.enum;
const groups = accountGroup.enum;

/** The picker's choices, in its sections, in the order shown. */
export const ACCOUNT_KIND_SECTIONS: readonly { label: string; kinds: readonly AccountKind[] }[] = [
  {
    label: 'Cash and banking',
    kinds: [
      kind('Checking', Asset, types.checking, groups.cash),
      kind('Savings', Asset, types.savings, groups.cash),
      kind('Cash', Asset, types.cash, groups.cash),
      kind('Business', Asset, types.business, groups.cash),
    ],
  },
  {
    label: 'Investments',
    kinds: [kind('Investment', Asset, types.investment, groups.investments)],
  },
  {
    label: 'Credit and loans',
    kinds: [
      kind('Credit card', Liability, types.credit_card, groups.credit_cards),
      kind('Line of credit', Liability, types.line_of_credit, groups.loans),
      kind('Loan', Liability, types.loan, groups.loans),
      kind('Mortgage', Liability, types.mortgage, groups.loans),
    ],
  },
  {
    label: 'Other',
    kinds: [
      // Not the group 'other': an update files an account saved with it under another group
      // (the server's mappedAccountGroup), so the next save of the account would move it.
      kind('Other asset', Asset, types.other, groups.cash),
      kind('Other liability', Liability, types.other, groups.loans),
    ],
  },
];

export const ACCOUNT_KINDS: readonly AccountKind[] = ACCOUNT_KIND_SECTIONS.flatMap((section) => section.kinds);

/** The picker's choice for a class and an account type; none for a pair it doesn't list. */
export const accountKindOf = (type: string, accountTypeValue: string): AccountKind | undefined =>
  ACCOUNT_KINDS.find((one) => one.type === type && one.account_type === accountTypeValue);

/**
 * The groups offered under "More": today's, without
 * - the older spelling of the credit-card group ('credit cards'), which reads the same and is
 *   one section of the Accounts list;
 * - 'other', which doesn't last: an update files an account saved with it under another group
 *   (the server's mappedAccountGroup), so the account would move at its next save.
 * An account stored with either still shows and saves it (the form adds a stored value to its
 * options).
 */
export const ACCOUNT_GROUP_CHOICES: readonly AccountGroup[] = ACCOUNT_GROUPS.filter(
  (group) => group !== groups['credit cards'] && group !== groups.other,
);

/** One group in both its spellings: 'credit cards' is 'credit_cards'. */
const sameGroup = (a: string, b: string): boolean => {
  const one = (group: string) => (group === groups['credit cards'] ? groups.credit_cards : group);
  return one(a) === one(b);
};

/** Whether an account's group is the one its type goes in: nobody chose another. */
export const groupFollowsKind = (type: string, accountTypeValue: string, group: string): boolean => {
  const its = accountKindOf(type, accountTypeValue);
  return its !== undefined && sameGroup(its.account_group, group);
};

/**
 * Whether choosing `group` for an account of this class and type is a choice of the person's
 * (another group than the type's own), which later changes of type then keep. Choosing the
 * type's own group again lets the group follow the type as before.
 */
export const groupIsChosen = (type: string, accountTypeValue: string, group: string): boolean => {
  const its = accountKindOf(type, accountTypeValue);
  return its === undefined || !sameGroup(its.account_group, group);
};

/**
 * The group after the type changes to `next`: the group someone chose for the account, which
 * it keeps, or else the new type's own.
 */
export const groupAfterKindChange = (group: string, chosen: boolean, next: AccountKind): string => (chosen ? group : next.account_group);

/** `labels`' own label for `value` (not one an object inherits, like `constructor`). */
const ownLabel = (labels: Readonly<Record<string, string>>, value: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : undefined;

/**
 * How the picker names a stored class and account type it doesn't list, so the account shows
 * what it is and saves unchanged: a credit card with no class is an asset ("Credit Card ·
 * Asset"), and a type from before today's list reads "Checking (legacy value) · Asset".
 */
export const storedKindLabel = (type: string, accountTypeValue: string): string =>
  `${ownLabel(ACCOUNT_TYPE_LABELS, accountTypeValue) ?? `${accountTypeValue} (legacy value)`} · ${ownLabel(ASSET_TYPE_LABELS, type) ?? `${type} (legacy value)`}`;

/**
 * Whether an account holds investments (lots, a cost-basis method): an investment account, or one
 * kept in the Investments group. The investment pages' account pickers and the edit account page's
 * Investments tab read it.
 */
export const holdsInvestments = (account: { account_type?: string | null; account_group?: string | null }): boolean =>
  account.account_type === accountType.enum.investment || account.account_group === accountGroup.enum.investments;
