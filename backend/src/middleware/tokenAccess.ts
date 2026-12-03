import {
  PERSONAL_ACCESS_TOKEN_LIFETIMES,
  isMcpAccessLevel,
  isMcpToolLevel,
  mcpLevelRefusal,
  type McpAccessLevel,
  type McpLevelRefusal,
  type McpTokenAccess,
  type McpToolLevel,
  type McpToolLevelEntry,
} from '@nuggets/shared';
import { sql } from 'kysely';
import { ALL_TOOLS, TOOL_AREAS } from 'nuggets-mcp/tools';

/**
 * What a personal access token (an MCP token) may reach, and do there.
 *
 * A token is a long-lived bearer credential that usually sits in an MCP client's config
 * file, so it reaches only what the MCP tools need: the MCP endpoint itself, and the
 * ledger routes (behind resolveTenant + requireTenantMember) that the tools in
 * mcp/src/tools call, one route at a time. Everything else (all of /api/auth, passkeys,
 * sessions, admin, backup, health, organizations, ledger switching and membership,
 * settings, users, import and bank sync, push, OneDrive, reports, export, and any ledger
 * route no tool calls) needs a signed-in browser's session cookie.
 *
 * The bearer branch of authenticateSession checks every token request here, after the
 * token has verified, so this file is the one place that decides. The routes a token reaches
 * are the ones the MCP tools list (each tool's `routes`), so a route no tool lists is
 * refused (403 INTERACTIVE_SESSION_REQUIRED) and stays closed until a tool that calls it is
 * added. Never let a tool list an account, credential, admin or cross-ledger route.
 * personal-access-tokens.test.ts replays every tool's routes through the real app, and
 * route-authorization.test.ts checks every route against the list and keeps what tokens reach,
 * at what level, in __snapshots__/route-authorization.token-routes.txt.
 *
 * A token's access level (personal_access_tokens.access_level, or raised_level while a raise for
 * a while lasts, read from its row on every request: Off, or 1 to 4) decides what it may do on
 * the routes it reaches. Each tool needs a level (its own, or the one a deployment admin moved it
 * to: mcp_tool_level_overrides, read with the token's row), and each route the lowest level of the
 * tools that list it, so every tool works at its level; a token below a route's level is refused
 * (403 TOKEN_LEVEL_TOO_LOW). A route that
 * changes something never needs less than 2, whatever a tool says, unless it is one of the
 * read-only POSTs (READ_ONLY_POSTS). The MCP endpoint itself takes any level, Off included, so
 * a client stays connected and lists the tools: the MCP layer refuses a tool above the
 * token's level before it runs, and each call the tool makes is checked here again.
 */

/** A stored level as a McpAccessLevel. The column's CHECK allows only these, so this throws only on a row the database shouldn't hold. */
export function toAccessLevel(value: number): McpAccessLevel {
  if (!isMcpAccessLevel(value)) throw new Error('personal_access_tokens.access_level holds an unknown level');
  return value;
}

/**
 * Whether a token's raise for a while lasts (`raise_active`): its end is in the database's future.
 * Select it with the token's level columns (TokenLevelColumns) for tokenAccessOf.
 */
export const raiseActive = sql<boolean>`coalesce(raised_until > NOW(), false)`.as('raise_active');

/** A token row's level columns, and whether its raise for a while lasts (raiseActive). */
export interface TokenLevelColumns {
  access_level: number;
  raised_level: number | null;
  raised_until: Date | string | null;
  raise_active: boolean;
}

/**
 * A token's level now: raised_level while a raise for a while lasts, else access_level; and while
 * one lasts, when it ends and the level it goes back to.
 */
export function tokenAccessOf(row: TokenLevelColumns): McpTokenAccess {
  const raised = row.raise_active && row.raised_level !== null && row.raised_until !== null ? { level: row.raised_level, until: row.raised_until } : null;
  return {
    level: toAccessLevel(raised?.level ?? row.access_level),
    raisedUntil: raised ? new Date(raised.until).toISOString() : null,
    fallbackLevel: raised ? toAccessLevel(row.access_level) : null,
  };
}

