/**
 * Helpers for the options of a fixed list (@nuggets/shared's vocabulary.ts). A page builds a
 * list's options from its shared constant and shows its label map, so what it sends is the
 * list's own value (src/__tests__/vocabularyValues.test.ts checks).
 */
import {
  TRANSACTION_TYPES,
  TRANSACTION_TYPE_LABELS,
  pairTransactionType,
  singleTransactionType,
  type PairTransactionType,
  type TransactionType,
  transactionType,
} from '@nuggets/shared';

/** The transaction types in the order the pickers show them: the commonest, expense, first. */
export const TRANSACTION_TYPE_OPTIONS: readonly TransactionType[] = [
  'expense',
  ...TRANSACTION_TYPES.filter((type) => type !== transactionType.enum.expense),
];

/**
 * The types a transaction is written with on its own (Add transaction, the edit of one that is
 * no pair's side), in the pickers' order: every type but a savings move, which is only ever made
 * as a pair, with the transfer form (the server refuses one on its own, 400 SAVINGS_MOVE_PAIR_ONLY).
 */
export const SINGLE_TRANSACTION_TYPE_OPTIONS: readonly TransactionType[] = TRANSACTION_TYPE_OPTIONS.filter((type) =>
  (singleTransactionType.options as readonly string[]).includes(type),
);

/**
 * The types the two sides of a linked pair have, in the order the transfer form's switch and a
 * side's type picker show them: the plain transfer first, then a payment toward a card or a
 * loan, then a savings move (whose one side may count in the budget).
 */
export const PAIR_TRANSACTION_TYPE_OPTIONS: readonly PairTransactionType[] = [
  pairTransactionType.enum.transfer,
  pairTransactionType.enum.payment,
  pairTransactionType.enum['savings move'],
];

/**
 * A vocabulary's label as a page words everything else, in sentence case: "Needs Review" is
 * "Needs review", "Starting Balance" is "Starting balance", "Savings Move" is "Savings move".
 */
export const sentence = (label: string): string => label.charAt(0) + label.slice(1).toLowerCase();

/** A vocabulary's labels in sentence case, for a select to name a value outside its options by. */
export const sentenceLabels = (labels: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(labels).map(([value, label]) => [value, sentence(label)]));

/** A transaction type's label in sentence case ("Savings move"), as the transaction's page and the transfer form say it. */
export const transactionTypeSentence = (type: TransactionType): string => sentence(TRANSACTION_TYPE_LABELS[type]);

/**
 * A pair's kind in a word or two, for a sentence about one side of it ("this savings move"); a
 * side whose type is no pair's (a value from before) reads as a transfer.
 */
export const pairWord = (type: string | null | undefined): string =>
  type === transactionType.enum.payment ? 'payment' : type === transactionType.enum['savings move'] ? 'savings move' : 'transfer';

/**
 * `value` when it is one of `list`'s values, else undefined: for a value read from outside the
 * code (a URL's query), which a cast would let through in any spelling.
 */
export function oneOf<Value extends string>(list: readonly Value[], value: string | null | undefined): Value | undefined {
  return value !== null && value !== undefined && (list as readonly string[]).includes(value) ? (value as Value) : undefined;
}
