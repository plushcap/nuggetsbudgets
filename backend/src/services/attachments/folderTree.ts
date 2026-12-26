import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { createLogger } from '../../utils/logger.js';
import { DomainError } from '../domainErrors.js';

const logger = createLogger({ service: 'DocumentLibrary' });

/**
 * What every write of the documents library's folder tree shares (library.ts, recordFolders.ts):
 * its lock, how deep a folder is, and the place a new one takes.
 */

/** A refusal of the library's: a folder or a document that isn't there, a name taken, a cycle. */
export class DocumentLibraryError extends DomainError {}

/** pg_advisory_xact_lock's class for a ledger's folder tree ('DOCF'). */
const FOLDER_TREE_LOCK_CLASS = 0x444f4346;

/**
 * The ledger's lock on its folder tree, to the end of the transaction: a move checks for a cycle
 * and the depth, then writes, one at a time. A wait past the lock timeout is a 409 to try again.
 */
export async function lockFolderTree(): Promise<void> {
  await refuseIfBusy(
    () => sql`SELECT pg_advisory_xact_lock(${FOLDER_TREE_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb()),
    new DocumentLibraryError(409, 'RECORD_BUSY', 'Another folder was being changed at the same time, so nothing was saved. Try again.'),
    { logger, message: 'Could not take the document folder tree lock in time' }
  );
}

/** How many folders there are from the top down to `id` (a top folder is 1), and the ids on the way. */
export async function ancestry(id: number): Promise<number[]> {
  const { rows } = await sql<{ id: number }>`
    WITH RECURSIVE up(id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM document_folders WHERE id = ${id}
      UNION ALL
        SELECT f.id, f.parent_id, up.depth + 1 FROM document_folders f JOIN up ON f.id = up.parent_id WHERE up.depth < 100
    )
    SELECT id FROM up ORDER BY depth`.execute(getDb());
  return rows.map((row) => row.id);
}

/** The place after the last folder in `parentId`. */
export const nextPlaceIn = (parentId: number | null) =>
  sql<number>`(SELECT COALESCE(MAX(sort_order) + 1, 0) FROM document_folders WHERE parent_id IS NOT DISTINCT FROM ${parentId}::int)`;
