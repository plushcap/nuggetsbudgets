/**
 * API Transactions Module - Transaction Operations
 * 
 * Handles all transaction-related API operations:
 * - CRUD operations for transactions
 * - Pagination and filtering
 * - Bulk operations
 * - Transaction queries with various filter options
 */

import { apiDelete, apiGet, apiPost, apiPut } from './base';
import type { Patch, RequestBody, Transaction } from './types';
import {
  queryString,
  transactionCreatedResponseSchema,
  transactionDeletedResponseSchema,
  transactionListQuerySchema,
  transactionNeighboursQuerySchema,
  tagReportQuery,
  transactionNeighboursResponseSchema,
  type TransactionNeighbours,
  transactionPageQuerySchema,
  transactionTagDoneResponseSchema,
  transferResponseSchema,
  type TransactionCreatedResponse,
  type TransferResponse,
  type transactionBulkUpdatesSchema,
  type transactionCreateSchema,
  type transactionUpdateSchema,
  transactionBulkEditResponseSchema,
  transactionBulkTagResponseSchema,
  type TransactionBulkTagResponse,
  transactionDetailResponseSchema,
  transactionPageResponseSchema,
  transactionResponseSchema,
  transactionWithSplitsResponseSchema,
  type TransactionBulkEditResponse,
  type TransactionDetail,
  type TransactionPageResponse,
  type PairTransactionType,
  type TransactionType,
  type TransactionWithSplits,
  transactionCategoryResponseSchema,
  type TransactionCategoryResponse,
} from '@nuggets/shared';
import { z } from 'zod';
import { parseAnswer } from './parseAnswer';
import { logger } from '../../utils/logger';


/**
 * Get paginated transactions with flexible filter object
 * 
 * @param page - Page number (default: 1)
 * @param limit - Items per page (default: 20)
 * @param filters - Object containing filter key-value pairs
 * @returns Paginated transaction response
 */
export const getPaginatedTransactionsWithFilters = async (
  page: number = 1,
  limit: number = 20,
  filters: Record<string, string> = {}
): Promise<TransactionPageResponse> => {
  // The route's own query schema writes and checks the query.
  const query = queryString(transactionPageQuerySchema, { ...filters, page, limit });
  return parseAnswer(transactionPageResponseSchema, await apiGet<unknown>(`/transactions/paginated${query}`), 'transactions page');
};

/**
 * Get all transactions with filter parameters (unpaginated)
 * 
 * @param filters - Object containing filter key-value pairs
 * @returns Filtered array of transactions
 */
export const getTransactionsWithFilters = async (filters: Record<string, string> = {}): Promise<Transaction[]> =>
  parseAnswer(z.array(transactionResponseSchema), await apiGet<unknown>(`/transactions${queryString(transactionListQuerySchema, filters)}`), 'transactions');

/**
 * Get a single transaction by UUID
 * 
 * @param uuid - Transaction UUID
 * @returns Transaction details, with its splits and their tags
 */
export const getTransaction = async (uuid: string): Promise<TransactionWithSplits> =>
  // Its splits come with their tags, which the split editor starts from.
  parseAnswer(transactionWithSplitsResponseSchema, await apiGet<unknown>(`/transactions/${uuid}`), 'transaction');

/**
 * The transactions above and below one in the paged list with these filters
 * (/transactions/paginated's own, without a page): the detail page's previous and next.
 */
export const getTransactionNeighbours = async (uuid: string, filters: Record<string, string> = {}): Promise<TransactionNeighbours> => {
  const query = queryString(transactionNeighboursQuerySchema, filters);
  return parseAnswer(
    transactionNeighboursResponseSchema,
    await apiGet<unknown>(`/transactions/${encodeURIComponent(uuid)}/neighbours${query}`),
    'transaction neighbours',
  );
};

/**
 * The transactions above and below one in a tag's list (/tags/:uuid/transactions, with its
 * range as `filters`): the detail page's previous and next when it was opened from the tag.
 */
