import {
  agentRunDetailSchema,
  agentRunListQuery,
  agentRunListResponseSchema,
  agentSchema,
  chatDirectorySchema,
  conversationCountsSchema,
  conversationDetailSchema,
  conversationListQuery,
  conversationListResponseSchema,
  linkedRecordsQuery,
  linkedRecordsResponseSchema,
  queryString,
  type Agent,
  type AgentRunDetail,
  type AgentRunList,
  type agentUpdateSchema,
  type ChatDirectory,
  type ChatRecordType,
  type ConversationCounts,
  type conversationCreateSchema,
  type ConversationDetail,
  type ConversationList,
  type conversationReplySchema,
  type ConversationView,
  type LinkedRecord,
} from '@nuggets/shared';
import { z } from 'zod';
import { API_BASE_URL, apiDelete, apiGet, apiPost, apiPut, assertOk, getAuthHeaders } from './base';
import { parseAnswer } from './parseAnswer';
import type { RequestBody } from './types';

/** Agent Chat: the conversations between a ledger's people and its named agents. */

export type ConversationCreateBody = RequestBody<typeof conversationCreateSchema>;
export type ConversationReplyBody = RequestBody<typeof conversationReplySchema>;
export type AgentUpdateBody = RequestBody<typeof agentUpdateSchema>;

export interface ConversationListParams {
  view: ConversationView;
  /** The uuid of a person or an agent. */
  with?: string | undefined;
  record_type?: ChatRecordType | undefined;
  record_uuid?: string | undefined;
  search?: string | undefined;
  page?: number | undefined;
  limit?: number | undefined;
}

export interface AgentRunListParams {
  /** Only runs with a question still open. */
  open_questions?: boolean | undefined;
  record_type?: ChatRecordType | undefined;
  record_uuid?: string | undefined;
  page?: number | undefined;
  limit?: number | undefined;
}

const detail = (raw: unknown): ConversationDetail => parseAnswer(conversationDetailSchema, raw, 'conversation');

export const getConversations = async (params: ConversationListParams): Promise<ConversationList> =>
  parseAnswer(conversationListResponseSchema, await apiGet<unknown>(`/conversations${queryString(conversationListQuery, params)}`), 'conversations');

export const getConversation = async (uuid: string): Promise<ConversationDetail> => detail(await apiGet<unknown>(`/conversations/${uuid}`));

export const getConversationCounts = async (): Promise<ConversationCounts> =>
  parseAnswer(conversationCountsSchema, await apiGet<unknown>('/conversations/counts'), 'conversation counts');

/** Agent Chat's Activity: what the agents did, run by run. */
export const getAgentRuns = async (params: AgentRunListParams): Promise<AgentRunList> =>
  parseAnswer(agentRunListResponseSchema, await apiGet<unknown>(`/agent-runs${queryString(agentRunListQuery, params)}`), 'agent runs');

export const getAgentRun = async (uuid: string): Promise<AgentRunDetail> => parseAnswer(agentRunDetailSchema, await apiGet<unknown>(`/agent-runs/${uuid}`), 'agent run');

/** Whom an `@` may name. */
export const getChatDirectory = async (): Promise<ChatDirectory> =>
  parseAnswer(chatDirectorySchema, await apiGet<unknown>('/conversations/people'), 'chat directory');

/** The records of a kind that open conversations link to. */
export const getLinkedRecords = async (type: ChatRecordType): Promise<LinkedRecord[]> =>
  parseAnswer(linkedRecordsResponseSchema, await apiGet<unknown>(`/conversations/linked${queryString(linkedRecordsQuery, { record_type: type })}`), 'linked records').linked;

export const startConversation = async (body: ConversationCreateBody): Promise<ConversationDetail> => detail(await apiPost<unknown>('/conversations', body));

export const replyToConversation = async (uuid: string, body: ConversationReplyBody): Promise<ConversationDetail> =>
  detail(await apiPost<unknown>(`/conversations/${uuid}/messages`, body));

export const reactToMessage = async (uuid: string, reaction: { message_uuid: string; emoji: string; remove: boolean }): Promise<ConversationDetail> =>
  detail(await apiPost<unknown>(`/conversations/${uuid}/reactions`, reaction));

/** It needs nothing more from the person signed in. */
export const markConversationHandled = async (uuid: string, seenSeq: number): Promise<ConversationDetail> =>
  detail(await apiPost<unknown>(`/conversations/${uuid}/handled`, { seen_seq: seenSeq }));

export const setConversationClosed = async (uuid: string, closed: boolean, seenSeq: number): Promise<ConversationDetail> =>
  detail(await apiPut<unknown>(`/conversations/${uuid}/closed`, { closed, seen_seq: seenSeq }));

export const getAgents = async (): Promise<Agent[]> => parseAnswer(z.array(agentSchema), await apiGet<unknown>('/agents'), 'agents');

export const updateAgent = async (uuid: string, body: AgentUpdateBody): Promise<Agent> =>
  parseAnswer(agentSchema, await apiPut<unknown>(`/agents/${uuid}`, body), 'agent');

export const retireAgent = (uuid: string): Promise<unknown> => apiDelete<unknown>(`/agents/${uuid}`);

/** SKILL.md: what Nuggets expects of an agent. */
export const downloadAgentSkill = async (): Promise<Blob> => {
  const response = await fetch(`${API_BASE_URL}/agents/skill`, { credentials: 'include', headers: getAuthHeaders() });
  await assertOk(response);
  return response.blob();
};
