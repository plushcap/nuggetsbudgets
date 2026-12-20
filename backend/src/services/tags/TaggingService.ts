import { sql } from 'kysely';
import { getDb, withSavepoint } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { violates } from '../../utils/errors.js';
import { firstMissingReference } from '../tenantReferences.js';
import {
  budgetItemAlreadyTagged,
  budgetItemNotFound,
  namespaceReplaceConflict,
  tagInvalidReference,
  taggingNotFound,
  transactionAlreadyTagged,
  transactionNotFound,
  twoTagsOfOneRoot,
} from './TagError.js';
import { NAMESPACE_INDEX } from './TagService.js';
import { lockRowsForReference, lockTransactionsForReference } from '../transactions/locks.js';
import { taggableType, taggingType, type TaggableType } from '@nuggets/shared';

const logger = createLogger({ service: 'TaggingService' });

/**
 * The id of the transaction `uuid` names, locked for a tag put on it or taken off (FOR KEY
 * SHARE): a deletion under way is waited for, and then it's not found; one that starts
 * now waits for this write, and sees it.
 */
async function transactionIdOf(uuid: string): Promise<number | null> {
  const [id] = await lockTransactionsForReference((eb) => eb('uuid', '=', uuid));
  return id ?? null;
}

async function budgetItemIdOf(uuid: string): Promise<number | null> {
  const row = await getDb().selectFrom('budget_items').select('id').where('uuid', '=', uuid).executeTakeFirst();
  return row?.id ?? null;
}

/**
 * {@link budgetItemIdOf}, the item locked for a tag put on it (FOR KEY SHARE), as a
 * transaction is: a deletion under way is waited for, and then it's not found; one that
 * starts now waits for this write, and deletes the tag with the item.
 */
async function lockedBudgetItemIdOf(uuid: string): Promise<number | null> {
  const id = await budgetItemIdOf(uuid);
  if (id === null) return null;
  const [locked] = await lockRowsForReference('budget_item', [id]);
  return locked ?? null;
}

/**
 * tags.last_used_at, as trg_update_tag_last_used moves it for a person's new tagging of a
 * transaction: for one taken over from a rule, which is an update.
 */
async function markTagsUsed(taggable: TaggableType, tagIds: readonly number[]): Promise<void> {
  if (taggable !== taggableType.enum.transaction || tagIds.length === 0) return;
  await sql`
    UPDATE tags SET last_used_at = CURRENT_TIMESTAMP
     WHERE id = ANY (${[...tagIds]}::int[]) AND (last_used_at IS NULL OR last_used_at < CURRENT_TIMESTAMP)
  `.execute(getDb());
}

/**
 * A person puts tag `tagId` on a transaction or budget item (`id`, locked by the caller). A tag
 * of a report root replaces the one of the root it had (a thing has one tag a root); an auto
 * tag of a rule becomes the person's; a tag they took off before can come back. Answers the
 * tagging, or null when they had it already by hand.
 */
async function tagByHand(
  taggable: TaggableType,
  id: number,
  tagId: number,
  userId: number
): Promise<{ id: number; uuid: string } | null> {
  await getDb()
    .deleteFrom('tag_exclusions')
    .where('taggable_type', '=', taggable)
    .where('taggable_id', '=', id)
    .where('tag_id', '=', tagId)
    .execute();
  try {
    // In a savepoint: a concurrent writer's tag of the same root is answered as a conflict.
    return await withSavepoint(async () => {
      await sql`
        DELETE FROM taggings
         WHERE taggable_type = ${taggable} AND taggable_id = ${id} AND tag_id <> ${tagId}
           AND report_root_id IS NOT NULL AND report_root_id = get_tag_report_root(${tagId})
      `.execute(getDb());
      // The person's, whatever is there: a rule's tagging of it (committed, or another
      // transaction's not yet, which the insert waits for) becomes theirs. None comes back when
      // they had it by hand already.
      const { rows } = await sql<{ id: number; uuid: string; inserted: boolean }>`
        INSERT INTO taggings (tag_id, taggable_type, taggable_id, user_id, type)
        VALUES (${tagId}, ${taggable}, ${id}, ${userId}, ${taggingType.enum.manual})
        ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id)
        DO UPDATE SET type = EXCLUDED.type, tag_rule_id = NULL, user_id = EXCLUDED.user_id
         WHERE taggings.type IS DISTINCT FROM EXCLUDED.type
        RETURNING id, uuid, (xmax = 0) AS inserted
      `.execute(getDb());
      const tagging = rows[0];
      if (!tagging) return null;
      // A rule's tagging taken over is a use of the tag too (the insert trigger sees only new rows).
      if (!tagging.inserted) await markTagsUsed(taggable, [tagId]);
      return { id: tagging.id, uuid: tagging.uuid };
    });
  } catch (err) {
    if (violates(err, 'unique', NAMESPACE_INDEX)) throw namespaceReplaceConflict();
    throw err;
  }
}

