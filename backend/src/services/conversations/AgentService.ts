import { sql, type Kysely } from 'kysely';
import { AGENT_NAME_MAX, MCP_TOKEN_DEFAULT_LABEL, type Agent, type AgentUpdateInput, type ChatDirectory } from '@nuggets/shared';
import type { DB } from '../../db/schema.generated.js';
import { currentTenant, getDb } from '../../db/withTenant.js';
import { agentForbidden, agentHasTokens, agentNameTaken, agentNotFound, noAgent } from './ConversationError.js';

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
 * and `userId` (a deployment admin has no membership row). Nobody whose account is locked.
 */
export async function tenantPeople(userId: number): Promise<TenantPerson[]> {
  return getDb()
    .selectFrom('users as u')
    .select(['u.id', 'u.uuid', personName('u').as('name')])
    .where((eb) =>
      eb.or([
        eb('u.id', '=', userId),
        sql<boolean>`EXISTS (SELECT 1 FROM tenant_users tu WHERE tu.user_id = u.id AND tu.tenant_id = ${currentTenant})`,
        sql<boolean>`EXISTS (SELECT 1 FROM organization_users ou JOIN tenants t ON t.organization_id = ou.organization_id
                              WHERE ou.user_id = u.id AND ou.is_admin AND t.id = ${currentTenant})`,
      ])
    )
    .where('u.is_locked', '=', false)
    .orderBy('name')
    .orderBy('u.id')
    .execute();
}

/** Whom an `@` may name: the people, and the agents. */
export async function chatDirectory(viewer: AgentViewer): Promise<ChatDirectory> {
  const people = await tenantPeople(viewer.userId);
  return {
    people: people.map(({ id, uuid, name }) => ({ uuid, name, me: id === viewer.userId })),
    agents: await listAgents(viewer),
  };
}

async function editableAgent(uuid: string, viewer: AgentViewer): Promise<{ id: number; name: string }> {
  const agent = await getDb()
    .selectFrom('agents')
    .select(['id', 'name', 'user_id'])
    .where('uuid', '=', uuid)
    .where('retired_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!agent) throw agentNotFound();
  if (!viewer.isAdmin && agent.user_id !== viewer.userId) throw agentForbidden();
  return agent;
}

/** Another agent of the tenant that isn't retired and has `name`, in any case. */
async function agentNamed(db: Kysely<DB>, name: string): Promise<{ id: number; user_id: number | null } | undefined> {
  return db
    .selectFrom('agents')
    .select(['id', 'user_id'])
    .where(sql<boolean>`lower(name) = lower(${name})`)
    .where('retired_at', 'is', null)
    .executeTakeFirst();
}

/** One change of the tenant's agents' names or default at a time, so two can't take one name (or the default) at once. */
const lockAgentNames = (db: Kysely<DB>) => sql`SELECT pg_advisory_xact_lock(hashtext('agents'), ${currentTenant})`.execute(db);

/**
 * Change an agent (Settings → MCP Access): the fields sent. Whose it is may, and a tenant admin;
 * which agent is the default is any member's to pick, since it answers everyone.
 */
export async function updateAgent(uuid: string, input: AgentUpdateInput, viewer: AgentViewer): Promise<Agent> {
  const { is_default: isDefault, ...fields } = input;
  await lockAgentNames(getDb());
  const changes = Object.keys(fields).length > 0;
  const agent = await editableAgent(uuid, changes ? viewer : { ...viewer, isAdmin: true });
  if (fields.name !== undefined) {
    const other = await agentNamed(getDb(), fields.name);
    if (other && other.id !== agent.id) throw agentNameTaken(fields.name);
  }
  if (isDefault === true) await getDb().updateTable('agents').set({ is_default: false }).where('is_default', '=', true).where('id', '<>', agent.id).execute();
  const values = {
    ...(fields.name !== undefined ? { name: fields.name } : {}),
    ...(fields.icon !== undefined ? { icon: fields.icon } : {}),
    ...(fields.purpose !== undefined ? { purpose: fields.purpose } : {}),
    ...(isDefault !== undefined ? { is_default: isDefault } : {}),
  };
  if (Object.keys(values).length > 0) await getDb().updateTable('agents').set(values).where('id', '=', agent.id).execute();
  // A token is named as its agent is: the next one of that name is this agent's again.
  if (fields.name !== undefined) {
    await getDb().updateTable('personal_access_tokens').set({ label: fields.name }).where('agent_id', '=', agent.id).where('tenant_id', '=', currentTenant).where('revoked_at', 'is', null).execute();
  }
  const [updated] = await listAgents(viewer, agent.id);
  if (!updated) throw agentNotFound();
  return updated;
}

/**
 * Retire an agent: its name is free again, nothing waits on it, and its messages stay under its
 * name. Refused while it has a token that still works (409 AGENT_HAS_TOKENS).
 */
export async function retireAgent(uuid: string, viewer: AgentViewer): Promise<void> {
  await lockAgentNames(getDb());
  const agent = await editableAgent(uuid, viewer);
  const { rows } = await sql`SELECT 1 FROM agents a JOIN personal_access_tokens pat ON ${workingToken} WHERE a.id = ${agent.id} LIMIT 1`.execute(getDb());
  if (rows.length > 0) throw agentHasTokens();
  await getDb().updateTable('agents').set({ retired_at: sql<Date>`now()`, is_default: false }).where('id', '=', agent.id).execute();
  await getDb().deleteFrom('conversation_waits').where('agent_id', '=', agent.id).execute();
}

/**
 * The agent a new token of `userId` posts as, in `trx`, whose tenant is set: their own agent called
 * `label` when there is one (a token's replacement keeps its agent), else a new one of that name.
 * Another person's agent of that name is a 409 AGENT_NAME_TAKEN, but for a token minted without a
 * label, whose agent gets the next number ("mcp 2"). The tenant's first is its default.
 */
export async function agentForNewToken(trx: Kysely<DB>, userId: number, label: string): Promise<number> {
  let name = label.replace(/\s+/g, ' ').trim().slice(0, AGENT_NAME_MAX).trim();
  await lockAgentNames(trx);
  let existing = await agentNamed(trx, name);
  if (label === MCP_TOKEN_DEFAULT_LABEL) {
    for (let n = 2; existing && existing.user_id !== userId; n++) {
      name = `${label} ${n}`;
      existing = await agentNamed(trx, name);
    }
  }
  if (existing) {
    if (existing.user_id !== userId) throw agentNameTaken(name);
    return existing.id;
  }
  const created = await trx
    .insertInto('agents')
    .values({ user_id: userId, name, is_default: sql<boolean>`NOT EXISTS (SELECT 1 FROM agents WHERE is_default)` })
    .returning('id')
    .executeTakeFirstOrThrow();
  return created.id;
}
