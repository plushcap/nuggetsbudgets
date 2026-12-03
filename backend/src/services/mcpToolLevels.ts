import { sql } from 'kysely';
import type { McpToolLevel, McpToolLevelEntry } from '@nuggets/shared';
import { globalDb } from '../db/withTenant.js';
import { sessionService } from '../middleware/auth.js';
import { DEFAULT_TOOL_LEVELS, TOOL_MOVE_GROUPS, toolLevelList, toolLevelTableOf, toolOnlyReads } from '../middleware/tokenAccess.js';
import { createLogger } from '../utils/logger.js';
import { AuthError } from './auth/authErrors.js';
import { DomainError } from './domainErrors.js';

const logger = createLogger({ service: 'McpToolLevels' });

/**
 * The MCP tools' access levels as a deployment admin moved them (Settings → MCP Access), for every
 * ledger: mcp_tool_level_overrides, a control-plane table with a row for each moved tool. The token
 * check reads the rows with each token's row (middleware/auth.ts), so a move applies from the next
 * request, in the API and in the MCP layer.
 *
 * A tool moves with the tools it shares a route that changes something with (TOOL_MOVE_GROUPS), so
 * the route keeps one level. A move that lets tokens do more (a tool to a lower level) needs the
 * admin's browser session to have confirmed their password or passkey in the last few minutes, as
 * raising a token does; one that lets them do less applies at once.
 */

/** A move of a tool refused. */
export class McpToolLevelError extends DomainError {
  static toolNotFound(): McpToolLevelError {
    return new McpToolLevelError(404, 'MCP_TOOL_NOT_FOUND', 'There is no MCP tool by that name.');
  }

  /** Level 1 is the tools that change nothing. */
  static changesData(tools: readonly string[]): McpToolLevelError {
    return new McpToolLevelError(
      400,
      'MCP_TOOL_CHANGES_DATA',
      'Level 1 is for tools that change nothing, and this tool, or one it moves with, changes data: choose level 2 or above.',
      { tools }
    );
  }
}

/** The moved tools' rows. */
const movedTools = () => globalDb.selectFrom('mcp_tool_level_overrides').select(['tool_name', 'level', 'set_at']).execute();

/** Every MCP tool at the level it needs now, in the order the server lists them, for "What each level allows". */
export async function listToolLevels(): Promise<McpToolLevelEntry[]> {
  const rows = await movedTools();
  return toolLevelList(toolLevelTableOf(rows), new Map(rows.map((row) => [row.tool_name, new Date(row.set_at)])));
}

/** A tool and the tools it moves with; 404 for a name no tool has. */
function groupOf(name: string): string[] {
  if (!DEFAULT_TOOL_LEVELS.has(name)) throw McpToolLevelError.toolNotFound();
  return [name, ...(TOOL_MOVE_GROUPS.get(name) ?? [])];
}

/**
 * Set each tool of `tools` to its level in `levels` (its default when missing: no row), refusing a
 * move that lowers one unless `sessionId` re-authenticated in the last few minutes (403
 * REAUTH_REQUIRED). The rows are written in one transaction.
 */
async function moveTools(
  actor: { userId: number; sessionId: number },
  tools: readonly string[] | 'all',
  levelOf: (tool: string) => McpToolLevel
): Promise<string[]> {
  return globalDb.transaction().execute(async (trx) => {
    // One move at a time: the table is read whole, so two at once could each see the other's old rows.
    await sql`LOCK TABLE mcp_tool_level_overrides IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
    const rows = await trx.selectFrom('mcp_tool_level_overrides').select(['tool_name', 'level']).execute();
    const before = toolLevelTableOf(rows).tools;
    const names = tools === 'all' ? [...new Set([...DEFAULT_TOOL_LEVELS.keys(), ...rows.map((row) => row.tool_name)])] : tools;
    const lowered = names.filter((name) => levelOf(name) < (before.get(name) ?? levelOf(name)));
    if (lowered.length > 0 && !(await sessionService.isRecentlyReauthenticated(actor.sessionId))) throw AuthError.reauthRequired();

    const atDefault = names.filter((name) => DEFAULT_TOOL_LEVELS.get(name) === undefined || levelOf(name) === DEFAULT_TOOL_LEVELS.get(name));
    if (atDefault.length > 0) await trx.deleteFrom('mcp_tool_level_overrides').where('tool_name', 'in', atDefault).execute();
    const moved = names.filter((name) => !atDefault.includes(name));
    if (moved.length > 0) {
      await trx
        .insertInto('mcp_tool_level_overrides')
        .values(moved.map((name) => ({ tool_name: name, level: levelOf(name), set_by_user_id: actor.userId })))
        .onConflict((oc) =>
          oc.column('tool_name').doUpdateSet((eb) => ({
            level: eb.ref('excluded.level'),
            set_by_user_id: eb.ref('excluded.set_by_user_id'),
            set_at: sql<Date>`now()`,
          }))
        )
        .execute();
    }
    return lowered;
  });
}

/**
 * Move a tool, and the tools it moves with, to `level` for every token (back to its own level
 * deletes its row). 404 MCP_TOOL_NOT_FOUND for a name no tool has; 400 MCP_TOOL_CHANGES_DATA for
 * level 1 when one of them changes something. Answers the tools' list as it is now.
 */
export async function setToolLevel(
  actor: { userId: number; sessionId: number },
  name: string,
  level: McpToolLevel
): Promise<McpToolLevelEntry[]> {
  const group = groupOf(name);
  const changing = group.filter((tool) => !toolOnlyReads(tool));
  if (level === 1 && changing.length > 0) throw McpToolLevelError.changesData(changing);
  const lowered = await moveTools(actor, group, () => level);
  logger.info({ userId: actor.userId, tool: name, level, tools: group, lowered }, 'Moved an MCP tool to another access level');
  return listToolLevels();
}

/** Put a tool, and the tools it moves with, back at its own level. Answers the tools' list as it is now. */
export async function resetToolLevel(actor: { userId: number; sessionId: number }, name: string): Promise<McpToolLevelEntry[]> {
  const group = groupOf(name);
  const lowered = await moveTools(actor, group, (tool) => DEFAULT_TOOL_LEVELS.get(tool) ?? 1);
  logger.info({ userId: actor.userId, tool: name, tools: group, lowered }, 'Put an MCP tool back at its own access level');
  return listToolLevels();
}

/** Put every tool back at its own level (and drop rows for tools there are no more). Answers the tools' list as it is now. */
export async function resetAllToolLevels(actor: { userId: number; sessionId: number }): Promise<McpToolLevelEntry[]> {
  const lowered = await moveTools(actor, 'all', (tool) => DEFAULT_TOOL_LEVELS.get(tool) ?? 1);
  logger.info({ userId: actor.userId, lowered }, 'Put every MCP tool back at its own access level');
  return listToolLevels();
}
