import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { CountedMerchantRuleMethod } from '@nuggets/shared';
import { countMerchantRuleMatches, getMerchantRuleSuggestions } from '../../services/api';
import { merchantKeys } from './keys';

/** A rule not saved yet, to count: its method and text, and the merchant it would be for (none on Add merchant). */
export interface UnsavedMerchantRule {
  method: CountedMerchantRuleMethod;
  text: string;
  merchantUuid?: string | undefined;
}

/**
 * The rules suggested for a merchant from its imports without a merchant. Under the merchant's
 * key, so a rule saved or applied (which invalidates the merchants) asks again.
 */
export function useMerchantRuleSuggestionsQuery(merchantUuid: string | undefined) {
  return useQuery({
    queryKey: [...merchantKeys.detail(merchantUuid ?? ''), 'rule-suggestions'],
    queryFn: () => getMerchantRuleSuggestions(merchantUuid as string),
    enabled: !!merchantUuid,
  });
}

/** The cache key of a rule's count. */
export const merchantRuleMatchesKey = (rule: UnsavedMerchantRule | null) =>
  [...merchantKeys.all, 'rule-matches', rule?.method ?? '', rule?.text ?? '', rule?.merchantUuid ?? ''] as const;

/**
 * What `rule` would match (null: nothing to count). The last answer stays up while the next
 * loads (`isPlaceholderData`), so a count being typed doesn't flicker.
 */
export function useMerchantRuleMatchesQuery(rule: UnsavedMerchantRule | null) {
  return useQuery({
    queryKey: merchantRuleMatchesKey(rule),
    queryFn: () => countMerchantRuleMatches(rule as UnsavedMerchantRule),
    enabled: rule !== null,
    placeholderData: keepPreviousData,
  });
}
