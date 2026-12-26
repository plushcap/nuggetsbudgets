import { sql } from 'kysely';
import type { DocumentTransaction, RecordAttachmentAnswer } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { BudgetItemNotFoundError } from '../budgetItems/BudgetItemEditor.js';
import { attachmentAnswer, attachmentRows, type DocumentRecord } from './documents.js';

/**
 * A budget item's documents: /api/budget-items/:uuid/attachments. An upload goes on the item, as
 * any record's does; the list is the item's history, with the documents on the transactions filed
 * under it too.
 */

interface ItemLink {
  attachment_id: number;
  /** The transaction it is on; null for the item itself. */
  uuid: string | null;
  transaction_date: string | null;
  name: string | null;
}

/**
 * The links of the item's documents: its own, and those of the transactions filed under it. A
 * split's receipt is on the transaction that was split, which is filed under nothing itself, so a
 * split brings its parent's.
 */
async function itemLinks(itemId: number): Promise<ItemLink[]> {
  const { rows } = await sql<ItemLink>`
    WITH filed AS (
      SELECT id, parent_transaction_id FROM transactions WHERE budget_item_id = ${itemId}
    ), holders AS (
      SELECT id FROM filed
      UNION
      SELECT parent_transaction_id FROM filed WHERE parent_transaction_id IS NOT NULL
    )
    SELECT l.attachment_id, NULL::uuid AS uuid, NULL::date AS transaction_date, NULL::text AS name, NULL::int AS id
      FROM attachment_links l
     WHERE l.budget_item_id = ${itemId}
    UNION ALL
    SELECT l.attachment_id, t.uuid, t.transaction_date, coalesce(m.name, nullif(t.description, '')), t.id
      FROM holders h
      JOIN attachment_links l ON l.transaction_id = h.id
      JOIN transactions t ON t.id = h.id
      LEFT JOIN merchants m ON m.id = t.merchant_id
     ORDER BY transaction_date DESC NULLS LAST, id DESC`.execute(getDb());
  return rows;
}

/** The item's documents, each once, latest first by the day each is listed by (recordAttachmentResponseSchema's `day`). */
async function listItemDocuments(itemId: number): Promise<RecordAttachmentAnswer[]> {
  const documents = new Map<number, { on_record: boolean; transactions: DocumentTransaction[] }>();
  for (const { attachment_id: id, uuid, transaction_date, name } of await itemLinks(itemId)) {
    const document = documents.get(id) ?? { on_record: false, transactions: [] };
    documents.set(id, document);
    if (uuid === null || transaction_date === null) document.on_record = true;
    else document.transactions.push({ uuid, transaction_date, name });
  }
  if (documents.size === 0) return [];
  const rows = await attachmentRows()
    .select(['a.id', sql<string>`(a.created_at AT TIME ZONE app_timezone())::date`.as('uploaded_day')])
    .where('a.id', 'in', [...documents.keys()])
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .execute();
  return rows
    .map(({ id, uploaded_day, ...row }) => {
      const { on_record, transactions } = documents.get(id) ?? { on_record: false, transactions: [] };
      return { ...attachmentAnswer(row), day: transactions[0]?.transaction_date ?? row.bill_date ?? uploaded_day, on_record, transactions };
    })
    // Stable: those of one day stay newest first.
    .sort((a, b) => b.day.localeCompare(a.day));
}

export const BUDGET_ITEM_DOCUMENTS: DocumentRecord = {
  kind: 'budget_item',
  notFound: () => new BudgetItemNotFoundError(),
  noun: 'Budget item',
  logKey: 'budgetItemId',
  list: listItemDocuments,
};
