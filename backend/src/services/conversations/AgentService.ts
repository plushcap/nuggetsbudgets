import { sql, type Kysely } from 'kysely';
import { AGENT_NAME_MAX, type Agent, type AgentUpdateInput, type ChatDirectory } from '@nuggets/shared';
import type { DB } from '../../db/schema.generated.js';
import { currentTenant, getDb } from '../../db/withTenant.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { agentForbidden, agentHasTokens, agentNamedAsPerson, agentNameTaken, agentNotFound, agentsBusy, noAgent } from './ConversationError.js';

/**
 * A ledger's named agents: who its MCP tokens post as in Agent Chat, and the people beside them.
 * An agent outlives its tokens, so a replaced token keeps the name and the inbox. Queries run on
 * the request's tenant transaction (getDb(), RLS); personal_access_tokens, tenant_users and users
 * have no RLS, so those name the tenant themselves.
 */

/** Who makes a request: a person signed in, or the agent whose token it came with. */
export type ChatCaller = { kind: 'person'; userId: number } | { kind: 'agent'; agentId: number; userId: number };

/** A person's name as the chat shows it. */
export const personName = (alias: string) =>
  sql<string>`COALESCE(NULLIF(btrim(concat_ws(' ', ${sql.ref(`${alias}.first_name`)}, ${sql.ref(`${alias}.last_name`)})), ''), 'Member')`;

/** Who asks: the agent of the token it came with (`patId`), refused when it has none, else the person. */
export async function chatCaller(req: { user: { userId: number }; patId?: number | undefined }): Promise<ChatCaller> {
  const { userId } = req.user;
  if (req.patId === undefined) return { kind: 'person', userId };
  const agent = await getDb()
    .selectFrom('personal_access_tokens as pat')
    .innerJoin('agents as a', 'a.id', 'pat.agent_id')
    .select('a.id')
    .where('pat.id', '=', req.patId)
    .where('pat.tenant_id', '=', currentTenant)
    .where('a.retired_at', 'is', null)
    .executeTakeFirst();
  if (!agent) throw noAgent();
  return { kind: 'agent', agentId: agent.id, userId };
}

/** A token of the outer query's agent `a` that still works. */
const workingToken = sql`pat.agent_id = a.id AND pat.tenant_id = ${currentTenant} AND pat.revoked_at IS NULL AND pat.expires_at > now()`;

/** Whether user `u` may open the tenant: its members and its organization's admins, unless their account is locked. */
export const mayOpenTenant = sql<boolean>`(NOT u.is_locked AND (
  EXISTS (SELECT 1 FROM tenant_users tu WHERE tu.user_id = u.id AND tu.tenant_id = ${currentTenant})
  OR EXISTS (SELECT 1 FROM organization_users ou JOIN tenants t ON t.organization_id = ou.organization_id
              WHERE ou.user_id = u.id AND ou.is_admin AND t.id = ${currentTenant})))`;

/** Or as a deployment admin, who belongs to none: whether requests of theirs are let into the tenant. */
export const letIntoTenant = sql<boolean>`(${mayOpenTenant} OR (NOT u.is_locked AND EXISTS (SELECT 1 FROM deployment_users du WHERE du.user_id = u.id AND du.role = 'admin')))`;

/** Whether agent `a` can answer: a token of level 2 or more, counting a raise while it lasts, whose owner is let in. */
export const canAnswer = sql<boolean>`EXISTS (SELECT 1 FROM personal_access_tokens pat JOIN users u ON u.id = pat.user_id WHERE ${workingToken}
  AND CASE WHEN pat.raised_until > now() THEN pat.raised_level ELSE pat.access_level END >= 2 AND ${letIntoTenant})`;

/** The caller of an agent list: their id, and whether they administer the tenant. */
export interface AgentViewer {
  userId: number;
  isAdmin: boolean;
}

