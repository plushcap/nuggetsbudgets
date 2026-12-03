/**
 * API MCP Module — personal access tokens for MCP clients (AI agents such as Claude Desktop).
 */
import {
  PERSONAL_ACCESS_TOKEN_LIFETIMES,
  mcpTokenLevelResponseSchema,
  mcpTokensPausedResponseSchema,
  mcpToolLevelListResponseSchema,
  personalAccessTokenListResponseSchema,
  personalAccessTokenMintedResponseSchema,
  personalAccessTokenRevokedResponseSchema,
  type McpAccessLevel,
  type McpLevelRaiseLength,
  type McpToolLevel,
  type McpToolLevelEntry,
  type PersonalAccessTokenMinted,
  type PersonalAccessTokenSummary,
} from '@nuggets/shared';
import { apiGet, apiPost, apiPut, apiDelete } from './base';
import { parseAnswer } from './parseAnswer';

/** What a token may do in its ledger: Off (0), or 1 to 4, each allowing more (personal_access_tokens.access_level). */
export type McpTokenLevel = McpAccessLevel;
/** How long a new token lasts. */
export type McpTokenLifetime = (typeof PERSONAL_ACCESS_TOKEN_LIFETIMES)[number];

/** A token that still works, as its owner lists it: never the token itself. */
export type McpToken = PersonalAccessTokenSummary;

/** A new token: `token` is shown only now. */
export type McpMintResponse = PersonalAccessTokenMinted;

/** One MCP tool, with its area and the level a token needs for it. */
export type McpTool = McpToolLevelEntry;

export interface McpMintRequest {
  label: string;
  tenantUuid: string;
  level: McpTokenLevel;
  expiresIn: McpTokenLifetime;
}

export const getMcpTokens = async (): Promise<McpToken[]> =>
  parseAnswer(personalAccessTokenListResponseSchema, await apiGet<unknown>('/auth/mcp-tokens'), 'tokens');

/** Needs a fresh re-authentication: rejects with code REAUTH_REQUIRED otherwise. */
export const mintMcpToken = async (request: McpMintRequest): Promise<McpMintResponse> =>
  parseAnswer(personalAccessTokenMintedResponseSchema, await apiPost<unknown>('/auth/mcp-token', request), 'token minted');

export const revokeMcpToken = async (uuid: string) =>
  parseAnswer(personalAccessTokenRevokedResponseSchema, await apiDelete<unknown>(`/auth/mcp-tokens/${uuid}`), 'token revoked');

/** How long a raise for a while lasts. */
export type McpRaiseLength = McpLevelRaiseLength;

/**
 * Set a token's level, from its next request: for good, or with `raiseFor` raised for that long,
 * then back at the level it had. A level above its lasting one needs a fresh re-authentication
 * (rejects with code REAUTH_REQUIRED otherwise); lowering it never does.
 */
export const setMcpTokenLevel = async (uuid: string, level: McpTokenLevel, raiseFor?: McpRaiseLength) =>
  parseAnswer(
    mcpTokenLevelResponseSchema,
    await apiPut<unknown>(`/auth/mcp-tokens/${uuid}/level`, raiseFor === undefined ? { level } : { level, raiseFor }),
    'token level'
  );

/** Turn every one of the caller's tokens Off at once: how many were on. */
export const pauseAllMcpTokens = async () =>
  parseAnswer(mcpTokensPausedResponseSchema, await apiPost<unknown>('/auth/mcp-tokens/pause-all', {}), 'tokens paused');

/** Every MCP tool with the level it needs, as the server lists them. */
export const getMcpToolLevels = async (): Promise<McpTool[]> =>
  parseAnswer(mcpToolLevelListResponseSchema, await apiGet<unknown>('/auth/mcp-tool-levels'), 'tool levels');

/**
 * Deployment admins: move a tool, with the tools it moves with, to a level for every token. A move
 * to a lower level needs a fresh re-authentication (REAUTH_REQUIRED). Answers every tool.
 */
export const moveMcpTool = async (name: string, level: McpToolLevel): Promise<McpTool[]> =>
  parseAnswer(mcpToolLevelListResponseSchema, await apiPut<unknown>(`/admin/mcp-tool-levels/${encodeURIComponent(name)}`, { level }), 'tool levels');

/** Deployment admins: put a tool, with the tools it moves with, back at its own level. Answers every tool. */
export const resetMcpToolLevel = async (name: string): Promise<McpTool[]> =>
  parseAnswer(mcpToolLevelListResponseSchema, await apiDelete<unknown>(`/admin/mcp-tool-levels/${encodeURIComponent(name)}`), 'tool levels');

/** Deployment admins: put every tool back at its own level. Answers every tool. */
export const resetAllMcpToolLevels = async (): Promise<McpTool[]> =>
  parseAnswer(mcpToolLevelListResponseSchema, await apiDelete<unknown>('/admin/mcp-tool-levels'), 'tool levels');
