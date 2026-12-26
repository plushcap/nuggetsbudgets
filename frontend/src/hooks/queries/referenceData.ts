import { useQuery, useMutation, useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import type { MerchantShow, MerchantSort } from '@nuggets/shared';
import type { Merchant, MerchantLite } from '../../services/api';
import { useKeepPreviousLedgerData } from './invalidation';
import {
  // institutions
  getInstitutions, getInstitution, createInstitution, updateInstitution, deleteInstitution,
  uploadInstitutionLogo, deleteInstitutionLogo,
  // categories
  getCategories, createCategory, updateCategory, deleteCategory,
  // merchants
  getMerchants, getPaginatedMerchants, getMerchant, createMerchant, updateMerchant, deleteMerchant,
  getMerchantRules, createMerchantRule, updateMerchantRule, deleteMerchantRule,
  // tags
  getTags, getTag, createTag, updateTag, deleteTag, getReportRoots, updateTagReportRoot,
  getBudgetItemTags, addTagToBudgetItem, removeTagFromBudgetItem,
  getTagSummary, getTagSummaries, getTagTransactions, getTagBreakdown, getTagTimeseries,
} from '../../services/api';
import {
  institutionKeys, accountKeys, budgetKeys, categoryKeys, chatKeys, documentKeys, merchantKeys, reportKeys, tagKeys, tagRuleKeys, transactionKeys,
} from './keys';
import { invalidateKeys, invalidateRetirementModels } from './invalidation';

/**
 * Shared hooks for the "reference data" domains: institutions, categories,
 * merchants, tags. These lists are looked up by many screens (selectors,
 * forms), so sharing query keys here means one fetch per screen instead of
 * one per page. Reference data changes rarely → longer staleTime.
 */

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };
const REFERENCE_STALE_TIME = 5 * 60_000;

// ---------------------------------------------------------------- institutions

export function useInstitutionsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: institutionKeys.list(), queryFn: getInstitutions, staleTime: REFERENCE_STALE_TIME, ...options });
}
export function useInstitutionQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: institutionKeys.detail(uuid ?? ''), queryFn: () => getInstitution(uuid as string), enabled: !!uuid, ...options });
}
function useInvalidateInstitutions() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: institutionKeys.all });
    void qc.invalidateQueries({ queryKey: accountKeys.all });
  };
}
export function useCreateInstitutionMutation() {
  const invalidate = useInvalidateInstitutions();
  return useMutation({ mutationFn: (data: Parameters<typeof createInstitution>[0]) => createInstitution(data), onSuccess: invalidate });
}
export function useUpdateInstitutionMutation() {
  const invalidate = useInvalidateInstitutions();
  return useMutation({ mutationFn: ({ uuid, data }: { uuid: string; data: Parameters<typeof updateInstitution>[1] }) => updateInstitution(uuid, data), onSuccess: invalidate });
}
export function useDeleteInstitutionMutation() {
  const invalidate = useInvalidateInstitutions();
  return useMutation({ mutationFn: (uuid: string) => deleteInstitution(uuid), onSuccess: invalidate });
}
/** Upload (or replace) an institution's logo; the accounts at it show it too, so they are refetched. */
export function useUploadInstitutionLogoMutation() {
  const invalidate = useInvalidateInstitutions();
  return useMutation({ mutationFn: ({ uuid, logo }: { uuid: string; logo: File }) => uploadInstitutionLogo(uuid, logo), onSuccess: invalidate });
}
export function useDeleteInstitutionLogoMutation() {
  const invalidate = useInvalidateInstitutions();
  return useMutation({ mutationFn: (uuid: string) => deleteInstitutionLogo(uuid), onSuccess: invalidate });
}

// ------------------------------------------------------------------ categories

export function useCategoriesQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: categoryKeys.list(), queryFn: getCategories, staleTime: REFERENCE_STALE_TIME, ...options });
}
function useInvalidateCategories() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: categoryKeys.all });
    // A transaction's category is named by its path, and the money flow is drawn by category
    // (its side, its place in the tree, where its money goes); a category rule names its path.
    void qc.invalidateQueries({ queryKey: transactionKeys.all });
    void qc.invalidateQueries({ queryKey: reportKeys.all });
    void qc.invalidateQueries({ queryKey: tagRuleKeys.all });
    // A retirement plan's spending lines take their defaults from their category's name.
    invalidateRetirementModels(qc);
  };
}
export function useCreateCategoryMutation() {
  const invalidate = useInvalidateCategories();
  return useMutation({ mutationFn: (data: Parameters<typeof createCategory>[0]) => createCategory(data), onSuccess: invalidate });
}
export function useUpdateCategoryMutation() {
  const invalidate = useInvalidateCategories();
  return useMutation({ mutationFn: ({ uuid, data }: { uuid: string; data: Parameters<typeof updateCategory>[1] }) => updateCategory(uuid, data), onSuccess: invalidate });
}
/** Delete a category; with `moveTo` (another category's uuid, or 'none') its budget items are moved in the same request. */
export function useDeleteCategoryMutation() {
  const invalidate = useInvalidateCategories();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, moveTo }: { uuid: string; moveTo?: string }) => deleteCategory(uuid, moveTo),
    onSuccess: () => {
      invalidate();
      // A tag rule naming it is pointed at the category its items moved to, or turned off.
      void qc.invalidateQueries({ queryKey: tagRuleKeys.all });
      // The budget items moved carry their new category.
      void qc.invalidateQueries({ queryKey: budgetKeys.all });
    },
  });
}

