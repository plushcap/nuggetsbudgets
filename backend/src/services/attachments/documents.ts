import path from 'path';
import fs, { promises as fsp } from 'fs';
import multer from 'multer';
import type { AttachmentListAnswer, AttachmentResponse, DocumentBase64Body, DocumentRecordKind, RecordAttachmentAnswer } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { DomainError } from '../domainErrors.js';
import { loanNotFound } from '../loans/LoanError.js';
import { accountNotFound } from '../accounts/AccountError.js';
import { notFound } from '../transactions/refusal.js';
import { AttachmentService, KIND_FIELDS, UPLOAD_DIR, recordIdOf, type CheckedFile, type OwnerIds } from './AttachmentService.js';
import { describeUploadFolder } from './recordFolders.js';
import { ALLOWED_EXTENSIONS, ATTACHMENT_UPLOAD_LIMITS, checkUploadedFile, temporaryUploadName } from './uploadChecks.js';


/**
 * A record's documents: a paycheck's paystub, a W-2's form, an account's statements, a
 * transaction's receipt (as a PDF or an image). They are documents of the library (library.ts)
 * linked to the record (attachment_links), stored, served and deleted as every document is
 * (AttachmentService; the download and the delete are /api/attachments/file/:uuid and DELETE
 * /api/attachments/:uuid). They come as a form (POST …/:uuid/attachments, a page) or as base64
 * (…/attachments/base64, an agent's tool, which can't send a form), and either way their bytes are
 * checked against their names' extensions before a row names them (routes/documents.ts has the
 * routes), and go in the folder the upload names, else the record's default one (recordFolders.ts). A file
 * is a write outside the database, so these run their own short transactions (AttachmentService's
 * withTenant), not the request's. Deleting the record takes its links, never its documents, which
 * stay in the library. A closed pay year doesn't stop them (payYears/locks.ts): a document is no
 * figure of the year.
 */

/** A kind of record with documents (PAYCHECK_DOCUMENTS, W2_DOCUMENTS, …): what these functions take. */
export interface DocumentRecord {
  /** Its kind, whose attachment_links column (KIND_FIELDS) names one. */
  readonly kind: DocumentRecordKind;
  /** Its 404. */
  readonly notFound: () => DomainError;
  /** What a log line calls one ("Paycheck"), and the field its id goes in ("paycheckId"). */
  readonly noun: string;
  readonly logKey: string;
  /** Its list, when it isn't only the documents on the record itself (a budget item's: budgetItemDocuments.ts). */
  readonly list?: (id: number) => Promise<RecordAttachmentAnswer[]>;
}

/** A transaction's documents (its receipts): /api/transactions/:uuid/attachments. */
export const TRANSACTION_DOCUMENTS: DocumentRecord = {
  kind: 'transaction',
  notFound: () => notFound('Transaction not found'),
  noun: 'Transaction',
  logKey: 'transactionId',
};

/** An account's documents (its statements): /api/accounts/:uuid/attachments. */
export const ACCOUNT_DOCUMENTS: DocumentRecord = {
  kind: 'account',
  notFound: accountNotFound,
  noun: 'Account',
  logKey: 'accountId',
};

/** A loan's documents (its note, its statements): /api/loans/:uuid/attachments. */
export const LOAN_DOCUMENTS: DocumentRecord = {
  kind: 'loan',
  notFound: loanNotFound,
  noun: 'Loan',
  logKey: 'loanId',
};

/** The id of the record `uuid` names, or its 404; on the caller's transaction (getDb()). */
async function recordId(record: DocumentRecord, uuid: string): Promise<number> {
  const id = await recordIdOf(record.kind, uuid);
  if (id === null) throw record.notFound();
  return id;
}

/** The record an upload names in ledger `tenantId`, or its 404: what an upload checks before any of its bytes is written. */
export function documentRecordForUpload(tenantId: number, record: DocumentRecord, uuid: string): Promise<number> {
  return withTenant(tenantId, () => recordId(record, uuid));
}

const ownerIds = (record: DocumentRecord, id: number): OwnerIds => ({ [KIND_FIELDS[record.kind]]: id });

const attachments = new AttachmentService();

/** A document refused: its kind, its bytes or its size (413). */
export class DocumentRejected extends DomainError {}

export const documentRejected = (message: string, status: 400 | 413 = 400): DocumentRejected => new DocumentRejected(status, 'UPLOAD_REJECTED', message);

/**
 * A record's documents as a form (field `attachments`): the attachment upload's limits and kinds,
 * into the uploads directory under a temporary name. Its route finds the record before this
 * writes a byte, and removes each file it didn't attach from its temporary path.
 */
