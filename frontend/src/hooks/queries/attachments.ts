import { useQuery } from '@tanstack/react-query';
import {
  getAttachmentsByTransaction,
} from '../../services/api';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

export const attachmentKeys = {
  all: ['attachments'] as const,
  byTransaction: (uuid: string) => ['attachments', 'transaction', uuid] as const,
};

/** Attachments for a transaction. `undefined` uuid disables the query. */
export function useTransactionAttachmentsQuery(transactionUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: attachmentKeys.byTransaction(transactionUuid ?? ''),
    queryFn: () => getAttachmentsByTransaction(transactionUuid as string),
    enabled: !!transactionUuid,
    ...options,
  });
}
