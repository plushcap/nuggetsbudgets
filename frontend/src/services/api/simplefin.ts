/**
 * API SimpleFin Module - SimpleFin Bank Integration Operations
 *
 * Handles SimpleFin integration API operations:
 * - Account connection/disconnection
 * - Import settings for accounts
 * - The bank accounts and transactions SimpleFin reports
 *
 * The org-level connection (saving a setup token, reading and removing the
 * connection) lives in `./organizations`. Each answer is parsed with its
 * `@nuggets/shared` schema.
 */

import {
  bankLinkChangedResponseSchema,
  queryString,
  simpleFinAccountDetailResponseSchema,
  simpleFinAccountTransactionsQuery,
  simpleFinAccountsResponseSchema,
  type SimpleFinAccountDetailResponse,
  type SimpleFinRawTransaction,
} from '@nuggets/shared';
import { apiGet, apiPatch, apiPost } from './base';
import { parseAnswer } from './parseAnswer';
import type { SimpleFinAccountsResponse } from './types';

export type { SimpleFinAccountDetailResponse, SimpleFinRawTransaction };

/**
 * Connect a Nuggets account to a SimpleFin bank account
 */
export const connectAccountToBank = async (accountUuid: string, importAccountId: string): Promise<void> => {
  parseAnswer(
    bankLinkChangedResponseSchema,
    await apiPost<unknown>(`/accounts/${accountUuid}/connect-bank`, {
      import_account_id: importAccountId
    }),
    'bank account linked',
  );
};

/**
 * Disconnect a bank account from SimpleFin
 */
export const disconnectBankAccount = async (accountUuid: string): Promise<void> => {
  parseAnswer(bankLinkChangedResponseSchema, await apiPost<unknown>(`/accounts/${accountUuid}/disconnect-bank`), 'bank account unlinked');
};

/**
 * Update account import settings
 */
export const updateAccountImportSettings = async (accountUuid: string, settings: {
  import_enabled?: boolean;
  import_account_rebalance?: boolean;
  import_auto_match_merchants?: boolean;
  import_auto_assign_budget_period?: boolean;
  import_auto_assign_budget_item?: boolean;
  import_auto_review?: boolean;
  import_default_assigned_to?: number | null;
}): Promise<void> => {
  parseAnswer(bankLinkChangedResponseSchema, await apiPatch<unknown>(`/accounts/${accountUuid}/import-settings`, settings), 'account import settings');
};

/**
 * Get all SimpleFin accounts with mapping and status info
 */
export const getSimpleFinAccounts = async (): Promise<SimpleFinAccountsResponse> =>
  parseAnswer(simpleFinAccountsResponseSchema, await apiGet<unknown>('/import/simplefin-accounts'), 'SimpleFin accounts');

/**
 * Live, read-only drill-down: pull the last `days` (default 60) of raw SimpleFin
 * data for ONE account. Nothing is stored server-side — research use only.
 */
export const getSimpleFinAccountTransactions = async (
  accountId: string,
  days = 60,
): Promise<SimpleFinAccountDetailResponse> => {
  const qs = queryString(simpleFinAccountTransactionsQuery, { account_id: accountId, days });
  return parseAnswer(simpleFinAccountDetailResponseSchema, await apiGet<unknown>(`/import/simplefin-account-transactions${qs}`), 'SimpleFin account detail');
};
