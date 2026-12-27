/**
 * The documents library (/documents): its folders, every document, and the documents of a record
 * (a transaction, an account, a budget item, a paycheck, a W-2), uploaded into a folder.
 */
import {
  attachmentDeletedResponseSchema,
  attachmentListResponseSchema,
  attachmentUploadResponseSchema,
  documentFolderDeletedResponseSchema,
  documentFolderListResponseSchema,
  documentFolderResponseSchema,
  documentListResponseSchema,
  documentMoveResponseSchema,
  documentResponseSchema,
  documentUploadResponseSchema,
  type AttachmentListResponse,
  type AttachmentUploadResponse,
  type DocumentFolder,
  type DocumentFolderCreateInput,
  type DocumentFolderListResponse,
  type DocumentFolderUpdateInput,
  type DocumentListResponse,
  type DocumentRecordKind,
  type DocumentResponse,
  type DocumentUpdateInput,
  type UploadedDocument,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPatch, apiPost, apiPostFormData } from './base';
import { parseAnswer } from './parseAnswer';

/** Where an upload's files go: a folder's uuid, null for the library's top, undefined for the default. */
export type UploadFolder = string | null | undefined;

/** The kinds of record whose pages upload documents, and their routes' prefix. */
export const RECORD_DOCUMENT_PATHS = {
  transaction: '/transactions',
  account: '/accounts',
  paycheck: '/paychecks',
  w2: '/w2s',
  loan: '/loans',
  budget_item: '/budget-items',
  stock_grant: '/stock-grants',
  stock_vest: '/stock-vests',
  tax_filing: '/tax-filings',
} as const satisfies Partial<Record<DocumentRecordKind, string>>;
export type RecordDocumentKind = keyof typeof RECORD_DOCUMENT_PATHS;

// --- folders -------------------------------------------------------------------

/** A record whose documents alone are asked for. */
export interface DocumentRecordRef {
  kind: RecordDocumentKind;
  uuid: string;
}

/** Every folder, with its count of documents: of `record`'s alone when one is given. */
export const getDocumentFolders = async (record?: DocumentRecordRef): Promise<DocumentFolderListResponse> =>
  parseAnswer(
    documentFolderListResponseSchema,
    await apiGet<unknown>(`/documents/folders${record ? `?kind=${record.kind}&record=${encodeURIComponent(record.uuid)}` : ''}`),
    'document folders',
  );

export const createDocumentFolder = async (body: DocumentFolderCreateInput): Promise<DocumentFolder> =>
  parseAnswer(documentFolderResponseSchema, await apiPost<unknown>('/documents/folders', body), 'document folder');

export const updateDocumentFolder = async (uuid: string, body: DocumentFolderUpdateInput): Promise<DocumentFolder> =>
  parseAnswer(documentFolderResponseSchema, await apiPatch<unknown>(`/documents/folders/${encodeURIComponent(uuid)}`, body), 'document folder');

export const deleteDocumentFolder = async (uuid: string) =>
  parseAnswer(documentFolderDeletedResponseSchema, await apiDelete<unknown>(`/documents/folders/${encodeURIComponent(uuid)}`), 'deleted document folder');

// --- documents -----------------------------------------------------------------

export interface DocumentListParams {
  page?: number | undefined;
  limit?: number | undefined;
  /** A folder's uuid, or 'none' for the top's. */
  folder?: string | undefined;
  search?: string | undefined;
  linked?: boolean | undefined;
  kind?: DocumentRecordKind | undefined;
  record?: string | undefined;
}

export const getDocuments = async (params: DocumentListParams): Promise<DocumentListResponse> => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
  const text = query.toString();
  return parseAnswer(documentListResponseSchema, await apiGet<unknown>(`/documents${text ? `?${text}` : ''}`), 'documents');
};

/** Files added to the library, on no record, in `folder` (the top for none): a document for each, one the library had already marked so. */
export const uploadDocuments = async (files: readonly File[], folder: UploadFolder): Promise<UploadedDocument[]> => {
  const formData = new FormData();
  files.forEach((file) => formData.append('attachments', file));
  const answer = await apiPostFormData<unknown>(`/documents/upload?folder=${encodeURIComponent(folder ?? 'none')}`, formData);
  return parseAnswer(documentUploadResponseSchema, answer, 'uploaded documents').documents;
};

export const updateDocument = async (uuid: string, body: DocumentUpdateInput): Promise<DocumentResponse> =>
  parseAnswer(documentResponseSchema, await apiPatch<unknown>(`/documents/${encodeURIComponent(uuid)}`, body), 'document');

export const moveDocuments = async (documentUuids: readonly string[], folderUuid: string | null) =>
  parseAnswer(documentMoveResponseSchema, await apiPost<unknown>('/documents/move', { document_uuids: documentUuids, folder_uuid: folderUuid }), 'moved documents');

/** Deletes the document: from the library and from every record it is on. */
export const deleteDocument = async (uuid: string): Promise<void> => {
  parseAnswer(attachmentDeletedResponseSchema, await apiDelete<unknown>(`/documents/${encodeURIComponent(uuid)}`), 'deleted document');
};

export const linkDocument = async (uuid: string, kind: DocumentRecordKind, recordUuid: string): Promise<DocumentResponse> =>
  parseAnswer(documentResponseSchema, await apiPost<unknown>(`/documents/${encodeURIComponent(uuid)}/links`, { kind, record_uuid: recordUuid }), 'document');

/** Takes the document off the record (it stays in the library). */
export const unlinkDocument = async (uuid: string, recordUuid: string): Promise<DocumentResponse> =>
  parseAnswer(documentResponseSchema, await apiDelete<unknown>(`/documents/${encodeURIComponent(uuid)}/links/${encodeURIComponent(recordUuid)}`), 'document');

// --- a record's documents --------------------------------------------------------

export const getRecordDocuments = async (kind: RecordDocumentKind, uuid: string): Promise<AttachmentListResponse> =>
  parseAnswer(attachmentListResponseSchema, await getDocumentsOf(RECORD_DOCUMENT_PATHS[kind], encodeURIComponent(uuid)), `${kind} documents`);

// The prefix is spelled out as its strings, so the API contract test reads every path.
const getDocumentsOf = (prefix: '/transactions' | '/accounts' | '/paychecks' | '/w2s' | '/loans' | '/budget-items' | '/stock-grants' | '/stock-vests' | '/tax-filings', uuid: string) =>
  apiGet<unknown>(`${prefix}/${uuid}/attachments`);

/** Files uploaded to a record, in `folder` (undefined: its default folder): an attachment for each, one the library had already marked so. */
export const uploadRecordDocuments = async (kind: RecordDocumentKind, uuid: string, files: readonly File[], folder: UploadFolder): Promise<AttachmentUploadResponse['attachments']> => {
  const formData = new FormData();
  files.forEach((file) => formData.append('attachments', file));
  return parseAnswer(attachmentUploadResponseSchema, await postDocumentsTo(RECORD_DOCUMENT_PATHS[kind], encodeURIComponent(uuid), folder, formData), 'uploaded documents').attachments;
};

const postDocumentsTo = (prefix: '/transactions' | '/accounts' | '/paychecks' | '/w2s' | '/loans' | '/budget-items' | '/stock-grants' | '/stock-vests' | '/tax-filings', uuid: string, folder: UploadFolder, formData: FormData) =>
  apiPostFormData<unknown>(
    folder === undefined ? `${prefix}/${uuid}/attachments` : `${prefix}/${uuid}/attachments?folder=${encodeURIComponent(folder ?? 'none')}`,
    formData
  );