/** The lifetimes a token may be minted with: 30, 90 or 365 days. */
export const TOKEN_LIFETIMES = PERSONAL_ACCESS_TOKEN_LIFETIMES;
export type TokenLifetime = (typeof TOKEN_LIFETIMES)[number];

const READ_METHODS = new Set(['GET', 'HEAD']);

/**
 * Listed routes that take a POST but only read (a dry run), so a read-only tool may call them
 * at level 1: every other route that isn't a GET needs level 2 at least.
 */
export const READ_ONLY_POSTS: readonly string[] = [
  'POST /api/merchants/:uuid/test-rules',
  'POST /api/tag-rules/test',
];

/** Whether a route (`METHOD /path`) changes nothing: a GET, or one of READ_ONLY_POSTS. */
export const routeOnlyReads = (route: string): boolean => READ_METHODS.has(route.split(' ')[0] ?? '') || READ_ONLY_POSTS.includes(route);

/** Each tool's level as the code gives it (its own `level`). */
export const DEFAULT_TOOL_LEVELS: ReadonlyMap<string, McpToolLevel> = new Map(ALL_TOOLS.map((tool) => [tool.name, tool.level]));

/**
 * The level each route the tools call needs, from the tools' levels: the lowest of the tools
 * that list it, and at least 2 for one that changes something.
 */
function routeLevelsOf(toolLevels: ReadonlyMap<string, McpToolLevel>): ReadonlyMap<string, McpToolLevel> {
  const levels = new Map<string, McpToolLevel>();
  for (const tool of ALL_TOOLS) {
    const toolLevel = toolLevels.get(tool.name) ?? tool.level;
    for (const route of tool.routes) {
      const level = Math.min(levels.get(route) ?? toolLevel, toolLevel) as McpToolLevel;
      levels.set(route, routeOnlyReads(route) ? level : (Math.max(level, 2) as McpToolLevel));
    }
  }
  return levels;
}

/**
 * The routes the MCP tools call, as `METHOD /path` in Express's notation (the route's own
 * pattern), each with the level a token needs for it at the tools' own levels (routeLevelsOf). A
 * `:param` segment matches one id: a uuid or a whole number, so it can't stand in for a sibling
 * route's literal segment (`/securities/paginated` is not `/securities/:uuid`). A GET route also
 * takes HEAD, as in Express.
 */
export const TOKEN_ROUTE_LEVELS: ReadonlyMap<string, McpToolLevel> = routeLevelsOf(DEFAULT_TOOL_LEVELS);

/**
 * The tools each tool moves with: those that share a route that changes something with it, or
 * with one of them. A route takes the lowest level of the tools that list it, so if one of two
 * such tools moved alone, a token at the lower level could still make the higher tool's change
 * by calling the route itself.
 */
export const TOOL_MOVE_GROUPS: ReadonlyMap<string, readonly string[]> = (() => {
  const group = new Map<string, Set<string>>(ALL_TOOLS.map((tool) => [tool.name, new Set([tool.name])]));
  const byRoute = new Map<string, string>();
  for (const tool of ALL_TOOLS) {
    for (const route of tool.routes.filter((r) => !routeOnlyReads(r))) {
      const other = byRoute.get(route);
      if (other === undefined) {
        byRoute.set(route, tool.name);
        continue;
      }
      const merged = new Set([...(group.get(other) ?? []), ...(group.get(tool.name) ?? [])]);
      for (const name of merged) group.set(name, merged);
    }
  }
  return new Map([...group].map(([name, members]) => [name, [...members].filter((m) => m !== name)]));
})();

/** The tools' levels with a deployment admin's moves applied, and the routes' levels from them. */
export interface ToolLevelTable {
  tools: ReadonlyMap<string, McpToolLevel>;
  routes: ReadonlyMap<string, McpToolLevel>;
}

/** The levels the code gives, with no move. */
export const DEFAULT_LEVEL_TABLE: ToolLevelTable = { tools: DEFAULT_TOOL_LEVELS, routes: TOKEN_ROUTE_LEVELS };

