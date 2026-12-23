import { type LoanRate, loanRateOn, monthInterestCents } from '@nuggets/shared';

/** One payment of a loan, and what is known of the month it is for. */
export interface PaymentToSplit {
  paidCents: number;
  /** What was paid toward the same month before it. */
  beforeCents: number;
  /** What the month's payment is: its bill's due amount, or its first payment when it is on no due date. */
  dueCents: number;
  /** Owed the day before the month's first payment; null when the account's history doesn't go back so far. */
  owedCents: number | null;
  escrowCents: number;
  rates: readonly LoanRate[];
  /** The day of the month's first payment. */
  date: string;
}

export interface PaymentSplit {
  interestCents: number | null;
  escrowCents: number | null;
  principalCents: number | null;
  /** On top of the month's payment, all of it off the balance. */
  extraCents: number | null;
}

/**
 * What a payment went to. A month's payments pay its interest (a twelfth of the year's rate on what
 * was owed), then the escrow, then the balance up to what was due; the rest is extra principal. A
 * payment made in parts goes on where the part before it stopped. Nothing is known of one before the
 * account's history begins.
 */
export function splitLoanPayment({ paidCents, beforeCents, dueCents, owedCents, escrowCents, rates, date }: PaymentToSplit): PaymentSplit {
  if (owedCents === null) return { interestCents: null, escrowCents: null, principalCents: null, extraCents: null };
  let used = beforeCents;
  let left = paidCents;
  const take = (part: number): number => {
    const paidAlready = Math.min(used, part);
    const taken = Math.min(left, part - paidAlready);
    used -= paidAlready;
    left -= taken;
    return taken;
  };
  const interest = monthInterestCents(owedCents, loanRateOn(rates, date));
  const interestCents = take(interest);
  const escrow = take(escrowCents);
  const principalCents = take(Math.max(0, dueCents - interest - escrowCents));
  return { interestCents, escrowCents: escrow, principalCents, extraCents: left };
}
