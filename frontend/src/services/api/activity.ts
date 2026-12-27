/**
 * What the transactions of an investment account are: a transaction's activity type, the ledger's
 * own types (/api/activity-types), the activity report and the import of an account's history.
 * Every answer is parsed with its `@nuggets/shared` schema (investmentActivityApi.ts there).
 */
import {
  activityImportResultSchema,
  activityReportSchema,
  activityTypesSchema,
  transactionActivityResponseSchema,
  type ActivityImportInput,
  type ActivityImportResult,
  type ActivityKindRenameInput,
  type ActivityReport,
  type ActivityTypeCreateInput,
  type ActivityTypeUpdateInput,
  type ActivityTypes,
  type TransactionActivityResponse,
  type TransactionActivitySetInput,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

/** GET /activity-types: every built-in type with the ledger's name for it, and the ledger's own types under it. */
export const getActivityTypes = async (): Promise<ActivityTypes> => parseAnswer(activityTypesSchema, await apiGet<unknown>('/activity-types'), 'activity types');

/** PUT /activity-types/kinds: the ledger's name for a built-in type; null for its own again. */
export const renameActivityKind = async (body: ActivityKindRenameInput): Promise<ActivityTypes> => parseAnswer(activityTypesSchema, await apiPut<unknown>('/activity-types/kinds', body), 'activity types');

/** POST /activity-types: a type of the ledger's under a built-in one. */
export const createActivityType = async (body: ActivityTypeCreateInput): Promise<ActivityTypes> => parseAnswer(activityTypesSchema, await apiPost<unknown>('/activity-types', body), 'activity types');

/** PUT /activity-types/:uuid. */
export const updateActivityType = async (uuid: string, body: ActivityTypeUpdateInput): Promise<ActivityTypes> =>
  parseAnswer(activityTypesSchema, await apiPut<unknown>(`/activity-types/${encodeURIComponent(uuid)}`, body), 'activity types');

/** DELETE /activity-types/:uuid: its transactions count as the built-in type it was under. */
export const deleteActivityType = async (uuid: string): Promise<ActivityTypes> => parseAnswer(activityTypesSchema, await apiDelete<unknown>(`/activity-types/${encodeURIComponent(uuid)}`), 'activity types');

/** PUT /transactions/:uuid/activity: a person's answer, or `kind` null to go back to what Nuggets finds. */
export const setTransactionActivity = async (transactionUuid: string, body: TransactionActivitySetInput): Promise<TransactionActivityResponse> =>
  parseAnswer(transactionActivityResponseSchema, await apiPut<unknown>(`/transactions/${encodeURIComponent(transactionUuid)}/activity`, body), 'activity type');

/** GET /investments/reports/activity: totals by account, year, type and source, for every year on record. */
export const getActivityReport = async (): Promise<ActivityReport> => parseAnswer(activityReportSchema, await apiGet<unknown>('/investments/reports/activity'), 'activity report');

/** POST /investments/activity/import: with `dry_run`, what it would do. */
export const importActivity = async (body: ActivityImportInput): Promise<ActivityImportResult> => parseAnswer(activityImportResultSchema, await apiPost<unknown>('/investments/activity/import', body), 'import');
