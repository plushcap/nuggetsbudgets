import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EmployerCreateBody,
  EmployerUpdateBody,
  PaycheckCategoryCreateBody,
  PaycheckCategoryMergeBody,
  PaycheckCategoryOrderBody,
  PaycheckCategoryRuleCreateBody,
  PaycheckCategoryRuleUpdateBody,
  PaycheckCategoryUpdateBody,
} from '@nuggets/shared';
import {
  createEmployer,
  createPaycheck,
  createPaycheckCategory,
  createPaycheckCategoryRule,
  deleteAttachment,
  deleteEmployer,
  deletePaycheck,
  deletePaycheckCategory,
  deletePaycheckCategoryRule,
  getEmployers,
  getLatestPaycheck,
  getPaycheck,
  getPaycheckAttachments,
  getPaycheckCategories,
  getPaycheckCategoryRules,
  getPaycheckSummary,
  getPaychecks,
  mergePaycheckCategory,
  reorderPaycheckCategories,
  restorePaycheckCategoryDefaults,
  updateEmployer,
  updatePaycheck,
  updatePaycheckCategory,
  updatePaycheckCategoryRule,
  uploadPaycheckAttachments,
  type PaycheckCreateInput,
  type PaycheckListParams,
  type PaycheckSummaryParams,
  type PaycheckUpdateInput,
} from '../../services/api';
import { paycheckKeys, w2Keys } from './keys';
import { invalidateRetirementModels, useKeepPreviousLedgerData } from './invalidation';
import { invalidatePayYears, invalidatePayYearsOnClosed } from './payYears';

type QueryOverrides = { meta?: Record<string, unknown>; enabled?: boolean };

/** A page of paychecks, newest pay date first; the last page stays on screen while the next loads. */
export function usePaychecksQuery(params: PaycheckListParams, options?: QueryOverrides) {
  const keepPreviousPage = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getPaychecks>>>();
  return useQuery({
    queryKey: paycheckKeys.list({ ...params }),
    queryFn: () => getPaychecks(params),
    placeholderData: keepPreviousPage,
    ...options,
  });
}

/** One paycheck with its line items and deposits. `undefined` disables it. */
export function usePaycheckQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: paycheckKeys.detail(uuid ?? ''),
    queryFn: () => getPaycheck(uuid ?? ''),
    enabled: !!uuid,
    ...options,
  });
}

/** A paycheck's documents. */
export function usePaycheckAttachmentsQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: paycheckKeys.attachments(uuid ?? ''),
    queryFn: () => getPaycheckAttachments(uuid ?? ''),
    enabled: !!uuid,
    ...options,
  });
}

/** Totals by group and category per month or year (GET /paychecks/summary). */
export function usePaycheckSummaryQuery(params: PaycheckSummaryParams, options?: QueryOverrides) {
  return useQuery({
    queryKey: paycheckKeys.summary({ ...params }),
    queryFn: () => getPaycheckSummary(params),
    ...options,
  });
}

/** The ledger's employers; archived ones only when asked for. */
export function useEmployersQuery(includeArchived = false, options?: QueryOverrides) {
  return useQuery({ queryKey: paycheckKeys.employers(includeArchived), queryFn: () => getEmployers(includeArchived), ...options });
}

/** The ledger's paycheck category tree: its groups in order, each with its categories. */
export function usePaycheckCategoriesQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: paycheckKeys.categories(), queryFn: getPaycheckCategories, ...options });
}

/** An employer's category rules. `undefined` disables it. */
export function usePaycheckCategoryRulesQuery(employer: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: paycheckKeys.rules(employer ?? ''),
    queryFn: () => getPaycheckCategoryRules(employer ?? ''),
    enabled: !!employer,
    ...options,
  });
}

/**
 * Every write here invalidates everything paycheck-shaped: lists, details, the summary, the tree
 * and its counts, the rules (a category's name and group show on all of them). And every
 * retirement plan's model: its paycheck hints read the paychecks by what their categories count
 * as, and name the premium categories. And the pay years, which compare the paychecks' line items
 * by their categories, unless `movesPayYears` is false (a document, a rule: no figure moves). A
 * write refused because its pay year was closed meanwhile fetches the pay years again too, so the
 * pages show the lock.
 */
