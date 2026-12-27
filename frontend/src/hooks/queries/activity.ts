import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActivityImportInput, ActivityTypes, TransactionActivitySetInput } from '@nuggets/shared';
import {
  createActivityType,
  deleteActivityType,
  getActivityReport,
  getActivityTypes,
  importActivity,
  renameActivityKind,
  setTransactionActivity,
  updateActivityType,
} from '../../services/api';
import { invalidateTransactionData } from './invalidation';
import { investmentKeys, transactionKeys } from './keys';

export const useActivityTypesQuery = () => useQuery({ queryKey: investmentKeys.activityTypes(), queryFn: getActivityTypes });
export const useActivityReportQuery = () => useQuery({ queryKey: investmentKeys.activityReport(), queryFn: getActivityReport });

/** A write of the ledger's types answers them all. The transactions and reports name them, so they are asked for again. */
function useActivityTypesWrite<A>(write: (args: A) => Promise<ActivityTypes>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (answer) => {
      queryClient.setQueryData(investmentKeys.activityTypes(), answer);
      void queryClient.invalidateQueries({ queryKey: investmentKeys.activityReport() });
      void queryClient.invalidateQueries({ queryKey: transactionKeys.all });
    },
  });
}
export const useRenameActivityKindMutation = () => useActivityTypesWrite(renameActivityKind);
export const useCreateActivityTypeMutation = () => useActivityTypesWrite(createActivityType);
export const useUpdateActivityTypeMutation = () => useActivityTypesWrite(({ uuid, name }: { uuid: string; name: string }) => updateActivityType(uuid, { name }));
export const useDeleteActivityTypeMutation = () => useActivityTypesWrite(deleteActivityType);

/** A person's activity type for a transaction. It may settle the account's others that say the same, so every list is asked for again. */
export function useSetTransactionActivityMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, body }: { uuid: string; body: TransactionActivitySetInput }) => setTransactionActivity(uuid, body),
    meta: { errorMessage: 'Could not change the activity type' },
    onSuccess: (answer, { uuid }) => {
      queryClient.setQueryData(transactionKeys.detail(uuid), (current: unknown) => (current && typeof current === 'object' ? { ...current, ...answer } : current));
      invalidateTransactionData(queryClient);
    },
  });
}

/** An account's history imported, or tried (`dry_run`), which changes nothing. */
export function useImportActivityMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ActivityImportInput) => importActivity(body),
    onSuccess: (answer) => {
      if (!answer.dry_run) invalidateTransactionData(queryClient);
    },
  });
}