/** The tenant's agents that aren't retired, the default first, then by name. */
export async function listAgents(viewer: AgentViewer, onlyId?: number): Promise<Agent[]> {
  let query = getDb()
    .selectFrom('agents as a')
    .leftJoin('users as u', 'u.id', 'a.user_id')
    .select([
      'a.uuid', 'a.name', 'a.icon', 'a.purpose', 'a.is_default', 'a.user_id',
      sql<string | null>`CASE WHEN u.id IS NOT NULL THEN ${personName('u')} END`.as('on_behalf_of'),
      sql<boolean>`EXISTS (SELECT 1 FROM personal_access_tokens pat WHERE ${workingToken})`.as('connected'),
      sql<Date | null>`(SELECT max(pat.last_used_at) FROM personal_access_tokens pat WHERE pat.agent_id = a.id AND pat.tenant_id = ${currentTenant})`.as('last_used_at'),
    ])
    .where('a.retired_at', 'is', null)
    .orderBy('a.is_default', 'desc')
    .orderBy(sql`lower(a.name)`)
    .orderBy('a.id');
  if (onlyId !== undefined) query = query.where('a.id', '=', onlyId);
  const rows = await query.execute();
  return rows.map(({ user_id, last_used_at, ...agent }) => ({
    ...agent,
    last_used_at: last_used_at?.toISOString() ?? null,
    can_edit: viewer.isAdmin || user_id === viewer.userId,
  }));
}

/** A person of the ledger, as an `@` names them. */
export interface TenantPerson {
  id: number;
  uuid: string;
  name: string;
}

/**
 * The people who may open the tenant and be named in it: its members, its organization's admins,
 * and `userId` (a deployment admin has no membership row). Nobody whose account is locked. Two of
 * one name are told apart by a number ("Member", "Member 2"), so an `@` names one of them.
 */
