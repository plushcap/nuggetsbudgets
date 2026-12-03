import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from 'nuggets-mcp/tools';
import { MCP_ACCESS_LEVELS } from '@nuggets/shared';
import {
  DEFAULT_LEVEL_TABLE,
  TOKEN_ROUTE_LEVELS,
  TOOL_MOVE_GROUPS,
  routeOnlyReads,
  tokenRefusal,
  toolLevelList,
  toolLevelTableOf,
} from '../../middleware/tokenAccess.js';

/**
 * The levels of the routes a token reaches, worked out from the tools' own (tokenAccess.ts).
 * The live checks, through the real app, are in personal-access-tokens.test.ts and
 * route-authorization.test.ts.
 */

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
/** A request path for a route's pattern, an id in each parameter. */
const pathOf = (route: string) => (route.split(' ')[1] ?? '').replace(/:\w+/g, NIL_UUID);

describe('token route levels', () => {
  it('lets every tool use the routes it lists at its own level (one that changes nothing lists only routes that read)', () => {
    const above = ALL_TOOLS.flatMap((tool) =>
      tool.routes
        .filter((route) => (TOKEN_ROUTE_LEVELS.get(route) ?? Infinity) > tool.level)
        .map((route) => `${tool.name} (level ${tool.level}): ${route} needs ${TOKEN_ROUTE_LEVELS.get(route)}`)
    );
    expect(above).toEqual([]);
  });

  // A route that changes something takes the lowest level of the tools that call it, so if two
  // tools on different levels shared one, a token at the lower level could make the higher tool's
  // change by calling the route itself. Split the route, or put the tools on one level.
  it('gives each route that changes something the one level of every tool that calls it', () => {
    const levels = new Map<string, Map<number, string[]>>();
    for (const tool of ALL_TOOLS) {
      for (const route of tool.routes.filter((r) => !routeOnlyReads(r))) {
        const byLevel = levels.get(route) ?? new Map<number, string[]>();
        byLevel.set(tool.level, [...(byLevel.get(tool.level) ?? []), tool.name]);
        levels.set(route, byLevel);
      }
    }
    const mixed = [...levels]
      .filter(([, byLevel]) => byLevel.size > 1)
      .map(([route, byLevel]) => `${route}: ${[...byLevel].map(([level, tools]) => `${level} (${tools.join(', ')})`).join(' and ')}`);
    expect(mixed).toEqual([]);
  });

  it('opens no route to Off, and no route that changes something below level 2', () => {
    const wrong = [...TOKEN_ROUTE_LEVELS].filter(([route, level]) => level < 1 || (!routeOnlyReads(route) && level < 2));
    expect(wrong).toEqual([]);
  });

  it('refuses a token below each route’s level, and lets one at or above it through', () => {
    const wrong: string[] = [];
    for (const [route, needed] of TOKEN_ROUTE_LEVELS) {
      const method = route.split(' ')[0] ?? '';
      for (const level of MCP_ACCESS_LEVELS) {
        const refusal = tokenRefusal(method, pathOf(route), level);
        const want = level < needed ? 'TOKEN_LEVEL_TOO_LOW' : null;
        const got = refusal ? refusal.body.code : null;
        if (got !== want) wrong.push(`${route} at level ${level}: ${got ?? 'allowed'}, want ${want ?? 'allowed'}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('lets any level reach the MCP endpoint, and none reach a route no tool lists', () => {
    for (const level of MCP_ACCESS_LEVELS) {
      expect(tokenRefusal('POST', '/api/mcp', level)).toBeNull();
      expect(tokenRefusal('GET', '/api/auth/sessions', level)?.body.code).toBe('INTERACTIVE_SESSION_REQUIRED');
      expect(tokenRefusal('PUT', `/api/auth/mcp-tokens/${NIL_UUID}/level`, level)?.body.code).toBe('INTERACTIVE_SESSION_REQUIRED');
    }
  });

  it('lists every tool once, with its area, title and level, for "What each level allows"', () => {
    const list = toolLevelList();
    expect(list.map((tool) => tool.name)).toEqual(ALL_TOOLS.map((tool) => tool.name));
    expect(new Set(list.map((tool) => tool.name)).size).toBe(list.length);
    for (const entry of list) {
      expect(entry.area, entry.name).not.toBe('');
      expect(entry.title, entry.name).not.toBe('');
      expect(entry.level, entry.name).toBe(entry.defaultLevel);
      expect(entry.movedAt, entry.name).toBeNull();
    }
  });
});

describe("a deployment admin's moves of tools", () => {
  const levelOf = (name: string) => ALL_TOOLS.find((tool) => tool.name === name)?.level;

  it('moves together the tools that share a route that changes something, and only those', () => {
    expect([...(TOOL_MOVE_GROUPS.get('update_transaction') ?? [])].sort()).toEqual(['accept_task', 'add_tag_to_transaction', 'classify_transaction']);
    expect(TOOL_MOVE_GROUPS.get('delete_transaction')).toEqual([]);
    for (const tool of ALL_TOOLS) {
      for (const other of TOOL_MOVE_GROUPS.get(tool.name) ?? []) {
        expect(TOOL_MOVE_GROUPS.get(other), `${other} moves with ${tool.name}`).toContain(tool.name);
        expect(levelOf(other), `${other} and ${tool.name} share a level`).toBe(tool.level);
      }
    }
  });

  it('applies a move to the tool, the tools it moves with, and the routes they call', () => {
    expect(toolLevelTableOf([])).toBe(DEFAULT_LEVEL_TABLE);
    const table = toolLevelTableOf([{ tool_name: 'update_transaction', level: 3 }]);
    for (const name of ['update_transaction', 'classify_transaction', 'accept_task', 'add_tag_to_transaction']) expect(table.tools.get(name)).toBe(3);
    expect(table.routes.get('PUT /api/transactions/:uuid')).toBe(3);
    expect(tokenRefusal('PUT', `/api/transactions/${NIL_UUID}`, 2, table.routes)?.body).toMatchObject({ needed_level: 3, token_level: 2 });
    expect(tokenRefusal('PUT', `/api/transactions/${NIL_UUID}`, 2)).toBeNull();
    // A read the moved tools list stays at the level of the tools below them that read it too.
    expect(table.routes.get('GET /api/transactions/:uuid')).toBe(1);
  });

  it('ignores a move it can’t apply: a name no tool has, level 1 for a tool that changes something, a level out of range', () => {
    const table = toolLevelTableOf([
      { tool_name: 'no_such_tool', level: 1 },
      { tool_name: 'delete_transaction', level: 1 },
      { tool_name: 'create_merchant', level: 9 },
    ]);
    expect(table.tools.get('no_such_tool')).toBeUndefined();
    expect(table.tools.get('delete_transaction')).toBe(levelOf('delete_transaction'));
    expect(table.tools.get('create_merchant')).toBe(levelOf('create_merchant'));
    expect(table.routes).toEqual(TOKEN_ROUTE_LEVELS);
  });

  it('gives tools that move together the highest of their levels when their rows disagree', () => {
    const table = toolLevelTableOf([
      { tool_name: 'classify_transaction', level: 4 },
      { tool_name: 'accept_task', level: 3 },
    ]);
    for (const name of ['update_transaction', 'classify_transaction', 'accept_task', 'add_tag_to_transaction']) expect(table.tools.get(name)).toBe(4);
  });

  it('lists a moved tool at its new level, with when it moved, and the other tools that read what it reads', () => {
    const movedAt = new Date('2026-12-03T12:00:00Z');
    const list = toolLevelList(toolLevelTableOf([{ tool_name: 'get_transaction', level: 3 }]), new Map([['get_transaction', movedAt]]));
    const entry = list.find((tool) => tool.name === 'get_transaction');
    expect(entry).toMatchObject({ level: 3, defaultLevel: 1, readOnly: true, movesWith: [], movedAt: movedAt.toISOString() });
    // classify_transaction (2) reads the transaction first, so a level-2 token still can.
    expect(entry?.alsoReadBy).toEqual([{ name: 'classify_transaction', level: 2 }]);
    expect(list.find((tool) => tool.name === 'classify_transaction')).toMatchObject({ readOnly: false, alsoReadBy: [] });
  });
});
