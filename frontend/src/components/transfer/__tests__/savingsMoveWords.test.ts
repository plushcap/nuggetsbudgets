import { describe, it, expect } from 'vitest';
import {
  USUAL_SIDE,
  savingsMoveConfirmation,
  savingsMoveMismatch,
  savingsMoveSideHint,
  signedSideAmount,
  type SavingsMoveSide,
} from '../savingsMoveWords';

/**
 * A savings move's budget side counts by its pre-signed amount: the From side's is the money
 * leaving (−), the To side's the money arriving (+). It usually counts on the spending account's
 * side: saving (checking → savings) files the From side under an expense line, drawing on savings
 * (savings → checking) the To side under an income line. A side whose sign doesn't fit its item
 * is warned of, saying what it does and which account's side fits, never which of From and To:
 * that depends on the move's direction, and either is right on the spending account's side.
 */
const CHECKING = 'Everyday checking';
const SAVINGS = 'Rainy day savings';
/** Saving: checking → savings. */
const saving = (side: SavingsMoveSide['side'], amount: number | null = 500): SavingsMoveSide => ({ side, amount, fromName: CHECKING, toName: SAVINGS });
/** Drawing on savings: savings → checking. */
const drawing = (side: SavingsMoveSide['side'], amount: number | null = 500): SavingsMoveSide => ({ side, amount, fromName: SAVINGS, toName: CHECKING });
const savingsLine = { name: 'Savings', expense_type: 'Expense', type: 'Monthly' };
const fromSavings = { name: 'From savings', expense_type: 'Income', type: 'Monthly' };
const carFund = { name: 'Car fund', expense_type: 'Expense', type: 'Envelope' };
const transferLine = { name: 'Card payments', expense_type: 'Transfer', type: 'Monthly' };