function usePaycheckWrite<A, R>(write: (args: A) => Promise<R>, movesPayYears = true, errorMessage?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    ...(errorMessage === undefined ? {} : { meta: { errorMessage } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: paycheckKeys.all });
      invalidateRetirementModels(queryClient);
      if (movesPayYears) invalidatePayYears(queryClient);
    },
    onError: (error) => invalidatePayYearsOnClosed(queryClient, error),
  });
}

/** The person's last paycheck from the employer, fetched when asked for ("Copy last paycheck"), not on render. */
export function useLatestPaycheckFetcher() {
  const queryClient = useQueryClient();
  return (person: string, employer: string) =>
    queryClient.fetchQuery({ queryKey: paycheckKeys.latest(person, employer), queryFn: () => getLatestPaycheck(person, employer), staleTime: 0 });
}

export const useCreatePaycheckMutation = () => usePaycheckWrite((body: PaycheckCreateInput) => createPaycheck(body));
export const useUpdatePaycheckMutation = () => usePaycheckWrite(({ uuid, body }: { uuid: string; body: PaycheckUpdateInput }) => updatePaycheck(uuid, body));
export const useDeletePaycheckMutation = () => usePaycheckWrite((uuid: string) => deletePaycheck(uuid));
export const useUploadPaycheckAttachmentsMutation = () =>
  usePaycheckWrite(({ uuid, files }: { uuid: string; files: readonly File[] }) => uploadPaycheckAttachments(uuid, files), false);
/** Deletes a document through the attachments route every attachment shares. */
export const useDeletePaycheckAttachmentMutation = () => usePaycheckWrite((attachmentUuid: string) => deleteAttachment(attachmentUuid), false);

/**
 * An employer write: as any paycheck write, and the W-2s too, which show the employer's name and
 * EIN, and the pay years, which name it.
 */
function useEmployerWrite<A, R>(write: (args: A) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: paycheckKeys.all });
      void queryClient.invalidateQueries({ queryKey: w2Keys.all });
      invalidateRetirementModels(queryClient);
      invalidatePayYears(queryClient);
    },
  });
}

export const useCreateEmployerMutation = () => useEmployerWrite((body: EmployerCreateBody) => createEmployer(body));
export const useUpdateEmployerMutation = () => useEmployerWrite(({ uuid, body }: { uuid: string; body: EmployerUpdateBody }) => updateEmployer(uuid, body));
export const useDeleteEmployerMutation = () => useEmployerWrite((uuid: string) => deleteEmployer(uuid));

export const useCreatePaycheckCategoryMutation = () => usePaycheckWrite((body: PaycheckCategoryCreateBody) => createPaycheckCategory(body));
export const useUpdatePaycheckCategoryMutation = () =>
  usePaycheckWrite(({ uuid, body }: { uuid: string; body: PaycheckCategoryUpdateBody }) => updatePaycheckCategory(uuid, body));
export const useDeletePaycheckCategoryMutation = () => usePaycheckWrite((uuid: string) => deletePaycheckCategory(uuid));
export const useMergePaycheckCategoryMutation = () =>
  usePaycheckWrite(({ uuid, body }: { uuid: string; body: PaycheckCategoryMergeBody }) => mergePaycheckCategory(uuid, body));

/** Reorders the groups, or one group's categories. The answer is the tree, shown at once while everything paycheck-shaped refetches. */
export function useReorderPaycheckCategoriesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: PaycheckCategoryOrderBody) => reorderPaycheckCategories(body),
    onSuccess: (tree) => {
      queryClient.setQueryData(paycheckKeys.categories(), tree);
      void queryClient.invalidateQueries({ queryKey: paycheckKeys.all });
      invalidateRetirementModels(queryClient);
    },
  });
}

export const useRestorePaycheckCategoryDefaultsMutation = () => usePaycheckWrite(() => restorePaycheckCategoryDefaults());

export const useCreatePaycheckCategoryRuleMutation = () => usePaycheckWrite((body: PaycheckCategoryRuleCreateBody) => createPaycheckCategoryRule(body), false);
export const useUpdatePaycheckCategoryRuleMutation = () =>
  usePaycheckWrite(({ uuid, body }: { uuid: string; body: PaycheckCategoryRuleUpdateBody }) => updatePaycheckCategoryRule(uuid, body), false, 'Failed to save the rule');
export const useDeletePaycheckCategoryRuleMutation = () => usePaycheckWrite((uuid: string) => deletePaycheckCategoryRule(uuid), false, 'Failed to delete the rule');
