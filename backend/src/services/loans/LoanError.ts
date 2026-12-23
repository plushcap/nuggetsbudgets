import { LOAN_CODES } from '@nuggets/shared';
import { DomainError, type RefusalStatus } from '../domainErrors.js';

/** A loan request the services refuse: answered by the route wrapper, which rolls back what was written. */
export class LoanError extends DomainError {}

/** No such loan in this tenant: 404. */
export const loanNotFound = (): LoanError => new LoanError(404, 'NOT_FOUND', 'Loan not found');

/** A loan as a refusal names it. */
export interface LoanRef {
  uuid: string;
  name: string;
}

/** A refusal that names the loan in the way (`loan_uuid`, `loan_name`). */
const naming = (status: RefusalStatus, code: string, message: string, loan: LoanRef): LoanError =>
  new LoanError(status, code, message, { loan_uuid: loan.uuid, loan_name: loan.name });

export const accountTaken = (loan: LoanRef): LoanError =>
  naming(409, LOAN_CODES.accountTaken, `That account is already the loan ${loan.name}’s. Choose another account.`, loan);

export const billTaken = (loan: LoanRef): LoanError =>
  naming(409, LOAN_CODES.billTaken, `That bill already pays the loan ${loan.name}. A bill pays one loan: choose another bill.`, loan);

/** The bill or the account can't be changed so while the loan uses it. */
export const usedByLoan = (loan: LoanRef, message: string): LoanError => naming(409, LOAN_CODES.inUse, message, loan);

export const escrowTooHigh = (): LoanError =>
  new LoanError(400, LOAN_CODES.escrowTooHigh, 'The escrow has to be less than the monthly payment, or nothing is left for the loan.');
