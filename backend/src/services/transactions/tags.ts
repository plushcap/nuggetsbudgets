import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { invalidBulkTagReference, notFound } from './refusal.js';
import { tagIdByUuid } from './lookup.js';
import { lockTransactionsForReference } from './locks.js';
import { isTagDeletedMeanwhile } from '../tags/TaggingService.js';
import { taggableType } from '@nuggets/shared';

/**
 * Tagging one transaction (POST/DELETE /api/transactions/:uuid/tags/:tagUuid), and several
 * at once (POST /api/transactions/bulk/tags).
 */

const logger = createLogger({ service: 'TransactionTags' });

/**
 * Both ids, or the 404 for the first that names nothing: the transaction, then the tag. The
 * transaction is locked first (FOR KEY SHARE): a deletion under way is waited for, and
 * then it's not found, and one that starts now waits for this tag.
 */
async function resolve(uuid: string, tagUuid: string): Promise<{ transactionId: number; tagId: number }> {
  const [transactionId] = await lockTransactionsForReference((eb) => eb('uuid', '=', uuid));
  const tagId = await tagIdByUuid(tagUuid);
  if (!transactionId) throw notFound('Transaction not found');
  if (!tagId) throw notFound('Tag not found');
  return { transactionId, tagId };
}

/** Tag a transaction; tagging it again changes nothing. */
export async function addTransactionTag(uuid: string, tagUuid: string): Promise<void> {
  const { transactionId, tagId } = await resolve(uuid, tagUuid);
  try {
    await getDb()
      .insertInto('taggings')
      .values({ tag_id: tagId, taggable_type: 'transaction', taggable_id: transactionId })
      .onConflict((oc) => oc.columns(['tenant_id', 'tag_id', 'taggable_type', 'taggable_id']).doNothing())
      .execute();
  } catch (err) {
    // Deleted since resolve() found it: the 404 resolve answers, not a 500.
    if (isTagDeletedMeanwhile(err)) throw notFound('Tag not found');
    throw err;
  }
  logger.info({ transactionId, tagId }, 'Tag applied to transaction');
}

/** Take a tag off a transaction (nothing to take off is fine). */
export async function removeTransactionTag(uuid: string, tagUuid: string): Promise<void> {
  const { transactionId, tagId } = await resolve(uuid, tagUuid);
  await getDb()
    .deleteFrom('taggings')
    .where('tag_id', '=', tagId)
    .where('taggable_type', '=', taggableType.enum.transaction)
    .where('taggable_id', '=', transactionId)
    .execute();
  logger.info({ transactionId, tagId }, 'Tag removed from transaction');
}

/**
 * POST /api/transactions/bulk/tags: put each of the tags on each of the transactions, in
 * one statement. Answers how many taggings it added: a tag a transaction already had stays
 * as it is and isn't counted, so sending the same request again adds none.
 *
 * Every uuid must name a row of this ledger, looked up under RLS: one that doesn't (no such
 * row, or another ledger's, which answer alike) is a 400 INVALID_REFERENCE naming its list,
 * before anything is written. The transactions are locked first, in id order (FOR KEY
 * SHARE), as a tag on one locks it: a deletion of one under way is waited for, and it is
 * then not found. `userId` is who made the request, for the taggings' audit column only.
 */
export async function addTagsToTransactions(
  transactionUuids: readonly string[],
  tagUuids: readonly string[],
  userId: number,
): Promise<{ added: number }> {
  const wantedTransactions = [...new Set(transactionUuids.map((uuid) => uuid.toLowerCase()))];
  const wantedTags = [...new Set(tagUuids.map((uuid) => uuid.toLowerCase()))];

  const transactionIds = await lockTransactionsForReference((eb) => eb('uuid', 'in', wantedTransactions));
  if (transactionIds.length !== wantedTransactions.length) throw invalidBulkTagReference('transactionUuids');
  const tags = await getDb().selectFrom('tags').select('id').where('uuid', 'in', wantedTags).orderBy('id').execute();
  if (tags.length !== wantedTags.length) throw invalidBulkTagReference('tagUuids');
  const tagIds = tags.map((tag) => tag.id);

  try {
    const { rows } = await sql<{ id: number }>`
      INSERT INTO taggings (tag_id, taggable_type, taggable_id, user_id, type)
      SELECT tag.id, ${taggableType.enum.transaction}, tx.id, ${userId}, 'manual'
        FROM unnest(${transactionIds}::int[]) AS tx(id)
       CROSS JOIN unnest(${tagIds}::int[]) AS tag(id)
       ORDER BY tx.id, tag.id
      ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id) DO NOTHING
      RETURNING id
    `.execute(getDb());
    logger.info({ transactions: transactionIds.length, tags: tagIds.length, added: rows.length }, 'Tags applied to transactions');
    return { added: rows.length };
  } catch (err) {
    // Deleted since the lookup found it: the 400 the lookup answers, not a 500.
    if (isTagDeletedMeanwhile(err)) throw invalidBulkTagReference('tagUuids');
    throw err;
  }
}
