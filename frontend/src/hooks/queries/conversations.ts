import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatRecordType, ConversationDetail } from '@nuggets/shared';
import {
  getAgents,
  getChatDirectory,
  getConversation,
  getConversationCounts,
  getConversations,
  getLinkedRecords,
  markConversationHandled,
  reactToMessage,
  replyToConversation,
  retireAgent,
  setConversationClosed,
  startConversation,
  updateAgent,
  type AgentUpdateBody,
  type ConversationCreateBody,
  type ConversationListParams,
  type ConversationReplyBody,
} from '../../services/api/conversations';
import { chatKeys } from './keys';
import { mcpKeys } from './mcp';

/** How often the open chat page asks for what is new. */
export const CHAT_POLL_MS = 15_000;
/** How often the menu's count is asked for again. */
const COUNTS_POLL_MS = 60_000;

const QUIET = { meta: { suppressErrorToast: true } } as const;

export function useConversationsQuery(params: ConversationListParams, options: { poll?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: chatKeys.list(params),
    queryFn: () => getConversations(params),
    enabled: options.enabled ?? true,
    placeholderData: keepPreviousData,
    ...(options.poll ? { refetchInterval: CHAT_POLL_MS } : {}),
    ...QUIET,
  });
}

export function useConversationQuery(uuid: string | null) {
  return useQuery({
    queryKey: chatKeys.detail(uuid ?? ''),
    queryFn: () => getConversation(uuid ?? ''),
    enabled: uuid !== null,
    refetchInterval: CHAT_POLL_MS,
    ...QUIET,
  });
}

export function useConversationCountsQuery() {
  return useQuery({ queryKey: chatKeys.counts(), queryFn: getConversationCounts, refetchInterval: COUNTS_POLL_MS, ...QUIET });
}

export function useChatDirectoryQuery() {
  return useQuery({ queryKey: chatKeys.directory(), queryFn: getChatDirectory, ...QUIET });
}

export function useLinkedRecordsQuery(type: ChatRecordType) {
  return useQuery({ queryKey: chatKeys.linked(type), queryFn: () => getLinkedRecords(type), ...QUIET });
}

/** A write that answers the conversation as it is now: shown at once, and the lists and counts asked for again. */
function useConversationWrite<Input>(write: (input: Input) => Promise<ConversationDetail>) {
  const qc = useQueryClient();
  return useMutation({
    // Without an errorMessage: the page says itself what failed.
    mutationFn: write,
    onSuccess: async (conversation) => {
      // A poll already on its way would put the older conversation back.
      await qc.cancelQueries({ queryKey: chatKeys.detail(conversation.uuid) });
      qc.setQueryData(chatKeys.detail(conversation.uuid), conversation);
      for (const queryKey of [chatKeys.lists(), chatKeys.counts(), chatKeys.allLinked()]) void qc.invalidateQueries({ queryKey });
    },
  });
}

export const useStartConversationMutation = () => useConversationWrite((body: ConversationCreateBody) => startConversation(body));
export const useReplyMutation = () => useConversationWrite(({ uuid, ...body }: ConversationReplyBody & { uuid: string }) => replyToConversation(uuid, body));
export const useReactMutation = () =>
  useConversationWrite(({ uuid, ...reaction }: { uuid: string; message_uuid: string; emoji: string; remove: boolean }) => reactToMessage(uuid, reaction));
export const useHandledMutation = () => useConversationWrite(({ uuid, seenSeq }: { uuid: string; seenSeq: number }) => markConversationHandled(uuid, seenSeq));
export const useSetClosedMutation = () => useConversationWrite(({ uuid, closed }: { uuid: string; closed: boolean }) => setConversationClosed(uuid, closed));

export function useAgentsQuery(enabled = true) {
  return useQuery({ queryKey: chatKeys.agents(), queryFn: getAgents, enabled, ...QUIET });
}

/** An agent's name is in every message it wrote, and on its tokens. */
function useAgentWrite<Input, Answer>(write: (input: Input) => Promise<Answer>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.all });
      void qc.invalidateQueries({ queryKey: mcpKeys.all });
    },
  });
}

export const useUpdateAgentMutation = () => useAgentWrite(({ uuid, ...body }: AgentUpdateBody & { uuid: string }) => updateAgent(uuid, body));
export const useRetireAgentMutation = () => useAgentWrite((uuid: string) => retireAgent(uuid));
