/**
 * API Net Worth Module - Net Worth Tracking Operations
 * 
 * Handles all net worth-related API operations:
 * - Current net worth snapshot
 * - Historical net worth data
 * - Trend analysis
 * - Snapshot management
 * - Data aggregation
 */

import { apiDelete, apiGet, apiPost } from './base';
import {
  currentNetWorthAnswerSchema,
  netWorthHistoryAnswerSchema,
  type CurrentNetWorthResponse as CurrentNetWorthSnapshot,
  type NetWorthHistoryAnswer,
  type NetWorthSnapshotResponse,
} from '@nuggets/shared';
import { parseAnswer } from './parseAnswer';

export type { CurrentNetWorthSnapshot };

/** GET /api/net-worth/current: today's net worth, computed when it is read. */
export interface CurrentNetWorthResponse {
  current_net_worth: CurrentNetWorthSnapshot;
}

/** One point of the history. */
export type NetWorthHistoryPoint = NetWorthSnapshotResponse;

/** GET /api/net-worth/history. */
export type NetWorthHistoryResponse = NetWorthHistoryAnswer;

/**
 * Get current net worth snapshot
 */
export const getCurrentNetWorth = async (): Promise<CurrentNetWorthResponse> =>
  parseAnswer(currentNetWorthAnswerSchema, await apiGet<unknown>('/net-worth/current'), 'net worth');

/**
 * Get net worth history for charting
 * @param period - 'day', 'week', 'month', 'year'
 * @param limit - Number of data points to return
 * @param fillGaps - Whether to fill gaps in data
 */
export const getNetWorthHistory = async (
  period: string = 'month', 
  limit: number = 12, 
  fillGaps: boolean = true
): Promise<NetWorthHistoryResponse> =>
  parseAnswer(
    netWorthHistoryAnswerSchema,
    await apiGet<unknown>(`/net-worth/history?period=${period}&limit=${limit}&fill_gaps=${fillGaps}`),
    'net worth history',
  );

/**
 * Clear all net worth snapshots (admin only)
 */
export const clearNetWorthSnapshots = async (): Promise<unknown> => apiDelete<unknown>('/net-worth/clear');

/**
 * Rebuild net worth history from account data (admin only)
 * @param months - Number of months to rebuild (default: 12)
 */
/**
 * POST /net-worth/rebuild's answer. The aggregate counts are absent when the
 * snapshots were created but aggregating them failed (then `warning` says so).
 */
export interface NetWorthRebuildResult {
  message: string;
  snapshots_created: number;
  weekly_aggregates?: number;
  monthly_aggregates?: number;
  earliest_date: string;
  latest_date: string;
  total_days: number;
  warning?: string;
}

/**
 * Rebuild the ledger's whole net-worth history, from its first transaction to today. It takes no
 * range: it sent `months`, which the route never read.
 */
export const rebuildNetWorthHistory = async (): Promise<NetWorthRebuildResult> => apiPost<NetWorthRebuildResult>('/net-worth/rebuild');
