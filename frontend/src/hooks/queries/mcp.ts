import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getMcpTokens,
  getMcpToolLevels,
  mintMcpToken,
  moveMcpTool,
  pauseAllMcpTokens,
  resetMcpToolLevel,
  revokeMcpToken,
  setMcpTokenLevel,
  type McpMintRequest,
  type McpRaiseLength,
  type McpToken,
  type McpTokenLevel,
  type McpToolLevel,
} from '../../services/api';
import type { McpToolLevel as McpToolLevelNumber } from '@nuggets/shared';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

const mcpKeys = {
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

export function useMintMcpTokenMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: McpMintRequest) => mintMcpToken(args),
    onSuccess: () => void qc.invalidateQueries({ queryKey: mcpKeys.all }),
  });
}

export function useRevokeMcpTokenMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => revokeMcpToken(uuid),
    onSuccess: () => void qc.invalidateQueries({ queryKey: mcpKeys.all }),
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

/**
 * Deployment admins: move a tool to a level (`level`), or put it back at its own (`level: null`;
 * without a name, every tool). The answer is the whole list.
 */
export function useMoveMcpToolMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, level }: { name?: string; level: McpToolLevelNumber | null }) =>
      level === null || name === undefined ? resetMcpToolLevel(name) : moveMcpTool(name, level),
    onSuccess: (list) => qc.setQueryData<McpToolLevel[]>(mcpKeys.toolLevels, list),
  });
}

/** Every MCP tool with the level it needs ("What each level allows"). */
export function useMcpToolLevelsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: mcpKeys.toolLevels, queryFn: getMcpToolLevels, ...options });
}
