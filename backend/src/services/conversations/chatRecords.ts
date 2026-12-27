import { sql } from 'kysely';
import { recordOfUrl, urlSpans, type ChatCard, type ChatRecordType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { ConversationError, linkNotFound } from './ConversationError.js';

/**
 * The records a message links to and a run lists: each kind's column on conversation_message_links
 * and agent_run_items, its table, and its name, which the row keeps for when the record is deleted.
 */
const RECORDS = {
  // The merchant, as the transaction lists show it, before the bank's text.
  transaction: {
    column: 'transaction_id',
    table: 'transactions',
    label: sql<string>`COALESCE((SELECT m.name FROM merchants m WHERE m.id = r.merchant_id), NULLIF(btrim(r.description), ''), 'Transaction')`,
  },
  account: { column: 'account_id', table: 'accounts', label: sql<string>`r.name` },
  merchant: { column: 'merchant_id', table: 'merchants', label: sql<string>`r.name` },
  budget_item: { column: 'budget_item_id', table: 'budget_items', label: sql<string>`r.name` },
  paycheck: {
    column: 'paycheck_id',
    table: 'paychecks',
    label: sql<string>`(SELECT e.name FROM employers e WHERE e.id = r.employer_id) || ' paycheck, ' || to_char(r.pay_date, 'YYYY-MM-DD')`,
  },
  document: { column: 'attachment_id', table: 'attachments', label: sql<string>`r.name` },
} as const satisfies Record<ChatRecordType, { column: string; table: string; label: unknown }>;

export type RecordRef = { type: ChatRecordType; uuid: string };
/** A record found: the link's row but for its message. */
export interface RecordLink extends RecordRef {
  id: number;
  label: string;
}

async function find(type: ChatRecordType, uuids: readonly string[], lock: boolean): Promise<RecordLink[]> {
  const { table, label } = RECORDS[type];
  const what = type.replace('_', ' ');
  // Locked as the link's foreign key locks it, so a delete running alongside is waited for.
  const { rows } = await refuseIfBusy(
    () => sql<{ id: number; uuid: string; label: string }>`
      SELECT r.id, r.uuid, ${label} AS label FROM ${sql.table(table)} r
       WHERE r.uuid = ANY (${[...uuids]}::uuid[]) ORDER BY r.id ${lock ? sql`FOR KEY SHARE` : sql``}`.execute(getDb()),
    new ConversationError(
      409,
      type === 'transaction' ? 'TRANSACTION_BUSY' : 'RECORD_BUSY',
      `Another change to this ${what} was being saved at the same time, so nothing was saved. Try again.`
    )
  );
  return rows.map((row) => ({ type, ...row }));
}

/** The record `ref` names, or null when it isn't in this tenant. */
export async function recordOf(ref: RecordRef): Promise<RecordLink | null> {
  return (await find(ref.type, [ref.uuid], false))[0] ?? null;
}

/** A record's key in the answer of `findRecords`. */
export const recordKey = (ref: RecordRef): string => `${ref.type}:${ref.uuid.toLowerCase()}`;

/** The records `refs` name, locked, by their key; one that isn't in this tenant is missing. */
export async function findRecords(refs: readonly RecordRef[]): Promise<Map<string, RecordLink>> {
  const found = new Map<string, RecordLink>();
  // In the order RECORDS lists the kinds, so two writes take their locks alike.
  for (const type of Object.keys(RECORDS) as ChatRecordType[]) {
    const uuids = refs.filter((ref) => ref.type === type).map((ref) => ref.uuid);
    if (uuids.length > 0) for (const record of await find(type, uuids, true)) found.set(recordKey(record), record);
  }
  return found;
}

/**
 * The records a message links to, in the order given: those sent (`links`, and the
 * transactions its cards name; one that isn't there is a 400), then those a link in its text opens
 * (one that isn't there is only text).
 */
export async function linkedRecords({ links = [], cards = [] }: { links?: readonly RecordRef[] | undefined; cards?: readonly ChatCard[] | undefined }, body: string): Promise<RecordLink[]> {
  const wanted = new Map<string, RecordRef>();
  const inCards = cards.flatMap((card) => card.items ?? []).flatMap((item): RecordRef[] => (item.transaction_uuid ? [{ type: 'transaction', uuid: item.transaction_uuid }] : []));
  for (const ref of [...links, ...inCards]) wanted.set(recordKey(ref), ref);
  const sent = new Set(wanted.keys());
  for (const { url } of urlSpans(body)) {
    const ref = recordOfUrl(url);
    if (ref && !wanted.has(recordKey(ref))) wanted.set(recordKey(ref), ref);
  }
  const found = await findRecords([...wanted.values()]);
  return [...wanted].flatMap(([key, ref]) => {
    const record = found.get(key);
    if (!record && sent.has(key)) throw linkNotFound(ref.type, ref.uuid);
    return record ? [record] : [];
  });
}

/** The column of conversation_message_links, and of agent_run_items, a kind of record is in. */
export const linkColumn = (type: ChatRecordType) => RECORDS[type].column;

/** The table a kind of record is in. */
export const linkTable = (type: ChatRecordType) => RECORDS[type].table;

/** The uuid of the record a link, or a run's item, (`l`) names, null once it is deleted. */
export const linkedUuid = sql<string | null>`CASE l.record_type ${sql.join(
  Object.entries(RECORDS).map(([type, { column, table }]) => sql`WHEN ${sql.lit(type)} THEN (SELECT r.uuid FROM ${sql.table(table)} r WHERE r.id = ${sql.ref(`l.${column}`)})`),
  sql` `
)} END`;

type LinkColumn = (typeof RECORDS)[ChatRecordType]['column'];

/** Point the links to records `fromIds` at `toId`, those of agents' runs too: a merge's, or a split's delete, whose record goes. */
export async function moveConversationLinks(column: LinkColumn, fromIds: readonly number[], toId: number): Promise<void> {
  if (fromIds.length === 0) return;
  const move = (table: string, moved: string) =>
    sql`UPDATE ${sql.table(table)} SET ${sql.ref(moved)} = ${toId}::int WHERE ${sql.ref(moved)} = ANY (${[...fromIds]}::int[])`.execute(getDb());
  await move('conversation_message_links', column);
  await move('agent_run_items', column);
  // What a run filed under the merged item is under this one now: it hasn't moved since.
  if (column === 'budget_item_id') await move('agent_run_items', 'filed_budget_item_id');
}