/** The report roots of the tags `tags`, those that are in one; two in the same root are refused (a thing has one tag of each). */
async function reportRootsOf(tags: readonly number[]): Promise<number[]> {
  const { rows } = await sql<{ root: number | null }>`SELECT get_tag_report_root(t) AS root FROM unnest(${[...tags]}::int[]) AS t`.execute(getDb());
  const roots = rows.map((row) => row.root).filter((root): root is number => root !== null);
  if (new Set(roots).size !== roots.length) throw twoTagsOfOneRoot();
  return roots;
}

/**
 * A person puts each of the tags `tagIds` on each of the things `ids` (locked by the caller),
 * in a few set-wide statements, as {@link tagByHand} does one: a tag of a report root replaces
 * the root's tag a thing had, a rule's tag becomes the person's, a tag taken off before can come
 * back. Two of `tagIds` in one report root are refused (a thing has one tag of each). Answers
 * how many taggings it added; one a thing had already isn't counted. For the tag lists of a new
 * transaction or split, and the bulk tagging route; {@link setTagsByHand} for one that has tags.
 */
export async function tagManyByHand(
  taggable: TaggableType,
  ids: readonly number[],
  tagIds: readonly number[],
  userId: number | null
): Promise<number> {
  const things = [...new Set(ids)];
  const tags = [...new Set(tagIds)];
  if (things.length === 0 || tags.length === 0) return 0;
  const roots = await reportRootsOf(tags);
  await sql`
    DELETE FROM tag_exclusions
     WHERE taggable_type = ${taggable} AND taggable_id = ANY (${things}::int[]) AND tag_id = ANY (${tags}::int[])
  `.execute(getDb());
  if (roots.length > 0) {
    await sql`
      DELETE FROM taggings
       WHERE taggable_type = ${taggable} AND taggable_id = ANY (${things}::int[])
         AND report_root_id = ANY (${roots}::int[]) AND NOT (tag_id = ANY (${tags}::int[]))
    `.execute(getDb());
  }
  // The person's, whatever is there: a rule's tagging of one (committed, or another
  // transaction's not yet, which the insert waits for) becomes theirs; one they had by hand stays
  // and isn't counted. Another tag of a root a concurrent writer put on meanwhile is refused
  // (NAMESPACE_CONFLICT), nothing saved, rather than lost.
  try {
    const { rows } = await sql<{ inserted: boolean; tag_id: number }>`
      INSERT INTO taggings (tag_id, taggable_type, taggable_id, user_id, type)
      SELECT tag.id, ${taggable}, thing.id, ${userId}::int, ${taggingType.enum.manual}
        FROM unnest(${things}::int[]) AS thing(id)
       CROSS JOIN unnest(${tags}::int[]) AS tag(id)
       ORDER BY thing.id, tag.id
      ON CONFLICT (tenant_id, tag_id, taggable_type, taggable_id)
      DO UPDATE SET type = EXCLUDED.type, tag_rule_id = NULL, user_id = COALESCE(taggings.user_id, EXCLUDED.user_id)
       WHERE taggings.type IS DISTINCT FROM EXCLUDED.type
      RETURNING (xmax = 0) AS inserted, tag_id
    `.execute(getDb());
    // A rule's tagging taken over is a use of the tag too (the insert trigger sees only new rows).
    const takenOver = [...new Set(rows.filter((row) => !row.inserted).map((row) => row.tag_id))];
    if (takenOver.length > 0) await markTagsUsed(taggable, takenOver);
    return rows.filter((row) => row.inserted).length;
  } catch (err) {
    if (violates(err, 'unique', NAMESPACE_INDEX)) throw namespaceReplaceConflict();
    throw err;
  }
}

/**
 * A person takes tag `tagId` off a transaction or budget item: no rule puts it back
 * (tag_exclusions), and the rules look at it again before the request commits, since another
 * rule may give it a tag of the root now free. False when it didn't have the tag.
 */
