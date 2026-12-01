import type { AttachmentResponse, PaycheckAttachmentBase64Body } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import type { CheckedFile } from '../attachments/AttachmentService.js';
import { attachBase64Document, attachDocumentFiles, listDocuments, removeDocumentFiles } from '../attachments/documents.js';
import { deletePaycheck } from './paychecks.js';
import { paycheckNotFound } from './PaycheckError.js';

/**
 * A paycheck's documents (its paystub, as a PDF or an image): attachments rows with paycheck_id,
 * kept as every record's documents are (services/attachments/documents.ts): as a form
 * (POST /api/paychecks/:uuid/attachments, the page) or as base64 (…/attachments/base64, an
 * agent's tool), their bytes checked against their names before a row names them, in short
 * transactions of their own (withTenant), not the request's. A closed pay year doesn't stop them
 * (payYears/locks.ts): a document is no figure of the year.
 */

/** The paycheck `uuid` names in ledger `tenantId`, or 404: what an upload checks before any of its bytes is written. */
export async function paycheckIdForUpload(tenantId: number, uuid: string): Promise<number> {
  const row = await withTenant(tenantId, () => getDb().selectFrom('paychecks').select('id').where('uuid', '=', uuid).executeTakeFirst());
  if (!row) throw paycheckNotFound();
  return row.id;
}

/** GET /api/paychecks/:uuid/attachments: newest first, as a transaction's are answered. */
export async function listPaycheckAttachments(uuid: string): Promise<AttachmentResponse[]> {
  const paycheck = await getDb().selectFrom('paychecks').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!paycheck) throw paycheckNotFound();
  return listDocuments({ paycheck_id: paycheck.id });
}

/** Files an upload has written and checked, attached to paycheck `paycheckId` (checked again as they go in). */
export function attachPaycheckFiles(tenantId: number, paycheckId: number, files: readonly CheckedFile[], fields: { name: string | null; notes: string | null }) {
  return attachDocumentFiles(tenantId, { paycheck_id: paycheckId }, files, fields);
}

/**
 * POST /api/paychecks/:uuid/attachments/base64: one file, its bytes as base64, at most the upload's
 * size once decoded (413), of a kind an upload takes, and its bytes what its name says.
 */
export function attachPaycheckBase64(tenantId: number, uuid: string, body: PaycheckAttachmentBase64Body) {
  return attachBase64Document(tenantId, body, async () => ({ paycheck_id: await paycheckIdForUpload(tenantId, uuid) }));
}

/** DELETE /api/paychecks/:uuid: the paycheck in a transaction of its own, then its documents' files once it has committed. */
export async function deletePaycheckAndFiles(tenantId: number, uuid: string): Promise<void> {
  await removeDocumentFiles(await withTenant(tenantId, () => deletePaycheck(uuid)));
}
