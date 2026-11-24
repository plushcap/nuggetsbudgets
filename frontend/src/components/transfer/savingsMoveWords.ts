import { budgetExpenseType, type TransferBudgetSide } from '@nuggets/shared';
import { ledgerMoney } from '../LedgerMoneyFormat';

/**
 * What the transfer form says about a savings move's budget side: the signed amount that side
 * counts in the budget, and what that does under the item chosen for it.
 *
 * The side filed under a budget item counts by its pre-signed amount, as an expense or an income
 * does: the From side's is the money leaving its account (−), the To side's the money arriving
 * (+). Saving from checking files the checking side, money leaving, under an expense line
 * ("Savings"); drawing on savings files the checking side, money arriving, under an income line
 * ("From savings"). The savings account's side under the same line counts the other way round.
 */

/** What the words are about: the side, the amount entered (null until there is one), the two accounts' names. */
export interface SavingsMoveSide {
  side: TransferBudgetSide;
  amount: number | null;
  fromName: string | undefined;
  toName: string | undefined;
}

/** The item a side is filed under, as the words name it: its kind, and its type (an Envelope or a Monthly line). */
export interface SavingsMoveItem {
  name: string;
  expense_type?: string | null | undefined;
  type?: string | null | undefined;
}

/** The budget item type whose budget, not its actual, "Left this month" counts (calculateActualRemaining). */
const ENVELOPE = 'Envelope';
/** The expense item type whose actual "Left this month" counts. */
const MONTHLY = 'Monthly';

const hasAmount = (amount: number | null): amount is number => amount !== null && Number.isFinite(amount) && amount > 0;

/** The side's amount, signed as the budget counts it ("−$500.00", "+$500.00"), or null without an amount. */
export const signedSideAmount = (side: TransferBudgetSide, amount: number | null): string | null =>
  hasAmount(amount) ? `${side === 'from' ? '−' : '+'}${ledgerMoney(amount)}` : null;

/** The side's account by name, or the field it is chosen in while none is. */
export const sideAccountName = ({ side, fromName, toName }: SavingsMoveSide): string =>
  (side === 'from' ? fromName : toName) ?? `the ${side === 'from' ? 'From' : 'To'} account`;

/**
 * The hint under a side's budget item picker, while the other side has none: the signed amount it
 * counts and the account it is in ("Optional. Counts −$500.00 leaving Everyday checking.").
 */
export function savingsMoveSideHint(words: SavingsMoveSide): string {
  const account = sideAccountName(words);
  const signed = signedSideAmount(words.side, words.amount);
  if (words.side === 'from') {
    return signed ? `Optional. Counts ${signed} leaving ${account}.` : `Optional. Counts the amount leaving ${account}, as money out (−).`;
  }
  return signed ? `Optional. Counts ${signed} arriving in ${account}.` : `Optional. Counts the amount arriving in ${account}, as money in (+).`;
}

/** What a side counts as under an item whose kind its sign doesn't fit, sentence by sentence; null when it fits. */
export interface SavingsMoveMismatch {
  /**
   * What it does, to "Left this month" or, under an envelope, to the envelope's balance: "+$500.00
   * under Savings, an expense line, counts as $500.00 coming back to spend, so Left this month goes up."
   */
  effect: string;
  /** Which side a savings move usually counts on, said of the accounts, not of From and To: {@link USUAL_SIDE}. */
  usual: string;
  /** When this side is right as it is, naming its account: only if it is the account the household spends from. */
  keep: string;
}

/**
 * Which side a savings move usually counts on. It names no side of this move: which of the two
 * accounts is the one spent from, the form doesn't know, and From or To is the spending account's
 * side by the move's direction (saving, it is the From side; drawing on savings, the To side).
 */
export const USUAL_SIDE =
  'A savings move usually counts on your spending account’s side: money leaving it under an expense line (saving), or money arriving in it under an income line (drawing on savings).';

/**
 * A side whose sign doesn't fit its item's kind: money arriving (+, the To side) under an expense
 * line, which counts as money coming back to spend (to an envelope, its balance goes up), or money
 * leaving (−, the From side) under an income line, which counts as less income. Either can be
 * meant, on the spending account's side (drawing on savings to offset the month's saving, or
 * putting back money counted as drawn), so the form warns and doesn't refuse. Null for a side that
 * fits, or an item of another kind (a Transfer line), which "Left this month" doesn't count by its actual.
 */
export function savingsMoveMismatch(words: SavingsMoveSide, item: SavingsMoveItem): SavingsMoveMismatch | null {
  const signed = signedSideAmount(words.side, words.amount);
  const magnitude = hasAmount(words.amount) ? ledgerMoney(words.amount) : null;
  const account = sideAccountName(words);
  const keepIf = `Keep it here only if ${account} is the account you spend from`;
  if (words.side === 'to' && item.expense_type === budgetExpenseType.enum.Expense) {
    const arriving = `${signed ?? 'The amount arriving'} under ${item.name}`;
    if (item.type === ENVELOPE) {
      return {
        effect: `${arriving}, an envelope, counts as ${magnitude ?? 'money'} coming back into it, so its balance goes up by ${magnitude ?? 'that amount'}. Left this month doesn’t change.`,
        usual: USUAL_SIDE,
        keep: `${keepIf}, and this money drawn back from savings tops up the envelope.`,
      };
    }
    return {
      effect: `${arriving}, an expense line, counts as ${magnitude ?? 'money'} coming back to spend${item.type === MONTHLY ? ', so Left this month goes up' : ''}.`,
      usual: USUAL_SIDE,
      keep: `${keepIf}, and this money drawn back from savings offsets what this month put under ${item.name}.`,
    };
  }
  if (words.side === 'from' && item.expense_type === budgetExpenseType.enum.Income) {
    return {
      effect: `${signed ?? 'The amount leaving'} under ${item.name}, an income line, counts as ${magnitude ? `${magnitude} less` : 'less'} income, so Left this month goes down.`,
      usual: USUAL_SIDE,
      keep: `${keepIf}, and this money going back to savings takes back what this month counted under ${item.name}.`,
    };
  }
  return null;
}

/**
 * The confirmation's words about the budget: which side counts, with its signed amount, and under
 * which item ("The Everyday checking side (−$500.00) counts in the budget, under Savings."), then
 * what it does when its sign doesn't fit the item's kind.
 */
export function savingsMoveConfirmation(words: SavingsMoveSide, item: SavingsMoveItem): string {
  const signed = signedSideAmount(words.side, words.amount);
  const counts = `The ${sideAccountName(words)} side${signed ? ` (${signed})` : ''} counts in the budget, under ${item.name}.`;
  const mismatch = savingsMoveMismatch(words, item);
  return mismatch ? `${counts} ${mismatch.effect}` : counts;
}
