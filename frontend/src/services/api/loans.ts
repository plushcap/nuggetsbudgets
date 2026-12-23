/**
 * API Loans Module: loans, their payoff plans, payments and pictures.
 *
 * What a loan owes is its account's balance and its payment is its bill's monthly amount: this
 * module never writes either on the loan. Named by uuid, answers read with their
 * `@nuggets/shared` schemas.
 */
import {
  loanAnswerSchema,
  loanDetailResponseSchema,
  loanPaymentsQuery,
  loanPaymentsResponseSchema,
  loanPayoffOrderQuery,
  loanPayoffOrderResponseSchema,
  loansResponseSchema,
  queryString,
  type Loan,
  type LoanCreateRequest,
  type LoanDetail,
  type LoanPayments,
  type LoanPayoffOrderAnswer,
  type LoanPlanCreateRequest,
  type LoansAnswer,
  type LoanUpdateRequest,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPostFormData, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

const readLoan = (answer: unknown): Loan => parseAnswer(loanAnswerSchema, answer, 'loan').loan;

/** Every loan, archived ones too, with where each stands today. */
export const getLoans = async (): Promise<LoansAnswer> => parseAnswer(loansResponseSchema, await apiGet<unknown>('/loans'), 'loans');

/** One loan, with what was owed at each month end so far. */
export const getLoan = async (uuid: string): Promise<LoanDetail> =>
  parseAnswer(loanDetailResponseSchema, await apiGet<unknown>(`/loans/${uuid}`), 'loan');

export const createLoan = async (data: LoanCreateRequest): Promise<Loan> => readLoan(await apiPost<unknown>('/loans', data));

export const updateLoan = async (uuid: string, data: LoanUpdateRequest): Promise<Loan> => readLoan(await apiPut<unknown>(`/loans/${uuid}`, data));

/** Delete a loan: its account, its bill and its documents stay. */
export const deleteLoan = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/loans/${uuid}`);
};

/** The latest payments filed under the loan's bill, each split into interest, escrow and principal. */
export const getLoanPayments = async (uuid: string, limit: number): Promise<LoanPayments> =>
  parseAnswer(loanPaymentsResponseSchema, await apiGet<unknown>(`/loans/${uuid}/payments${queryString(loanPaymentsQuery, { limit })}`), 'loan payments');

/** Every loan paid as now, and by each payoff order with `extraMonthly` more a month. */
export const getLoanPayoffOrder = async (extraMonthly: number): Promise<LoanPayoffOrderAnswer> =>
  parseAnswer(
    loanPayoffOrderResponseSchema,
    await apiGet<unknown>(`/loans/payoff-order${queryString(loanPayoffOrderQuery, { extra_monthly: extraMonthly })}`),
    'loan payoff order',
  );

export const saveLoanPlan = async (uuid: string, plan: LoanPlanCreateRequest): Promise<Loan> =>
  readLoan(await apiPost<unknown>(`/loans/${uuid}/plans`, plan));

/** Pay the loan as a plan says: its bill's monthly amount becomes the plan's. */
export const followLoanPlan = async (uuid: string, planUuid: string): Promise<Loan> =>
  readLoan(await apiPost<unknown>(`/loans/${uuid}/plans/${planUuid}/use`, {}));

export const deleteLoanPlan = async (uuid: string, planUuid: string): Promise<Loan> =>
  readLoan(await apiDelete<unknown>(`/loans/${uuid}/plans/${planUuid}`));

export const uploadLoanImage = async (uuid: string, image: File): Promise<Loan> => {
  const formData = new FormData();
  formData.append('image', image);
  return readLoan(await apiPostFormData<unknown>(`/loans/${uuid}/image`, formData));
};

export const deleteLoanImage = async (uuid: string): Promise<Loan> => readLoan(await apiDelete<unknown>(`/loans/${uuid}/image`));
