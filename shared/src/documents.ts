import { z } from 'zod';
import { attachmentResponseSchema, uploadFolderResponseSchema } from './attachments.js';
import { queryBoolean, queryEnum, queryPage, querySentOnce, queryUuid } from './primitives.js';

/**
 * The documents library: every uploaded file (an `attachments` row) in a folder or none, on any
 * number of records (attachment_links). The Documents page lists and files them; a record's page
 * shows its own and uploads to its kind's default folder; the MCP tools find, read, file and link
 * them.
 */

// ---------------------------------------------------------------------------
// Records a document can be on
// ---------------------------------------------------------------------------

/** The kinds of record a document can be on. */
export const DOCUMENT_RECORD_KINDS = ['transaction', 'account', 'paycheck', 'w2', 'budget_item', 'merchant', 'goal', 'loan', 'holding_event', 'stock_grant', 'stock_vest', 'tax_filing'] as const;
export type DocumentRecordKind = (typeof DOCUMENT_RECORD_KINDS)[number];
export const documentRecordKind = z.enum(DOCUMENT_RECORD_KINDS, {
  error: `kind must be one of: ${DOCUMENT_RECORD_KINDS.join(', ')}.`,
});

/** How the pages name a kind of record ("a transaction"). */
export const DOCUMENT_RECORD_KIND_LABELS: Readonly<Record<DocumentRecordKind, string>> = {
  transaction: 'Transaction',
  account: 'Account',
  paycheck: 'Paycheck',
  w2: 'W-2',
  budget_item: 'Budget item',
  merchant: 'Merchant',
  goal: 'Goal',
  loan: 'Loan',
  holding_event: 'Investment event',
  stock_grant: 'Stock grant',
  stock_vest: 'Stock vest',
  tax_filing: 'Tax filing',
};

// ---------------------------------------------------------------------------
// Default folders
// ---------------------------------------------------------------------------

export interface DocumentFolderDefault {
  readonly key: string;
  readonly name: string;
}

/**
 * The folders every ledger starts with (the migration that made the library, and every ledger
 * made since: seedDocumentFolderDefaults), each with its key, which stays with it when it is
 * renamed or moved.
 */
export const DOCUMENT_FOLDER_DEFAULTS: readonly DocumentFolderDefault[] = [
  { key: 'receipts', name: 'Receipts' },
  { key: 'paychecks', name: 'Paychecks' },
  { key: 'taxes', name: 'Taxes' },
  { key: 'bank_statements', name: 'Bank Statements' },
  { key: 'insurance', name: 'Insurance' },
  { key: 'bills', name: 'Bills' },
  { key: 'loans', name: 'Loans' },
  { key: 'accounts', name: 'Accounts' },
  { key: 'rsus', name: 'RSUs' },
];

/**
 * Where a record's documents go when an upload names no folder: its kind's default folder (by its
 * key), or the library's top (null). An account's, a budget item's or a stock grant's go in a folder of its own there,
 * made at its first upload, and a vest's in its grant's; a W-2's and a tax year's go in Taxes by year
 * and kind, Taxes › 2026 › W2s (the server's recordFolders.ts).
 */
export const DOCUMENT_DEFAULT_FOLDER_KEYS: Readonly<Record<DocumentRecordKind, string | null>> = {
  transaction: 'receipts',
  merchant: 'receipts',
  account: 'accounts',
  paycheck: 'paychecks',
  w2: 'taxes',
  budget_item: 'bills',
  goal: null,
  loan: 'loans',
  holding_event: null,
  stock_grant: 'rsus',
  stock_vest: 'rsus',
  tax_filing: 'taxes',
};

/** The folders of a tax year, in Taxes › its year, each made at its first document. */
export const TAX_DOCUMENT_FOLDERS = { w2: 'W2s', form1099: '1099s', form5498: '5498s', other: 'Tax Returns' } as const;
export type TaxDocumentFolder = (typeof TAX_DOCUMENT_FOLDERS)[keyof typeof TAX_DOCUMENT_FOLDERS];

/**
 * The folder of its tax year a tax document goes in, by its file's name: a return first, since one
 * may name the forms with it, then the forms with a folder of their own; anything else (an
 * extension, a notice, another form) goes with the returns.
 */