// ------------------------------------------------------------------- merchants

/** The ledger's merchants: `{ lite: true }` answers only what a selector needs (MerchantLite). */
export function useMerchantsQuery(opts: { lite: true }, options?: QueryOverrides): UseQueryResult<MerchantLite[]>;
export function useMerchantsQuery(opts?: { lite?: false }, options?: QueryOverrides): UseQueryResult<Merchant[]>;
export function useMerchantsQuery(opts?: { lite?: boolean }, options?: QueryOverrides): UseQueryResult<Merchant[] | MerchantLite[]> {
  return useQuery({ queryKey: [...merchantKeys.list(), opts ?? {}], queryFn: () => getMerchants(opts), staleTime: REFERENCE_STALE_TIME, ...options });
}
/** A page of the merchant list as the server chooses it; the page before stays up while the next loads. */
export function usePaginatedMerchantsQuery(
  params: { page: number; limit: number; search?: string; sort?: MerchantSort; show?: MerchantShow },
  options?: QueryOverrides,
) {
  const keepPreviousPage = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getPaginatedMerchants>>>();
  return useQuery({
    queryKey: [...merchantKeys.all, 'paginated', params],
    queryFn: () => getPaginatedMerchants(params.page, params.limit, params.search, { sort: params.sort, show: params.show }),
    placeholderData: keepPreviousPage,
    ...options,
  });
}
export function useMerchantQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: merchantKeys.detail(uuid ?? ''), queryFn: () => getMerchant(uuid as string), enabled: !!uuid, ...options });
}
export function useMerchantRulesQuery(merchantUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: [...merchantKeys.detail(merchantUuid ?? ''), 'rules'], queryFn: () => getMerchantRules(merchantUuid as string), enabled: !!merchantUuid, ...options });
}
function useInvalidateMerchants() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: merchantKeys.all });
    void qc.invalidateQueries({ queryKey: transactionKeys.all });
    // The document lists name the merchants.
    void qc.invalidateQueries({ queryKey: documentKeys.all });
  };
}
export function useCreateMerchantMutation() {
  const invalidate = useInvalidateMerchants();
  return useMutation({ mutationFn: (data: Parameters<typeof createMerchant>[0]) => createMerchant(data), onSuccess: invalidate });
}
export function useUpdateMerchantMutation() {
  const invalidate = useInvalidateMerchants();
  return useMutation({ mutationFn: ({ uuid, data }: { uuid: string; data: Parameters<typeof updateMerchant>[1] }) => updateMerchant(uuid, data), onSuccess: invalidate });
}
// The deleted merchant's own queries aren't refetched: its page is still on screen, and they'd answer 404.
export function useDeleteMerchantMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, replacementMerchantUuid }: { uuid: string; replacementMerchantUuid?: string }) => deleteMerchant(uuid, replacementMerchantUuid),
    // A rule naming it is pointed at the merchant kept, or turned off with a problem, and so is what
    // conversations link to.
    onSuccess: (_answer, { uuid }) => invalidateKeys(qc, [merchantKeys.all, transactionKeys.all, tagRuleKeys.all, chatKeys.all, documentKeys.all], uuid),
  });
}
export function useCreateMerchantRuleMutation() {
  const invalidate = useInvalidateMerchants();
  return useMutation({ mutationFn: ({ merchantUuid, ruleData }: { merchantUuid: string; ruleData: Parameters<typeof createMerchantRule>[1] }) => createMerchantRule(merchantUuid, ruleData), onSuccess: invalidate });
}
export function useUpdateMerchantRuleMutation() {
  const invalidate = useInvalidateMerchants();
  return useMutation({ mutationFn: ({ ruleUuid, ruleData }: { ruleUuid: string; ruleData: Parameters<typeof updateMerchantRule>[1] }) => updateMerchantRule(ruleUuid, ruleData), onSuccess: invalidate });
}
export function useDeleteMerchantRuleMutation() {
  const invalidate = useInvalidateMerchants();
  return useMutation({ mutationFn: (ruleUuid: string) => deleteMerchantRule(ruleUuid), onSuccess: invalidate });
}

// ------------------------------------------------------------------------ tags

