import path from 'path';
import fs, { promises as fsp } from 'fs';
import multer from 'multer';
import type { AttachmentResponse, DocumentBase64Body } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { DomainError } from '../domainErrors.js';
import { AttachmentService, UPLOAD_DIR, storedFilePath, type CheckedFile, type OwnerIds } from './AttachmentService.js';
import { ALLOWED_EXTENSIONS, ATTACHMENT_UPLOAD_LIMITS, checkUploadedFile, temporaryUploadName } from './uploadChecks.js';

const logger = createLogger({ service: 'Documents' });

/**
 * A record's documents: a paycheck's paystub, a W-2's form (as a PDF or an image). They are
 * attachments rows naming the record (paycheck_id, w2_id), stored, served and deleted as every
 * attachment is (AttachmentService; the download and the delete are /api/attachments/file/:uuid
 * and DELETE /api/attachments/:uuid). They come as a form (POST …/:uuid/attachments, a page) or
 * as base64 (…/attachments/base64, an agent's tool, which can't send a form), and either way their
 * bytes are checked against their names' extensions before a row names them (routes/documents.ts
 * has the three routes). A file is a write outside the database, so these run their own short
 * transactions (AttachmentService's withTenant), not the request's; the record's delete leaves its
 * files to {@link deleteWithDocuments}, once it has committed. A closed pay year doesn't stop them
 * (payYears/locks.ts): a document is no figure of the year.
 */

/** The records with documents: the attachments column naming one, and its table. */
const DOCUMENT_TABLES = { paycheck_id: 'paychecks', w2_id: 'w2s' } as const;

/** A kind of record with documents (PAYCHECK_DOCUMENTS, W2_DOCUMENTS): what these functions take. */
export interface DocumentRecord {
  /** The attachments column naming one. */
  readonly column: keyof typeof DOCUMENT_TABLES;
  /** Its 404. */
  readonly notFound: () => DomainError;
  /** What a log line calls one ("Paycheck"), and the field its id goes in ("paycheckId"). */
  readonly noun: string;
  readonly logKey: string;
}

/** The id of the record `uuid` names, or its 404; on the caller's transaction (getDb()). */
async function recordId(record: DocumentRecord, uuid: string): Promise<number> {
  const row = await getDb().selectFrom(DOCUMENT_TABLES[record.column]).select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw record.notFound();
  return row.id;
}

/** The record an upload names in ledger `tenantId`, or its 404: what an upload checks before any of its bytes is written. */
export function documentRecordForUpload(tenantId: number, record: DocumentRecord, uuid: string): Promise<number> {
  return withTenant(tenantId, () => recordId(record, uuid));
}

const ownerIds = (record: DocumentRecord, id: number): OwnerIds => ({ [record.column]: id });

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

/** Record `id`'s documents, newest first, as an attachment is answered (on the request's transaction, getDb()). */
export async function listDocuments(record: DocumentRecord, id: number): Promise<AttachmentResponse[]> {
  const rows = await getDb()
    .selectFrom('attachments')
    .select(['uuid', 'name', 'original_filename', 'safe_filename', 'file_extension', 'file_size', 'mime_type', 'date_uploaded', 'bill_date', 'notes', 'attachment_type', 'created_at'])
    .where(record.column, '=', id)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return rows.map((row) => ({
    ...row,
    file_size: row.file_size === null ? null : Number(row.file_size),
    date_uploaded: row.date_uploaded === null ? null : row.date_uploaded.toISOString(),
    created_at: row.created_at.toISOString(),
  }));
}

/** GET …/:uuid/attachments: the documents of the record `uuid` names, or its 404. */
export async function listRecordDocuments(record: DocumentRecord, uuid: string): Promise<AttachmentResponse[]> {
  return listDocuments(record, await recordId(record, uuid));
}

/** Files an upload has written and checked, attached to record `id` in ledger `tenantId` (checked again as they go in). */
export function attachDocumentFiles(tenantId: number, record: DocumentRecord, id: number, files: readonly CheckedFile[], fields: { name: string | null; notes: string | null }) {
  return attachments.create(tenantId, files, ownerIds(record, id), { ...fields, billDate: null });
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * POST …/:uuid/attachments/base64: one document, its bytes as base64: at most the upload's size
 * once decoded (413), of a kind an upload takes, and its bytes what its name says, attached to the
 * record `uuid` names (found once the body has been checked: its 404 comes after a malformed body's 400).
 */
export async function attachBase64Document(tenantId: number, record: DocumentRecord, uuid: string, body: DocumentBase64Body) {
  const extension = path.extname(body.file_name).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(extension)) throw documentRejected('Attach a PDF or an image (PDF, JPG or PNG), or a DOC, DOCX, XLS or XLSX file: its name ends with its kind.');
  const text = body.content_base64.replace(/\s+/g, '');
  if (text.length % 4 !== 0 || !BASE64.test(text)) throw documentRejected('content_base64 isn’t base64.');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length === 0) throw documentRejected('The file is empty.');
  if (bytes.length > ATTACHMENT_UPLOAD_LIMITS.fileSize) throw documentRejected('The file is larger than 5 MB.', 413);
  const id = await documentRecordForUpload(tenantId, record, uuid);
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const temporary = path.join(UPLOAD_DIR, temporaryUploadName(body.file_name));
  await fsp.writeFile(temporary, bytes, { flag: 'wx' });
  try {
    const checked = await checkUploadedFile({ path: temporary, originalname: body.file_name, size: bytes.length });
    return await attachDocumentFiles(tenantId, record, id, [{ path: temporary, originalname: body.file_name, ...checked }], { name: null, notes: body.notes ?? null });
  } finally {
    // Moved to its stored name when attached; still here when refused.
    await fsp.unlink(temporary).catch(() => undefined);
  }
}

/**
 * Delete record `id`, whose row the caller holds locked, in the caller's transaction, and answer the
 * stored file names of the documents that went with it, to remove once it has committed. Which went
 * is read after the delete: one on something else too stays there, file and all
 * (detach_shared_attachments), unless that was deleted meanwhile.
 */
export async function deleteRecordRow(record: DocumentRecord, id: number): Promise<string[]> {
  const documents = await getDb().selectFrom('attachments').select(['id', 'safe_filename']).where(record.column, '=', id).execute();
  await getDb().deleteFrom(DOCUMENT_TABLES[record.column]).where('id', '=', id).execute();
  if (documents.length === 0) return [];
  const stayed = await getDb().selectFrom('attachments').select('id').where('id', 'in', documents.map((document) => document.id)).execute();
  const stayedIds = new Set(stayed.map((document) => document.id));
  return documents.filter((document) => !stayedIds.has(document.id) && document.safe_filename !== '').map((document) => document.safe_filename);
}

/**
 * A record's delete, `deleteRecord` (which answers its {@link deleteRecordRow}), in a
 * short transaction of its own; then its documents' files, once it has committed.
 */
export async function deleteWithDocuments(tenantId: number, deleteRecord: () => Promise<readonly string[]>): Promise<void> {
  await removeDocumentFiles(await withTenant(tenantId, deleteRecord));
}

/** The stored files of a deleted record's documents (best effort: a file left is one no row names). */
async function removeDocumentFiles(names: readonly string[]): Promise<void> {
  for (const name of names) {
    // safe_filename is the database's ([a-zA-Z0-9._-] only); kept inside the directory all the same.
    const file = storedFilePath(name);
    if (file === null) continue;
    await fsp.unlink(file).catch((err: unknown) => logger.warn({ err }, 'Could not remove a deleted record’s document'));
  }
}
