import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { SyncLog } from '@nuggets/shared';
import {
  getImportSettings, updateImportSettings, getImportUsers,
  getImportStatus, getImportSyncLog,
  runManualSync, syncAccount, testImportConnection,
} from '../../services/api';
import { importKeys } from './keys';
import { invalidateTransactionData, useKeepPreviousLedgerData } from './invalidation';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

export function useImportSettingsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...importKeys.all, 'settings'], queryFn: getImportSettings, ...options });
}
export function useImportUsersQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...importKeys.all, 'users'], queryFn: getImportUsers, ...options });
}
/** A page of the sync log, filtered. The page on screen stays while the next page or filter loads. */
export function useImportSyncLogQuery(...args: Parameters<typeof getImportSyncLog>) {
  const keepPreviousPage = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getImportSyncLog>>>();
  return useQuery({
    queryKey: [...importKeys.all, 'syncLog', args],
    queryFn: () => getImportSyncLog(...args),
    placeholderData: keepPreviousPage,
  });
}
export function useImportStatusQuery(...args: Parameters<typeof getImportStatus>) {
  return useQuery({ queryKey: [...importKeys.all, 'status', args], queryFn: () => getImportStatus(...args) });
}
/** The ledger's newest sync log entry alone: the Settings page's bank status, and whether a sync is running now. */
export function useLatestImportSyncQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: latestSyncKey, queryFn: latestSync, ...options });
}
const latestSyncKey = [...importKeys.all, 'syncLog', 'latest'] as const;
const latestSync = async () => (await getImportSyncLog(1, 0)).syncLogs[0] ?? null;

/**
 * Past this, a sync the log still says is running is one a stopped server left behind
 * ('started' for good), not one running now.
 */
export const SYNC_RUNS_AT_MOST_MS = 60 * 60 * 1000;
/** How often the newest sync is read again while one runs. */
const RUNNING_POLL_MS = 5000;
/** When the newest sync began, if the log says it is still running; null otherwise. */
const runningSince = (latest: SyncLog | null | undefined): number | null =>
  latest?.sync_status === 'started' ? new Date(latest.sync_start_time ?? latest.created_at).getTime() : null;
const runningAt = (latest: SyncLog | null | undefined, now: number): boolean => {
  const since = runningSince(latest);
  return since !== null && now - since < SYNC_RUNS_AT_MOST_MS;
};

/**
 * Whether a sync of the ledger is running now: its newest sync, read quietly (the newest-sync
 * query's own cache), and again every few seconds while one runs, so a page sees it end. The
 * clock ticks too while the log says one runs, so one a stopped server left behind stops
 * counting once it is past the hour, with or without a new answer.
 */
export function useImportSyncRunningQuery(): { running: boolean; refetch: () => Promise<unknown> } {
  const query = useQuery({
    queryKey: latestSyncKey,
    queryFn: latestSync,
    refetchInterval: (current) => (runningAt(current.state.data, Date.now()) ? RUNNING_POLL_MS : false),
    meta: { suppressErrorToast: true },
  });
  const since = runningSince(query.data);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return undefined;
    const timer = setInterval(() => setNow(Date.now()), RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, [since]);
  // Before the first tick `now` is when the page opened: a sync that began since counts as running.
  return { running: since !== null && now - since < SYNC_RUNS_AT_MOST_MS, refetch: query.refetch };
}

// An import run adds and changes transactions, so everything derived from them too.
function useInvalidateImports() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: importKeys.all });
    invalidateTransactionData(qc);
  };
}

export function useUpdateImportSettingsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Parameters<typeof updateImportSettings>[0]) => updateImportSettings(data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: importKeys.all }),
  });
}
export function useRunManualSyncMutation() {
  const invalidate = useInvalidateImports();
  return useMutation({ mutationFn: (args: Parameters<typeof runManualSync>) => runManualSync(...args), onSuccess: invalidate });
}
export function useSyncAccountMutation() {
  const invalidate = useInvalidateImports();
  return useMutation({ mutationFn: (args: Parameters<typeof syncAccount>) => syncAccount(...args), onSuccess: invalidate });
}
export function useTestImportConnectionMutation() {
  return useMutation({ mutationFn: () => testImportConnection() });
}
