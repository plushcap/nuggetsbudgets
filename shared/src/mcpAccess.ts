import { z } from 'zod';
import { nullableInstant } from './responses.js';

/**
 * A personal access token's (an MCP token's) access level: Off (0), then 1 to 4, each allowing
 * more. A token may call an MCP tool, and the API routes the tool calls, only when its level is at
 * least the tool's. Level 1 is the tools that change nothing; which tools 2, 3 and 4 hold is each
 * tool's own statement (mcp/src/tools), so a tool moves between them without a name going wrong.
 * The token's owner sets it when making the token and changes it at any time
 * (personal_access_tokens.access_level, read on every request).
 */
export const MCP_ACCESS_LEVELS = [0, 1, 2, 3, 4] as const;
export type McpAccessLevel = (typeof MCP_ACCESS_LEVELS)[number];

/** The levels a tool can need: 1 (it changes nothing) to 4. */
export const MCP_TOOL_LEVELS = [1, 2, 3, 4] as const;
export type McpToolLevel = (typeof MCP_TOOL_LEVELS)[number];

/** A token made without a level reads only. */
export const MCP_DEFAULT_ACCESS_LEVEL = 1 satisfies McpAccessLevel;

export const mcpAccessLevel = z.literal(MCP_ACCESS_LEVELS, { error: 'level must be 0 (Off) or 1 to 4' });
export const mcpToolLevel = z.literal(MCP_TOOL_LEVELS, { error: 'level must be 1 to 4' });

export const isMcpAccessLevel = (value: unknown): value is McpAccessLevel => (MCP_ACCESS_LEVELS as readonly unknown[]).includes(value);
export const isMcpToolLevel = (value: unknown): value is McpToolLevel => (MCP_TOOL_LEVELS as readonly unknown[]).includes(value);

/** How the app names a level: "Off" for 0, never the number, else "Level 2". */
export const mcpAccessLevelName = (level: McpAccessLevel): string => (level === 0 ? 'Off' : `Level ${level}`);

/** The code of a refusal for a token whose level is below what a tool or route needs. */
export const TOKEN_LEVEL_TOO_LOW = 'TOKEN_LEVEL_TOO_LOW';

/** A refusal for a token whose level is below what a tool or route needs: the API's 403 body, and the MCP layer's. */
export interface McpLevelRefusal {
  code: typeof TOKEN_LEVEL_TOO_LOW;
  error: string;
  needed_level: McpToolLevel;
  token_level: McpAccessLevel;
}

/** The refusal for a token at `tokenLevel` asked for something that needs `neededLevel`. */
export function mcpLevelRefusal(neededLevel: McpToolLevel, tokenLevel: McpAccessLevel): McpLevelRefusal {
  const error =
    tokenLevel === 0
      ? 'This token is Off, so it can’t be used. Its owner can turn it on in Settings → MCP Access.'
      : `This needs access level ${neededLevel}, and this token is at level ${tokenLevel}. Its owner can raise the token’s level in Settings → MCP Access.`;
  return { code: TOKEN_LEVEL_TOO_LOW, error, needed_level: neededLevel, token_level: tokenLevel };
}

/**
 * How long a token may be raised for, after which it falls back to the level it had: 15
 * minutes, an hour or a day. A raise without one lasts until the level is changed again.
 */
export const MCP_LEVEL_RAISE_LENGTHS = ['15m', '1h', '1d'] as const;
export type McpLevelRaiseLength = (typeof MCP_LEVEL_RAISE_LENGTHS)[number];
/** Each raise length in minutes. */
export const MCP_LEVEL_RAISE_MINUTES: Readonly<Record<McpLevelRaiseLength, number>> = { '15m': 15, '1h': 60, '1d': 1440 };

/**
 * PUT /api/auth/mcp-tokens/:uuid/level body: the token's new level, and for a raise, how long it
 * lasts (`raiseFor`; without it, until the level is changed again).
 */
export const mcpTokenLevelUpdateSchema = z.object({
  level: mcpAccessLevel,
  raiseFor: z.enum(MCP_LEVEL_RAISE_LENGTHS, { error: `raiseFor must be one of ${MCP_LEVEL_RAISE_LENGTHS.join(', ')}` }).optional(),
});
export type McpTokenLevelUpdateInput = z.infer<typeof mcpTokenLevelUpdateSchema>;

/**
 * A token's level now, and while it is raised for a while, when the raise ends and the level it
 * falls back to then (both null otherwise).
 */
export const mcpTokenAccessSchema = z.object({
  level: mcpAccessLevel,
  raisedUntil: nullableInstant,
  fallbackLevel: mcpAccessLevel.nullable(),
});
export type McpTokenAccess = z.infer<typeof mcpTokenAccessSchema>;

/** PUT /api/auth/mcp-tokens/:uuid/level: the token and its level now. */
export const mcpTokenLevelResponseSchema = mcpTokenAccessSchema.extend({ uuid: z.uuid(), label: z.string() });

/** POST /api/auth/mcp-tokens/pause-all: how many of the caller's tokens were set to Off. */
export const mcpTokensPausedResponseSchema = z.object({ paused: z.number().int() });

/**
 * One MCP tool as "What each level allows" lists it: its name, title and area, the level it
 * needs (`level`: a deployment admin's move, else `defaultLevel`), and whether it changes nothing
 * (`readOnly`: only such a tool may be at level 1). Tools that share a route that changes
 * something move together (`movesWith`), so the route keeps one level. A tool that only reads
 * may list a route that other tools list too (`alsoReadBy`, each with its level): a token at the
 * level of one of them still reads what it reads, whatever this tool's level.
 */
export const mcpToolLevelSchema = z.object({
  name: z.string(),
  title: z.string(),
  area: z.string(),
  level: mcpToolLevel,
  defaultLevel: mcpToolLevel,
  readOnly: z.boolean(),
  movesWith: z.array(z.string()),
  alsoReadBy: z.array(z.object({ name: z.string(), level: mcpToolLevel })),
  /** When a deployment admin moved it from its default level (null while it is at its default). */
  movedAt: nullableInstant,
});
export type McpToolLevelEntry = z.infer<typeof mcpToolLevelSchema>;
/** GET /api/auth/mcp-tool-levels: every MCP tool, in the order the server lists them. */
export const mcpToolLevelListResponseSchema = z.array(mcpToolLevelSchema);

/** PUT /api/admin/mcp-tool-levels/:toolName body: the level a deployment admin moves a tool to. */
export const mcpToolLevelUpdateSchema = z.object({ level: mcpToolLevel });
export type McpToolLevelUpdateInput = z.infer<typeof mcpToolLevelUpdateSchema>;
