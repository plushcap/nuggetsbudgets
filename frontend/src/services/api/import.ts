/**
 * API Import Module - Data Import Operations
 *
 * Handles the SimpleFin bank-import API operations:
 * - Import settings, status, and sync (manual + per-account)
 * - SimpleFin account discovery and sync log
 * - Fix budget period items
 *
 * Each answer is parsed with its `@nuggets/shared` schema.
 */

import {
  importAccountSyncResponseSchema,
  importAccountsResponseSchema,
  importSettingsResponseSchema,
  importStatusResponseSchema,
  importSyncLogQuery,
  importSyncResponseSchema,
  importTestSyncResponseSchema,
  importUsersResponseSchema,
  queryString,
  settingsActionResponseSchema,
  syncLogPageResponseSchema,
  type ImportAccountSyncResponse,
  type ImportSyncResponse,
  type SettingsActionResponse,
  type SyncLogPage,
} from '@nuggets/shared';
import { apiGet, apiPost, toLedgerWording } from './base';
import { parseAnswer } from './parseAnswer';
import type {
  ImportStatus,
  ImportSettingsResponse,
  ImportUsersResponse,
  TestImportConnectionResponse,
  ImportAccountsResponse,
} from './types';

// ====================================================================
// IMPORT STATUS AND SETTINGS
// ====================================================================

/**
 * Get import status
 */
export const getImportStatus = async (): Promise<ImportStatus> =>
  parseAnswer(importStatusResponseSchema, await apiGet<unknown>('/import/status'), 'import status');

/**
 * Get import settings. Their descriptions come from the server, which calls a ledger a
 * tenant, so they are shown in Ledger wording, as its errors are.
 */
export const getImportSettings = async (): Promise<ImportSettingsResponse> => {
  const result = parseAnswer(importSettingsResponseSchema, await apiGet<unknown>('/import/settings'), 'import settings');
  // `?? ''`: a production build reads a mismatched answer as it came (parseAnswer), maybe without one.
  const settings = Object.fromEntries(
    Object.entries(result.settings).map(([key, setting]) => [key, { ...setting, description: toLedgerWording(setting.description ?? '') }])
  ) as ImportSettingsResponse['settings'];
  return { ...result, settings };
};

/**
 * Update import settings
 */
export const updateImportSettings = async (settings: Record<string, string>): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/import/settings', { settings }), 'import settings saved');

/**
 * Get import users
 */
export const getImportUsers = async (): Promise<ImportUsersResponse> =>
  parseAnswer(importUsersResponseSchema, await apiGet<unknown>('/import/users'), 'import users');

// ====================================================================
// SYNC OPERATIONS
// ====================================================================

/**
 * How a manual sync ended. `status` is what its bank-sync-history row says: 'partial'
 * when accounts or transactions couldn't be saved, and `message` then says what. A sync
 * of the Ledger that is already running answers 409 instead (the rejection's message
 * says so).
 */
export type SyncAnswer = Pick<ImportAccountSyncResponse, 'success' | 'status' | 'message' | 'error'>;

/**
 * Run manual sync for all accounts
 */
export const runManualSync = async (): Promise<ImportSyncResponse> =>
  parseAnswer(importSyncResponseSchema, await apiPost<unknown>('/import/sync'), 'sync');

/**
 * Sync a specific account: how it ended, and what it did (`result`).
 */
export const syncAccount = async (accountUuid: string): Promise<ImportAccountSyncResponse> =>
  parseAnswer(importAccountSyncResponseSchema, await apiPost<unknown>(`/import/sync/${accountUuid}`), 'account sync');

/**
 * Test import connection
 */
export const testImportConnection = async (): Promise<TestImportConnectionResponse> =>
  parseAnswer(importTestSyncResponseSchema, await apiPost<unknown>('/import/test-sync'), 'test sync');

/**
 * Get import accounts
 */
export const getImportAccounts = async (): Promise<ImportAccountsResponse> =>
  parseAnswer(importAccountsResponseSchema, await apiGet<unknown>('/import/accounts'), 'import accounts');

/** What a page of the sync log is narrowed by (the route's filters): each left out is no filter. */
export interface SyncLogFilters {
  status?: string;
  trigger?: string;
  /** An account's uuid: the single-account syncs of that account. */
  account?: string;
  search?: string;
}

/**
 * A page of the ledger's sync log, newest first, filtered on the server, with the whole
 * log's counts and the statuses and triggers there are in it.
 */
export const getImportSyncLog = async (limit = 50, offset = 0, filters: SyncLogFilters = {}): Promise<SyncLogPage> =>
  parseAnswer(
    syncLogPageResponseSchema,
    await apiGet<unknown>(`/import/sync-log${queryString(importSyncLogQuery, { limit, offset, ...filters })}`),
    'sync log',
  );
