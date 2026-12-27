import { Router, type Response } from 'express';
import { AGENT_SKILL } from 'nuggets-mcp/skill';
import {
  agentRunCreateSchema,
  agentRunListQuery,
  agentUpdateSchema,
  conversationClosedSchema,
  conversationCreateSchema,
  conversationHandledSchema,
  conversationListQuery,
  conversationReactionSchema,
  conversationReplySchema,
  linkedRecordsQuery,
  type AgentRunCreateInput,
  type AgentUpdateInput,
  type ConversationClosedInput,
  type ConversationCreateInput,
  type ConversationHandledInput,
  type ConversationReactionInput,
  type ConversationReplyInput,
} from '@nuggets/shared';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import type { TenantRequest } from '../middleware/tenant.js';
import { chatCaller, chatDirectory, listAgents, retireAgent, updateAgent, type AgentViewer } from '../services/conversations/AgentService.js';
import { listRuns, logRun, readRun } from '../services/conversations/agentRuns.js';
import { conversationCounts, listConversations, openlyLinked } from '../services/conversations/conversationRows.js';
import { agentInbox, markHandled, reactToMessage, readConversation, replyToConversation, setClosed, startConversation } from '../services/conversations/ConversationService.js';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { contentDisposition } from '../utils/uploadSafety.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger({ service: 'conversations' });

const uuidOf = (req: AuthenticatedRequest) => String(req.params.uuid);
const viewerOf = (req: AuthenticatedRequest & TenantRequest): AgentViewer => ({ userId: req.user.userId, isAdmin: req.tenant?.isAdmin === true });

/**
 * /api/conversations: Agent Chat. A request with an MCP token acts as the token's agent, one from a
 * browser as the person signed in (chatCaller): neither says who it is. Each write answers the
 * conversation as it is now.
 */
export function createConversationRoutes(): Router {
  const router = Router();

  /** GET /api/conversations: the latest first, by view, person or agent, record, or words (conversationListQuery). */
  router.get('/', validateQuery(conversationListQuery), tenantHandler(async (req, res: Response) => {
    res.json(await listConversations(parsedQuery(req, conversationListQuery), await chatCaller(req)));
  }));

  /** GET /api/conversations/counts: how many are open, and wait on the caller. */
  router.get('/counts', tenantHandler(async (req, res: Response) => {
    res.json(await conversationCounts(await chatCaller(req)));
  }));

  /** GET /api/conversations/linked: the records of a kind the open ones link to, for the marks in a list of them. */
  router.get('/linked', validateQuery(linkedRecordsQuery), tenantHandler(async (req, res: Response) => {
    res.json({ linked: await openlyLinked(parsedQuery(req, linkedRecordsQuery).record_type) });
  }));

  /** GET /api/conversations/people: the people and agents an @ may name. */
  router.get('/people', tenantHandler(async (req, res: Response) => {
    res.json(await chatDirectory(viewerOf(req)));
  }));

  /** GET /api/conversations/inbox: what waits on the calling agent. Only for a token. */
  router.get('/inbox', tenantHandler(async (req, res: Response) => {
    res.json(await agentInbox(await chatCaller(req)));
  }));

  /** POST /api/conversations: start one with its first message. */
  router.post('/', validateBody(conversationCreateSchema), tenantHandler(async (req, res: Response) => {
    const conversation = await startConversation(req.body as ConversationCreateInput, await chatCaller(req));
    logger.info({ conversation: conversation.uuid }, 'Started a conversation');
    res.status(201).json(conversation);
  }));

  /** GET /api/conversations/:uuid: it, with every message. */
  router.get('/:uuid', tenantHandler(async (req, res: Response) => {
    res.json(await readConversation(uuidOf(req), await chatCaller(req)));
  }));

  /** POST /api/conversations/:uuid/messages: reply. */
  router.post('/:uuid/messages', validateBody(conversationReplySchema), tenantHandler(async (req, res: Response) => {
    res.status(201).json(await replyToConversation(uuidOf(req), req.body as ConversationReplyInput, await chatCaller(req)));
  }));

  /** POST /api/conversations/:uuid/reactions: put an emoji on a message, or take it off. */
  router.post('/:uuid/reactions', validateBody(conversationReactionSchema), tenantHandler(async (req, res: Response) => {
    res.json(await reactToMessage(uuidOf(req), req.body as ConversationReactionInput, await chatCaller(req)));
  }));

  /** POST /api/conversations/:uuid/handled: it needs nothing more from the caller. */
  router.post('/:uuid/handled', validateBody(conversationHandledSchema), tenantHandler(async (req, res: Response) => {
    res.json(await markHandled(uuidOf(req), (req.body as ConversationHandledInput).seen_seq, await chatCaller(req)));
  }));

  /** PUT /api/conversations/:uuid/closed: close it, or open it again. */
  router.put('/:uuid/closed', validateBody(conversationClosedSchema), tenantHandler(async (req, res: Response) => {
    const input = req.body as ConversationClosedInput;
    const conversation = await setClosed(uuidOf(req), input, await chatCaller(req));
    logger.info({ conversation: conversation.uuid, closed: input.closed }, 'Closed or opened a conversation');
    res.json(conversation);
  }));

  return router;
}

