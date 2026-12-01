import type { AttachmentResponse, W2AttachmentBase64Body } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import type { CheckedFile } from '../attachments/AttachmentService.js';
import { attachBase64Document, attachDocumentFiles, listDocuments, removeDocumentFiles } from '../attachments/documents.js';
import { deleteW2, w2IdByUuid } from './w2s.js';
import { w2NotFound } from './W2Error.js';

/**
 * A W-2's documents (the form, or its W-2c, as a PDF or an image): attachments rows with w2_id,
 * kept as every record's documents are (services/attachments/documents.ts): as a form
 * (POST /api/w2s/:uuid/attachments, the page) or as base64 (…/attachments/base64, an agent's
 * tool), their bytes checked against their names before a row names them, in short transactions
 * of their own (withTenant), not the request's. A closed pay year doesn't stop them
 * (payYears/locks.ts): a document is no figure of the year.
 */

/** The W-2 `uuid` names in ledger `tenantId`, or 404: what an upload checks before any of its bytes is written. */
export async function w2IdForUpload(tenantId: number, uuid: string): Promise<number> {
  const row = await withTenant(tenantId, () => getDb().selectFrom('w2s').select('id').where('uuid', '=', uuid).executeTakeFirst());
  if (!row) throw w2NotFound();
  return row.id;
}

/** GET /api/w2s/:uuid/attachments: newest first. */
export async function listW2Attachments(uuid: string): Promise<AttachmentResponse[]> {
  return listDocuments({ w2_id: await w2IdByUuid(uuid) });
}

/** Files an upload has written and checked, attached to W-2 `w2Id` (checked again as they go in). */
export function attachW2Files(tenantId: number, w2Id: number, files: readonly CheckedFile[], fields: { name: string | null; notes: string | null }) {
  return attachDocumentFiles(tenantId, { w2_id: w2Id }, files, fields);
}

/**
 * POST /api/w2s/:uuid/attachments/base64: one file, its bytes as base64, at most the upload's size
 * once decoded (413), of a kind an upload takes, and its bytes what its name says.
 */
export function attachW2Base64(tenantId: number, uuid: string, body: W2AttachmentBase64Body) {
  return attachBase64Document(tenantId, body, async () => ({ w2_id: await w2IdForUpload(tenantId, uuid) }));
}

/** DELETE /api/w2s/:uuid: the W-2 in a transaction of its own, then its documents' files once it has committed. */
export async function deleteW2AndFiles(tenantId: number, uuid: string): Promise<void> {
  await removeDocumentFiles(await withTenant(tenantId, () => deleteW2(uuid)));
}
