import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import type { OwnerField } from './AttachmentService.js';

/**
 * Moves the documents on records `fromIds` (of the kind `field` names) onto record `toId`, on the
 * caller's transaction: a merge's or a split's delete, whose record goes. A document already on
 * `toId` (or put there by a request running alongside) stays there once; the links to `fromIds` go.
 */
export async function moveDocumentLinks(field: OwnerField, fromIds: readonly number[], toId: number): Promise<void> {
  if (fromIds.length === 0) return;
  const column = sql.ref(field);
  const from = [...fromIds];
  await sql`
    INSERT INTO attachment_links (attachment_id, ${column})
    SELECT DISTINCT l.attachment_id, ${toId}::int
      FROM attachment_links l
     WHERE l.${column} = ANY (${from}::int[])
    ON CONFLICT (tenant_id, ${column}, attachment_id) WHERE ${column} IS NOT NULL DO NOTHING
  `.execute(getDb());
  await sql`DELETE FROM attachment_links WHERE ${column} = ANY (${from}::int[])`.execute(getDb());
}