export async function untagByHand(taggable: TaggableType, id: number, tagId: number, userId: number | null): Promise<boolean> {
  const deleted = await getDb()
    .deleteFrom('taggings')
    .where('tag_id', '=', tagId)
    .where('taggable_type', '=', taggable)
    .where('taggable_id', '=', id)
    .returning('id')
    .execute();
  if (deleted.length === 0) return false;
  await getDb()
    .insertInto('tag_exclusions')
    .values({ tag_id: tagId, taggable_type: taggable, taggable_id: id, user_id: userId })
    .onConflict((oc) => oc.constraint('tag_exclusions_key').doNothing())
    .execute();
  await getDb()
    .insertInto('tag_rule_queue')
    .values({ taggable_type: taggable, taggable_id: id })
    .onConflict((oc) => oc.constraint('tag_rule_queue_key').doNothing())
    .execute();
  return true;
}

/**
 * A person makes the tags of the thing `id` (locked by the caller) exactly `tagIds`: the ones it
 * lacks are put on by hand, and the others it has are taken off by hand, so no rule puts them back.
 * One it has already stays as it is, a rule's a rule's. Two of one report root are refused.
 */
export async function setTagsByHand(taggable: TaggableType, id: number, tagIds: readonly number[], userId: number | null): Promise<void> {
  const rows = await getDb().selectFrom('taggings').select('tag_id').where('taggable_type', '=', taggable).where('taggable_id', '=', id).execute();
  const has = rows.map((row) => row.tag_id);
  const lacks = tagIds.filter((tagId) => !has.includes(tagId));
  // With the ones it keeps: tagManyByHand looks only at those it puts on.
  if (lacks.length > 0) await reportRootsOf([...new Set(tagIds)]);
  await tagManyByHand(taggable, [id], lacks, userId);
  // One a tag just replaced (its report root's) is gone already, and untagByHand notes nothing for it.
  for (const tagId of has) if (!tagIds.includes(tagId)) await untagByHand(taggable, id, tagId, userId);
}

/** The foreign keys of a tagging to its tag, and to the report root its tag is under. */
const TAG_FOREIGN_KEYS = ['taggings_tag_id_fkey', 'taggings_report_root_id_fkey'];

/**
 * Whether a tagging insert was refused because its tag, or the report root its tag is under,
 * was deleted meanwhile: the tag was there when the request looked it up, and its
 * delete committed while the insert's foreign key check waited for it (23503). It answered a
 * 500; the caller answers what the same request answers once the tag is gone. The error
 * aborted the request's transaction (or its savepoint), which the error answer rolls back.
 */
export function isTagDeletedMeanwhile(err: unknown): boolean {
  return violates(err, 'foreignKey', TAG_FOREIGN_KEYS);
}

/**
 * Tags on transactions and budget items, as people put them on and take them off; the tag
 * rules (services/tagRules) give and take the others. A thing has at most one tag of each
 * report root (idx_taggings_one_tag_per_report_namespace): a person's tag of a root replaces
 * the one there. `userId` on a write is who made it, for the audit column only.
 */
export class TaggingService {
  /** The tags on the transaction `transactionUuid` names, by name, with their hierarchy path and how each came. */
  async transactionTags(transactionUuid: string) {
    const result = await sql<{
      id: number;
      uuid: string | null;
      name: string;
      color: string | null;
      icon: string | null;
      parent_id: number | null;
      level: number | null;
      hierarchy_path: string | null;
      tagging_type: 'manual' | 'auto';
      tag_rule_uuid: string | null;
      tag_rule_name: string | null;
    }>`
      SELECT
        t.id, t.uuid, t.name, t.color, t.icon,
        t.parent_id, t.level,
        get_tag_hierarchy_path(t.id) as hierarchy_path,
        COALESCE(tg.type, 'manual') AS tagging_type,
        r.uuid AS tag_rule_uuid,
        r.name AS tag_rule_name
      FROM tags t
      INNER JOIN taggings tg ON tg.tag_id = t.id
      INNER JOIN transactions tr ON tr.id = tg.taggable_id
      LEFT JOIN tag_rules r ON r.id = tg.tag_rule_id
      WHERE tr.uuid = ${transactionUuid} AND tg.taggable_type = 'transaction'
      ORDER BY t.name ASC
    `.execute(getDb());
    return result.rows;
  }

