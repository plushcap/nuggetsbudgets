/**
 * API Tags Module - Tag Operations
 *
 * Handles all tag-related API operations:
 * - CRUD operations for tags
 * - Tag hierarchy management
 *
 * Every answer is parsed with its `@nuggets/shared` schema, and the reports'
 * query strings are built from the routes' own query schemas.
 */

import {
  budgetItemTaggingResponseSchema,
  budgetItemTagsResponseSchema,
  queryString,
  reportRootListResponseSchema,
  tagBreakdownResponseSchema,
  tagDoneResponseSchema,
  tagListResponseSchema,
  tagReportQuery,
  tagReportRootSetResponseSchema,
  tagRowResponseSchema,
  tagSummaryResponseSchema,
  tagTimeSeriesQuery,
  tagTimeSeriesResponseSchema,
  tagTransactionsQuery,
  tagTransactionsResponseSchema,
  tagWithHierarchyResponseSchema,
  transactionTaggingResponseSchema,
  transactionTagsResponseSchema,
  type ReportRoot as SharedReportRoot,
  type TagBreakdownSlice,
  type TagReportRootSet,
  type TagSummary,
  type TagTimeSeriesBucket,
  type TagTransactionsResponse,
  type TransactionTagWithOrigin,
  type BudgetItemTag,
  type tagReportRootSchema,
  type tagWriteSchema,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPut } from './base';
import type { RequestBody, Tag } from './types';
import { parseAnswer } from './parseAnswer';
import { logger } from '../../utils/logger';

/** Summary stats for a tag (income/expense totals, counts): tagSummaryResponseSchema. */
export const getTagSummary = async (uuid: string): Promise<TagSummary> =>
  parseAnswer(tagSummaryResponseSchema, await apiGet<unknown>(`/tags/${uuid}/summary`), 'tag summary');

/**
 * Every tag's summary in a range of calendar days (all time without one): the count and
 * totals of the transactions carrying the tag or a tag below it, each once. Rows of
 * tagSummaryResponseSchema, as GET /tags/:uuid/summary answers one tag.
 */
export const getTagSummaries = async (
  params?: { start_date?: string | undefined; end_date?: string | undefined },
): Promise<TagSummary[]> => {
  const q = queryString(tagReportQuery, { start_date: params?.start_date, end_date: params?.end_date });
  return parseAnswer(tagSummaryResponseSchema.array(), await apiGet<unknown>(`/tags/summaries${q}`), 'tag summaries');
};

/** Transactions for a tag (optionally windowed/paginated): rows of the shared transaction list. */
export const getTagTransactions = async (
  uuid: string,
  params?: { start_date?: string | undefined; limit?: number | undefined; offset?: number | undefined },
): Promise<TagTransactionsResponse> => {
  const q = queryString(tagTransactionsQuery, { start_date: params?.start_date, limit: params?.limit, offset: params?.offset });
  return parseAnswer(tagTransactionsResponseSchema, await apiGet<unknown>(`/tags/${uuid}/transactions${q}`), 'tag transactions');
};

/** One aggregated received/spent bucket of a tag's transaction time series (amounts as numbers). */
export type TagTimeseriesBucket = TagTimeSeriesBucket;

/**
 * Server-aggregated received/spent time series for a tag's transactions,
 * bucketed by day/week/month — replaces fetching thousands of raw rows just to
 * bucket them in the browser.
 */
export const getTagTimeseries = async (
  uuid: string,
  params?: { start_date?: string | undefined; bucket?: 'day' | 'week' | 'month' | undefined },
): Promise<{ bucket: string; series: TagTimeseriesBucket[] }> => {
  const q = queryString(tagTimeSeriesQuery, { start_date: params?.start_date, bucket: params?.bucket });
  return parseAnswer(tagTimeSeriesResponseSchema, await apiGet<unknown>(`/tags/${uuid}/timeseries${q}`), 'tag time series');
};

/** A tag's totals split across its direct sub-tags and itself, over a range of calendar days (both ends optional, inclusive). */
export const getTagBreakdown = async (
  uuid: string,
  params?: { start_date?: string | undefined; end_date?: string | undefined },
): Promise<{ breakdown: TagBreakdownSlice[] }> => {
  const q = queryString(tagReportQuery, { start_date: params?.start_date, end_date: params?.end_date });
  return parseAnswer(tagBreakdownResponseSchema, await apiGet<unknown>(`/tags/${uuid}/breakdown${q}`), 'tag breakdown');
};

/**
 * POST /api/tags and PUT /api/tags/:uuid body (tagWriteSchema), and the parent (by id; null
 * for a top-level tag), which the schema passes to the tag service.
 */
export type TagWriteBody = RequestBody<typeof tagWriteSchema> & { parent_id?: number | null | undefined };

/**
 * Get all tags
 *
 * @returns Array of all tags with hierarchy information
 */
export const getTags = async (): Promise<Tag[]> =>
  parseAnswer(tagListResponseSchema, await apiGet<unknown>('/tags'), 'tags');

/**
 * Get a single tag by UUID
 *
 * @param uuid - Tag UUID
 * @returns Tag with hierarchy information
 */
export const getTag = async (uuid: string): Promise<Tag> =>
  parseAnswer(tagWithHierarchyResponseSchema, await apiGet<unknown>(`/tags/${uuid}`), 'tag');

