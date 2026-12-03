import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { TagRuleGives, TagRuleTestInput, TagRuleWriteInput } from '@nuggets/shared';
import {
  assignCategoryRuleMatches,
  createTagRule,
  deleteTagRule,
  getCategoryRuleReview,
  getTagRule,
  getTagRules,
  reorderTagRules,
  testTagRule,
  updateTagRule,
  type TagRule,
  type TagRuleFilter,
} from '../../services/api/tagRules';
import { reportKeys, tagKeys, tagRuleKeys, transactionKeys } from './keys';
import { invalidateKeys, invalidateTransactionData } from './invalidation';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

/** The filter as a query key: its set values only, so `{}` and `{ merchant_uuid: undefined }` share one. */
const filterKey = (filter: TagRuleFilter): Record<string, string> =>
  Object.fromEntries(Object.entries(filter).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

/**
 * What a rule write changes: the rules (every list, one rule, a draft's preview), and, since the
 * rules run again over the ledger, every tag on a transaction or a budget item and every
 * transaction's category, so the tags (their counts, a budget item's tags), the transactions
 * (their tags and categories) and the reports (the Sankey counts by tag, the money flow by
 * category). `removedUuid`: a rule deleted, whose own page isn't asked for again.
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
  return useMutation({
    mutationFn: (uuid: string) => deleteTagRule(uuid),
    meta: { errorMessage: 'Could not delete the rule' },
    onSuccess: (_answer, uuid) => invalidateTagRuleData(qc, uuid),
  });
}

/**
 * `rules` with the ones `order` names put in its order, in the places they hold between them; the
 * others (another kind's) stay where they are. How every list on screen shows a new order.
 */
export function reorderedInPlace(rules: readonly TagRule[], order: readonly string[]): TagRule[] {
  const named = new Set(order);
  const byUuid = new Map(rules.map((rule) => [rule.uuid, rule]));
  const queue = order.map((uuid) => byUuid.get(uuid)).filter((rule): rule is TagRule => rule !== undefined);
  let next = 0;
  return rules.map((rule) => (named.has(rule.uuid) ? (queue[next++] ?? rule) : rule));
}

/** A new order: every rule of the ledger, or (`gives`) every rule of one kind. */
export interface TagRuleOrder {
  uuids: string[];
  gives?: TagRuleGives;
}

/**
 * Put the rules in a new order: every rule, or every rule of one kind (`gives`), which take the
 * places they hold between them. Every list on screen (all the rules, or only one kind's) shows
 * it at once; a refusal puts them back and rejects.
 */
export function useReorderTagRulesMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuids, gives }: TagRuleOrder) => reorderTagRules(uuids, gives),
    onMutate: async ({ uuids }) => {
      await qc.cancelQueries({ queryKey: tagRuleKeys.lists() });
      const previous = qc.getQueriesData<TagRule[]>({ queryKey: tagRuleKeys.lists() });
      for (const [key, rules] of previous) {
        if (rules) qc.setQueryData<TagRule[]>(key, reorderedInPlace(rules, uuids));
      }
      return { previous };
    },
    onError: (_error, _order, context) => {
      for (const [key, rules] of context?.previous ?? []) qc.setQueryData(key, rules);
    },
    // The answer is the rules it named: every rule's list, or that kind's.
    onSuccess: (rules, { gives }) => qc.setQueryData(tagRuleKeys.list(filterKey(gives ? { gives } : {})), rules),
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

/**
 * A saved category rule's matches against its category (GET /tag-rules/:uuid/category-review),
 * asked again each time it is mounted (nothing kept), since what it shows is about to be written.
 */
export function useCategoryRuleReviewQuery(uuid: string, options?: QueryOverrides) {
  return useQuery({ queryKey: tagRuleKeys.review(uuid), queryFn: () => getCategoryRuleReview(uuid), staleTime: 0, gcTime: 0, ...options });
}

/**
 * Put a category rule's matches in its category, as a person's choice: the transactions' categories
 * change, so everything a transaction write changes is fetched again (the rules' counts with it).
 */
export function useAssignCategoryRuleMatchesMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, uuids }: { uuid: string; uuids: readonly string[] }) => assignCategoryRuleMatches(uuid, uuids),
    meta: { errorMessage: 'Could not put them in the category' },
    onSuccess: () => invalidateTransactionData(qc),
  });
}
