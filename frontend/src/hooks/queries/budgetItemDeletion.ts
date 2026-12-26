import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import {
  deleteBudgetItems,
  deleteDeletionAttachments,
  getBudgetItemDeletionReport,
  moveDeletionAttachments,
  moveDeletionBalance,
  moveDeletionTransfers,
  reassignDeletionTransactions,
  unfileDeletionTransactions,
} from '../../services/api';
import { billKeys } from './bills';
import { invalidateDocuments } from './documents';
import { chatKeys, budgetKeys, categoryKeys, dashboardKeys, merchantKeys, reportKeys, tagKeys, transactionKeys } from './keys';
import { invalidateRetirementModels, invalidateTransactionData, useKeepPreviousLedgerData } from './invalidation';

/**
 * Deleting budget items with history: the report, its fixes and the delete.
 *
 * The report is under `budgetKeys.all`, so every budget or transaction write (a fix here, a
 * transfer on the Budget page, a month reopened on Close-out) marks it stale, and the page
 * shows what is left to fix as soon as a fix has been saved.
 */
export const budgetItemDeletionKeys = {
  /** One report, for the items in the order the page names them (sorted, so the same set shares it). */
  report: (uuids: readonly string[]) => [...budgetKeys.all, 'itemDeletion', [...uuids].sort().join(',')] as const,
};

/**
 * What deleting the items would do. Fresh every time it is shown: a count from before a fix
 * would mislead. While another set of items is asked for (one added to the delete, one left
 * out), the last report stays on screen (`isPlaceholderData`), never one from another ledger.
 */
export function useBudgetItemDeletionReportQuery(uuids: readonly string[]) {
  const keepPrevious = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getBudgetItemDeletionReport>>>();
  return useQuery({
    queryKey: budgetItemDeletionKeys.report(uuids),
    queryFn: () => getBudgetItemDeletionReport(uuids),
    enabled: uuids.length > 0,
    staleTime: 0,
    placeholderData: keepPrevious,
    // The page shows its own error (a 404 for an item deleted meanwhile, among them).
    meta: { suppressErrorToast: true },
  });
}

// A fix that moves or unfiles transactions changes everything derived from them, the budget
// (and so the report) among them.
function useInvalidateAfterTransactionsFix() {
  const qc = useQueryClient();
  return () => invalidateTransactionData(qc);
}

// A fix that changes planned amounts (a balance moved, a budget move's side moved) is a budget
// change: the budget, the report and the retirement plans' spending lines.
function useInvalidateAfterBudgetFix() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: budgetKeys.all });
    invalidateRetirementModels(qc);
  };
}

export function useReassignDeletionTransactionsMutation() {
  const invalidate = useInvalidateAfterTransactionsFix();
  return useMutation({
    mutationFn: ({ uuid, intoUuid }: { uuid: string; intoUuid: string }) => reassignDeletionTransactions(uuid, { into_uuid: intoUuid }),
    onSuccess: invalidate,
  });
}

export function useUnfileDeletionTransactionsMutation() {
  const invalidate = useInvalidateAfterTransactionsFix();
  return useMutation({ mutationFn: (uuid: string) => unfileDeletionTransactions(uuid), onSuccess: invalidate });
}

/** What moving an envelope's balance would do: changes nothing (`preview: true`), so it refreshes nothing. */
export function usePreviewDeletionBalanceMutation() {
  return useMutation({
    mutationFn: ({ uuid, intoUuid }: { uuid: string; intoUuid: string }) => moveDeletionBalance(uuid, { into_uuid: intoUuid, preview: true }),
  });
}

export function useMoveDeletionBalanceMutation() {
  const invalidate = useInvalidateAfterBudgetFix();
  return useMutation({
    mutationFn: ({ uuid, intoUuid }: { uuid: string; intoUuid: string }) => moveDeletionBalance(uuid, { into_uuid: intoUuid, preview: false }),
    onSuccess: invalidate,
  });
}

/** What moving the item's side of budget moves would do: changes nothing (`preview: true`). */
export function usePreviewDeletionTransfersMutation() {
  return useMutation({
    mutationFn: ({ uuid, intoUuid, eventUuids }: { uuid: string; intoUuid: string; eventUuids: string[] }) =>
      moveDeletionTransfers(uuid, { into_uuid: intoUuid, event_uuids: eventUuids, preview: true }),
  });
}

export function useMoveDeletionTransfersMutation() {
  const invalidate = useInvalidateAfterBudgetFix();
  return useMutation({
    mutationFn: ({ uuid, intoUuid, eventUuids }: { uuid: string; intoUuid: string; eventUuids: string[] }) =>
      moveDeletionTransfers(uuid, { into_uuid: intoUuid, event_uuids: eventUuids, preview: false }),
    onSuccess: invalidate,
  });
}

// An attachment counts in no figure: only the report (under the budget keys) and the documents change.
function useInvalidateAfterAttachmentFix() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: budgetKeys.all });
    invalidateDocuments(qc);
  };
}

export function useMoveDeletionAttachmentsMutation() {
  const invalidate = useInvalidateAfterAttachmentFix();
  return useMutation({
    mutationFn: ({ uuid, intoUuid, attachmentUuids }: { uuid: string; intoUuid: string; attachmentUuids: string[] }) =>
      moveDeletionAttachments(uuid, { into_uuid: intoUuid, attachment_uuids: attachmentUuids }),
    onSuccess: invalidate,
  });
}

export function useDeleteDeletionAttachmentsMutation() {
  const invalidate = useInvalidateAfterAttachmentFix();
  return useMutation({
    mutationFn: ({ uuid, attachmentUuids }: { uuid: string; attachmentUuids: string[] }) =>
      deleteDeletionAttachments(uuid, { attachment_uuids: attachmentUuids }),
    onSuccess: invalidate,
  });
}

/** Whether a query is about one of the records with these uuids: its key names one, at any depth. */
const namesAny = (queryKey: QueryKey, uuids: readonly string[]) => {
  const text = JSON.stringify(queryKey);
  return uuids.some((uuid) => text.includes(uuid));
};

/**
 * After a delete: everything the items' things were part of refreshes: the budget, their bills,
 * tags, notes and merchant suggestions, the categories' counts, the transactions (the rule that
 * filed one is gone), the dashboard and reports, the retirement plans' spending lines. The
 * queries about the deleted items themselves (the report, their pages) are only marked stale,
 * not refetched: the page still on screen would get 404s for them until it has moved on.
 */
const AFTER_DELETE = [
  budgetKeys.all,
  categoryKeys.all,
  chatKeys.all,
  billKeys.all,
  tagKeys.all,
  merchantKeys.all,
  transactionKeys.all,
  dashboardKeys.all,
  reportKeys.all,
];

function invalidateAfterDelete(qc: QueryClient, deleted: readonly string[]) {
  for (const queryKey of AFTER_DELETE) {
    void qc.invalidateQueries({ queryKey, predicate: (query) => !namesAny(query.queryKey, deleted) });
    void qc.invalidateQueries({ queryKey, predicate: (query) => namesAny(query.queryKey, deleted), refetchType: 'none' });
  }
  invalidateRetirementModels(qc);
}

export function useDeleteBudgetItemsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuids: string[]) => deleteBudgetItems({ items: uuids }),
    onSuccess: (_answer, uuids) => invalidateAfterDelete(qc, uuids),
  });
}