export const documentUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      cb(null, UPLOAD_DIR);
    },
    filename: (_req, file, cb) => cb(null, temporaryUploadName(file.originalname)),
  }),
  limits: ATTACHMENT_UPLOAD_LIMITS,
  // Browsers send a file's name as UTF-8 bytes; multer's default reads them as Latin-1.
  defParamCharset: 'utf8',
  fileFilter: (_req, file, cb) => cb(null, ALLOWED_EXTENSIONS.includes(path.extname(file.originalname).toLowerCase())),
});

/** Attachments with their folders, the columns an answer carries: what a record's list reads. */
export const attachmentRows = () =>
  getDb()
    .selectFrom('attachments as a')
    .leftJoin('document_folders as f', 'f.id', 'a.folder_id')
    .select([
      'a.uuid', 'a.name', 'a.original_filename', 'a.safe_filename', 'a.file_extension', 'a.file_size', 'a.mime_type',
      'a.date_uploaded', 'a.bill_date', 'a.notes', 'a.attachment_type', 'a.created_at', 'f.uuid as folder_uuid',
    ]);

/** Record `id`'s documents, newest first, as an attachment is answered (on the request's transaction, getDb()). */
export async function listDocuments(record: DocumentRecord, id: number): Promise<AttachmentResponse[]> {
  const rows = await attachmentRows()
    .innerJoin('attachment_links as l', 'l.attachment_id', 'a.id')
    .where(`l.${KIND_FIELDS[record.kind]}`, '=', id)
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .execute();
  return rows.map(attachmentAnswer);
}

/** An attachment row as the answers carry it: its size a number, its instants ISO text. */
export function attachmentAnswer<Row extends { file_size: string | number | bigint | null; date_uploaded: Date | null; created_at: Date }>(row: Row) {
  return {
    ...row,
    file_size: row.file_size === null ? null : Number(row.file_size),
    date_uploaded: row.date_uploaded === null ? null : row.date_uploaded.toISOString(),
    created_at: row.created_at.toISOString(),
  };
}

/** GET …/:uuid/attachments: the documents of the record `uuid` names and where its next upload goes, or its 404. */
export async function listRecordDocuments(record: DocumentRecord, uuid: string): Promise<AttachmentListAnswer> {
  const id = await recordId(record, uuid);
  return { attachments: await (record.list ? record.list(id) : listDocuments(record, id)), upload_folder: await describeUploadFolder(record.kind, id) };
}

/** Files an upload has written and checked, attached to record `id` in ledger `tenantId` (checked again as they go in). */
export function attachDocumentFiles(
  tenantId: number,
  record: DocumentRecord,
  id: number,
  files: readonly CheckedFile[],
  fields: { name: string | null; notes: string | null; folderUuid?: string | null | undefined }
) {
  return attachments.create(tenantId, files, ownerIds(record, id), { ...fields, billDate: null });
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * A document sent as base64 (`file_name`, `content_base64`): at most the upload's size once decoded
 * (413), of a kind an upload takes, and its bytes what its name says, written to a temporary file
 * that `store` gets checked; removed afterwards (`store` stores its bytes under the document's name).
 * `beforeWrite` runs once the body has been checked, before anything is written: a record's lookup,
 * whose 404 comes after a malformed body's 400; `store` gets what it answered.
 */
export async function withBase64Document<C, T>(
  body: { file_name: string; content_base64: string },
  beforeWrite: () => Promise<C>,
  store: (file: CheckedFile, context: C) => Promise<T>
): Promise<T> {
  const extension = path.extname(body.file_name).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(extension)) throw documentRejected('Attach a PDF or an image (PDF, JPG or PNG), or a DOC, DOCX, XLS or XLSX file: its name ends with its kind.');
  const text = body.content_base64.replace(/\s+/g, '');
  if (text.length % 4 !== 0 || !BASE64.test(text)) throw documentRejected('content_base64 isn’t base64.');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length === 0) throw documentRejected('The file is empty.');
  if (bytes.length > ATTACHMENT_UPLOAD_LIMITS.fileSize) throw documentRejected('The file is larger than 5 MB.', 413);
  const context = await beforeWrite();
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const temporary = path.join(UPLOAD_DIR, temporaryUploadName(body.file_name));
  await fsp.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
  try {
    const checked = await checkUploadedFile({ path: temporary, originalname: body.file_name, size: bytes.length });
    return await store({ path: temporary, originalname: body.file_name, ...checked }, context);
  } finally {
    // Its bytes are stored under the document's name; the temporary file goes either way.
    await fsp.unlink(temporary).catch(() => undefined);
  }
}

/**
 * POST …/:uuid/attachments/base64: one document ({@link withBase64Document}) on the record `uuid`
 * names, in the folder the body names, else the record's default one.
 */
export async function attachBase64Document(tenantId: number, record: DocumentRecord, uuid: string, body: DocumentBase64Body) {
  return withBase64Document(
    body,
    () => documentRecordForUpload(tenantId, record, uuid),
    (file, id) => attachDocumentFiles(tenantId, record, id, [file], { name: null, notes: body.notes ?? null, folderUuid: body.folder_uuid })
  );
}
