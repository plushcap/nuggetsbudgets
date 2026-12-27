import { createHash } from 'crypto';
import { sql } from 'kysely';
import { getCurrentTenantId } from '../../context/requestContext.js';
import { getDb } from '../../db/withTenant.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { errorCode, errorMessage } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { DomainError } from '../domainErrors.js';
import { readStoredFile, storedFileRef } from './fileEncryption.js';

const logger = createLogger({ service: 'DocumentDuplicates' });

/**
 * The same file uploaded twice: found by the SHA-256 of its own bytes (attachments.content_sha256;
 * the stored file is encrypted, so its bytes on disk differ each time). An upload whose bytes a
 * document of the ledger has already stores nothing: that document answers it, and goes on the
 * record uploaded to (AttachmentService.create). A document from before hashes were kept gets its
 * own the first time a file of its size is uploaded.
 */

/** Why a stored file couldn't be read, for a log: a file system error's text has the uploaded name. */
const unreadable = (err: unknown): string => errorCode(err) ?? errorMessage(err);

/** The SHA-256 of a file's own bytes, in hex. */
export const contentSha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * Holds the ledger's uploads of these bytes to the end of the transaction, so of two at once the
 * second finds the first's document. All of an upload's together, in one order.
 */
export async function lockContents(hashes: readonly string[]): Promise<void> {
  await refuseIfBusy(
    async () => {
      for (const hash of [...new Set(hashes)].sort()) {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended('document:' || current_tenant_id() || ':' || ${hash}::text, 0))`.execute(getDb());
      }
    },
    new DomainError(409, 'RECORD_BUSY', 'The same file was being uploaded at the same time, so nothing was saved. Try again.'),
    { logger, message: 'Could not take the lock on an upload’s bytes in time' }
  );
}

/** Works out the hash of each document of one of these sizes (in bytes) that has none yet. One whose file can't be read is left without. */
export async function hashDocumentsOfSizes(sizes: readonly number[], pathOf: (safeFilename: string) => string | null): Promise<void> {
  const rows = await getDb()
    .selectFrom('attachments')
    .select(['id', 'safe_filename'])
    .where('content_sha256', 'is', null)
    .where('file_size', 'in', sizes.map(String))
    .orderBy('id')
    .execute();
  for (const row of rows) {
    const file = pathOf(row.safe_filename);
    if (file === null) continue;
    let hash: string;
    try {
      hash = contentSha256(await readStoredFile(file));
    } catch (err) {
      logger.warn({ reason: unreadable(err), file: storedFileRef(row.safe_filename), tenantId: getCurrentTenantId() }, 'A document’s file could not be read to compare it with an upload');
      continue;
    }
    await getDb().updateTable('attachments').set({ content_sha256: hash }).where('id', '=', row.id).execute();
  }
}

/**
 * The document of the ledger whose bytes are these, or null: one already on the record `on` names
 * first, else the oldest. Held (FOR KEY SHARE) so it isn't deleted before it is linked. One whose
 * file is gone from the disk, or damaged, doesn't count: the upload brings it back. Call hashDocumentsOfSizes first.
 */
export async function documentWithContent(
  sha256: string,
  on: { column: string; id: number } | null,
  pathOf: (safeFilename: string) => string | null
): Promise<number | null> {
  const onRecord = on === null ? sql`false` : sql`EXISTS (SELECT 1 FROM attachment_links l WHERE l.attachment_id = a.id AND ${sql.ref(`l.${on.column}`)} = ${on.id})`;
  const { rows } = await sql<{ id: number; safe_filename: string }>`
    SELECT a.id, a.safe_filename, ${onRecord} AS on_record FROM attachments a
     WHERE a.content_sha256 = ${sha256}
     ORDER BY on_record DESC, a.id
       FOR KEY SHARE OF a`.execute(getDb());
  for (const row of rows) {
    const file = pathOf(row.safe_filename);
    if (file === null) continue;
    try {
      if (contentSha256(await readStoredFile(file)) === sha256) return row.id;
    } catch (err) {
      logger.warn({ reason: unreadable(err), file: storedFileRef(row.safe_filename), tenantId: getCurrentTenantId() }, 'A document’s file could not be read, so the same file uploaded is stored again');
    }
  }
  return null;
}