export const getTagTransactionNeighbours = async (
  tagUuid: string,
  uuid: string,
  filters: Record<string, string> = {},
): Promise<TransactionNeighbours> => {
  const query = queryString(tagReportQuery, filters);
  return parseAnswer(
    transactionNeighboursResponseSchema,
    await apiGet<unknown>(`/tags/${encodeURIComponent(tagUuid)}/transactions/${encodeURIComponent(uuid)}/neighbours${query}`),
    'tag transaction neighbours',
  );
};

/**
 * POST /api/transactions body (transactionCreateSchema): the account, amount,
 * date and type, the merchant, period and item by uuid or id, and the transaction's other
 * fields as the route reads them.
 */
export type TransactionCreateBody = RequestBody<typeof transactionCreateSchema> & {
  type: TransactionType;
} & Patch<Pick<Transaction, 'merchant_id' | 'description' | 'budget_period_id' | 'budget_item_id' | 'status' | 'review_status'>>;

/**
 * PUT /api/transactions/:uuid body: transactionUpdateSchema's fields. Text and
 * references take null for none; the amount, type, statuses and date never do, as the route
 * refuses them (400). Other fields go through and are ignored.
 */
export type TransactionEdit = RequestBody<typeof transactionUpdateSchema>;

/** PUT /api/transactions/bulk's `updates`: transactionBulkUpdatesSchema's fields; the statuses are never null. */
export type TransactionBulkEdit = RequestBody<typeof transactionBulkUpdatesSchema>;

/**
 * Create a new transaction
 *
 * @param data - Transaction data
 * @returns Created transaction, with its names (the answer has its uuid, not its id)
 */
export const createTransaction = async (
  data: TransactionCreateBody,
): Promise<TransactionCreatedResponse['transaction']> =>
  parseAnswer(transactionCreatedResponseSchema, await apiPost<unknown>('/transactions', data), 'created transaction').transaction;

/**
 * Update an existing transaction
 * 
 * @param uuid - Transaction UUID
 * @param data - Partial transaction data to update
 * @returns Updated transaction
 */
export const updateTransaction = async (uuid: string, data: TransactionEdit): Promise<TransactionDetail> =>
  parseAnswer(transactionDetailResponseSchema, await apiPut<unknown>(`/transactions/${uuid}`, data), 'transaction');

/**
 * Delete a transaction
 * 
 * @param uuid - Transaction UUID
 */
export const deleteTransaction = async (uuid: string): Promise<void> => {
  parseAnswer(transactionDeletedResponseSchema, await apiDelete<unknown>(`/transactions/${uuid}`), 'deleted transaction');
};

/**
 * Update multiple transactions at once
 * 
 * @param transactionUuids - Array of transaction UUIDs to update
 * @param updates - Partial transaction data to apply to all transactions
 * @returns Result with count of updated transactions and updated transaction data
 */
export const bulkUpdateTransactions = async (
  transactionUuids: string[], 
  updates: TransactionBulkEdit
): Promise<TransactionBulkEditResponse> =>
  parseAnswer(transactionBulkEditResponseSchema, await apiPut<unknown>('/transactions/bulk', { transactionUuids, updates }), 'bulk edit');

export interface TransferPayload {
  source_account_id: number | null;
  destination_account_id: number | null;
  amount: number;
  transaction_date: string;
  type: PairTransactionType;
  description: string;
  budget_period_id: number | null;
  /**
   * A savings move's one budget item, on the side it counts on: the source's (from) or the
   * destination's (to), never both, and never on a transfer or a payment (400).
   */
  from_budget_item_uuid?: string;
  to_budget_item_uuid?: string;
}

/**
 * Move money between two accounts (a transfer, a payment, or a savings move, whose one side
 * may count in the budget). Creates the paired transactions on the backend; the answer says
 * which side, if any, is filed under a budget item (`budget_item_side`).
 */
export const createTransfer = async (data: TransferPayload): Promise<TransferResponse> =>
  parseAnswer(transferResponseSchema, await apiPost<unknown>('/transfer', data), 'transfer');

/**
 * Give a transaction a category by hand (PUT /transactions/:uuid/category), or with null take it
 * off, so the category rules (else its budget item's category) decide again. Answers what its
 * category is now, and where it came from.
 */