export function taxDocumentFolder(fileName: string): TaxDocumentFolder {
  if (/return|(?<!\d)(?:20\d\d)?1040(?!\d)/i.test(fileName)) return TAX_DOCUMENT_FOLDERS.other;
  if (/(?<!\d)(?:20\d\d)?1099(?!\d)/.test(fileName)) return TAX_DOCUMENT_FOLDERS.form1099;
  if (/(?<!\d)(?:20\d\d)?5498(?!\d)/.test(fileName)) return TAX_DOCUMENT_FOLDERS.form5498;
  // W-2, FormW2, W_2 and the typeset hyphens; JaneW2 by its capital, so draw2 isn't one.
  if (/(?:form|(?<![a-z]))w[-_ \u2010\u2011\u2013]?2(?!\d)/i.test(fileName) || /[a-z]W-?2(?!\d)/.test(fileName)) return TAX_DOCUMENT_FOLDERS.w2;
  return TAX_DOCUMENT_FOLDERS.other;
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

/** The longest name a folder may have (document_folders.name). */
export const DOCUMENT_FOLDER_NAME_MAX = 100;
/** How deep folders nest: a folder five under the top has no folder under it. */
export const DOCUMENT_FOLDER_MAX_DEPTH = 5;

const folderName = z
  .string()
  .trim()
  .min(1, 'Name the folder.')
  .max(DOCUMENT_FOLDER_NAME_MAX, `A folder's name can be at most ${DOCUMENT_FOLDER_NAME_MAX} characters.`)
  .refine((name) => ![...name].some((char) => char.charCodeAt(0) < 0x20), 'A folder’s name can’t hold control characters.');

/** POST /api/documents/folders. */
export const documentFolderCreateSchema = z.object({
  name: folderName,
  /** The folder it goes in; none (or null) is the library's top. */
  parent_uuid: z.uuid().nullable().optional(),
});
export type DocumentFolderCreateInput = z.input<typeof documentFolderCreateSchema>;

/** PATCH /api/documents/folders/:uuid: renamed, moved (parent_uuid; null is the top), or both. */
export const documentFolderUpdateSchema = z
  .object({
    name: folderName.optional(),
    parent_uuid: z.uuid().nullable().optional(),
    /**
     * Its place among the folders in its parent (the new one, when parent_uuid moves it), 0 first;
     * past the end is last. Left out, a moved folder goes last and one that stays keeps its place.
     */
    position: z.number().int().min(0).max(10_000).optional(),
  })
  .refine((body) => body.name !== undefined || body.parent_uuid !== undefined || body.position !== undefined, 'Send a name, a parent_uuid, a position, or some of them.');
export type DocumentFolderUpdateInput = z.input<typeof documentFolderUpdateSchema>;

/** A folder as the answers carry it: `document_count` counts its own documents, not its folders'. */
export const documentFolderResponseSchema = z.object({
  uuid: z.uuid(),
  parent_uuid: z.uuid().nullable(),
  name: z.string(),
  default_key: z.string().nullable(),
  document_count: z.number().int(),
});
export type DocumentFolder = z.infer<typeof documentFolderResponseSchema>;

/**
 * GET /api/documents/folders: with `kind` and `record`, the counts are of the documents on that
 * record alone (the folders are every one still), and `upload_folder` says where its next upload goes.
 */
export const documentFolderListQuery = z
  .object({ kind: queryEnum(DOCUMENT_RECORD_KINDS), record: queryUuid() })
  .refine((query) => (query.kind === undefined) === (query.record === undefined), 'Send kind and record together, or neither.');
export type DocumentFolderListQuery = z.infer<typeof documentFolderListQuery>;

/** GET /api/documents/folders: every folder, in its order under its parent; `unfiled` counts the top's documents. */
export const documentFolderListResponseSchema = z.object({
  folders: z.array(documentFolderResponseSchema),
  unfiled: z.number().int(),
  total: z.number().int(),
  upload_folder: uploadFolderResponseSchema.optional(),
});
export type DocumentFolderListResponse = z.infer<typeof documentFolderListResponseSchema>;

/** DELETE /api/documents/folders/:uuid: what moved up to its parent (a token deletes only an empty folder, and never a default one). */
export const documentFolderDeletedResponseSchema = z.object({
  uuid: z.uuid(),
  moved_documents: z.number().int(),
  moved_folders: z.number().int(),
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/** A record a document is on, and how the pages name it (from the record: untrusted text). */
export const documentLinkResponseSchema = z.object({
  kind: documentRecordKind,
  record_uuid: z.uuid(),
  label: z.string(),
});
export type DocumentLink = z.infer<typeof documentLinkResponseSchema>;

/** A document of the library: an attachment, its folder and the records it is on. */
export const documentResponseSchema = attachmentResponseSchema
  .pick({
    uuid: true,
    name: true,
    original_filename: true,
    file_extension: true,
    file_size: true,
    mime_type: true,
    date_uploaded: true,
    notes: true,
    created_at: true,
  })
  .extend({
    folder_uuid: z.uuid().nullable(),
    links: z.array(documentLinkResponseSchema),
  });
export type DocumentResponse = z.infer<typeof documentResponseSchema>;

/**
 * GET /api/documents: one folder's documents (`folder`: a folder's uuid, or `none` for the top),
 * or every one; those whose name has `search`; only those on a record or on none (`linked`); one
 * kind of record's (`kind`, with `record` for one record's). Newest first, paged.
 */
export const documentListQuery = z.object({
  ...queryPage({ defaultLimit: 50, maxLimit: 200 }),
  folder: querySentOnce('folder').refine((value) => value === undefined || value === 'none' || z.uuid().safeParse(value).success, {
    message: 'folder must be a folder’s uuid, or none.',
  }),
  search: querySentOnce('search').refine((value) => value === undefined || value.length <= 200, { message: 'search can be at most 200 characters.' }),
  linked: queryBoolean(),
  kind: queryEnum(DOCUMENT_RECORD_KINDS),
  record: queryUuid(),
});
export type DocumentListQuery = z.infer<typeof documentListQuery>;

export const documentListResponseSchema = z.object({
  documents: z.array(documentResponseSchema),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
});
export type DocumentListResponse = z.infer<typeof documentListResponseSchema>;

const notes = z
  .string()
  .trim()
  .max(1000, 'Notes must be 1000 characters or fewer.')
  .transform((text) => (text === '' ? null : text))
  .nullable();

/** PATCH /api/documents/:uuid: its name, notes or folder (null is the top). */
export const documentUpdateSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the document.').max(255, 'A document’s name can be at most 255 characters.').optional(),
    notes: notes.optional(),
    folder_uuid: z.uuid().nullable().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'Send a name, notes or a folder_uuid.');
export type DocumentUpdateInput = z.input<typeof documentUpdateSchema>;

/** The most documents one move takes. */
export const DOCUMENT_MOVE_MAX = 500;

/** POST /api/documents/move: the documents named into a folder (null is the top). */
export const documentMoveSchema = z.object({
  document_uuids: z.array(z.uuid()).min(1, 'Name the documents to move.').max(DOCUMENT_MOVE_MAX, `Move at most ${DOCUMENT_MOVE_MAX} documents at once.`),
  folder_uuid: z.uuid().nullable(),
});
export type DocumentMoveInput = z.input<typeof documentMoveSchema>;

export const documentMoveResponseSchema = z.object({ moved: z.number().int() });

/** POST /api/documents/:uuid/links: the document put on a record. */
export const documentLinkSchema = z.object({ kind: documentRecordKind, record_uuid: z.uuid() });
export type DocumentLinkInput = z.input<typeof documentLinkSchema>;

/**
 * POST /api/documents/base64: a document added to the library as base64 (an agent's tool), in a
 * folder or the top. As a record's (documentBase64Schema).
 */
export const libraryDocumentBase64Schema = z.object({
  file_name: z.string().trim().min(1).max(255),
  content_base64: z.string().min(1).max(7_000_000),
  notes: notes.optional(),
  folder_uuid: z.uuid().nullable().optional(),
});
export type LibraryDocumentBase64Body = z.infer<typeof libraryDocumentBase64Schema>;

/**
 * The folder an upload's files go in (POST /api/documents/upload, a record's …/attachments): a
 * folder's uuid, `none` for the library's top, or left out for the default (a record's kind's
 * folder; the top for the library's own upload). In the query, so it is checked before a byte is
 * written.
 */
export const documentUploadQuery = z.object({
  folder: querySentOnce('folder').refine((value) => value === undefined || value === 'none' || z.uuid().safeParse(value).success, {
    message: 'folder must be a folder’s uuid, or none.',
  }),
});
export type DocumentUploadQuery = z.infer<typeof documentUploadQuery>;

/** An upload query's folder as the services take it: a uuid, null for the top, undefined for the default. */
export const uploadFolderChoice = (folder: string | undefined): string | null | undefined => (folder === 'none' ? null : folder);

/**
 * POST /api/documents/upload and …/base64: a document for each file sent, in order. A file whose
 * bytes a document of the library has already isn't stored again: its answer is that document,
 * under its own name, in the folder it is in, with `already_in_library`.
 */
export const documentUploadResponseSchema = z.object({ documents: z.array(documentResponseSchema.extend({ already_in_library: z.boolean().default(false) })) });
export type UploadedDocument = z.infer<typeof documentUploadResponseSchema>['documents'][number];

/**
 * GET /api/documents/:uuid/content: what an agent reads of a document. A PDF's text (`text`, page
 * by page, with `pages`); a picture's bytes (`content_base64`, which the MCP tool hands over as an
 * image); for anything else, or a PDF with no text in it (a scan), `readable: false`.
 */
export const documentContentResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  mime_type: z.string().nullable(),
  readable: z.boolean(),
  text: z.string().optional(),
  pages: z.number().int().optional(),
  truncated: z.boolean().optional(),
  content_base64: z.string().optional(),
});
export type DocumentContentResponse = z.infer<typeof documentContentResponseSchema>;