/** A deployment admin's move of one tool (a mcp_tool_level_overrides row). */
export interface ToolLevelOverride {
  tool_name: string;
  level: number;
}

const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(ALL_TOOLS.filter((tool) => tool.readOnly).map((tool) => tool.name));

/** Whether a tool changes nothing, so it may be at level 1. */
export const toolOnlyReads = (name: string): boolean => READ_ONLY_TOOLS.has(name);

const ALL_LEVELS: readonly McpToolLevel[] = [1, 2, 3, 4];
const WRITE_LEVELS: readonly McpToolLevel[] = [2, 3, 4];

/**
 * The levels a deployment admin may move a tool to: level 1 only when it, and every tool it moves
 * with, changes nothing.
 */
export const movableLevels = (name: string): readonly McpToolLevel[] =>
  [name, ...(TOOL_MOVE_GROUPS.get(name) ?? [])].every(toolOnlyReads) ? ALL_LEVELS : WRITE_LEVELS;

/**
 * For each tool that only reads, the other tools that list one of its routes: a token at one of
 * their levels still reads what it reads.
 */
const ALSO_READ_BY: ReadonlyMap<string, readonly string[]> = (() => {
  const byRoute = new Map<string, string[]>();
  for (const tool of ALL_TOOLS) for (const route of tool.routes) byRoute.set(route, [...(byRoute.get(route) ?? []), tool.name]);
  return new Map(
    ALL_TOOLS.filter((tool) => tool.readOnly).map((tool) => {
      const others = new Set(tool.routes.flatMap((route) => byRoute.get(route) ?? []));
      others.delete(tool.name);
      return [tool.name, ALL_TOOLS.filter((other) => others.has(other.name)).map((other) => other.name)];
    })
  );
})();

let lastTable: { key: string; table: ToolLevelTable } | null = null;

/**
 * The level table with `overrides` applied. A move the database holds but can't apply is left
 * out: a name no tool has (any more), or level 1 for a tool that changes something. Tools that
 * move together (TOOL_MOVE_GROUPS) take the highest level among them, should their rows ever
 * disagree (a release that joins two tools another had moved apart). Worked out once per set of
 * moves: the table changes only when an admin moves a tool. The queries read the rows in
 * `tool_name` order, so the last set's key matches without sorting (rows in another order only
 * work it out again).
 */
export function toolLevelTableOf(overrides: readonly ToolLevelOverride[]): ToolLevelTable {
  if (overrides.length === 0) return DEFAULT_LEVEL_TABLE;
  const key = overrides.map((o) => `${o.tool_name}=${o.level}`).join(',');
  if (lastTable?.key === key) return lastTable.table;
  const tools = new Map(DEFAULT_TOOL_LEVELS);
  for (const { tool_name: name, level } of overrides) {
    if (tools.has(name) && isMcpToolLevel(level) && (level > 1 || toolOnlyReads(name))) tools.set(name, level);
  }
  for (const [name, others] of TOOL_MOVE_GROUPS) {
    const level = Math.max(tools.get(name) ?? 1, ...others.map((other) => tools.get(other) ?? 1)) as McpToolLevel;
    tools.set(name, level);
  }
  const table = { tools, routes: routeLevelsOf(tools) };
  lastTable = { key, table };
  return table;
}

/** Every MCP tool as "What each level allows" lists it, in the order the server lists them, at the levels of `table`. */
export function toolLevelList(table: ToolLevelTable = DEFAULT_LEVEL_TABLE): McpToolLevelEntry[] {
  const levelOf = (name: string) => table.tools.get(name) ?? DEFAULT_TOOL_LEVELS.get(name) ?? 1;
  return TOOL_AREAS.flatMap(({ area, tools }) =>
    tools.map((tool) => ({
      name: tool.name,
      title: tool.config.title ?? tool.name,
      area,
      level: levelOf(tool.name),
      defaultLevel: tool.level,
      movableLevels: [...movableLevels(tool.name)],
      movesWith: [...(TOOL_MOVE_GROUPS.get(tool.name) ?? [])],
      alsoReadBy: (ALSO_READ_BY.get(tool.name) ?? []).map((name) => ({ name, level: levelOf(name) })),
    }))
  );
}

