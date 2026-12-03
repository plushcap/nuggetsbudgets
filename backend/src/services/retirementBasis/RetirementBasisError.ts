import { centsToAmount } from '../../utils/money.js';
import { DomainError } from '../domainErrors.js';

/** A refusal of the retirement basis services: a {@link DomainError}, answered by the route wrapper. */
export class RetirementBasisError extends DomainError {}

export const basisAccountNotFound = (): RetirementBasisError => new RetirementBasisError(404, 'NOT_FOUND', 'Account not found');
export const basisTransactionNotFound = (): RetirementBasisError => new RetirementBasisError(404, 'NOT_FOUND', 'Transaction not found');
export const basisEntryNotFound = (): RetirementBasisError => new RetirementBasisError(404, 'NOT_FOUND', 'Tax entry not found');
export const basisRuleNotFound = (): RetirementBasisError => new RetirementBasisError(404, 'NOT_FOUND', 'Tax rule not found');

/** The account isn't a retirement account (its tax treatment, or the one suggested, is taxable, cash or none). */
export const notRetirementAccount = (): RetirementBasisError =>
  new RetirementBasisError(
    409,
    'NOT_RETIREMENT_ACCOUNT',
    'This account isn’t a retirement account, so its money has no tax source to record. Set its tax treatment on the account first.',
  );

/** The transaction can't be basis: a balance adjustment, a starting balance, a split's part, an amount of 0. */
export const notBasisTransaction = (reason: string): RetirementBasisError => new RetirementBasisError(409, 'NOT_BASIS_TRANSACTION', reason);

/** An entry (or a set of them) that doesn't fit: its sign, its kind, its sum. */
export const invalidBasisEntry = (field: string, message: string): RetirementBasisError => new RetirementBasisError(400, 'INVALID_BASIS_ENTRY', message, { field });

/** The transaction's entries add up to more than it. */
export const basisOverTransaction = (entriesCents: number, transactionCents: number): RetirementBasisError =>
  new RetirementBasisError(
    400,
    'BASIS_OVER_TRANSACTION',
    'The entries add up to more than the transaction. Split at most its amount, in its sign.',
    { field: 'entries', entries_total: centsToAmount(entriesCents), transaction_amount: centsToAmount(transactionCents) },
  );

/** A correction (or another entry) that would take a source of the account below 0. */
export const basisBelowZero = (what: string): RetirementBasisError =>
  new RetirementBasisError(400, 'BASIS_BELOW_ZERO', `That would take the account’s ${what} below zero at some point in its history. Correct by what the entries overstate there, at most.`, { field: 'amount' });

/** A rule's fields that don't fit together (basisRuleProblem), or a counterpart that isn't another of the ledger's accounts. */
export const invalidBasisRule = (field: string, message: string): RetirementBasisError => new RetirementBasisError(400, 'VALIDATION_ERROR', message, { field });

export const basisRuleLimit = (limit: number): RetirementBasisError =>
  new RetirementBasisError(409, 'BASIS_RULE_LIMIT', `An account has at most ${limit} tax rules. Delete one it no longer needs first.`, { limit });
