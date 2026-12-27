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
import { tenantPeople, canAnswer, listAgents, mayOpenTenant, type ChatCaller } from './AgentService.js';
import { agentOnly, agentsPaused, noAgent, conversationMovedOn, conversationNotFound, keyReused, linkNotFound, messageNotFound, waitingOnPerson } from './ConversationError.js';
import { linkColumn, linkedRecords } from './chatRecords.js';
import { callersWait, conversationDetail, conversationFields, messagesById, waitsOn } from './conversationRows.js';

/**
 * Writing in Agent Chat, and who each conversation waits on (conversation_waits), which is worked
 * out here as each message lands and read everywhere else:
 *   - a name after an `@` waits on that person or agent, and on nobody else;
 *   - an agent's question that names nobody waits on anyone in the ledger;
 *   - a person's message that names nobody goes to the agent who is part of the conversation (the
 *     latest to write or be named, else the one whose run it is about), else to the default agent, and in a conversation people keep
 *     among themselves to the others in it. One agent, so two never answer at once, and one that
 *     can answer before one with no working token of level 2 or more;
 *   - a person's reaction to an agent's message goes to that agent.
 * It stops waiting on someone when they write, react to what it waits for, or say it is handled,
 * but for what came after they last read it (`seen_seq`).
 * After AGENT_TURNS_MAX agents' messages in a row (conversations.agent_turns) it waits on a person
 * to write, and agents post no more.
 *
 * Every write locks the conversation's row first, so its messages have one order. Queries run on
 * the request's tenant transaction (getDb(), RLS).
 */

interface LockedConversation {
  id: number;
  last_seq: number;
  agent_turns: number;
  closed_at: Date | null;
}
const LOCKED = ['id', 'last_seq', 'agent_turns', 'closed_at'] as const;

