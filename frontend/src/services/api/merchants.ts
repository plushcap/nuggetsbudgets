/**
 * API Merchants Module - Merchant Operations
 * 
 * Handles all merchant-related API operations:
 * - Merchant CRUD operations
 * - Merchant search and pagination
 * - Merchant rules (matching rules for transactions)
 * - Merchant image uploads
 * - Merchant merging and cleanup
 */

import {
  merchantApplyRulesResponseSchema,
  merchantImageResponseSchema,
  merchantListQuery,
  merchantListResponseSchema,
  merchantLiteListResponseSchema,
  merchantMergeResponseSchema,
  merchantPageQuery,
  merchantPageResponseSchema,
  merchantRemoveUnusedResponseSchema,
  merchantResponseSchema,
  merchantRuleListResponseSchema,
  merchantRuleMatchesQuery,
  merchantRuleMatchesResponseSchema,
  merchantRulePreviewResponseSchema,
  merchantRuleResponseSchema,
  merchantRuleSuggestionsResponseSchema,
  merchantTakeRuleMatchesResponseSchema,
  queryString,
  type CountedMerchantRuleMethod,
  type MerchantRuleMatches,
  type MerchantRuleSuggestions,
  type MerchantTakeRuleMatches,
  type MerchantLite as SharedMerchantLite,
  type MerchantPageResponse,
  type MerchantShow,
  type MerchantSort,
  type MerchantRuleMethod,
  type MerchantRulePreview,
  type merchantCreateSchema,
  type merchantRuleCreateSchema,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPostFormData, apiPut } from './base';
import type { Merchant, MerchantRule, Patch, RequestBody } from './types';
import { parseAnswer } from './parseAnswer';

// ====================================================================
// MERCHANT CRUD OPERATIONS
// ====================================================================

/**
 * Get all merchants.
 *
 * Pass `{ lite: true }` for the lightweight shape (id, uuid, name,
 * merchant_website only) that skips the expensive per-merchant transaction /
 * rule COUNT aggregations. Use it wherever you only need id -> name (selectors,
 * dropdowns); the default (with counts) is for the merchant management UI.
 */
export function getMerchants(options: { lite: true }): Promise<MerchantLite[]>;
export function getMerchants(options?: { lite?: false }): Promise<Merchant[]>;
export function getMerchants(options?: { lite?: boolean }): Promise<Merchant[] | MerchantLite[]>;
export async function getMerchants(options?: { lite?: boolean }): Promise<Merchant[] | MerchantLite[]> {
  const lite = options?.lite === true;
  const raw = await apiGet<unknown>(`/merchants${queryString(merchantListQuery, { fields: lite ? 'lite' : undefined })}`);
  return lite ? parseAnswer(merchantLiteListResponseSchema, raw, 'merchants (lite)') : parseAnswer(merchantListResponseSchema, raw, 'merchants');
}

/** A merchant as `GET /merchants?fields=lite` lists it: only what a selector needs, no counts. */
export type MerchantLite = SharedMerchantLite;

/**
 * A page of merchants as the server chooses it: searched (name, website, notes), kept to a
 * cleanup view (`show`) and ordered (`sort`); every merchant by name without them.
 */
export const getPaginatedMerchants = async (
  page: number = 1,
  limit: number = 50,
  search: string = '',
  view: { sort?: MerchantSort | undefined; show?: MerchantShow | undefined } = {},
): Promise<MerchantPageResponse> => {
  const query = queryString(merchantPageQuery, { page, limit, search: search.trim(), sort: view.sort, show: view.show });
  return parseAnswer(merchantPageResponseSchema, await apiGet<unknown>(`/merchants/paginated${query}`), 'merchants page');
};

/**
 * Get a single merchant by UUID
 */
export const getMerchant = async (uuid: string): Promise<Merchant> =>
  parseAnswer(merchantResponseSchema, await apiGet<unknown>(`/merchants/${uuid}`), 'merchant');

/**
 * What a create or an update sends: the name and website as
 * merchantCreateSchema reads them, and the merchant's other fields, each as its value or null
 * for none (the route reads them as sent; an update clears one left out).
 */
export type MerchantWrite = RequestBody<typeof merchantCreateSchema> &
  Patch<Pick<Merchant, 'merchant_accountid' | 'merchant_image' | 'notes' | 'instructions'>>;

/**
 * Create a new merchant
 */
export const createMerchant = async (merchantData: MerchantWrite): Promise<Merchant> =>
  parseAnswer(merchantResponseSchema, await apiPost<unknown>('/merchants', merchantData), 'merchant');

/**
 * Update an existing merchant
 */
export const updateMerchant = async (uuid: string, merchantData: MerchantWrite): Promise<Merchant> =>
  parseAnswer(merchantResponseSchema, await apiPut<unknown>(`/merchants/${uuid}`, merchantData), 'merchant');

/**
 * Delete a merchant with optional replacement merchant (204, no body).
 */
export const deleteMerchant = async (uuid: string, replacementMerchantUuid?: string): Promise<void> => {
  const body = replacementMerchantUuid ? { replacementMerchantId: replacementMerchantUuid } : {};
  await apiDelete<void>(`/merchants/${uuid}`, { data: body, answer: 'none' });
};

/**
 * Merge two merchants (source into target)
 */
export const mergeMerchants = async (sourceMerchantUuid: string, targetMerchantUuid: string): Promise<void> => {
  parseAnswer(merchantMergeResponseSchema, await apiPost<unknown>(`/merchants/${sourceMerchantUuid}/merge`, { targetMerchantUuid }), 'merchant merge');
};