/** The routes a token reaches: TOKEN_ROUTE_LEVELS's. */
export const TOKEN_ROUTES: readonly string[] = [...TOKEN_ROUTE_LEVELS.keys()];

const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;

interface RoutePattern {
  route: string;
  parts: string[];
}

/** TOKEN_ROUTES by method, each route as its path's segments. */
const ROUTES_BY_METHOD: ReadonlyMap<string, readonly RoutePattern[]> = (() => {
  const map = new Map<string, RoutePattern[]>();
  for (const route of TOKEN_ROUTES) {
    const [method, path] = route.split(' ');
    if (!method || !path) throw new Error(`Token route "${route}" isn't "METHOD /path"`);
    const list = map.get(method) ?? [];
    list.push({ route, parts: path.toLowerCase().split('/').slice(1) });
    map.set(method, list);
  }
  return map;
})();

/** The listed route a request's method and path segments match, if any. */
function matchRoute(method: string, segments: string[]): RoutePattern | undefined {
  const upper = method.toUpperCase();
  const routes = ROUTES_BY_METHOD.get(upper === 'HEAD' ? 'GET' : upper) ?? [];
  return routes.find(
    ({ parts }) =>
      parts.length === segments.length &&
      parts.every((part, i) => (part.startsWith(':') ? ID_SEGMENT.test(segments[i] ?? '') : part === segments[i]))
  );
}

/**
 * A request path as Express routes it: the raw path (percent-encoding kept, no dot
 * segments resolved), matched case-insensitively, a trailing slash ignored. Returns null
 * for anything ambiguous (not an origin-form path, or an empty, `.` or `..` segment),
 * which is refused.
 */
function segmentsOf(originalUrl: string): string[] | null {
  const path = originalUrl.split(/[?#]/, 1)[0] ?? '';
  if (!path.startsWith('/')) return null;
  const segments = path.toLowerCase().replace(/\/$/, '').split('/').slice(1);
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return segments;
}

type RouteAccess = { kind: 'mcp' } | { kind: 'tenant'; level: McpToolLevel } | { kind: 'deny' };

/**
 * How a token may use this request: the MCP endpoint, a listed tenant route (with the level it
 * needs in `routeLevels`), or not at all.
 */
export function tokenRouteAccess(method: string, originalUrl: string, routeLevels: ReadonlyMap<string, McpToolLevel> = TOKEN_ROUTE_LEVELS): RouteAccess {
  const segments = segmentsOf(originalUrl);
  if (!segments) return { kind: 'deny' };
  // The MCP endpoint (app.use('/api/mcp')): any method, any path below it.
  if (segments[0] === 'api' && segments[1] === 'mcp') return { kind: 'mcp' };
  const route = matchRoute(method, segments);
  const level = route && routeLevels.get(route.route);
  return level ? { kind: 'tenant', level } : { kind: 'deny' };
}

/** Why a verified token may not make this request: the status and the answer's body. */
export type TokenRefusal =
  | { status: 403; body: { code: 'INTERACTIVE_SESSION_REQUIRED'; error: string } }
  | { status: 403; body: McpLevelRefusal };

/**
 * Why a verified token at `level` may not make this request, or null when it may, at the routes'
 * levels in `routeLevels` (a deployment admin's moves applied: toolLevelTableOf).
 */
export function tokenRefusal(
  method: string,
  originalUrl: string,
  level: McpAccessLevel,
  routeLevels: ReadonlyMap<string, McpToolLevel> = TOKEN_ROUTE_LEVELS
): TokenRefusal | null {
  const access = tokenRouteAccess(method, originalUrl, routeLevels);
  if (access.kind === 'deny') {
    return {
      status: 403,
      body: {
        code: 'INTERACTIVE_SESSION_REQUIRED',
        error: 'Personal access tokens can only use the MCP endpoint and its data routes. Sign in to the website for this.',
      },
    };
  }
  if (access.kind === 'tenant' && level < access.level) return { status: 403, body: mcpLevelRefusal(access.level, level) };
  return null;
}