export function useTagsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: tagKeys.list(), queryFn: getTags, staleTime: REFERENCE_STALE_TIME, ...options });
}
export function useTagQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: tagKeys.detail(uuid ?? ''), queryFn: () => getTag(uuid as string), enabled: !!uuid, ...options });
}
export function useTagSummaryQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: [...tagKeys.detail(uuid ?? ''), 'summary'], queryFn: () => getTagSummary(uuid as string), enabled: !!uuid, ...options });
}
/**
 * Every tag's summary in a range of calendar days (all time without one), for the figures of
 * the tag list. Under the tags' key, so a tag or transaction write refreshes it.
 */
export function useTagSummariesQuery(params?: Parameters<typeof getTagSummaries>[0], options?: QueryOverrides) {
  return useQuery({ queryKey: [...tagKeys.all, 'summaries', params ?? {}], queryFn: () => getTagSummaries(params), ...options });
}

const tagOf = (queryKey: QueryKey): string => String(queryKey[2] ?? '');

/**
 * A page of a tag's transactions. Keeps the previous page up while the next loads, within
 * one ledger and one tag, so the table and its footer stay on screen (and the footer's
 * control keeps focus) through a page or size change.
 */
export function useTagTransactionsQuery(uuid: string | undefined, params?: Parameters<typeof getTagTransactions>[1], options?: QueryOverrides) {
  const queryKey = [...tagKeys.detail(uuid ?? ''), 'transactions', params ?? {}];
  const keepPreviousPage = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getTagTransactions>>>(queryKey, tagOf);
  return useQuery({
    queryKey,
    queryFn: () => getTagTransactions(uuid as string, params),
    enabled: !!uuid,
    placeholderData: keepPreviousPage,
    ...options,
  });
}
export function useTagBreakdownQuery(uuid: string | undefined, params?: Parameters<typeof getTagBreakdown>[1], options?: QueryOverrides) {
  return useQuery({ queryKey: [...tagKeys.detail(uuid ?? ''), 'breakdown', params ?? {}], queryFn: () => getTagBreakdown(uuid as string, params), enabled: !!uuid, ...options });
}
export function useTagTimeseriesQuery(uuid: string | undefined, params?: Parameters<typeof getTagTimeseries>[1], options?: QueryOverrides) {
  return useQuery({ queryKey: [...tagKeys.detail(uuid ?? ''), 'timeseries', params ?? {}], queryFn: () => getTagTimeseries(uuid as string, params), enabled: !!uuid, ...options });
}
export function useReportRootsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...tagKeys.all, 'reportRoots'], queryFn: getReportRoots, staleTime: REFERENCE_STALE_TIME, ...options });
}
export function useBudgetItemTagsQuery(budgetItemUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: [...tagKeys.all, 'budgetItem', budgetItemUuid ?? ''], queryFn: () => getBudgetItemTags(budgetItemUuid as string), enabled: !!budgetItemUuid, ...options });
}
function useInvalidateTags() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: tagKeys.all });
    void qc.invalidateQueries({ queryKey: transactionKeys.all });
    // The tag rules show their tag's name, path and report root, and a tag's rules go with it.
    void qc.invalidateQueries({ queryKey: tagRuleKeys.all });
  };
}
export function useCreateTagMutation() {
  const invalidate = useInvalidateTags();
  return useMutation({ mutationFn: (data: Parameters<typeof createTag>[0]) => createTag(data), onSuccess: invalidate });
}
export function useUpdateTagMutation() {
  const invalidate = useInvalidateTags();
  return useMutation({ mutationFn: ({ uuid, data }: { uuid: string; data: Parameters<typeof updateTag>[1] }) => updateTag(uuid, data), onSuccess: invalidate });
}
export function useDeleteTagMutation() {
  const invalidate = useInvalidateTags();
  return useMutation({ mutationFn: (uuid: string) => deleteTag(uuid), onSuccess: invalidate });
}
export function useUpdateTagReportRootMutation() {
  const invalidate = useInvalidateTags();
  return useMutation({ mutationFn: ({ uuid, data }: { uuid: string; data: Parameters<typeof updateTagReportRoot>[1] }) => updateTagReportRoot(uuid, data), onSuccess: invalidate });
}
export function useAddTagToBudgetItemMutation() {
  const invalidate = useInvalidateTags();
  return useMutation({ mutationFn: ({ budgetItemUuid, tagId }: { budgetItemUuid: string; tagId: number }) => addTagToBudgetItem(budgetItemUuid, tagId), onSuccess: invalidate });
}
export function useRemoveTagFromBudgetItemMutation() {
  const invalidate = useInvalidateTags();
  return useMutation({ mutationFn: ({ budgetItemUuid, tagId }: { budgetItemUuid: string; tagId: number }) => removeTagFromBudgetItem(budgetItemUuid, tagId), onSuccess: invalidate });
}
