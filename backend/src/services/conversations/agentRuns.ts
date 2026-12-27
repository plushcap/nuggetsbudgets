import { sql, type SqlBool } from 'kysely';
import type { AgentRunCreateInput, AgentRunDetail, AgentRunItem, AgentRunList, AgentRunListQuery, AgentRunSummary, ChatRecordType } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { present } from '../../utils/present.js';
import { personName, type ChatCaller } from './AgentService.js';
import { linkNotFound, noAgent, notRaised, runByAgentOnly, runNotFound } from './ConversationError.js';
import { findRecords, linkColumn, linkedUuid, recordKey, recordOf, type RecordLink } from './chatRecords.js';
import { conversationSummaries, PARTY, partyJoins, raised, writtenBy, type PartyRow } from './conversationRows.js';

/**
 * Agent runs, Agent Chat's Activity: what an agent did, logged once at the end of a run
 * (agent_runs), with the records it worked on as they stood then (agent_run_items). A run waits on
 * nobody. A conversation names the run it came from or is about (conversations.agent_run_id).
 */

/**
 * Where transaction `t` is filed, as `filed`: its budget item's name and id, or for a split one its
 * parts' (the names together, and the id only while the parts share one item).
 */
const filedUnder = sql`LEFT JOIN LATERAL (
    SELECT string_agg(DISTINCT b.name, ', ') AS names, CASE WHEN count(DISTINCT b.id) = 1 THEN min(b.id) END AS id
      FROM transactions s JOIN budget_items b ON b.id = s.budget_item_id WHERE s.id = t.id OR s.parent_transaction_id = t.id) filed ON true`;

/** What a transaction or a paycheck was when the run was logged. The other kinds have no day or amount. */
async function figuresOf(records: readonly RecordLink[]) {
  const idsOf = (type: ChatRecordType) => records.filter((record) => record.type === type).map((record) => record.id);
  const { rows } = await sql<{ type: ChatRecordType; id: number; record_date: string; amount: string; filed_under: string | null; filed_budget_item_id: number | null }>`
    SELECT 'transaction' AS type, t.id, t.transaction_date AS record_date, t.amount, filed.names AS filed_under, filed.id AS filed_budget_item_id
      FROM transactions t ${filedUnder} WHERE t.id = ANY (${idsOf('transaction')}::int[])
    UNION ALL
    SELECT 'paycheck', p.id, p.pay_date, p.net_pay, NULL, NULL FROM paychecks p WHERE p.id = ANY (${idsOf('paycheck')}::int[])`.execute(getDb());
  return new Map(rows.map(({ type, id, ...figures }) => [`${type}:${id}`, figures]));
}

/** Say the conversations `uuids`, which the agent started, came from run `runId`. One an earlier run raised stays with that run. */
async function raisedIn(runId: number, uuids: readonly string[], agentId: number): Promise<void> {
  if (uuids.length === 0) return;
  const db = getDb();
  const found = await db.selectFrom('conversations').select(['id', 'uuid']).where('uuid', 'in', uuids).orderBy('id').forNoKeyUpdate().execute();
  const missing = uuids.find((uuid) => !found.some((conversation) => conversation.uuid === uuid));
  if (missing !== undefined) throw linkNotFound('conversation', missing, 'conversations');
  const ids = found.map((conversation) => conversation.id);
  const own = await db.selectFrom('conversation_messages').select('conversation_id').where('conversation_id', 'in', ids).where('seq', '=', 1).where('agent_id', '=', agentId).execute();
  const others = found.find((conversation) => !own.some((message) => message.conversation_id === conversation.id));
  if (others) throw notRaised(others.uuid);
  await db.updateTable('conversations').set({ agent_run_id: runId }).where('id', 'in', ids).where('agent_run_id', 'is', null).execute();
}

