import { sql } from 'kysely';
import {
  AGENT_TURNS_MAX,
  chatMessageKind,
  chatWaitReason,
  mentionSpans,
  type ChatInbox,
  type ChatWaitReason,
  type ConversationClosedInput,
  type ConversationCreateInput,
  type ConversationDetail,
  type ConversationReactionInput,
  type ConversationReplyInput,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { present } from '../../utils/present.js';
import { tenantPeople, listAgents, workingToken, type ChatCaller } from './AgentService.js';
import { agentOnly, agentsPaused, conversationMovedOn, conversationNotFound, keyReused, messageNotFound, waitingOnPerson } from './ConversationError.js';
import { linkColumn, linkedRecords } from './chatRecords.js';
import { callersWait, conversationDetail, conversationFields, messagesById, waitsOn } from './conversationRows.js';

/**
 * Writing in Agent Chat, and who each conversation waits on (conversation_waits), which is worked
 * out here as each message lands and read everywhere else:
 *   - a name after an `@` waits on that person or agent, and on nobody else;
 *   - an agent's question that names nobody waits on anyone in the ledger;
 *   - a person's message that names nobody goes to the agent who is part of the conversation (the
 *     latest to write or be named), else to the default agent, and in a conversation people keep
 *     among themselves to the others in it. One agent, so two never answer at once, and one that
 *     can connect before one whose tokens have all ended;
 *   - a person's reaction to an agent's message goes to that agent.
 * It stops waiting on someone when they write, react to what it waits for, or say it is handled,
 * but for what came after they last read it (`seen_seq`).
 * After AGENT_TURNS_MAX agents' messages in a row it waits on a person to write, and agents post no
 * more.
 *
 * Every write locks the conversation's row first, so its messages have one order. Queries run on
 * the request's tenant transaction (getDb(), RLS).
 */

interface LockedConversation {
  id: number;
  last_seq: number;
  closed_at: Date | null;
}

async function lockConversation(uuid: string): Promise<LockedConversation> {
  const row = await getDb().selectFrom('conversations').select(['id', 'last_seq', 'closed_at']).where('uuid', '=', uuid).forUpdate().executeTakeFirst();
  if (!row) throw conversationNotFound();
  return row;
}

export async function readConversation(uuid: string, caller: ChatCaller): Promise<ConversationDetail> {
  const row = await getDb().selectFrom('conversations').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw conversationNotFound();
  return conversationDetail(row.id, caller);
}

/** Whom a wait is on; neither is anyone in the ledger. */
interface WaitTarget {
  user_id?: number;
  agent_id?: number;
}

/** The conversation waits on `target`: one row each, which a later reason moves on and keeps the start of. */
async function waitOn(conversationId: number, target: WaitTarget, reason: ChatWaitReason, messageId: number, seq: number): Promise<void> {
  await getDb()
    .insertInto('conversation_waits')
    .values({ conversation_id: conversationId, user_id: target.user_id ?? null, agent_id: target.agent_id ?? null, reason, message_id: messageId, from_seq: seq, seq })
    .onConflict((oc) =>
      oc.columns(['tenant_id', 'conversation_id', 'user_id', 'agent_id']).doUpdateSet(
        // A reaction on top of something unanswered doesn't hide it.
        reason === chatWaitReason.enum.reaction ? { seq } : { reason, message_id: messageId, seq }
      )
    )
    .execute();
}

/**
 * The conversation no longer waits on the caller (a person answers anyone's wait for all), unless
 * something came after what they have read (`seenSeq`): then it waits on them for that. Agents who
 * had their turns still wait for a person to write.
 */
async function stopWaitingOn(conversationId: number, caller: ChatCaller, seenSeq?: number): Promise<void> {
  const db = getDb();
  let answered = db.deleteFrom('conversation_waits as w').where('w.conversation_id', '=', conversationId).where(callersWait(caller)).where('w.reason', '<>', chatWaitReason.enum.agents_paused);
  if (seenSeq !== undefined) answered = answered.where('w.seq', '<=', seenSeq);
  await answered.execute();
  if (seenSeq === undefined) return;
  await sql`UPDATE conversation_waits w SET from_seq = GREATEST(w.from_seq, ${seenSeq}::int + 1)
     WHERE w.conversation_id = ${conversationId} AND ${callersWait(caller)}`.execute(db);
}

/** How many messages agents have posted since a person last wrote. */
async function agentTurns(conversationId: number): Promise<number> {
  const { rows } = await sql<{ turns: number }>`
    SELECT count(*)::int AS turns FROM conversation_messages
     WHERE conversation_id = ${conversationId} AND author_kind = 'agent'
       AND seq > COALESCE((SELECT max(seq) FROM conversation_messages WHERE conversation_id = ${conversationId} AND author_kind = 'person'), 0)`.execute(getDb());
  return present(rows[0], 'a count of messages').turns;
}

/** Who a person's message that names nobody is for (above), before it is posted. */
async function unnamedTargets(conversationId: number, caller: ChatCaller): Promise<WaitTarget[]> {
  const db = getDb();
  const { rows: named } = await sql<{ user_id: number; first: boolean }>`
    SELECT x.user_id, m.seq = 1 AS first FROM conversation_message_mentions x JOIN conversation_messages m ON m.id = x.message_id
     WHERE m.conversation_id = ${conversationId} AND x.user_id IS NOT NULL`.execute(db);
  const amongPeople = named.some((row) => row.first);
  // Those in the conversation, the latest first; then the default; then, when neither can connect
  // any more, another that can, or nobody would ever read it.
  const { rows: agents } = await sql<{ id: number }>`
    SELECT a.id FROM agents a
      CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM personal_access_tokens pat WHERE ${workingToken}) AS connected) can
      LEFT JOIN (
        SELECT agent_id, max(seq) AS seq FROM (
          SELECT agent_id, seq FROM conversation_messages WHERE conversation_id = ${conversationId} AND agent_id IS NOT NULL
          UNION ALL
          SELECT x.agent_id, m.seq FROM conversation_message_mentions x JOIN conversation_messages m ON m.id = x.message_id
           WHERE m.conversation_id = ${conversationId} AND x.agent_id IS NOT NULL
        ) took GROUP BY agent_id
      ) part ON part.agent_id = a.id
     WHERE a.retired_at IS NULL AND (part.seq IS NOT NULL OR (${!amongPeople}::boolean AND (a.is_default OR can.connected)))
     ORDER BY can.connected DESC, part.seq DESC NULLS LAST, a.is_default DESC, a.id LIMIT 1`.execute(db);
  if (agents[0]) return [{ agent_id: agents[0].id }];
  const wrote = await db.selectFrom('conversation_messages').select('author_user_id').distinct().where('conversation_id', '=', conversationId).where('author_user_id', 'is not', null).execute();
  const others = new Set([...named.map((row) => row.user_id), ...wrote.flatMap((row) => row.author_user_id ?? [])]);
  others.delete(caller.userId);
  return [...others].map((user_id) => ({ user_id }));
}

/** Write one message in a conversation this transaction holds, and move who it waits on. */
async function post(conversation: LockedConversation, caller: ChatCaller, input: ConversationReplyInput): Promise<void> {
  const db = getDb();
  const turns = caller.kind === 'agent' ? await agentTurns(conversation.id) : 0;
  if (turns >= AGENT_TURNS_MAX) throw agentsPaused();

  const people = await tenantPeople(caller.userId);
  const agents = await db.selectFrom('agents').select(['id', 'uuid', 'name']).where('retired_at', 'is', null).orderBy('id').execute();
  const directory = [...people.map((p) => ({ ...p, agent: false })), ...agents.map((a) => ({ ...a, agent: true }))];
  const named = new Map<string, (typeof directory)[number] & { written_as: string }>();
  for (const { start, end, party } of mentionSpans(input.body, directory)) {
    // Named twice, by the whole name and by the first: the whole one reads as both.
    const written = input.body.slice(start + 1, end);
    if (written.length > (named.get(party.uuid)?.written_as.length ?? 0)) named.set(party.uuid, { ...party, written_as: written });
  }
  const isSelf = (party: { id: number; agent: boolean }) => (caller.kind === 'agent' ? party.agent && party.id === caller.agentId : !party.agent && party.id === caller.userId);
  const mentions = [...named.values()].filter((party) => !isSelf(party));
  const records = await linkedRecords(input, input.body);
  const targets: WaitTarget[] =
    mentions.length > 0
      ? mentions.map((party) => (party.agent ? { agent_id: party.id } : { user_id: party.id }))
      : caller.kind === 'person'
        ? await unnamedTargets(conversation.id, caller)
        : input.kind === chatMessageKind.enum.question
          ? [{}]
          : [];

  const authorName =
    caller.kind === 'agent'
      ? agents.find((agent) => agent.id === caller.agentId)?.name
      : people.find((person) => person.id === caller.userId)?.name;
  const seq = conversation.last_seq + 1;
  const message = await db
    .insertInto('conversation_messages')
    .values({
      conversation_id: conversation.id,
      seq,
      kind: input.kind,
      author_kind: caller.kind,
      author_user_id: caller.kind === 'person' ? caller.userId : null,
      agent_id: caller.kind === 'agent' ? caller.agentId : null,
      on_behalf_of_user_id: caller.kind === 'agent' ? caller.userId : null,
      author_name: present(authorName, 'the author’s name'),
      typed_by_member: caller.kind === 'person',
      body: input.body,
      cards: input.cards && input.cards.length > 0 ? JSON.stringify(input.cards) : null,
      idempotency_key: caller.kind === 'agent' ? (input.idempotency_key ?? null) : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (records.length > 0) {
    await db
      .insertInto('conversation_message_links')
      .values(records.map((record) => ({ message_id: message.id, record_type: record.type, label: record.label, [linkColumn(record.type)]: record.id })))
      .execute();
  }
  if (mentions.length > 0) {
    await db
      .insertInto('conversation_message_mentions')
      .values(mentions.map((party) => ({ message_id: message.id, written_as: party.written_as, ...(party.agent ? { agent_id: party.id } : { user_id: party.id }) })))
      .execute();
  }

  await stopWaitingOn(conversation.id, caller, input.seen_seq);
  if (caller.kind === 'person') {
    await db.deleteFrom('conversation_waits').where('conversation_id', '=', conversation.id).where('reason', '=', chatWaitReason.enum.agents_paused).execute();
  }
  const reason =
    input.kind === chatMessageKind.enum.question ? chatWaitReason.enum.question : mentions.length > 0 ? chatWaitReason.enum.mention : chatWaitReason.enum.message;
  for (const target of targets) await waitOn(conversation.id, target, reason, message.id, seq);
  const paused = turns + 1 === AGENT_TURNS_MAX;
  if (caller.kind === 'agent' && paused) await waitOn(conversation.id, {}, chatWaitReason.enum.agents_paused, message.id, seq);

  // A person writing opens a closed conversation again, and so does an agent that needs someone.
  const reopens = caller.kind === 'person' || targets.length > 0 || paused;
  await db
    .updateTable('conversations')
    .set({ last_seq: seq, last_activity_at: sql<Date>`now()`, ...(reopens ? { closed_at: null, closed_by_user_id: null, closed_by_agent_id: null } : {}) })
    .where('id', '=', conversation.id)
    .execute();
}

/**
 * The message an agent already posted with `key`, and its conversation, or null. The agent's row
 * is held to the end of the transaction, so the same key sent twice at once posts once.
 */
async function postedWith(caller: ChatCaller, key: string | undefined): Promise<{ conversation_id: number; seq: number } | null> {
  if (caller.kind !== 'agent' || key === undefined) return null;
  await getDb().selectFrom('agents').select('id').where('id', '=', caller.agentId).forNoKeyUpdate().execute();
  const message = await getDb()
    .selectFrom('conversation_messages')
    .select(['conversation_id', 'seq'])
    .where('agent_id', '=', caller.agentId)
    .where('idempotency_key', '=', key)
    .executeTakeFirst();
  return message ?? null;
}

/** Start a conversation. An agent's same `idempotency_key` again answers the one it started. */
export async function startConversation(input: ConversationCreateInput, caller: ChatCaller): Promise<ConversationDetail> {
  const { topic, ...message } = input;
  const posted = await postedWith(caller, input.idempotency_key);
  if (posted) {
    if (posted.seq !== 1) throw keyReused();
    return conversationDetail(posted.conversation_id, caller);
  }
  const conversation = await getDb()
    .insertInto('conversations')
    .values({ topic: topic ?? null })
    .returning(['id', 'last_seq', 'closed_at'])
    .executeTakeFirstOrThrow();
  await post(conversation, caller, message);
  return conversationDetail(conversation.id, caller);
}

/** Reply in a conversation. An agent's same `idempotency_key` again posts nothing more. */
export async function replyToConversation(uuid: string, input: ConversationReplyInput, caller: ChatCaller): Promise<ConversationDetail> {
  const posted = await postedWith(caller, input.idempotency_key);
  const conversation = await lockConversation(uuid);
  if (posted && posted.conversation_id !== conversation.id) throw keyReused();
  if (!posted) await post(conversation, caller, input);
  return conversationDetail(conversation.id, caller);
}

/** Put an emoji on a message, or take the caller's off. Either may be asked twice. */
export async function reactToMessage(uuid: string, input: ConversationReactionInput, caller: ChatCaller): Promise<ConversationDetail> {
  const db = getDb();
  const conversation = await lockConversation(uuid);
  const message = await db
    .selectFrom('conversation_messages as m')
    .leftJoin('agents as a', (join) => join.onRef('a.id', '=', 'm.agent_id').on('a.retired_at', 'is', null))
    .select(['m.id', 'm.seq', 'a.id as agent_id'])
    .where('m.uuid', '=', input.message_uuid)
    .where('m.conversation_id', '=', conversation.id)
    .executeTakeFirst();
  if (!message) throw messageNotFound();
  const by = caller.kind === 'agent' ? { agent_id: caller.agentId } : { user_id: caller.userId };

  if (input.remove) {
    let mine = db.deleteFrom('conversation_message_reactions').where('message_id', '=', message.id).where('emoji', '=', input.emoji);
    mine = caller.kind === 'agent' ? mine.where('agent_id', '=', caller.agentId) : mine.where('user_id', '=', caller.userId);
    await mine.execute();
    // The agent has nothing to see once the last reaction it was waiting to read is gone.
    await sql`DELETE FROM conversation_waits w WHERE w.conversation_id = ${conversation.id} AND w.reason = 'reaction'
      AND NOT EXISTS (SELECT 1 FROM conversation_message_reactions r JOIN conversation_messages m ON m.id = r.message_id
                       WHERE m.conversation_id = w.conversation_id AND m.agent_id = w.agent_id AND r.user_id IS NOT NULL AND r.created_at >= w.created_at)`.execute(db);
    return conversationDetail(conversation.id, caller);
  }

  const added = await db
    .insertInto('conversation_message_reactions')
    .values({ message_id: message.id, emoji: input.emoji, ...by })
    .onConflict((oc) => oc.columns(['tenant_id', 'message_id', 'emoji', 'user_id', 'agent_id']).doNothing())
    .returning('id')
    .execute();
  if (added.length > 0) {
    const seq = conversation.last_seq + 1;
    await db.updateTable('conversations').set({ last_seq: seq }).where('id', '=', conversation.id).execute();
    // A reaction answers what asked for one: the message it is on, and any before it. Not agents
    // waiting for a person, who has to write.
    await sql`DELETE FROM conversation_waits w USING conversation_messages asked
       WHERE w.conversation_id = ${conversation.id} AND asked.id = w.message_id AND asked.seq <= ${message.seq} AND w.reason <> 'agents_paused'
         AND ${callersWait(caller)}`.execute(db);
    if (caller.kind === 'person' && message.agent_id !== null) {
      await waitOn(conversation.id, { agent_id: message.agent_id }, chatWaitReason.enum.reaction, message.id, seq);
    }
  }
  return conversationDetail(conversation.id, caller);
}

/** The conversation needs nothing more from the caller, who has nothing to say. */
export async function markHandled(uuid: string, seenSeq: number | undefined, caller: ChatCaller): Promise<ConversationDetail> {
  const conversation = await lockConversation(uuid);
  await stopWaitingOn(conversation.id, caller, seenSeq);
  return conversationDetail(conversation.id, caller);
}

/**
 * Close a conversation or open it again. Closing ends what waits on people; what waits on an agent
 * stays in its inbox, so an answer given just before is still read. Refused when something came for
 * the caller after they last read it (`seenSeq`), 409 CONVERSATION_MOVED_ON, and to an agent while
 * someone else asked a person something, 409 CONVERSATION_WAITING.
 */
export async function setClosed(uuid: string, { closed, seen_seq: seenSeq }: ConversationClosedInput, caller: ChatCaller): Promise<ConversationDetail> {
  const db = getDb();
  const conversation = await lockConversation(uuid);
  if (closed && conversation.closed_at === null) {
    if (seenSeq !== undefined) {
      const { rows } = await sql`SELECT 1 FROM conversation_waits w WHERE w.conversation_id = ${conversation.id} AND ${callersWait(caller)} AND w.seq > ${seenSeq} LIMIT 1`.execute(db);
      if (rows.length > 0) throw conversationMovedOn();
    }
    if (caller.kind === 'agent') {
      const { rows } = await sql`
        SELECT 1 FROM conversation_waits w JOIN conversation_messages m ON m.id = w.message_id
         WHERE w.conversation_id = ${conversation.id} AND w.agent_id IS NULL
           AND (m.agent_id IS DISTINCT FROM ${caller.agentId} OR w.reason = 'agents_paused') LIMIT 1`.execute(db);
      if (rows.length > 0) throw waitingOnPerson();
      await stopWaitingOn(conversation.id, caller);
    }
    // Agents who had their turns can't answer each other here any more: only a person's words still wait on them.
    await sql`DELETE FROM conversation_waits w USING conversation_messages m WHERE m.id = w.message_id AND w.conversation_id = ${conversation.id} AND w.reason <> 'reaction'
      AND m.author_kind = 'agent' AND EXISTS (SELECT 1 FROM conversation_waits p WHERE p.conversation_id = w.conversation_id AND p.reason = 'agents_paused')`.execute(db);
    await db.deleteFrom('conversation_waits').where('conversation_id', '=', conversation.id).where('agent_id', 'is', null).execute();
    await db
      .updateTable('conversations')
      .set({ closed_at: sql<Date>`now()`, ...(caller.kind === 'agent' ? { closed_by_agent_id: caller.agentId } : { closed_by_user_id: caller.userId }) })
      .where('id', '=', conversation.id)
      .execute();
  } else if (!closed && conversation.closed_at !== null) {
    await db.updateTable('conversations').set({ closed_at: null, closed_by_user_id: null, closed_by_agent_id: null }).where('id', '=', conversation.id).execute();
  }
  return conversationDetail(conversation.id, caller);
}

/** The most conversations an inbox answers at once, and the most messages of each. */
const INBOX_PAGE = 10;
const INBOX_MESSAGES = 20;

/**
 * What waits on the calling agent, the longest first: each conversation with why, its first message
 * and those since the agent last wrote, or since the first it hasn't answered, and any of its own that
 * a person has reacted to meanwhile. One where agents have had their turns isn't there until a
 * person writes. Reading it changes nothing: a conversation leaves when the agent replies, reacts
 * or says it is handled.
 */
export async function agentInbox(caller: ChatCaller): Promise<ChatInbox> {
  if (caller.kind !== 'agent') throw agentOnly();
  const db = getDb();
  const [agent] = await listAgents({ userId: caller.userId, isAdmin: false }, caller.agentId);
  const { rows: waits } = await sql<{ conversation_id: number; reason: string; from_seq: number; created_at: Date }>`
    SELECT w.conversation_id, w.reason, w.from_seq, w.created_at FROM conversation_waits w JOIN conversations c ON c.id = w.conversation_id
     WHERE ${callersWait(caller)} AND ${waitsOn(caller)}
     ORDER BY w.created_at, w.id`.execute(db);
  const page = waits.slice(0, INBOX_PAGE);
  const ids = page.map((wait) => wait.conversation_id);
  const fields = await conversationFields(ids, caller);
  const { rows } = await sql<{ id: number; conversation_id: number; seq: number; agent_id: number | null; reacted: boolean }>`
    SELECT m.id, m.conversation_id, m.seq, m.agent_id,
           m.agent_id IS NOT DISTINCT FROM w.agent_id AND EXISTS (
             SELECT 1 FROM conversation_message_reactions r WHERE r.message_id = m.id AND r.user_id IS NOT NULL AND r.created_at >= w.created_at) AS reacted
      FROM conversation_messages m JOIN conversation_waits w ON w.conversation_id = m.conversation_id AND ${callersWait(caller)}
     WHERE m.conversation_id = ANY (${ids}::int[]) ORDER BY m.seq`.execute(db);
  const shownOf = new Map(
    page.map(({ conversation_id: id, from_seq: fromSeq }) => {
      const own = rows.filter((row) => row.conversation_id === id);
      const since = own.findIndex((row) => row.seq >= fromSeq);
      const lastOwn = own.map((row) => row.agent_id).lastIndexOf(caller.agentId);
      const from = Math.max(since === -1 ? lastOwn : Math.min(since, lastOwn), own.length - INBOX_MESSAGES, 0);
      const shown = own.filter((row, index) => index === 0 || index >= from || row.reacted).map((row) => row.id);
      return [id, { shown, earlier: own.length - shown.length }];
    })
  );
  const messages = await messagesById([...shownOf.values()].flatMap(({ shown }) => shown), caller);
  const inbox = page.map((wait): ChatInbox['inbox'][number] => {
    const { shown, earlier } = present(shownOf.get(wait.conversation_id), 'a conversation’s messages');
    return {
      ...present(fields.get(wait.conversation_id), 'a conversation'),
      reason: chatWaitReason.parse(wait.reason),
      since: wait.created_at.toISOString(),
      messages: shown.map((id) => present(messages.get(id), 'a message')),
      earlier_messages: earlier,
    };
  });
  return { agent: present(agent, 'the calling agent'), inbox, more: waits.length - page.length };
}

