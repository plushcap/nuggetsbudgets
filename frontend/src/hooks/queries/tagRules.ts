import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { TagRuleTestInput, TagRuleWriteInput } from '@nuggets/shared';
import {
  createTagRule,
  deleteTagRule,
  getTagRule,
  getTagRules,
  reorderTagRules,
  testTagRule,
  updateTagRule,
  type TagRule,
  type TagRuleFilter,
} from '../../services/api/tagRules';
import { reportKeys, tagKeys, tagRuleKeys, transactionKeys } from './keys';
import { invalidateKeys } from './invalidation';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

/** The filter as a query key: its set values only, so `{}` and `{ merchant_uuid: undefined }` share one. */
const filterKey = (filter: TagRuleFilter): Record<string, string> =>
  Object.fromEntries(Object.entries(filter).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

/**
 * What a rule write changes: the rules (every list, one rule, a draft's preview), and, since the
 * rules run again over the ledger, every tag on a transaction or a budget item, so the tags (their
 * counts, a budget item's tags), the transactions (their tags) and the reports (the Sankey counts
 * by tag). `removedUuid`: a rule deleted, whose own page isn't asked for again.
 */
export function invalidateTagRuleData(qc: QueryClient, removedUuid?: string): void {
  invalidateKeys(qc, [tagRuleKeys.all, tagKeys.all, transactionKeys.all, reportKeys.all], removedUuid);
}

/** The ledger's rules in their order, or those naming one row (`filter`). */
export function useTagRulesQuery(filter: TagRuleFilter = {}, options?: QueryOverrides) {
  return useQuery({ queryKey: tagRuleKeys.list(filterKey(filter)), queryFn: () => getTagRules(filter), ...options });
}

/** One rule, once `uuid` is known. */
export function useTagRuleQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: tagRuleKeys.detail(uuid ?? ''), queryFn: () => getTagRule(uuid as string), enabled: !!uuid, ...options });
}

export function useCreateTagRuleMutation() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (rule: TagRuleWriteInput) => createTagRule(rule), onSuccess: () => invalidateTagRuleData(qc) });
}

export function useUpdateTagRuleMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, rule }: { uuid: string; rule: TagRuleWriteInput }) => updateTagRule(uuid, rule),
    onSuccess: (saved) => {
      qc.setQueryData(tagRuleKeys.detail(saved.uuid), saved);
      invalidateTagRuleData(qc);
    },
  });
}

export function useDeleteTagRuleMutation() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (uuid: string) => deleteTagRule(uuid), onSuccess: (_answer, uuid) => invalidateTagRuleData(qc, uuid) });
}

/**
 * Put the ledger's rules in a new order (`uuids`: every rule, first tried first). The list shows
 * it at once; a refusal puts the list back and rejects.
 */
export function useReorderTagRulesMutation() {
  const qc = useQueryClient();
  const listKey = tagRuleKeys.list({});
  return useMutation({
    mutationFn: (uuids: string[]) => reorderTagRules(uuids),
    onMutate: async (uuids) => {
      await qc.cancelQueries({ queryKey: listKey, exact: true });
      const previous = qc.getQueryData<TagRule[]>(listKey);
      if (previous) {
        const byUuid = new Map(previous.map((rule) => [rule.uuid, rule]));
        const reordered = uuids.map((uuid) => byUuid.get(uuid)).filter((rule): rule is TagRule => rule !== undefined);
        if (reordered.length === previous.length) qc.setQueryData<TagRule[]>(listKey, reordered);
      }
      return { previous };
    },
    onError: (_error, _uuids, context) => {
      if (context?.previous) qc.setQueryData(listKey, context.previous);
    },
    onSuccess: (rules) => qc.setQueryData(listKey, rules),
    onSettled: () => invalidateTagRuleData(qc),
  });
}

/**
 * What a draft rule's conditions match now (POST /tag-rules/test), while `draft` is one the
 * server takes (null otherwise). The last answer stays on screen while the next one loads.
 */
export function useTagRuleTestQuery(draft: TagRuleTestInput | null, options?: QueryOverrides) {
  return useQuery({
    queryKey: tagRuleKeys.test(draft),
    queryFn: () => testTagRule(draft as TagRuleTestInput),
    enabled: draft !== null && (options?.enabled ?? true),
    placeholderData: keepPreviousData,
    ...(options?.meta ? { meta: options.meta } : {}),
  });
}