/**
 * Upload an image for a merchant
 */
export const uploadMerchantImage = async (merchantUuid: string, file: File): Promise<{ message: string; merchant: Merchant }> => {
  const formData = new FormData();
  formData.append('merchant_image', file);

  // Shared FormData helper attaches the X-CSRF-Token header (and omits Content-Type).
  return parseAnswer(
    merchantImageResponseSchema,
    await apiPostFormData<unknown>(`/merchants/${merchantUuid}/upload-image`, formData),
    'merchant image'
  );
};

// ====================================================================
// MERCHANT RULES
// ====================================================================

/**
 * Get all rules for a merchant
 */
export const getMerchantRules = async (merchantUuid: string): Promise<MerchantRule[]> =>
  parseAnswer(merchantRuleListResponseSchema, await apiGet<unknown>(`/merchants/${merchantUuid}/rules`), 'merchant rules');

/**
 * Create a new merchant rule
 */
/** POST and PUT body of a merchant rule (merchantRuleCreateSchema): its method and text. */
export type MerchantRuleWrite = RequestBody<typeof merchantRuleCreateSchema> & { method: MerchantRuleMethod };

export const createMerchantRule = async (merchantUuid: string, ruleData: MerchantRuleWrite): Promise<MerchantRule> =>
  parseAnswer(merchantRuleResponseSchema, await apiPost<unknown>(`/merchants/${merchantUuid}/rules`, ruleData), 'merchant rule');

/**
 * Update an existing merchant rule
 */
export const updateMerchantRule = async (ruleUuid: string, ruleData: MerchantRuleWrite): Promise<MerchantRule> =>
  parseAnswer(merchantRuleResponseSchema, await apiPut<unknown>(`/merchants/rules/${ruleUuid}`, ruleData), 'merchant rule');

/**
 * Delete a merchant rule (204, no body).
 */
export const deleteMerchantRule = async (ruleUuid: string): Promise<void> => {
  await apiDelete<void>(`/merchants/rules/${ruleUuid}`, { answer: 'none' });
};

/**
 * Test merchant rules to see which transactions they would match
 */
export const testMerchantRules = async (merchantUuid: string): Promise<MerchantRulePreview> =>
  parseAnswer(merchantRulePreviewResponseSchema, await apiPost<unknown>(`/merchants/${merchantUuid}/test-rules`), 'merchant rules preview');

/**
 * Apply merchant rules to specific transactions
 */
export const applyMerchantRules = async (
  merchantUuid: string,
  transactionIds: number[],
  options: { onlyWithoutMerchant?: boolean } = {},
): Promise<{
  updatedCount: number;
  skippedAssignedCount?: number | undefined;
  merchantName: string;
  message: string;
}> =>
  parseAnswer(
    merchantApplyRulesResponseSchema,
    await apiPost<unknown>(
      `/merchants/${merchantUuid}/apply-rules`,
      options.onlyWithoutMerchant ? { transactionIds, onlyWithoutMerchant: true } : { transactionIds },
    ),
    'merchant rules applied',
  );

/**
 * Rules that would give a merchant imported transactions without one, from bank text that
 * resembles its name or its rules, each counted by the server.
 */
export const getMerchantRuleSuggestions = async (merchantUuid: string): Promise<MerchantRuleSuggestions> =>
  parseAnswer(merchantRuleSuggestionsResponseSchema, await apiGet<unknown>(`/merchants/${merchantUuid}/rule-suggestions`), 'merchant rule suggestions');

/**
 * What a rule not saved yet would match among the imported transactions of the last twelve
 * months: those without a merchant (with their ids, the newest 500), the merchant's own
 * (`merchantUuid`) and other merchants'.
 */
export const countMerchantRuleMatches = async (rule: {
  method: CountedMerchantRuleMethod;
  text: string;
  merchantUuid?: string | undefined;
}): Promise<MerchantRuleMatches> => {
  const query = queryString(merchantRuleMatchesQuery, { method: rule.method, text: rule.text, merchant_uuid: rule.merchantUuid });
  return parseAnswer(merchantRuleMatchesResponseSchema, await apiGet<unknown>(`/merchants/rule-matches${query}`), 'merchant rule matches');
};

/**
 * Gives a merchant what its new rule matches among the imported transactions without a merchant
 * or under merchants the import created, and merges away those merchants it leaves with none.
 * `matchesToken` is the count's (countMerchantRuleMatches): the server refuses (409
 * RULE_MATCHES_CHANGED) when the transactions are no longer the ones counted.
 */
export const takeMerchantRuleMatches = async (
  merchantUuid: string,
  rule: { method: CountedMerchantRuleMethod; text: string; matchesToken: string },
): Promise<MerchantTakeRuleMatches> =>
  parseAnswer(
    merchantTakeRuleMatchesResponseSchema,
    await apiPost<unknown>(`/merchants/${merchantUuid}/take-rule-matches`, { method: rule.method, text: rule.text, matchesToken: rule.matchesToken }),
    'merchant rule matches taken',
  );

// ====================================================================
// MERCHANT ADMINISTRATIVE ACTIONS
// ====================================================================

/**
 * Remove all unused merchants: those no transaction, attachment, budget item, recurring
 * item, budget-item rule or usage history refers to (MerchantService.removeUnused)
 */
export const removeUnusedMerchants = async (): Promise<{
  message: string;
  removedCount: number;
  removedMerchants: Array<{ uuid: string; name: string }>;
}> =>
  parseAnswer(merchantRemoveUnusedResponseSchema, await apiPost<unknown>('/merchants/admin/remove-unused'), 'unused merchants removed');