/** Log a run of the calling agent. Its same `idempotency_key` again answers the run already logged. */
export async function logRun(input: AgentRunCreateInput, caller: ChatCaller): Promise<AgentRunDetail> {
  if (caller.kind !== 'agent') throw runByAgentOnly();
  const db = getDb();
  // Held to the end of the transaction, so the same key sent twice at once logs one run.
  const agent = await db.selectFrom('agents').select('name').where('id', '=', caller.agentId).where('retired_at', 'is', null).forNoKeyUpdate().executeTakeFirst();
  if (!agent) throw noAgent();
  if (input.idempotency_key !== undefined) {
    const logged = await db.selectFrom('agent_runs').select('id').where('agent_id', '=', caller.agentId).where('idempotency_key', '=', input.idempotency_key).executeTakeFirst();
    if (logged) return runDetail(logged.id, caller);
  }

  const found = await findRecords(input.records);
  const records = input.records.map(({ note, ...ref }) => {
    const record = found.get(recordKey(ref));
    if (!record) throw linkNotFound(ref.type, ref.uuid, 'records');
    return { ...record, note: note ?? null };
  });
  const figures = await figuresOf(records);
  const run = await db
    .insertInto('agent_runs')
    .values({
      agent_id: caller.agentId,
      on_behalf_of_user_id: caller.userId,
      agent_name: agent.name,
      title: input.title,
      summary: input.summary,
      left_alone: input.left_alone ?? null,
      worth_knowing: input.worth_knowing ?? null,
      idempotency_key: input.idempotency_key ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (records.length > 0) {
    await db
      .insertInto('agent_run_items')
      .values(
        records.map((record) => ({
          run_id: run.id,
          record_type: record.type,
          [linkColumn(record.type)]: record.id,
          label: record.label,
          note: record.note,
          record_date: null,
          amount: null,
          filed_under: null,
          filed_budget_item_id: null,
          ...figures.get(`${record.type}:${record.id}`),
        }))
      )
      .execute();
  }
  await raisedIn(run.id, input.conversations, caller.agentId);
  return runDetail(run.id, caller);
}

interface RunRow extends PartyRow {
  id: number;
  uuid: string;
  title: string;
  summary: string;
  left_alone: string | null;
  worth_knowing: string | null;
  agent_name_then: string;
  behalf: string | null;
  created_at: Date;
}

async function runRows(ids: readonly number[]): Promise<RunRow[]> {
  const { rows } = await sql<RunRow>`
    SELECT r.id, r.uuid, r.title, r.summary, r.left_alone, r.worth_knowing, r.agent_name AS agent_name_then, r.created_at,
           CASE WHEN b.id IS NOT NULL THEN ${personName('b')} END AS behalf, ${PARTY}
      FROM agent_runs r
      ${partyJoins(null, 'r.agent_id')}
      LEFT JOIN users b ON b.id = r.on_behalf_of_user_id
     WHERE r.id = ANY (${[...ids]}::int[]) ORDER BY r.created_at DESC, r.id DESC`.execute(getDb());
  return rows;
}

const runFields = (row: RunRow) => ({
  uuid: row.uuid,
  title: row.title,
  created_at: row.created_at.toISOString(),
  agent: writtenBy(row, 'agent', row.agent_name_then, row.behalf),
  summary: row.summary,
});

/** The runs, latest first, a page of them, and how many there are. */
export async function listRuns(query: AgentRunListQuery): Promise<AgentRunList> {
  const db = getDb();
  let matching = db.selectFrom('agent_runs as r');
  if (query.open_questions) matching = matching.where(sql<SqlBool>`EXISTS (SELECT 1 FROM conversations c WHERE c.agent_run_id = r.id AND c.closed_at IS NULL AND ${raised})`);
  if (query.record_type !== undefined && query.record_uuid !== undefined) {
    const record = await recordOf({ type: query.record_type, uuid: query.record_uuid });
    if (!record) return { runs: [], total: 0 };
    matching = matching.where(sql<SqlBool>`r.id IN (SELECT i.run_id FROM agent_run_items i WHERE ${sql.ref(`i.${linkColumn(query.record_type)}`)} = ${record.id})`);
  }
  const { total } = await matching.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow();
  const page = await matching.select('r.id').orderBy('r.created_at', 'desc').orderBy('r.id', 'desc').limit(query.limit).offset((query.page - 1) * query.limit).execute();
  const ids = page.map((row) => row.id);
  if (ids.length === 0) return { runs: [], total };
  const rows = await runRows(ids);
  const { rows: counts } = await sql<{ id: number } & Pick<AgentRunSummary, 'record_count' | 'open_questions'>>`
    SELECT r.id, (SELECT count(*) FROM agent_run_items i WHERE i.run_id = r.id)::int AS record_count,
           (SELECT count(*) FROM conversations c WHERE c.agent_run_id = r.id AND c.closed_at IS NULL AND ${raised})::int AS open_questions
      FROM agent_runs r WHERE r.id = ANY (${ids}::int[])`.execute(db);
  const countsOf = new Map(counts.map(({ id, ...count }) => [id, count]));
  return { total, runs: rows.map((row) => ({ ...runFields(row), ...present(countsOf.get(row.id), 'a run’s counts') })) };
}

/**
 * What a run lists, in the order logged. A transaction has moved when it is in another budget item
 * than then, or in none any more; a merge takes both ids with it, and a rename changes neither. A
 * split one is where its parts are; parts in several items then and now haven't moved, since only
 * their names were kept, and a rename or a merge changes those.
 */
async function itemsOf(runId: number): Promise<AgentRunItem[]> {
  const { rows } = await sql<Omit<AgentRunItem, 'amount'> & { amount: string | null }>`
    SELECT i.uuid, i.record_type AS type, i.record_uuid, i.label, i.date, i.amount, i.filed_under, i.moved, CASE WHEN i.moved THEN i.now_under END AS now_under, i.note
      FROM (SELECT l.id, l.uuid, l.record_type, ${linkedUuid} AS record_uuid, l.label, l.record_date AS date, l.amount, l.filed_under, l.note, filed.names AS now_under,
                   t.id IS NOT NULL AND CASE WHEN l.filed_budget_item_id IS NOT NULL THEN filed.id IS DISTINCT FROM l.filed_budget_item_id
                                             WHEN l.filed_under IS NOT NULL AND filed.names IS NOT NULL AND filed.id IS NULL THEN false
                                             ELSE filed.names IS DISTINCT FROM l.filed_under END AS moved
              FROM agent_run_items l
              LEFT JOIN transactions t ON t.id = l.transaction_id
              ${filedUnder}
             WHERE l.run_id = ${runId}) i
     ORDER BY i.id`.execute(getDb());
  return rows.map((row) => ({ ...row, amount: row.amount === null ? null : Number(row.amount) }));
}

async function runDetail(id: number, caller: ChatCaller): Promise<AgentRunDetail> {
  const row = present((await runRows([id]))[0], 'a run');
  const started = await getDb().selectFrom('conversations').select('id').where('agent_run_id', '=', id).orderBy('id').execute();
  const conversations = await conversationSummaries(started.map((conversation) => conversation.id), caller);
  return {
    ...runFields(row),
    left_alone: row.left_alone,
    worth_knowing: row.worth_knowing,
    items: await itemsOf(id),
    questions: conversations.filter(({ run }) => run?.raised),
    discussions: conversations.filter(({ run }) => !run?.raised),
  };
}

export async function readRun(uuid: string, caller: ChatCaller): Promise<AgentRunDetail> {
  const row = await getDb().selectFrom('agent_runs').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw runNotFound();
  return runDetail(row.id, caller);
}