  /**
   * Tags a transaction with tag `tagId` by hand: a tag of a report root replaces the one of
   * the root it had, and a rule's tag becomes the person's. One it has by hand already is
   * refused, and the error answer rolls the request back.
   */
  async tagTransaction(
    transactionUuid: string,
    tagId: number,
    userId: number
  ): Promise<{ id: number; uuid: string }> {
    const transactionId = await transactionIdOf(transactionUuid);
    if (transactionId === null) throw transactionNotFound();

    const missing = await firstMissingReference({ tag_id: tagId });
    if (missing) throw tagInvalidReference(missing);

    let tagging: { id: number; uuid: string } | null;
    try {
      tagging = await tagByHand('transaction', transactionId, tagId, userId);
    } catch (err) {
      // Deleted since firstMissingReference found it: the 400 that check answers.
      if (isTagDeletedMeanwhile(err)) throw tagInvalidReference('tag_id');
      throw err;
    }
    if (!tagging) throw transactionAlreadyTagged();
    logger.info({ transactionId, tagId }, 'Tag added to transaction');
    return tagging;
  }

  /** Takes tag `tagId` off a transaction: no tag rule puts it back. */
  async untagTransaction(
    transactionUuid: string,
    tagId: number,
    userId: number
  ): Promise<void> {
    const transactionId = await transactionIdOf(transactionUuid);
    if (transactionId === null) throw transactionNotFound();
    if (!(await untagByHand('transaction', transactionId, tagId, userId))) throw taggingNotFound('transaction');
    logger.info({ transactionId, tagId }, 'Tag removed from transaction');
  }

  /** The tags on the budget item `budgetItemUuid` names, by namespace (none last), then name, and how each came. */
  async budgetItemTags(budgetItemUuid: string) {
    const result = await sql<{
      id: number;
      uuid: string | null;
      name: string;
      color: string | null;
      icon: string | null;
      parent_id: number | null;
      level: number | null;
      hierarchy_path: string | null;
      report_root_id: number | null;
      report_root_uuid: string | null;
      report_root_name: string | null;
      tagging_type: 'manual' | 'auto';
      tag_rule_uuid: string | null;
      tag_rule_name: string | null;
    }>`
      SELECT
        t.id,
        t.uuid,
        t.name,
        t.color,
        t.icon,
        t.parent_id,
        t.level,
        get_tag_hierarchy_path(t.id) AS hierarchy_path,
        tg.report_root_id,
        rr.uuid AS report_root_uuid,
        rr.name AS report_root_name,
        COALESCE(tg.type, 'manual') AS tagging_type,
        r.uuid AS tag_rule_uuid,
        r.name AS tag_rule_name
      FROM tags t
      INNER JOIN taggings tg ON tg.tag_id = t.id
      INNER JOIN budget_items bi ON bi.id = tg.taggable_id
      LEFT JOIN tags rr ON rr.id = tg.report_root_id
      LEFT JOIN tag_rules r ON r.id = tg.tag_rule_id
      WHERE bi.uuid = ${budgetItemUuid}
        AND tg.taggable_type = 'budget_item'
      ORDER BY rr.name NULLS LAST, t.name ASC
    `.execute(getDb());

    logger.info({ budgetItemUuid, tagCount: result.rows.length }, 'Retrieved budget item tags');
    return result.rows;
  }

  /**
   * Tags a budget item with tag `tagId` by hand, as {@link tagTransaction} does a transaction:
   * a tag of a report root replaces the one of the root it had.
   */
  async tagBudgetItem(
    budgetItemUuid: string,
    tagId: number,
    userId: number
  ): Promise<{ id: number; uuid: string }> {
    const budgetItemId = await lockedBudgetItemIdOf(budgetItemUuid);
    if (budgetItemId === null) throw budgetItemNotFound();

    const missing = await firstMissingReference({ tag_id: tagId });
    if (missing) throw tagInvalidReference(missing);

    let tagging: { id: number; uuid: string } | null;
    try {
      tagging = await tagByHand('budget_item', budgetItemId, tagId, userId);
    } catch (err) {
      if (isTagDeletedMeanwhile(err)) throw tagInvalidReference('tag_id');
      throw err;
    }
    if (!tagging) throw budgetItemAlreadyTagged();
    logger.info({ budgetItemId, tagId }, 'Tag added to budget item');
    return tagging;
  }

  /** Takes tag `tagId` off a budget item: no tag rule puts it back. */
  async untagBudgetItem(
    budgetItemUuid: string,
    tagId: number,
    userId: number
  ): Promise<void> {
    const budgetItemId = await budgetItemIdOf(budgetItemUuid);
    if (budgetItemId === null) throw budgetItemNotFound();
    if (!(await untagByHand('budget_item', budgetItemId, tagId, userId))) throw taggingNotFound('budget item');
    logger.info({ budgetItemId, tagId }, 'Tag removed from budget item');
  }
}
