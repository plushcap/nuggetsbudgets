import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createW2,
  deleteAttachment,
  deleteW2,
  getW2,
  getW2Attachments,
  getW2s,
  getW2Summary,
  updateW2,
  uploadW2Attachments,
  type W2CreateInput,
  type W2ListParams,
  type W2SummaryParams,
  type W2UpdateInput,
} from '../../services/api';
import { paycheckKeys, w2Keys } from './keys';
import { useKeepPreviousLedgerData } from './invalidation';
import { invalidatePayYears, invalidatePayYearsOnClosed } from './payYears';

type QueryOverrides = { meta?: Record<string, unknown>; enabled?: boolean };

/** A page of W-2s, newest tax year first; the last page stays on screen while the next loads. */
export function useW2sQuery(params: W2ListParams, options?: QueryOverrides) {
  const keepPreviousPage = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getW2s>>>();
  return useQuery({
    queryKey: w2Keys.list({ ...params }),
    queryFn: () => getW2s(params),
    placeholderData: keepPreviousPage,
    ...options,
  });
}

/** Each tax year's W-2s added up, oldest first: the W-2s page's chart. */
export function useW2SummaryQuery(params: W2SummaryParams, options?: QueryOverrides) {
  return useQuery({ queryKey: w2Keys.summary({ ...params }), queryFn: () => getW2Summary(params), ...options });
}

/** One W-2 with its lines and documents. `undefined` disables it. */
export function useW2Query(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: w2Keys.detail(uuid ?? ''),
    queryFn: () => getW2(uuid ?? ''),
    enabled: !!uuid,
    ...options,
  });
}

/** A W-2's documents. */
export function useW2AttachmentsQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: w2Keys.attachments(uuid ?? ''),
    queryFn: () => getW2Attachments(uuid ?? ''),
    enabled: !!uuid,
    ...options,
  });
}

/**
 * Every W-2 write invalidates everything W-2-shaped (lists, details, documents and their counts)
 * and the employers, whose `w2_count` a W-2 added, moved or deleted changes (an employer with
 * W-2s is archived, not deleted). And the pay years, whose pay and comparison the W-2s make,
 * unless `movesPayYears` is false (a document). A write refused because its pay year was closed
 * meanwhile fetches the pay years again too, so the pages show the lock.
 */
function useW2Write<A, R>(write: (args: A) => Promise<R>, movesPayYears = true) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: w2Keys.all });
      void queryClient.invalidateQueries({
        queryKey: [...paycheckKeys.all, 'employers'],
      });
      if (movesPayYears) invalidatePayYears(queryClient);
    },
    onError: (error) => invalidatePayYearsOnClosed(queryClient, error),
  });
}

export const useCreateW2Mutation = () => useW2Write((body: W2CreateInput) => createW2(body));
export const useUpdateW2Mutation = () => useW2Write(({ uuid, body }: { uuid: string; body: W2UpdateInput }) => updateW2(uuid, body));
/**
 * Deletes a W-2. Its own detail and documents are marked stale but not refetched: its page is
 * still on screen until it moves to the list, and a refetch would read a 404 (and toast it).
 * The lists, the yearly summary, the employers' `w2_count` and the pay years are fetched again.
 */
export function useDeleteW2Mutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => deleteW2(uuid),
    onSuccess: (_answer, uuid) => {
      void queryClient.invalidateQueries({ queryKey: w2Keys.detail(uuid), refetchType: 'none' });
      void queryClient.invalidateQueries({ queryKey: w2Keys.attachments(uuid), refetchType: 'none' });
      void queryClient.invalidateQueries({ queryKey: w2Keys.lists() });
      void queryClient.invalidateQueries({ queryKey: w2Keys.summaries() });
      void queryClient.invalidateQueries({ queryKey: [...paycheckKeys.all, 'employers'] });
      invalidatePayYears(queryClient);
    },
    onError: (error) => invalidatePayYearsOnClosed(queryClient, error),
  });
}
export const useUploadW2AttachmentsMutation = () => useW2Write(({ uuid, files }: { uuid: string; files: readonly File[] }) => uploadW2Attachments(uuid, files), false);
/** Deletes a document through the attachments route every attachment shares. */
export const useDeleteW2AttachmentMutation = () => useW2Write((attachmentUuid: string) => deleteAttachment(attachmentUuid), false);
