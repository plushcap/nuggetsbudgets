import { LOAN_ACCOUNT_TYPES } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { type LoanRef, usedByLoan } from './LoanError.js';

/** A loan's balance is its account's, so the account stays, and stays a loan account, while the loan has it. */

const loanOfAccount = (accountId: number): Promise<LoanRef | undefined> =>
  getDb().selectFrom('loans').select(['uuid', 'name']).where('account_id', '=', accountId).executeTakeFirst();

/** Refuse making a loan's account another type (409 USED_BY_LOAN). */
export async function refuseLoanAccountRetype(account: { id: number; account_type: string }, accountType: string): Promise<void> {
  if (accountType === account.account_type || (LOAN_ACCOUNT_TYPES as readonly string[]).includes(accountType)) return;
  // The lock a loan takes on its account when it is linked: one linked at this moment is seen.
  await getDb().selectFrom('accounts').select('id').where('id', '=', account.id).forNoKeyUpdate().execute();
  const loan = await loanOfAccount(account.id);
  if (loan) throw usedByLoan(loan, `This account holds the balance of the loan ${loan.name}, so it stays a loan, mortgage or line of credit. Choose another account for the loan first.`);
}

/** Refuse deleting a loan's account (409 USED_BY_LOAN). */
export async function refuseLoanAccountDelete(accountId: number, accountName: string): Promise<void> {
  const loan = await loanOfAccount(accountId);
  if (loan) throw usedByLoan(loan, `${accountName} holds the balance of the loan ${loan.name}. Delete the loan or choose another account for it first.`);
}
