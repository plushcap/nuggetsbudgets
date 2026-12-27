import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import type { OwnerField } from './AttachmentService.js';

/** Puts document `documentId` on record `recordId` (of the kind `field` names), once: on it already, or put there by a request running alongside, is no change. */
export async function linkTo(documentId: number, field: OwnerField, recordId: number): Promise<void> {
  await getDb()
    .insertInto('attachment_links')
    .values({ attachment_id: documentId, [field]: recordId })
    .onConflict((conflict) => conflict.columns(['tenant_id', field, 'attachment_id']).where(field, 'is not', null).doNothing())
    .execute();
}

/**
 * Moves the documents on records `fromIds` (of the kind `field` names) onto record `toId`, on the
 * caller's transaction: a merge's or a split's delete, whose record goes. A document already on
 * `toId` (or put there by a request running alongside) stays there once; the links to `fromIds` go. The documents are held (FOR KEY SHARE)
 * before the links are written: one being deleted alongside is waited for and then left out, where
 * the insert's foreign key failed on it.
 */
export async function moveDocumentLinks(field: OwnerField, fromIds: readonly number[], toId: number): Promise<void> {
  if (fromIds.length === 0) return;
  const column = sql.ref(field);
  const from = [...fromIds];
  await sql`
    WITH held AS MATERIALIZED (
      SELECT a.id FROM attachments a
       WHERE a.id IN (SELECT l.attachment_id FROM attachment_links l WHERE l.${column} = ANY (${from}::int[]))
       ORDER BY a.id
         FOR KEY SHARE
    )
    INSERT INTO attachment_links (attachment_id, ${column})
    SELECT held.id, ${toId}::int FROM held
    ON CONFLICT (tenant_id, ${column}, attachment_id) WHERE ${column} IS NOT NULL DO NOTHING
  `.execute(getDb());
  await sql`DELETE FROM attachment_links WHERE ${column} = ANY (${from}::int[])`.execute(getDb());
}
