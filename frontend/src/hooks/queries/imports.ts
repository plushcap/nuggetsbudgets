import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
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
/** The ledger's newest sync log entry alone: the Settings page's "Synced …" badge. */
export function useLatestImportSyncQuery(options?: QueryOverrides) {
  return useQuery({
    queryKey: [...importKeys.all, 'syncLog', 'latest'],
    queryFn: async () => (await getImportSyncLog(1, 0)).syncLogs[0] ?? null,
    ...options,
  });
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