export const setTransactionCategory = async (transactionUuid: string, categoryUuid: string | null): Promise<TransactionCategoryResponse> =>
  parseAnswer(
    transactionCategoryResponseSchema,
    await apiPut<unknown>(`/transactions/${encodeURIComponent(transactionUuid)}/category`, { category_uuid: categoryUuid }),
    'transaction category',
  );

/**
 * Apply a tag to a transaction
 *
 * @param transactionUuid - Transaction UUID
 * @param tagUuid - Tag UUID to apply
 */
export const applyTagToTransaction = async (transactionUuid: string, tagUuid: string): Promise<void> => {
  parseAnswer(transactionTagDoneResponseSchema, await apiPost<unknown>(`/transactions/${transactionUuid}/tags/${tagUuid}`), 'transaction tag');
};

/**
 * Put each of the tags on each of the transactions, in one request: all of them, or (the
 * request refused) none. A tag a transaction already has stays as it is.
 *
 * @param transactionUuids - The transactions' uuids (at most BULK_TAG_MAX_TRANSACTIONS)
 * @param tagUuids - The tags' uuids (at most BULK_TAG_MAX_TAGS)
 * @returns How many taggings were added
 */
export const applyTagsToTransactions = async (transactionUuids: string[], tagUuids: string[]): Promise<TransactionBulkTagResponse> =>
  parseAnswer(transactionBulkTagResponseSchema, await apiPost<unknown>('/transactions/bulk/tags', { transactionUuids, tagUuids }), 'bulk tag');

/**
 * Remove a tag from a transaction
 * 
 * @param transactionUuid - Transaction UUID
 * @param tagUuid - Tag UUID to remove
 */
export const removeTagFromTransaction = async (transactionUuid: string, tagUuid: string): Promise<void> => {
  parseAnswer(transactionTagDoneResponseSchema, await apiDelete<unknown>(`/transactions/${transactionUuid}/tags/${tagUuid}`), 'transaction tag');
};
/** One split of a save: with a `uuid` the one there is, changed in place, each field left out staying as it is; without one, a new split. */
export interface SplitItem {
  uuid?: string;
  amount: number;
  budget_item_id?: number | null;
  budget_period_id?: number | null;
  budget_period_item_id?: number | null;
  description?: string;
  tag_ids?: number[];
  /** A category a person chose for the split (it stays, whatever the rules say); none: a category rule's, or its budget item's. */
  category_uuid?: string | null;
}

/**
 * Split a transaction into multiple budget allocations
 * 
 * @param transactionUuid - Parent transaction UUID
 * @param splits - Array of split items with amounts and budget assignments
 * @param unlinkBills - The person knows which bills lose a payment (a 409 SPLIT_PAYS_BILL names them)
 * @returns Updated parent transaction with children
 */
export const splitTransaction = async (
  transactionUuid: string, 
  splits: SplitItem[],
  unlinkBills = false
): Promise<Transaction> => {
  // Log splits before sending to help debug
  logger.debug({ transactionUuid, splits, splitCount: splits.length }, 'Sending split transaction request');
  splits.forEach((split, index) => {
    logger.debug({
      index,
      amount: split.amount,
      amountType: typeof split.amount,
      budgetItemId: split.budget_item_id,
      tagIds: split.tag_ids
    }, `Split ${index + 1} details`);
  });

  return parseAnswer(transactionWithSplitsResponseSchema, await apiPost<unknown>(`/transactions/${transactionUuid}/split`, { splits, ...(unlinkBills && { unlink_bills: true }) }), 'transaction');
};

/**
 * Unsplit a transaction (remove all child splits and restore parent)
 * 
 * @param transactionUuid - Parent transaction UUID
 * @param unlinkBills - As splitTransaction's
 * @returns Updated transaction
 */
export const unsplitTransaction = async (transactionUuid: string, unlinkBills = false): Promise<TransactionDetail> =>
  parseAnswer(
    transactionDetailResponseSchema,
    await apiDelete<unknown>(`/transactions/${transactionUuid}/unsplit${unlinkBills ? '?unlink_bills=true' : ''}`),
    'transaction',
  );