describe('a savings move side’s words', () => {
  it('signs the amount as the side counts it, and has none without one', () => {
    expect(signedSideAmount('from', 500)).toBe('−$500.00');
    expect(signedSideAmount('to', 1250.5)).toBe('+$1,250.50');
    for (const amount of [null, 0, Number.NaN, -3]) expect(signedSideAmount('to', amount)).toBeNull();
  });

  it('hints the signed amount each side counts, and the account it is in', () => {
    expect(savingsMoveSideHint(saving('from'))).toBe('Optional. Counts −$500.00 leaving Everyday checking.');
    expect(savingsMoveSideHint(saving('to'))).toBe('Optional. Counts +$500.00 arriving in Rainy day savings.');
    // Before an amount or an account is chosen.
    expect(savingsMoveSideHint(saving('from', null))).toBe('Optional. Counts the amount leaving Everyday checking, as money out (−).');
    expect(savingsMoveSideHint({ side: 'to', amount: 20, fromName: undefined, toName: undefined })).toBe('Optional. Counts +$20.00 arriving in the To account.');
  });

  it('says how a savings move usually counts, by the spending account, never naming a side of this one', () => {
    expect(USUAL_SIDE).toBe(
      'A savings move usually counts on your spending account’s side: money leaving it under an expense line (saving), or money arriving in it under an income line (drawing on savings).',
    );
    const warned = [
      savingsMoveMismatch(saving('to'), savingsLine),
      savingsMoveMismatch(drawing('to'), savingsLine),
      savingsMoveMismatch(saving('from'), fromSavings),
      savingsMoveMismatch(drawing('from'), fromSavings),
      savingsMoveMismatch(saving('to'), carFund),
    ];
    for (const mismatch of warned) {
      expect(mismatch?.usual).toBe(USUAL_SIDE);
      expect(Object.values(mismatch ?? {}).join(' ')).not.toMatch(/(From|To) side/);
    }
  });

  it('warns of money arriving under a monthly expense line: Left this month goes up', () => {
    // Saving, with the savings account's side filed: counted the wrong way round.
    expect(savingsMoveMismatch(saving('to'), savingsLine)).toEqual({
      effect: '+$500.00 under Savings, an expense line, counts as $500.00 coming back to spend, so Left this month goes up.',
      usual: USUAL_SIDE,
      keep: 'Keep it here only if Rainy day savings is the account you spend from, and this money drawn back from savings offsets what this month put under Savings.',
    });
    // Drawing on savings into checking to offset the month's saving: the checking side, which may be meant.
    expect(savingsMoveMismatch(drawing('to'), savingsLine)?.keep).toBe(
      'Keep it here only if Everyday checking is the account you spend from, and this money drawn back from savings offsets what this month put under Savings.',
    );
    expect(savingsMoveMismatch(saving('to', null), savingsLine)?.effect).toBe(
      'The amount arriving under Savings, an expense line, counts as money coming back to spend, so Left this month goes up.',
    );
  });

  it('warns of money arriving under an envelope: its balance goes up, and Left this month doesn’t change', () => {
    expect(savingsMoveMismatch(drawing('to', 40), carFund)).toEqual({
      effect: '+$40.00 under Car fund, an envelope, counts as $40.00 coming back into it, so its balance goes up by $40.00. Left this month doesn’t change.',
      usual: USUAL_SIDE,
      keep: 'Keep it here only if Everyday checking is the account you spend from, and this money drawn back from savings tops up the envelope.',
    });
    expect(savingsMoveMismatch(saving('to', null), carFund)?.effect).toBe(
      'The amount arriving under Car fund, an envelope, counts as money coming back into it, so its balance goes up by that amount. Left this month doesn’t change.',
    );
    // Money leaving under an envelope is its spending: it fits.
    expect(savingsMoveMismatch(saving('from', 40), carFund)).toBeNull();
  });

  it('warns of money leaving under an income line: Left this month goes down', () => {
    // Drawing on savings, with the savings account's side filed: counted the wrong way round.
    expect(savingsMoveMismatch(drawing('from'), fromSavings)).toEqual({
      effect: '−$500.00 under From savings, an income line, counts as $500.00 less income, so Left this month goes down.',
      usual: USUAL_SIDE,
      keep: 'Keep it here only if Rainy day savings is the account you spend from, and this money going back to savings takes back what this month counted under From savings.',
    });
    // Putting back into savings money counted as drawn: the checking side, which may be meant.
    expect(savingsMoveMismatch(saving('from'), fromSavings)?.keep).toBe(
      'Keep it here only if Everyday checking is the account you spend from, and this money going back to savings takes back what this month counted under From savings.',
    );
  });

  it('says nothing when the sign fits the item’s kind, or for a Transfer line, which no total counts by its actual', () => {
    expect(savingsMoveMismatch(saving('from'), savingsLine)).toBeNull();
    expect(savingsMoveMismatch(drawing('to'), fromSavings)).toBeNull();
    expect(savingsMoveMismatch(saving('from'), transferLine)).toBeNull();
    expect(savingsMoveMismatch(saving('to'), transferLine)).toBeNull();
  });

  it('confirms the side by its account and signed amount, and what a side that doesn’t fit does', () => {
    expect(savingsMoveConfirmation(saving('from'), savingsLine)).toBe('The Everyday checking side (−$500.00) counts in the budget, under Savings.');
    expect(savingsMoveConfirmation(saving('to'), savingsLine)).toBe(
      'The Rainy day savings side (+$500.00) counts in the budget, under Savings. +$500.00 under Savings, an expense line, counts as $500.00 coming back to spend, so Left this month goes up.',
    );
    expect(savingsMoveConfirmation(drawing('to', 40), carFund)).toBe(
      'The Everyday checking side (+$40.00) counts in the budget, under Car fund. +$40.00 under Car fund, an envelope, counts as $40.00 coming back into it, so its balance goes up by $40.00. Left this month doesn’t change.',
    );
  });
});