export async function tenantPeople(userId: number, db: Kysely<DB> = getDb()): Promise<TenantPerson[]> {
  const people = await db
    .selectFrom('users as u')
    .select(['u.id', 'u.uuid', personName('u').as('name')])
    .where((eb) => eb.or([eb('u.id', '=', userId), mayOpenTenant]))
    .where('u.is_locked', '=', false)
    .orderBy('u.id')
    .execute();
  const taken = new Set(people.map((person) => person.name.toLowerCase()));
  const given = new Set<string>();
  const told = people.map((person) => {
    let name = person.name;
    if (given.has(name.toLowerCase())) {
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${person.name} ${n}`;
      taken.add(name.toLowerCase());
    }
    given.add(name.toLowerCase());
    return { ...person, name };
  });
  return told.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** Refuse an agent a person's name: `@` and that name is the person. */
async function assertNoPersonNamed(db: Kysely<DB>, name: string, userId: number): Promise<void> {
  const people = await tenantPeople(userId, db);
  if (people.some((person) => person.name.toLowerCase() === name.toLowerCase())) throw agentNamedAsPerson(name);
}

/** Whom an `@` may name: the people, and the agents. */
export async function chatDirectory(viewer: AgentViewer): Promise<ChatDirectory> {
  const people = await tenantPeople(viewer.userId);
  return {
    people: people.map(({ id, uuid, name }) => ({ uuid, name, me: id === viewer.userId })),
    agents: await listAgents(viewer),
  };
}

/** An agent that isn't retired, held to the end of the transaction. */
async function lockAgent(uuid: string): Promise<{ id: number; user_id: number | null }> {
  const agent = await getDb()
    .selectFrom('agents')
    .select(['id', 'user_id'])
    .where('uuid', '=', uuid)
    .where('retired_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!agent) throw agentNotFound();
  return agent;
}

function assertMayEdit(agent: { user_id: number | null }, viewer: AgentViewer): void {
  if (!viewer.isAdmin && agent.user_id !== viewer.userId) throw agentForbidden();
}

/** Another agent of the tenant that isn't retired and has `name`, in any case. */
async function agentNamed(db: Kysely<DB>, name: string): Promise<{ id: number; name: string; user_id: number | null } | undefined> {
  return db
    .selectFrom('agents')
    .select(['id', 'name', 'user_id'])
    .where(sql<boolean>`lower(name) = lower(${name})`)
    .where('retired_at', 'is', null)
    .executeTakeFirst();
}

/** pg_advisory_xact_lock's class for a tenant's agents ('AGNT'). */
const AGENTS_LOCK_CLASS = 0x41474e54;

/** One change of the tenant's agents' names or default at a time, so two can't take one name (or the default) at once. */
const lockAgentNames = (db: Kysely<DB>) => refuseIfBusy(() => sql`SELECT pg_advisory_xact_lock(${AGENTS_LOCK_CLASS}::int, ${currentTenant})`.execute(db), agentsBusy());

/**
 * Change an agent (Settings → MCP Access): the fields sent. Whose it is may, and a tenant admin;
 * which agent is the default is any member's to pick, since it answers everyone.
 */
export async function updateAgent(uuid: string, input: AgentUpdateInput, viewer: AgentViewer): Promise<Agent> {
  const { is_default: isDefault, ...own } = input;
  await lockAgentNames(getDb());
  const agent = await lockAgent(uuid);
  if (Object.keys(own).length > 0) assertMayEdit(agent, viewer);
  if (own.name !== undefined) {
    const other = await agentNamed(getDb(), own.name);
    if (other && other.id !== agent.id) throw agentNameTaken(own.name);
    await assertNoPersonNamed(getDb(), own.name, viewer.userId);
  }
  if (isDefault === true) await getDb().updateTable('agents').set({ is_default: false }).where('is_default', '=', true).where('id', '<>', agent.id).execute();
  if (Object.keys(input).length > 0) await getDb().updateTable('agents').set(input).where('id', '=', agent.id).execute();
  // A token is named as its agent is: the next one of that name is this agent's again.
  if (own.name !== undefined) {
    await getDb().updateTable('personal_access_tokens').set({ label: own.name }).where('agent_id', '=', agent.id).where('tenant_id', '=', currentTenant).where('revoked_at', 'is', null).execute();
  }
  const [updated] = await listAgents(viewer, agent.id);
  if (!updated) throw agentNotFound();
  return updated;
}

/**
 * Retire an agent: its name is free again, what a person wrote to it in a conversation that is open
 * waits on anyone instead, and its messages stay under its name. Refused while it has a token that still works (409 AGENT_HAS_TOKENS).
 */
export async function retireAgent(uuid: string, viewer: AgentViewer): Promise<void> {
  await lockAgentNames(getDb());
  const agent = await lockAgent(uuid);
  assertMayEdit(agent, viewer);
  const { rows } = await sql`SELECT 1 FROM agents a JOIN personal_access_tokens pat ON ${workingToken} WHERE a.id = ${agent.id} LIMIT 1`.execute(getDb());
  if (rows.length > 0) throw agentHasTokens();
  await getDb().updateTable('agents').set({ retired_at: sql<Date>`now()`, is_default: false }).where('id', '=', agent.id).execute();
  await sql`UPDATE conversation_waits w SET agent_id = NULL FROM conversation_messages m, conversations c
     WHERE w.agent_id = ${agent.id} AND m.id = w.message_id AND m.author_kind = 'person' AND w.reason <> 'reaction'
       AND c.id = w.conversation_id AND c.closed_at IS NULL`.execute(getDb());
  await getDb().deleteFrom('conversation_waits').where('agent_id', '=', agent.id).execute();
}

/** What the agent of a token minted without a label is called. */
const UNLABELLED = 'mcp';

/**
 * The agent a new token of `userId` posts as, in `trx`, whose tenant is set: their own agent called
 * `label` when there is one (a token's replacement keeps its agent), else a new one of that name.
 * Another person's agent of that name, or a person's own, is a 409 AGENT_NAME_TAKEN, but for a token minted without a
 * label, whose agent is "mcp", or "mcp 2" where that is someone else's. The tenant's first is its
 * default. The token's own label is the name answered.
 */
export async function agentForNewToken(trx: Kysely<DB>, userId: number, label: string | undefined): Promise<{ id: number; name: string }> {
  let name = (label ?? UNLABELLED).replace(/\s+/g, ' ').trim().slice(0, AGENT_NAME_MAX).trim();
  await lockAgentNames(trx);
  let existing = await agentNamed(trx, name);
  if (label === undefined) {
    for (let n = 2; existing && existing.user_id !== userId; n++) {
      name = `${UNLABELLED} ${n}`;
      existing = await agentNamed(trx, name);
    }
  }
  if (existing) {
    if (existing.user_id !== userId) throw agentNameTaken(name);
    return { id: existing.id, name: existing.name };
  }
  await assertNoPersonNamed(trx, name, userId);
  const created = await trx
    .insertInto('agents')
    .values({ user_id: userId, name, is_default: sql<boolean>`NOT EXISTS (SELECT 1 FROM agents WHERE is_default)` })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: created.id, name };
}
