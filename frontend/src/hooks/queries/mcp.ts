import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  getMcpTokens,
  getMcpToolLevels,
  mintMcpToken,
  moveMcpTool,
  pauseAllMcpTokens,
  resetAllMcpToolLevels,
  resetMcpToolLevel,
  revokeMcpToken,
  setMcpTokenLevel,
  type McpMintRequest,
  type McpRaiseLength,
  type McpToken,
  type McpTokenLevel,
  type McpTool,
} from '../../services/api';
import type { McpToolLevel } from '@nuggets/shared';
import { chatKeys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

export const mcpKeys = {
  all: ['mcpTokens'] as const,
  toolLevels: ['mcpToolLevels'] as const,
};

/**
 * Personal MCP access tokens for the current user. The page renders its own
 * inline error callout, so the global error toast is suppressed.
 */
export function useMcpTokensQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: mcpKeys.all, queryFn: getMcpTokens, ...options });
}

/** A token made or revoked: its agent may be new, or connected no more. */
function tokensChanged(qc: QueryClient): void {
  for (const queryKey of [mcpKeys.all, chatKeys.agents(), chatKeys.directory()]) void qc.invalidateQueries({ queryKey });
}

export function useMintMcpTokenMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: McpMintRequest) => mintMcpToken(args),
    onSuccess: () => tokensChanged(qc),
  });
}

export function useRevokeMcpTokenMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => revokeMcpToken(uuid),
    onSuccess: () => tokensChanged(qc),
  });
}

/** Set one token's level, for good or for a while: the list shows it at once, then reloads. */
export function useSetMcpTokenLevelMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, level, raiseFor }: { uuid: string; level: McpTokenLevel; raiseFor?: McpRaiseLength }) => setMcpTokenLevel(uuid, level, raiseFor),
    onSuccess: ({ uuid, level, raisedUntil, fallbackLevel }) => {
      qc.setQueryData<McpToken[]>(mcpKeys.all, (tokens) => tokens?.map((t) => (t.uuid === uuid ? { ...t, level, raisedUntil, fallbackLevel } : t)));
      void qc.invalidateQueries({ queryKey: mcpKeys.all });
    },
  });
}

/** Turn every one of the caller's tokens Off. */
export function usePauseAllMcpTokensMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: pauseAllMcpTokens,
    onSuccess: () => void qc.invalidateQueries({ queryKey: mcpKeys.all }),
  });
}

/** A deployment admin's move: a tool to a level, a tool back at its own level (`'own'`), or every tool back (`'all'`). */
export type McpToolMove = { name: string; level: McpToolLevel | 'own' } | 'all';

/** Deployment admins: move tools (McpToolMove). The answer is the whole list. */
export function useMoveMcpToolMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (move: McpToolMove) =>
      move === 'all' ? resetAllMcpToolLevels() : move.level === 'own' ? resetMcpToolLevel(move.name) : moveMcpTool(move.name, move.level),
    onSuccess: (list) => qc.setQueryData<McpTool[]>(mcpKeys.toolLevels, list),
  });
}

/** Every MCP tool with the level it needs ("What each level allows"). */
export function useMcpToolLevelsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: mcpKeys.toolLevels, queryFn: getMcpToolLevels, ...options });
}