/**
 * Get the tags applied to a transaction, each with how it came (by hand, or a tag rule's).
 *
 * @param transactionUuid - Transaction UUID
 * @returns The tags applied to the transaction (empty array if none / on error)
 */
export const getTransactionTags = async (transactionUuid: string): Promise<TransactionTagWithOrigin[]> => {
  try {
    return parseAnswer(transactionTagsResponseSchema, await apiGet<unknown>(`/tags/transaction/${transactionUuid}`), 'transaction tags');
  } catch (error) {
    // Kept: the error is swallowed here, and an answer that doesn't match its schema is logged nowhere else.
    logger.error({ err: error, transactionUuid }, 'Failed to fetch transaction tags');
    return [];
  }
};

/**
 * Create a new tag
 *
 * @param tagData - Tag data (name, color, icon, parent_id, etc.)
 * @returns Newly created tag (its own columns)
 */
export const createTag = async (tagData: TagWriteBody): Promise<Tag> =>
  parseAnswer(tagRowResponseSchema, await apiPost<unknown>('/tags', tagData), 'tag');

/**
 * Update a tag
 *
 * @param uuid - Tag UUID
 * @param tagData - The whole tag (a parent not sent keeps the current one)
 * @returns Updated tag (its own columns)
 */
export const updateTag = async (uuid: string, tagData: TagWriteBody): Promise<Tag> =>
  parseAnswer(tagRowResponseSchema, await apiPut<unknown>(`/tags/${uuid}`, tagData), 'tag');

/**
 * Delete a tag
 *
 * @param uuid - Tag UUID
 */
export const deleteTag = async (uuid: string): Promise<void> => {
  parseAnswer(tagDoneResponseSchema, await apiDelete<unknown>(`/tags/${uuid}`), 'deleted tag');
};

// ==================== BUDGET ITEM TAG OPERATIONS ====================

/**
 * Get tags for a specific budget item
 *
 * @param budgetItemUuid - Budget item UUID
 * @returns Array of tags associated with the budget item, each with its report namespace and how it came
 */
export const getBudgetItemTags = async (budgetItemUuid: string): Promise<BudgetItemTag[]> =>
  parseAnswer(budgetItemTagsResponseSchema, await apiGet<unknown>(`/tags/budget-items/${budgetItemUuid}/tags`), 'budget item tags');

/**
 * Add a tag to a budget item
 *
 * @param budgetItemUuid - Budget item UUID
 * @param tagId - Tag ID to add
 * @returns Response with success message
 */
export const addTagToBudgetItem = async (budgetItemUuid: string, tagId: number): Promise<{ success: boolean; message: string }> =>
  parseAnswer(
    budgetItemTaggingResponseSchema,
    await apiPost<unknown>(`/tags/budget-items/${budgetItemUuid}/tags`, { tag_id: tagId }),
    'budget item tagging',
  );

/**
 * Remove a tag from a budget item
 *
 * @param budgetItemUuid - Budget item UUID
 * @param tagId - Tag ID to remove
 * @returns Response with success message
 */
export const removeTagFromBudgetItem = async (budgetItemUuid: string, tagId: number): Promise<{ success: boolean; message: string }> =>
  parseAnswer(tagDoneResponseSchema, await apiDelete<unknown>(`/tags/budget-items/${budgetItemUuid}/tags/${tagId}`), 'budget item untagged');

/**
 * Apply a tag to a transaction by tag id.
 *
 * Distinct from {@link applyTagToTransaction}, which uses the
 * `/transactions/{uuid}/tags/{tagUuid}` (tag-uuid) endpoint. The transaction
 * detail tag editor works in terms of numeric tag ids, so it targets the
 * `/tags/transaction/{uuid}` (tag-id) endpoint instead.
 *
 * @param transactionUuid - Transaction UUID
 * @param tagId - Tag ID to add
 */
export const addTransactionTag = async (transactionUuid: string, tagId: number): Promise<void> => {
  parseAnswer(transactionTaggingResponseSchema, await apiPost<unknown>(`/tags/transaction/${transactionUuid}`, { tag_id: tagId }), 'transaction tagging');
};

/**
 * Remove a tag from a transaction by tag id.
 *
 * @param transactionUuid - Transaction UUID
 * @param tagId - Tag ID to remove
 */
export const removeTransactionTag = async (transactionUuid: string, tagId: number): Promise<void> => {
  parseAnswer(tagDoneResponseSchema, await apiDelete<unknown>(`/tags/transaction/${transactionUuid}/tag/${tagId}`), 'transaction untagged');
};

// ==================== REPORT NAMESPACE OPERATIONS ====================

/** A report namespace: reportRootResponseSchema. */
export type ReportRoot = SharedReportRoot;

/**
 * List all report-namespace tags (is_report_root = true).
 */
export const getReportRoots = async (): Promise<ReportRoot[]> =>
  parseAnswer(reportRootListResponseSchema, await apiGet<unknown>('/tags/report-roots'), 'report roots');

/**
 * Mark or unmark a top-level tag as a report namespace root.
 * Optionally set its `report_flow_measure`.
 */
export const updateTagReportRoot = async (
  uuid: string,
  payload: RequestBody<typeof tagReportRootSchema>
): Promise<TagReportRootSet> =>
  parseAnswer(tagReportRootSetResponseSchema, await apiPut<unknown>(`/tags/${uuid}/report-root`, payload), 'tag report root');
