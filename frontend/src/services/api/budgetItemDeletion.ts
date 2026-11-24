/**
 * Deleting budget items that have history: the report of what a delete would do, the fixes
 * that clear what keeps it from running, and the delete itself (a ledger admin's).
 *
 * Every answer is read with its `@nuggets/shared` response schema (parseAnswer), and the
 * report's query string is built from the route's own query schema (queryString).
 */
import {
  budgetItemDeletedResponseSchema,
  budgetItemDeletionReportQuery,
  budgetItemDeletionReportResponseSchema,
  deletionDeleteAttachmentsResponseSchema,
  deletionMoveAttachmentsResponseSchema,
  deletionMoveBalanceResponseSchema,
  deletionMoveTransfersResponseSchema,
  deletionTransactionsFixResponseSchema,
  queryString,
  type BudgetItemDeleted,
  type BudgetItemDeletionInput,
  type BudgetItemDeletionReport,
  type DeletionDeleteAttachmentsInput,
  type DeletionMoveAttachmentsInput,
  type DeletionMoveBalanceAnswer,
  type DeletionMoveBalanceInput,
  type DeletionMoveTransfersAnswer,
  type DeletionMoveTransfersInput,
  type DeletionReassignTransactionsInput,
  type DeletionTransactionsFixAnswer,
} from '@nuggets/shared';
import { apiGet, apiPost } from './base';
import { parseAnswer } from './parseAnswer';

export type {
  BudgetItemDeleted,
  BudgetItemDeletionReport,
  BudgetItemDeletionReportItem,
  DeletionMoveBalanceAnswer,
  DeletionMoveTransfersAnswer,
  DeletionTransactionsFixAnswer,
} from '@nuggets/shared';

/** What deleting the items would do: what blocks it and what each fix needs, and what goes with them. */
export const getBudgetItemDeletionReport = async (uuids: readonly string[]): Promise<BudgetItemDeletionReport> =>
  parseAnswer(
    budgetItemDeletionReportResponseSchema,
    await apiGet<unknown>(`/budgets/item-deletion/report${queryString(budgetItemDeletionReportQuery, { items: uuids.join(',') })}`),
    'budget item deletion report',
  );

/**
 * Delete the items and everything that goes with them (a ledger admin's). Refused, 409
 * BUDGET_ITEM_DELETE_BLOCKED, while anything blocks it; nothing is deleted then.
 */
export const deleteBudgetItems = async (body: BudgetItemDeletionInput): Promise<BudgetItemDeleted> =>
  parseAnswer(budgetItemDeletedResponseSchema, await apiPost<unknown>('/budgets/item-deletion', body), 'budget items deleted');

/** Move the item's transactions (not the ones a closed month keeps) to an item of the same kind. */
export const reassignDeletionTransactions = async (uuid: string, body: DeletionReassignTransactionsInput): Promise<DeletionTransactionsFixAnswer> =>
  parseAnswer(
    deletionTransactionsFixResponseSchema,
    await apiPost<unknown>(`/budgets/items/${encodeURIComponent(uuid)}/deletion-fixes/reassign-transactions`, body),
    'transactions reassigned',
  );

/** Unfile the item's transactions (not the ones a closed month keeps): no budget item, back to review. */
export const unfileDeletionTransactions = async (uuid: string): Promise<DeletionTransactionsFixAnswer> =>
  parseAnswer(
    deletionTransactionsFixResponseSchema,
    await apiPost<unknown>(`/budgets/items/${encodeURIComponent(uuid)}/deletion-fixes/unfile-transactions`, {}),
    'transactions unfiled',
  );

/** Move the envelope's money left to an envelope of the same kind; `preview: true` changes nothing. */
export const moveDeletionBalance = async (uuid: string, body: DeletionMoveBalanceInput): Promise<DeletionMoveBalanceAnswer> =>
  parseAnswer(
    deletionMoveBalanceResponseSchema,
    await apiPost<unknown>(`/budgets/items/${encodeURIComponent(uuid)}/deletion-fixes/move-balance`, body),
    'envelope balance moved',
  );

/** Move the attachments named to another budget item. */
export const moveDeletionAttachments = async (uuid: string, body: DeletionMoveAttachmentsInput): Promise<{ moved: number }> =>
  parseAnswer(
    deletionMoveAttachmentsResponseSchema,
    await apiPost<unknown>(`/budgets/items/${encodeURIComponent(uuid)}/deletion-fixes/move-attachments`, body),
    'attachments moved',
  );

/** Delete the attachments named; one on something else too is only taken off the item. */
export const deleteDeletionAttachments = async (uuid: string, body: DeletionDeleteAttachmentsInput): Promise<{ deleted: number; detached: number }> =>
  parseAnswer(
    deletionDeleteAttachmentsResponseSchema,
    await apiPost<unknown>(`/budgets/items/${encodeURIComponent(uuid)}/deletion-fixes/delete-attachments`, body),
    'attachments deleted',
  );

/** Move the item's side of the budget moves named to an item of the same kind, in the same months; `preview: true` changes nothing. */
export const moveDeletionTransfers = async (uuid: string, body: DeletionMoveTransfersInput): Promise<DeletionMoveTransfersAnswer> =>
  parseAnswer(
    deletionMoveTransfersResponseSchema,
    await apiPost<unknown>(`/budgets/items/${encodeURIComponent(uuid)}/deletion-fixes/move-transfers`, body),
    'budget moves moved',
  );
