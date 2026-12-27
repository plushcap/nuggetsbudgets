import { sql, type SqlBool } from 'kysely';
import {
  AGENT_TURNS_MAX,
  chatCardSchema,
  type ChatCard,
  type ChatMessage,
  type ChatParty,
  type ChatReaction,
  type ChatRecordType,
  type ChatWait,
  type ConversationCounts,
  type ConversationDetail,
  type ConversationList,
  type ConversationListQuery,
  type ConversationSummary,
  type LinkedRecord,
  chatWaitReason,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { containsPattern } from '../../utils/likePattern.js';
import { present } from '../../utils/present.js';
import { letIntoTenant, personName, type ChatCaller } from './AgentService.js';
import { conversationNotFound } from './ConversationError.js';
import { linkColumn, linkTable, linkedUuid, recordOf } from './chatRecords.js';

/** Reading conversations: the list, one with its messages, and the counts. Writing them is ConversationService. */

/** The columns that name an author, a reactor or someone named: a person (`u`) or an agent (`a`, of `o`). */
export interface PartyRow {
  user_uuid: string | null;
  user_name: string | null;
  agent_uuid: string | null;
  agent_name: string | null;
  agent_icon: string | null;
  agent_owner: string | null;
}
export const PARTY = sql`
  u.uuid AS user_uuid, CASE WHEN u.id IS NOT NULL THEN ${personName('u')} END AS user_name,
  a.uuid AS agent_uuid, a.name AS agent_name, a.icon AS agent_icon,
  CASE WHEN o.id IS NOT NULL THEN ${personName('o')} END AS agent_owner`;

/** The joins PARTY reads, for a row whose person and agent are these columns; `userId` null where it is always an agent. */
export const partyJoins = (userId: string | null, agentId: string) => sql`
  LEFT JOIN users u ON u.id = ${userId === null ? sql`NULL::int` : sql.ref(userId)} LEFT JOIN agents a ON a.id = ${sql.ref(agentId)} LEFT JOIN users o ON o.id = a.user_id`;

const personParty = (uuid: string | null, name: string): ChatParty => ({ type: 'person', uuid, name, icon: null, on_behalf_of: null });

function partyOf(row: PartyRow): ChatParty | null {
  if (row.agent_uuid !== null) return { type: 'agent', uuid: row.agent_uuid, name: row.agent_name ?? 'Agent', icon: row.agent_icon, on_behalf_of: row.agent_owner };
  return row.user_uuid === null ? null : personParty(row.user_uuid, row.user_name ?? 'Member');
}

/** Who wrote something: the name they had then stays when they are gone, and an agent acted for who it did then (`behalf`). */
export function writtenBy(row: PartyRow, type: ChatParty['type'], nameThen: string, behalf: string | null): ChatParty {
  const party = partyOf(row);
  if (party === null) return { type, uuid: null, name: nameThen, icon: null, on_behalf_of: behalf };
  return { ...party, on_behalf_of: party.type === 'agent' ? behalf : null };
}

/** Whether a row's person or agent is the caller. */
const isCaller = (caller: ChatCaller, row: { user_id: number | null; agent_id: number | null }): boolean =>
  caller.kind === 'agent' ? row.agent_id === caller.agentId : row.user_id === caller.userId;

/** Stored cards, each checked again: one an older version wrote that no longer reads is left out. */
function cardsOf(stored: unknown): ChatCard[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((card) => {
    const read = chatCardSchema.safeParse(card);
    return read.success ? [read.data] : [];
  });
}

/** The messages `ids`, oldest first in each conversation, keyed by their id. */
export async function messagesById(ids: readonly number[], caller: ChatCaller): Promise<Map<number, ChatMessage>> {
  if (ids.length === 0) return new Map();
  const db = getDb();
  const wanted = [...ids];
  const { rows: messages } = await sql<
    PartyRow & {
      id: number; uuid: string; seq: number; kind: ChatMessage['kind']; author_kind: ChatParty['type']; author_name: string;
      user_id: number | null; agent_id: number | null; typed_by_member: boolean; body: string; cards: unknown; behalf: string | null; created_at: Date;
    }
  >`
    SELECT m.id, m.uuid, m.seq, m.kind, m.author_kind, m.author_name, m.author_user_id AS user_id, m.agent_id, m.typed_by_member,
           m.body, m.cards, m.created_at, CASE WHEN b.id IS NOT NULL THEN ${personName('b')} END AS behalf, ${PARTY}
      FROM conversation_messages m
      ${partyJoins('m.author_user_id', 'm.agent_id')}
      LEFT JOIN users b ON b.id = m.on_behalf_of_user_id
     WHERE m.id = ANY (${wanted}::int[])
     ORDER BY m.conversation_id, m.seq`.execute(db);
  const { rows: links } = await sql<{ message_id: number; type: ChatRecordType; uuid: string | null; label: string }>`
    SELECT l.message_id, l.record_type AS type, ${linkedUuid} AS uuid, l.label
      FROM conversation_message_links l WHERE l.message_id = ANY (${wanted}::int[]) ORDER BY l.id`.execute(db);
  const { rows: mentions } = await sql<PartyRow & { message_id: number; written_as: string }>`
    SELECT x.message_id, x.written_as, ${PARTY} FROM conversation_message_mentions x ${partyJoins('x.user_id', 'x.agent_id')}
     WHERE x.message_id = ANY (${wanted}::int[]) ORDER BY x.id`.execute(db);
  const { rows: reactions } = await sql<PartyRow & { message_id: number; emoji: string; user_id: number | null; agent_id: number | null }>`
    SELECT x.message_id, x.emoji, x.user_id, x.agent_id, ${PARTY} FROM conversation_message_reactions x ${partyJoins('x.user_id', 'x.agent_id')}
     WHERE x.message_id = ANY (${wanted}::int[]) ORDER BY x.id`.execute(db);

  const byId = new Map<number, ChatMessage>();
  for (const row of messages) {
    byId.set(row.id, {
      uuid: row.uuid,
      seq: row.seq,
      kind: row.kind,
      author: writtenBy(row, row.author_kind, row.author_name, row.behalf),
      typed_by_member: row.typed_by_member,
      mine: isCaller(caller, row),
      body: row.body,
      cards: cardsOf(row.cards),
      links: [],
      mentions: [],
      reactions: [],
      created_at: row.created_at.toISOString(),
    });
  }
  for (const { message_id, ...link } of links) byId.get(message_id)?.links.push(link);
  for (const row of mentions) {
    const party = partyOf(row);
    if (party) byId.get(row.message_id)?.mentions.push({ ...party, written_as: row.written_as });
  }
  for (const row of reactions) {
    const party = partyOf(row);
    const message = byId.get(row.message_id);
    if (!party || !message) continue;
    let reaction: ChatReaction | undefined = message.reactions.find((r) => r.emoji === row.emoji);
    if (!reaction) message.reactions.push((reaction = { emoji: row.emoji, by: [], mine: false }));
    reaction.by.push(party);
    reaction.mine ||= isCaller(caller, row);
  }
  return byId;
}

/** That wait `w` is on a person still let into the tenant. One on somebody who has left is anyone's. */
const onSomeoneHere = sql<SqlBool>`EXISTS (SELECT 1 FROM users u WHERE u.id = w.user_id AND ${letIntoTenant})`;

/** The waits (`w`) that are the caller's: an agent's own, a person's own and anyone's. */
export const callersWait = (caller: ChatCaller) =>
  caller.kind === 'agent' ? sql<SqlBool>`w.agent_id = ${caller.agentId}` : sql<SqlBool>`(w.agent_id IS NULL AND (w.user_id = ${caller.userId} OR NOT ${onSomeoneHere}))`;

/** That agents have had their turns in conversation `c`: they post no more until a person writes or closes it. */
const paused = sql<SqlBool>`c.agent_turns >= ${sql.lit(AGENT_TURNS_MAX)}`;

/** That conversation `c` waits on the caller. While agents have had their turns it does on people, unless it is closed, and on no agent. */
export const waitsOn = (caller: ChatCaller) => {
  const waits = sql`EXISTS (SELECT 1 FROM conversation_waits w WHERE w.conversation_id = c.id AND ${callersWait(caller)})`;
  return caller.kind === 'agent' ? sql<SqlBool>`(${waits} AND NOT ${paused})` : sql<SqlBool>`(${waits} OR (${paused} AND c.closed_at IS NULL))`;
};

/** That agent run `r` raised conversation `c`: its own agent started it. Any other conversation of a run is about it. */
export const raised = sql<SqlBool>`EXISTS (
  SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id AND m.seq = 1 AND m.agent_id = r.agent_id AND m.kind <> 'summary')`;

type ConversationFields = Omit<ConversationDetail, 'messages'>;

/** What the answers say of the conversations `ids` besides their messages, keyed by id. */
export async function conversationFields(ids: readonly number[], caller: ChatCaller): Promise<Map<number, ConversationFields>> {
  if (ids.length === 0) return new Map();
  const wanted = [...ids];
  const { rows } = await sql<
    PartyRow & { id: number; uuid: string; topic: string | null; last_seq: number; last_activity_at: Date; created_at: Date; closed_at: Date | null; waiting_on_me: boolean; paused: boolean;
      run_uuid: string | null; run_title: string | null; run_created_at: Date | null; run_raised: boolean;
    }
  >`
    SELECT c.id, c.uuid, c.topic, c.last_seq, c.last_activity_at, c.created_at, c.closed_at, ${waitsOn(caller)} AS waiting_on_me, ${paused} AS paused,
           r.uuid AS run_uuid, r.title AS run_title, r.created_at AS run_created_at, ${raised} AS run_raised, ${PARTY}
      FROM conversations c LEFT JOIN agent_runs r ON r.id = c.agent_run_id ${partyJoins('c.closed_by_user_id', 'c.closed_by_agent_id')}
     WHERE c.id = ANY (${wanted}::int[])`.execute(getDb());
  const { rows: waits } = await sql<PartyRow & { conversation_id: number; reason: string; created_at: Date; here: boolean }>`
    SELECT w.conversation_id, w.reason, w.created_at, w.agent_id IS NOT NULL OR ${onSomeoneHere} AS here, ${PARTY}
      FROM conversation_waits w ${partyJoins('w.user_id', 'w.agent_id')}
     WHERE w.conversation_id = ANY (${wanted}::int[]) ORDER BY w.id`.execute(getDb());
  const waitsOf = (id: number): ChatWait[] => {
    // One for each party: since the first, for the latest but a reaction, which hides nothing unanswered.
    const byParty = new Map<string, ChatWait>();
    for (const row of waits) {
      if (row.conversation_id !== id) continue;
      const party = row.here ? partyOf(row) : null;
      const reason = chatWaitReason.parse(row.reason);
      const known = byParty.get(party?.uuid ?? '');
      if (!known) byParty.set(party?.uuid ?? '', { party, reason, since: row.created_at.toISOString() });
      else if (reason !== chatWaitReason.enum.reaction) known.reason = reason;
    }
    return [...byParty.values()];
  };

  const byId = new Map<number, ConversationFields>();
  for (const row of rows) {
    byId.set(row.id, {
      uuid: row.uuid,
      topic: row.topic,
      run:
        row.run_uuid !== null && row.run_title !== null && row.run_created_at !== null
          ? { uuid: row.run_uuid, title: row.run_title, created_at: row.run_created_at.toISOString(), raised: row.run_raised }
          : null,
      last_seq: row.last_seq,
      last_activity_at: row.last_activity_at.toISOString(),
      created_at: row.created_at.toISOString(),
      closed_at: row.closed_at?.toISOString() ?? null,
      closed_by: partyOf(row),
      waiting: [
        ...waitsOf(row.id),
        ...(row.paused && row.closed_at === null ? [{ party: null, reason: chatWaitReason.enum.agents_paused, since: row.last_activity_at.toISOString() }] : []),
      ],
      waiting_on_me: row.waiting_on_me,
    });
  }
  return byId;
}

export async function conversationCounts(caller: ChatCaller): Promise<ConversationCounts> {
  const row = await getDb()
    .selectFrom('conversations as c')
    .select([sql<number>`(count(*) FILTER (WHERE c.closed_at IS NULL))::int`.as('open'), sql<number>`(count(*) FILTER (WHERE ${waitsOn(caller)}))::int`.as('waiting')])
    .executeTakeFirstOrThrow();
  return row;
}

/** The conversations `ids`, in that order, each with its first message. */
export async function conversationSummaries(ids: readonly number[], caller: ChatCaller): Promise<ConversationSummary[]> {
  if (ids.length === 0) return [];
  const fields = await conversationFields(ids, caller);
  const { rows: starts } = await sql<{ conversation_id: number; first_id: number; count: number }>`
    SELECT conversation_id, (array_agg(id ORDER BY seq))[1] AS first_id, count(*)::int AS count
      FROM conversation_messages WHERE conversation_id = ANY (${[...ids]}::int[]) GROUP BY 1`.execute(getDb());
  const firsts = await messagesById(starts.map((row) => row.first_id), caller);
  const startOf = new Map(starts.map((row) => [row.conversation_id, row]));
  return ids.map((id) => {
    const start = present(startOf.get(id), 'a conversation’s first message');
    return {
      ...present(fields.get(id), 'a conversation'),
      first_message: present(firsts.get(start.first_id), 'a conversation’s first message'),
      reply_count: start.count - 1,
    };
  });
}

/** The conversations of a view, latest first, a page of them, and how many there are. */
export async function listConversations(query: ConversationListQuery, caller: ChatCaller): Promise<ConversationList> {
  const db = getDb();
  const view = query.view ?? 'open';
  let matching = db.selectFrom('conversations as c');
  if (view === 'closed') matching = matching.where('c.closed_at', 'is not', null);
  if (view === 'open') matching = matching.where('c.closed_at', 'is', null);
  // Closing ends what waits on people; what waits on an agent it still has to read, as in its inbox.
  if (view === 'waiting') matching = matching.where(waitsOn(caller));
  if (query.with !== undefined) {
    // A person's uuid or an agent's: a message they wrote, or one that names them.
    const agent = await db.selectFrom('agents').select('id').where('uuid', '=', query.with).executeTakeFirst();
    const person = agent ? undefined : await db.selectFrom('users').select('id').where('uuid', '=', query.with).executeTakeFirst();
    const party = agent ?? person;
    if (!party) return { conversations: [], total: 0 };
    matching = matching.where(sql<SqlBool>`c.id IN (
      SELECT m.conversation_id FROM conversation_messages m WHERE ${sql.ref(agent ? 'm.agent_id' : 'm.author_user_id')} = ${party.id}
      UNION ALL
      SELECT m.conversation_id FROM conversation_message_mentions x JOIN conversation_messages m ON m.id = x.message_id
       WHERE ${sql.ref(agent ? 'x.agent_id' : 'x.user_id')} = ${party.id})`);
  }
  if (query.record_type !== undefined && query.record_uuid !== undefined) {
    const record = await recordOf({ type: query.record_type, uuid: query.record_uuid });
    if (!record) return { conversations: [], total: 0 };
    matching = matching.where(sql<SqlBool>`c.id IN (
      SELECT m.conversation_id FROM conversation_message_links l JOIN conversation_messages m ON m.id = l.message_id
       WHERE ${sql.ref(`l.${linkColumn(query.record_type)}`)} = ${record.id})`);
  }
  if (query.search !== undefined) {
    const pattern = containsPattern(query.search);
    matching = matching.where(sql<SqlBool>`(c.topic ILIKE ${pattern}
      OR EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id AND m.body ILIKE ${pattern}))`);
  }
  const { total } = await matching.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow();
  const page = await matching
    .select('c.id')
    .orderBy('c.last_activity_at', 'desc')
    .orderBy('c.id', 'desc')
    .limit(query.limit)
    .offset((query.page - 1) * query.limit)
    .execute();
  return { total, conversations: await conversationSummaries(page.map((row) => row.id), caller) };
}

/** The most records one answer marks: those of the latest conversations. */
const LINKED_MAX = 2000;

/** The records of a kind that open conversations link to (the marks in a list of them). */
export async function openlyLinked(type: ChatRecordType): Promise<LinkedRecord[]> {
  const column = sql.ref(`x.${linkColumn(type)}`);
  const { rows } = await sql<LinkedRecord>`
    SELECT r.uuid AS record_uuid, l.conversation_uuid, l.open, l.from_agent FROM (
      SELECT ${column} AS record_id, (array_agg(c.uuid ORDER BY c.last_activity_at DESC, c.id DESC))[1] AS conversation_uuid,
             count(DISTINCT c.id)::int AS open, max(c.last_activity_at) AS latest,
             bool_or(EXISTS (SELECT 1 FROM conversation_messages a WHERE a.conversation_id = c.id AND a.author_kind = 'agent')) AS from_agent
        FROM conversations c
        JOIN conversation_messages m ON m.conversation_id = c.id
        JOIN conversation_message_links x ON x.message_id = m.id
       WHERE c.closed_at IS NULL AND ${column} IS NOT NULL
       GROUP BY 1 ORDER BY latest DESC LIMIT ${LINKED_MAX}) l
      JOIN ${sql.table(linkTable(type))} r ON r.id = l.record_id
     ORDER BY l.latest DESC`.execute(getDb());
  return rows;
}

/** One conversation, with every message. */
export async function conversationDetail(id: number, caller: ChatCaller): Promise<ConversationDetail> {
  const fields = (await conversationFields([id], caller)).get(id);
  if (!fields) throw conversationNotFound();
  const rows = await getDb().selectFrom('conversation_messages').select('id').where('conversation_id', '=', id).orderBy('seq').execute();
  return { ...fields, messages: [...(await messagesById(rows.map((row) => row.id), caller)).values()] };
}
