import { type LoanRate, loanRateOn, monthInterestCents } from '@nuggets/shared';

/** One payment of a loan, and what is known of its month. */
export interface PaymentToSplit {
  paidCents: number;
  /** What its bill's due date asked for; null for a payment on no due date. */
  dueCents: number | null;
  /** Its month's first: the one that pays the month's interest and escrow. */
  first: boolean;
  /** Owed the day before; null when the account's history doesn't go back so far. */
  owedCents: number | null;
  escrowCents: number;
  rates: readonly LoanRate[];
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
 * What a payment went to. A month's first pays the month's interest (a twelfth of the year's rate on
 * what was owed), then the escrow, then the balance, up to what was due; anything more, and any
 * later payment that month, is extra principal. Nothing is known of a first payment before the
 * account's history begins.
 */
export function splitLoanPayment(payment: PaymentToSplit): PaymentSplit {
  const { paidCents } = payment;
  if (!payment.first) return { interestCents: 0, escrowCents: 0, principalCents: 0, extraCents: paidCents };
  if (payment.owedCents === null) return { interestCents: null, escrowCents: null, principalCents: null, extraCents: null };
  const interestCents = Math.min(paidCents, monthInterestCents(payment.owedCents, loanRateOn(payment.rates, payment.date)));
  const escrowCents = Math.min(paidCents - interestCents, payment.escrowCents);
  const left = paidCents - interestCents - escrowCents;
  const principalCents = payment.dueCents === null ? left : Math.min(left, Math.max(0, payment.dueCents - interestCents - escrowCents));
  return { interestCents, escrowCents, principalCents, extraCents: left - principalCents };
}