/** /api/agent-runs: Agent Chat's Activity, what each agent did in a run. An agent logs one with its token; nobody changes it after. */
export function createAgentRunRoutes(): Router {
  const router = Router();

  /** GET /api/agent-runs: the latest first; those with an open question, or that list a record (agentRunListQuery). */
  router.get('/', validateQuery(agentRunListQuery), tenantHandler(async (req, res: Response) => {
    res.json(await listRuns(parsedQuery(req, agentRunListQuery)));
  }));

  /** POST /api/agent-runs: log the calling agent's run. Only for a token. */
  router.post('/', validateBody(agentRunCreateSchema), tenantHandler(async (req, res: Response) => {
    const run = await logRun(req.body as AgentRunCreateInput, await chatCaller(req));
    logger.info({ run: run.uuid, records: run.items.length }, 'Logged an agent run');
    res.status(201).json(run);
  }));

  /** GET /api/agent-runs/:uuid: it, with its records and the conversations it raised or that are about it. */
  router.get('/:uuid', tenantHandler(async (req, res: Response) => {
    res.json(await readRun(uuidOf(req), await chatCaller(req)));
  }));

  return router;
}

/** /api/agents: the ledger's named agents (Settings → MCP Access). A token reaches none of it. */
export function createAgentRoutes(): Router {
  const router = Router();

  router.get('/', tenantHandler(async (req, res: Response) => {
    res.json(await listAgents(viewerOf(req)));
  }));

  /** GET /api/agents/skill: SKILL.md, what Nuggets expects of an agent, to add to one whose app reads no skills from the server. */
  router.get('/skill', tenantHandler(async (_req, res: Response) => {
    res.type('text/markdown').setHeader('Content-Disposition', contentDisposition('attachment', 'SKILL.md'));
    res.send(AGENT_SKILL);
  }));

  /** PUT /api/agents/:uuid: its name, icon and purpose, and whether it is the default (agentUpdateSchema). */
  router.put('/:uuid', validateBody(agentUpdateSchema), tenantHandler(async (req, res: Response) => {
    const agent = await updateAgent(uuidOf(req), req.body as AgentUpdateInput, viewerOf(req));
    logger.info({ agent: agent.uuid, fields: Object.keys(req.body as object) }, 'Changed an agent');
    res.json(agent);
  }));

  /** DELETE /api/agents/:uuid: retire it, once none of its tokens works. */
  router.delete('/:uuid', tenantHandler(async (req, res: Response) => {
    await retireAgent(uuidOf(req), viewerOf(req));
    logger.info({ agent: uuidOf(req) }, 'Retired an agent');
    res.json({ retired: true });
  }));

  return router;
}
