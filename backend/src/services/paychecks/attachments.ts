import path from 'path';
import fs, { promises as fsp } from 'fs';
import { randomUUID } from 'crypto';
import type { PaycheckAttachmentBase64Body } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { AttachmentService, UPLOAD_DIR, type CheckedFile } from '../attachments/AttachmentService.js';
import { ALLOWED_EXTENSIONS, ATTACHMENT_UPLOAD_LIMITS, checkUploadedFile, temporaryUploadName } from '../attachments/uploadChecks.js';
import { deletePaycheck } from './paychecks.js';
import { attachmentRejected, paycheckNotFound } from './PaycheckError.js';

const logger = createLogger({ service: 'PaycheckAttachments' });

/**
 * A paycheck's documents (its paystub, as a PDF or an image): attachments rows with paycheck_id,
 * stored, served and deleted as every attachment is (AttachmentService; the download and the
 * delete are /api/attachments/file/:uuid and DELETE /api/attachments/:uuid). They come as a form
 * (POST /api/paychecks/:uuid/attachments, the page) or as base64 (…/attachments/base64, an agent's
 * tool, which can't send a form), and either way their bytes are checked against their names'
 * extensions before a row names them. A file is a write outside the database, so these run their
 * own short transactions (withTenant), not the request's.
 */

const attachments = new AttachmentService();

/** The paycheck `uuid` names in ledger `tenantId`, or 404: what an upload checks before any of its bytes is written. */
export async function paycheckIdForUpload(tenantId: number, uuid: string): Promise<number> {
  const row = await withTenant(tenantId, () => getDb().selectFrom('paychecks').select('id').where('uuid', '=', uuid).executeTakeFirst());
  if (!row) throw paycheckNotFound();
  return row.id;
}

/** GET /api/paychecks/:uuid/attachments: newest first, as a transaction's are answered. */
export async function listPaycheckAttachments(uuid: string) {
  const paycheck = await getDb().selectFrom('paychecks').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!paycheck) throw paycheckNotFound();
  return getDb()
    .selectFrom('attachments')
    .select(['uuid', 'name', 'original_filename', 'safe_filename', 'file_extension', 'file_size', 'mime_type', 'date_uploaded', 'bill_date', 'notes', 'attachment_type', 'created_at'])
    .where('paycheck_id', '=', paycheck.id)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
}

/** Files an upload has written and checked, attached to paycheck `paycheckId` (checked again as they go in). */
export async function attachPaycheckFiles(tenantId: number, paycheckId: number, files: readonly CheckedFile[], fields: { name: string | null; notes: string | null }) {
  return attachments.create(tenantId, files, { paycheck_id: paycheckId }, { ...fields, billDate: null });
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * POST /api/paychecks/:uuid/attachments/base64: one file, its bytes as base64, at most the upload's
 * size once decoded (413), of a kind an upload takes, and its bytes what its name says.
 */
export async function attachPaycheckBase64(tenantId: number, uuid: string, body: PaycheckAttachmentBase64Body) {
  const extension = path.extname(body.file_name).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(extension)) throw attachmentRejected('Attach a PDF or an image (PDF, JPG or PNG), or a DOC, DOCX, XLS or XLSX file: its name ends with its kind.');
  const text = body.content_base64.replace(/\s+/g, '');
  if (text.length % 4 !== 0 || !BASE64.test(text)) throw attachmentRejected('content_base64 isn’t base64.');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length === 0) throw attachmentRejected('The file is empty.');
  if (bytes.length > ATTACHMENT_UPLOAD_LIMITS.fileSize) throw attachmentRejected('The file is larger than 5 MB.', 413);
  const paycheckId = await paycheckIdForUpload(tenantId, uuid);
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const temporary = path.join(UPLOAD_DIR, temporaryUploadName(body.file_name, randomUUID()));
  await fsp.writeFile(temporary, bytes, { flag: 'wx' });
  try {
    const checked = await checkUploadedFile({ path: temporary, originalname: body.file_name, size: bytes.length });
    return await attachPaycheckFiles(tenantId, paycheckId, [{ path: temporary, originalname: body.file_name, ...checked }], { name: null, notes: body.notes ?? null });
  } finally {
    // Moved to its stored name when attached; still here when refused.
    await fsp.unlink(temporary).catch(() => undefined);
  }
}

/** DELETE /api/paychecks/:uuid: the paycheck in a transaction of its own, then its documents' files once it has committed. */
export async function deletePaycheckAndFiles(tenantId: number, uuid: string): Promise<void> {
  const files = await withTenant(tenantId, () => deletePaycheck(uuid));
  const root = path.resolve(UPLOAD_DIR);
  for (const name of files) {
    const file = path.resolve(root, name);
    // safe_filename is the database's ([a-zA-Z0-9._-] only); kept inside the directory all the same.
    if (!file.startsWith(root + path.sep)) continue;
    await fsp.unlink(file).catch((err: unknown) => logger.warn({ err }, 'Could not remove a deleted paycheck’s document'));
  }
}
