import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LoanCreateRequest, LoanPlanCreateRequest, LoanUpdateRequest } from '@nuggets/shared';
import {
  createLoan,
  deleteLoan,
  deleteLoanImage,
  deleteLoanPlan,
  followLoanPlan,
  getLoan,
  getLoanPayments,
  getLoanPayoffOrder,
  getLoans,
  saveLoanPlan,
  updateLoan,
  uploadLoanImage,
} from '../../services/api';
import { invalidateTransactionData } from './invalidation';
import { loanKeys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; enabled?: boolean };

export function useLoansQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: loanKeys.list(), queryFn: getLoans, ...options });
}

export function useLoanQuery(uuid: string | undefined) {
  return useQuery({ queryKey: loanKeys.detail(uuid ?? ''), queryFn: () => getLoan(uuid as string), enabled: !!uuid });
}

export function useLoanPaymentsQuery(uuid: string, limit: number) {
  return useQuery({ queryKey: loanKeys.payments(uuid, limit), queryFn: () => getLoanPayments(uuid, limit), placeholderData: keepPreviousData });
}

/** The last amount's answer stays on screen while a new one is worked out. */
export function useLoanPayoffOrderQuery(extraMonthly: number) {
  return useQuery({ queryKey: loanKeys.payoffOrder(extraMonthly), queryFn: () => getLoanPayoffOrder(extraMonthly), placeholderData: keepPreviousData });
}

/**
 * A loan's write can make or change its account and its bill, so everything read from those
 * refreshes with the loans. `removes` names the loan a delete took.
 */
function useLoanMutation<Args, Answer>(mutationFn: (args: Args) => Promise<Answer>, removes?: (args: Args) => string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn, onSuccess: (_answer, args) => invalidateTransactionData(qc, removes?.(args)) });
}

export const useCreateLoanMutation = () => useLoanMutation((data: LoanCreateRequest) => createLoan(data));
export const useUpdateLoanMutation = () => useLoanMutation(({ uuid, data }: { uuid: string; data: LoanUpdateRequest }) => updateLoan(uuid, data));
export const useDeleteLoanMutation = () => useLoanMutation((uuid: string) => deleteLoan(uuid), (uuid) => uuid);
export const useUploadLoanImageMutation = () => useLoanMutation(({ uuid, image }: { uuid: string; image: File }) => uploadLoanImage(uuid, image));
export const useDeleteLoanImageMutation = () => useLoanMutation((uuid: string) => deleteLoanImage(uuid));
export const useSaveLoanPlanMutation = () => useLoanMutation(({ uuid, plan }: { uuid: string; plan: LoanPlanCreateRequest }) => saveLoanPlan(uuid, plan));
export const useFollowLoanPlanMutation = () => useLoanMutation(({ uuid, planUuid }: { uuid: string; planUuid: string }) => followLoanPlan(uuid, planUuid));
export const useDeleteLoanPlanMutation = () => useLoanMutation(({ uuid, planUuid }: { uuid: string; planUuid: string }) => deleteLoanPlan(uuid, planUuid));