async function lockConversation(uuid: string): Promise<LockedConversation> {
  const row = await getDb().selectFrom('conversations').select(LOCKED).where('uuid', '=', uuid).forUpdate().executeTakeFirst();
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

/** Those of `agentIds` that aren't retired, held so to the end of the transaction: no wait is left on a retired one. */
async function heldAgents(agentIds: readonly number[]): Promise<number[]> {
  if (agentIds.length === 0) return [];
  const held = await getDb().selectFrom('agents').select('id').where('id', 'in', agentIds).where('retired_at', 'is', null).orderBy('id').forKeyShare().execute();
  return held.map((agent) => agent.id);
}

/**
 * The message just posted waits on `targets`. An agent retired while it was being written is no
 * one to wait on: then it is anyone's.
 */
async function waitOn(conversationId: number, targets: readonly WaitTarget[], reason: ChatWaitReason, messageId: number, seq: number): Promise<void> {
  if (targets.length === 0) return;
  const held = await heldAgents(targets.flatMap((target) => target.agent_id ?? []));
  const left = targets.filter((target) => target.agent_id === undefined || held.includes(target.agent_id));
  await getDb()
    .insertInto('conversation_waits')
    .values((left.length > 0 ? left : [{}]).map((target: WaitTarget) => ({ conversation_id: conversationId, user_id: target.user_id ?? null, agent_id: target.agent_id ?? null, reason, message_id: messageId, seq })))
    .execute();
}

/**
 * The conversation no longer waits on the caller (a person answers anyone's wait for all), but for
 * what came after they last read it (`seenSeq`).
 */
async function stopWaitingOn(conversationId: number, caller: ChatCaller, seenSeq?: number): Promise<void> {
  let answered = getDb().deleteFrom('conversation_waits as w').where('w.conversation_id', '=', conversationId).where(callersWait(caller));
  if (seenSeq !== undefined) answered = answered.where('w.seq', '<=', seenSeq);
  await answered.execute();
}

/** Who a person's message that names nobody is for (above), before it is posted. */
async function unnamedTargets(conversationId: number, caller: ChatCaller): Promise<WaitTarget[]> {
  const db = getDb();
  const { rows: named } = await sql<{ user_id: number; first: boolean }>`
    SELECT x.user_id, m.seq = 1 AS first FROM conversation_message_mentions x JOIN conversation_messages m ON m.id = x.message_id
     WHERE m.conversation_id = ${conversationId} AND x.user_id IS NOT NULL`.execute(db);
  const amongPeople = named.some((row) => row.first);
  // Those in the conversation, the latest first; then the default; then, when neither can answer
  // any more, another that can, or nobody would ever read it. Among people, only where an agent took part.
  const { rows: agents } = await sql<{ id: number }>`
    WITH part AS (
      SELECT agent_id, max(seq) AS seq FROM (
        SELECT agent_id, seq FROM conversation_messages WHERE conversation_id = ${conversationId} AND agent_id IS NOT NULL
        UNION ALL
        SELECT x.agent_id, m.seq FROM conversation_message_mentions x JOIN conversation_messages m ON m.id = x.message_id
         WHERE m.conversation_id = ${conversationId} AND x.agent_id IS NOT NULL
        UNION ALL
        SELECT r.agent_id, 0 FROM conversations c JOIN agent_runs r ON r.id = c.agent_run_id
         WHERE c.id = ${conversationId} AND r.agent_id IS NOT NULL AND NOT ${amongPeople}::boolean
      ) took GROUP BY agent_id
    )
    SELECT a.id FROM agents a
      CROSS JOIN LATERAL (SELECT ${canAnswer} AS answers) can
      LEFT JOIN part ON part.agent_id = a.id
     WHERE a.retired_at IS NULL
       AND (part.seq IS NOT NULL OR ((${!amongPeople}::boolean OR EXISTS (SELECT 1 FROM part)) AND (a.is_default OR can.answers)))
     ORDER BY can.answers DESC, part.seq DESC NULLS LAST, a.is_default DESC, a.id LIMIT 1`.execute(db);
  if (agents[0]) return [{ agent_id: agents[0].id }];
  const wrote = await db.selectFrom('conversation_messages').select('author_user_id').distinct().where('conversation_id', '=', conversationId).where('author_user_id', 'is not', null).execute();
  const others = [...named.map((row) => row.user_id), ...wrote.flatMap((row) => row.author_user_id ?? [])].filter((id) => id !== caller.userId);
  if (others.length === 0) return [];
  const here = await db.selectFrom('users as u').select('u.id').where('u.id', 'in', others).where(mayOpenTenant).orderBy('u.id').execute();
  return here.map((person) => ({ user_id: person.id }));
}

/** Write one message in a conversation this transaction holds, and move who it waits on. */
async function post(conversation: LockedConversation, caller: ChatCaller, input: ConversationReplyInput): Promise<void> {
  const db = getDb();
  if (caller.kind === 'agent' && conversation.agent_turns >= AGENT_TURNS_MAX) throw agentsPaused();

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
  // Retired while this waited for the conversation.
  if (caller.kind === 'agent' && authorName === undefined) throw noAgent();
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
  const reason =
    input.kind === chatMessageKind.enum.question ? chatWaitReason.enum.question : mentions.length > 0 ? chatWaitReason.enum.mention : chatWaitReason.enum.message;
  await waitOn(conversation.id, targets, reason, message.id, seq);
  const turns = caller.kind === 'agent' ? conversation.agent_turns + 1 : 0;

  // A person writing opens a closed conversation again, and so does an agent that needs someone.
  const reopens = caller.kind === 'person' || targets.length > 0 || turns >= AGENT_TURNS_MAX;
  await db
    .updateTable('conversations')
    .set({ last_seq: seq, agent_turns: turns, last_activity_at: sql<Date>`now()`, ...(reopens ? { closed_at: null, closed_by_user_id: null, closed_by_agent_id: null } : {}) })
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
  const { topic, run_uuid: runUuid, ...message } = input;
  const posted = await postedWith(caller, input.idempotency_key);
  if (posted) {
    if (posted.seq !== 1) throw keyReused();
    return conversationDetail(posted.conversation_id, caller);
  }
  const run = runUuid === undefined ? null : await getDb().selectFrom('agent_runs').select('id').where('uuid', '=', runUuid).executeTakeFirst();
  if (runUuid !== undefined && !run) throw linkNotFound('agent_run', runUuid, 'run_uuid');
  const conversation = await getDb()
    .insertInto('conversations')
    .values({ topic: topic ?? null, agent_run_id: run?.id ?? null })
    .returning(LOCKED)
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
    // The agent has nothing to see on it once the last reaction it hasn't seen is gone.
    await sql`DELETE FROM conversation_waits w WHERE w.message_id = ${message.id} AND w.reason = 'reaction'
      AND NOT EXISTS (SELECT 1 FROM conversation_message_reactions r
                       WHERE r.message_id = w.message_id AND r.user_id IS NOT NULL AND r.created_at >= w.created_at)`.execute(db);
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
    // A reaction answers the message it is on, people's reactions to it, and what its author asked before it.
    await db
      .deleteFrom('conversation_waits as w')
      .where('w.conversation_id', '=', conversation.id)
      .where(callersWait(caller))
      .where(
        sql<boolean>`w.message_id IN (SELECT asked.id FROM conversation_messages asked JOIN conversation_messages m ON m.id = ${message.id}
          WHERE asked.conversation_id = m.conversation_id AND asked.seq <= m.seq
            AND asked.agent_id IS NOT DISTINCT FROM m.agent_id AND asked.author_user_id IS NOT DISTINCT FROM m.author_user_id)`
      )
      .execute();
    if (caller.kind === 'person' && message.agent_id !== null && (await heldAgents([message.agent_id])).length > 0) {
      await db
        .insertInto('conversation_waits')
        .values({ conversation_id: conversation.id, agent_id: message.agent_id, reason: chatWaitReason.enum.reaction, message_id: message.id, seq })
        .onConflict((oc) => oc.columns(['tenant_id', 'message_id', 'agent_id']).where('agent_id', 'is not', null).doUpdateSet({ seq, created_at: sql`LEAST(conversation_waits.created_at, excluded.created_at)` }))
        .execute();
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
         WHERE w.conversation_id = ${conversation.id} AND w.agent_id IS NULL AND m.agent_id IS DISTINCT FROM ${caller.agentId} LIMIT 1`.execute(db);
      if (rows.length > 0 || conversation.agent_turns >= AGENT_TURNS_MAX) throw waitingOnPerson();
      await stopWaitingOn(conversation.id, caller);
    }
    // A person ends what agents still wanted of each other once they had their turns. A person's own
    // words still wait on them, and they may answer those.
    const ended = caller.kind === 'person' && conversation.agent_turns >= AGENT_TURNS_MAX;
    if (ended) {
      await sql`DELETE FROM conversation_waits w USING conversation_messages m
         WHERE w.conversation_id = ${conversation.id} AND m.id = w.message_id AND m.author_kind = 'agent' AND w.reason <> 'reaction'`.execute(db);
    }
    await db.deleteFrom('conversation_waits').where('conversation_id', '=', conversation.id).where('agent_id', 'is', null).execute();
    await db
      .updateTable('conversations')
      .set({ closed_at: sql<Date>`now()`, ...(ended ? { agent_turns: 0 } : {}), ...(caller.kind === 'agent' ? { closed_by_agent_id: caller.agentId } : { closed_by_user_id: caller.userId }) })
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
  const { rows: waits } = await sql<{ conversation_id: number; since: Date; from_seq: number | null; reason: string; message_ids: number[] }>`
    SELECT w.conversation_id, min(w.created_at) AS since, min(w.seq) FILTER (WHERE w.reason <> 'reaction') AS from_seq,
           COALESCE((array_agg(w.reason ORDER BY w.id DESC) FILTER (WHERE w.reason <> 'reaction'))[1], 'reaction') AS reason, array_agg(w.message_id) AS message_ids
      FROM conversation_waits w JOIN conversations c ON c.id = w.conversation_id
     WHERE ${callersWait(caller)} AND ${waitsOn(caller)}
     GROUP BY w.conversation_id ORDER BY since, min(w.id)`.execute(db);
  const page = waits.slice(0, INBOX_PAGE);
  const ids = page.map((wait) => wait.conversation_id);
  const fields = await conversationFields(ids, caller);
  const rows = ids.length === 0 ? [] : await db.selectFrom('conversation_messages').select(['id', 'conversation_id', 'seq', 'agent_id']).where('conversation_id', 'in', ids).orderBy('seq').execute();
  const shownOf = new Map(
    page.map(({ conversation_id: id, from_seq: fromSeq, message_ids: asked }) => {
      const own = rows.filter((row) => row.conversation_id === id);
      const lastOwn = own.map((row) => row.agent_id).lastIndexOf(caller.agentId);
      const since = fromSeq === null ? lastOwn : Math.min(own.findIndex((row) => row.seq >= fromSeq), lastOwn);
      const from = Math.max(since, own.length - INBOX_MESSAGES, 0);
      const shown = own.filter((row, index) => index === 0 || index >= from || asked.includes(row.id)).map((row) => row.id);
      return [id, { shown, earlier: own.length - shown.length }];
    })
  );
  const messages = await messagesById([...shownOf.values()].flatMap(({ shown }) => shown), caller);
  const inbox = page.map((wait): ChatInbox['inbox'][number] => {
    const { shown, earlier } = present(shownOf.get(wait.conversation_id), 'a conversation’s messages');
    return {
      ...present(fields.get(wait.conversation_id), 'a conversation'),
      reason: chatWaitReason.parse(wait.reason),
      since: wait.since.toISOString(),
      messages: shown.map((id) => present(messages.get(id), 'a message')),
      earlier_messages: earlier,
    };
  });
  return { agent: present(agent, 'the calling agent'), inbox, more: waits.length - page.length };
}

