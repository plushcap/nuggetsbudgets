import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { DocumentFolderCreateInput, DocumentFolderUpdateInput, DocumentRecordKind, DocumentUpdateInput } from '@nuggets/shared';
import {
  createDocumentFolder,
  deleteDocument,
  deleteDocumentFolder,
  getDocumentFolders,
  getDocuments,
  getRecordDocuments,
  linkDocument,
  moveDocuments,
  unlinkDocument,
  updateDocument,
  updateDocumentFolder,
  uploadDocuments,
  uploadRecordDocuments,
  type DocumentListParams,
  type DocumentRecordRef,
  type RecordDocumentKind,
  type UploadFolder,
} from '../../services/api';
import { documentKeys, paycheckKeys, stockGrantKeys, taxFilingKeys, w2Keys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

/** The paycheck and W-2 queries that count a record's documents: lists and details. */
const SHOWS_DOCUMENTS = new Set<unknown>(['list', 'detail']);
const showsDocuments = (root: readonly unknown[]) => (query: { queryKey: readonly unknown[] }) =>
  query.queryKey[0] === root[0] && SHOWS_DOCUMENTS.has(query.queryKey[1]);

/**
 * After a document write: the library with every record's documents (`documentKeys.all`), and the
 * paycheck, W-2, stock grant and tax filing pages that count them (a grant's first upload makes its
 * folder, and a filing suggests the year's documents). The rest of the paychecks (employers, categories,
 * the summary) and the pay years don't show documents.
 */
export function invalidateDocuments(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: documentKeys.all });
  void queryClient.invalidateQueries({ predicate: showsDocuments(paycheckKeys.all) });
  void queryClient.invalidateQueries({ predicate: showsDocuments(w2Keys.all) });
  void queryClient.invalidateQueries({ queryKey: stockGrantKeys.all });
  void queryClient.invalidateQueries({ queryKey: taxFilingKeys.all });
}

function useDocumentWrite<A, R>(write: (args: A) => Promise<R>, errorMessage?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    ...(errorMessage === undefined ? {} : { meta: { errorMessage } }),
    onSuccess: () => invalidateDocuments(queryClient),
  });
}

/** Every folder, with its count of documents: of `record`'s alone when one is given. */
export function useDocumentFoldersQuery({ record, ...options }: QueryOverrides & { record?: DocumentRecordRef | undefined } = {}) {
  return useQuery({ queryKey: documentKeys.folders(record), queryFn: () => getDocumentFolders(record), ...options });
}

export function useDocumentsQuery(params: DocumentListParams, options?: QueryOverrides) {
  return useQuery({
    queryKey: documentKeys.list({ ...params }),
    queryFn: () => getDocuments(params),
    placeholderData: keepPreviousData,
    ...options,
  });
}

/** A record's documents. `undefined` uuid disables the query. */
export function useRecordDocumentsQuery(kind: RecordDocumentKind, uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: documentKeys.record(kind, uuid ?? ''),
    queryFn: () => getRecordDocuments(kind, uuid ?? ''),
    enabled: !!uuid,
    ...options,
  });
}

export const useCreateDocumentFolderMutation = () => useDocumentWrite((body: DocumentFolderCreateInput) => createDocumentFolder(body));
export const useUpdateDocumentFolderMutation = () =>
  useDocumentWrite(({ uuid, body }: { uuid: string; body: DocumentFolderUpdateInput }) => updateDocumentFolder(uuid, body));
export const useDeleteDocumentFolderMutation = () => useDocumentWrite((uuid: string) => deleteDocumentFolder(uuid));
export const useUploadDocumentsMutation = () => useDocumentWrite(({ files, folder }: { files: readonly File[]; folder: UploadFolder }) => uploadDocuments(files, folder));
export const useUpdateDocumentMutation = () => useDocumentWrite(({ uuid, body }: { uuid: string; body: DocumentUpdateInput }) => updateDocument(uuid, body));
export const useMoveDocumentsMutation = () =>
  useDocumentWrite(({ documentUuids, folderUuid }: { documentUuids: readonly string[]; folderUuid: string | null }) => moveDocuments(documentUuids, folderUuid));
export const useDeleteDocumentMutation = () => useDocumentWrite((uuid: string) => deleteDocument(uuid));
export const useLinkDocumentMutation = () =>
  useDocumentWrite(({ uuid, kind, recordUuid }: { uuid: string; kind: DocumentRecordKind; recordUuid: string }) => linkDocument(uuid, kind, recordUuid));
export const useUnlinkDocumentMutation = () => useDocumentWrite(({ uuid, recordUuid }: { uuid: string; recordUuid: string }) => unlinkDocument(uuid, recordUuid));
export const useUploadRecordDocumentsMutation = () =>
  useDocumentWrite(({ kind, uuid, files, folder }: { kind: RecordDocumentKind; uuid: string; files: readonly File[]; folder: UploadFolder }) =>
    uploadRecordDocuments(kind, uuid, files, folder));
