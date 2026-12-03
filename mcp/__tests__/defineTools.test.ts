import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { NuggetsApiClient } from '../src/client.js';
import type { McpAccessLevel, McpToolLevel } from '@nuggets/shared';
import { UNTRUSTED_FIELDS, defineTools, registerTools, type ToolContext } from '../src/tools/helpers.js';
import { ALL_TOOLS, registerAllTools } from '../src/tools/index.js';
import type { RegisteredTool, ToolResult } from './harness.js';

/** A server that records what a request registers. */
function recorder() {
  const tools = new Map<string, RegisteredTool>();
  const server = {
    registerTool(name: string, config: RegisteredTool['config'], callback: RegisteredTool['callback']) {
      tools.set(name, { name, config, callback });
    },
  };
  return { server: server as unknown as McpServer, tools };
}

const contextFor = (authorization: string): ToolContext => ({
  client: new NuggetsApiClient({ baseUrl: 'http://test.local', authorization, fetchImpl: (async () => ({ ok: true, status: 200, text: async () => '{}' })) as unknown as typeof fetch }),
});

const echo = { readOnly: true as const, routes: [], inputSchema: {}, handler: async () => ({}) };

describe('defineTools', () => {
  it('marks a module’s fields on its tools, a tool’s own in their place, and only the shared ones for []', () => {
    const tools = defineTools({ untrustedFields: ['employer_name'] }, (tool) => {
      tool({ ...echo, name: 'a', title: 'A', description: 'a' });
      tool({ ...echo, name: 'b', title: 'B', description: 'b', untrustedFields: ['label'] });
      tool({ ...echo, name: 'c', title: 'C', description: 'c', untrustedFields: [] });
    });
    const marked = Object.fromEntries(tools.map((t) => [t.name, [...t.untrusted].sort()]));
    expect(marked).toEqual({
      a: [...UNTRUSTED_FIELDS, 'employer_name'].sort(),
      b: [...UNTRUSTED_FIELDS, 'label'].sort(),
      c: [...UNTRUSTED_FIELDS].sort(),
    });
    expect([...defineTools((tool) => tool({ ...echo, name: 'd', title: 'D', description: 'd' }))[0]!.untrusted].sort()).toEqual([...UNTRUSTED_FIELDS].sort());
  });

  it('states each tool’s effect in its annotations', () => {
    const [read, write, add] = defineTools((tool) => {
      tool({ ...echo, name: 'read', title: 'Read', description: 'r' });
      tool({ name: 'write', title: 'Write', description: 'w', inputSchema: { id: z.string() }, destructive: true, level: 3, routes: ['PUT /api/x/:uuid'], handler: async () => ({}) });
      tool({ name: 'add', title: 'Add', description: 'a', inputSchema: {}, destructive: false, level: 2, routes: ['POST /api/x'], handler: async () => ({}) });
    });
    expect(read!.config.annotations).toEqual({ title: 'Read', readOnlyHint: true });
    expect(write!.config.annotations).toEqual({ title: 'Write', readOnlyHint: false, destructiveHint: true });
    expect(add!.config.annotations).toEqual({ title: 'Add', readOnlyHint: false, destructiveHint: false });
  });

  it('gives each tool its level, 1 for one that changes nothing, and ends its description with it', () => {
    const [read, write] = defineTools((tool) => {
      tool({ ...echo, name: 'read', title: 'Read', description: 'Reads.', routes: ['GET /api/x'] });
      tool({ name: 'write', title: 'Write', description: 'Writes.', inputSchema: {}, destructive: true, level: 4, routes: ['DELETE /api/x/:uuid'], handler: async () => ({}) });
    });
    expect([read!.level, write!.level]).toEqual([1, 4]);
    expect([read!.routes, write!.routes]).toEqual([['GET /api/x'], ['DELETE /api/x/:uuid']]);
    expect(read!.config.description).toBe('Reads. Needs access level 1.');
    expect(write!.config.description).toBe('Writes. Needs access level 4.');
  });

  it('gives every tool a level that matches its effect: 1 exactly when it changes nothing', () => {
    for (const tool of ALL_TOOLS) {
      expect(tool.level === 1, tool.name).toBe(tool.config.annotations.readOnlyHint);
      expect(tool.config.description.endsWith(` Needs access level ${tool.level}.`), tool.name).toBe(true);
    }
  });

  it('refuses a tool above the token’s level before it calls the API, and runs one at or below it', async () => {
    const calls: string[] = [];
    const [read, write] = defineTools((tool) => {
      tool({ ...echo, name: 'look', title: 'Look', description: 'l', handler: async (_args, { client }) => client.get('/api/look') });
      tool({ name: 'change', title: 'Change', description: 'c', inputSchema: {}, destructive: true, level: 3, routes: ['PUT /api/change'], handler: async (_args, { client }) => client.put('/api/change', {}) });
    });
    const at = (level: McpAccessLevel | undefined, toolLevels?: ReadonlyMap<string, McpToolLevel>) => {
      const { server, tools } = recorder();
      registerTools(server, {
        access: level === undefined ? undefined : { level, raisedUntil: null, fallbackLevel: null, toolLevels },
        client: new NuggetsApiClient({
          baseUrl: 'http://test.local',
          authorization: 'Bearer t',
          fetchImpl: (async (url: string) => {
            calls.push(String(url));
            return { ok: true, status: 200, text: async () => '{"ok":true}' };
          }) as unknown as typeof fetch,
        }),
      }, [read!, write!]);
      return (name: string) => tools.get(name)!.callback({}, {}) as Promise<ToolResult>;
    };
    const refused = await at(2)('change');
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({
      status: 403,
      code: 'TOKEN_LEVEL_TOO_LOW',
      body: { code: 'TOKEN_LEVEL_TOO_LOW', needed_level: 3, token_level: 2 },
    });
    // Off refuses even a read, and says the token is Off.
    const off = await at(0)('look');
    expect(JSON.parse(off.content[0]!.text)).toMatchObject({ status: 403, code: 'TOKEN_LEVEL_TOO_LOW', body: { needed_level: 1, token_level: 0 } });
    expect(off.content[0]!.text).toContain('Off');
    expect(calls).toEqual([]);
    expect((await at(3)('change')).isError).toBeFalsy();
    expect((await at(1)('look')).isError).toBeFalsy();
    // Without a level the API's own checks decide.
    expect((await at(undefined)('change')).isError).toBeFalsy();
    expect(calls).toHaveLength(3);
    // A tool a deployment admin moved needs its new level.
    const moved = await at(3, new Map([['change', 4]]))('change');
    expect(JSON.parse(moved.content[0]!.text)).toMatchObject({ body: { needed_level: 4, token_level: 3 } });
    expect((await at(2, new Map([['look', 2]]))('look')).isError).toBeFalsy();
    expect(calls).toHaveLength(4);
  });

  it('states a moved tool’s level in its description, and leaves the others as they are', () => {
    const [read, write] = defineTools((tool) => {
      tool({ ...echo, name: 'look', title: 'Look', description: 'Looks.' });
      tool({ name: 'change', title: 'Change', description: 'Changes.', inputSchema: {}, destructive: true, level: 3, routes: ['PUT /api/change'], handler: async () => ({}) });
    });
    expect([read!.summary, read!.readOnly, write!.readOnly]).toEqual(['Looks.', true, false]);
    const { server, tools } = recorder();
    registerTools(
      server,
      { client: new NuggetsApiClient({ baseUrl: 'http://test.local', authorization: 'Bearer t' }), access: { level: 1, raisedUntil: null, fallbackLevel: null, toolLevels: new Map([['change', 4]]) } },
      [read!, write!]
    );
    expect(tools.get('change')!.config.description).toBe('Changes. Needs access level 4.');
    expect(tools.get('look')!.config).toBe(read!.config);
  });

  it('needs its tools', () => {
    expect(() => (defineTools as unknown as (options: object) => unknown)({ untrustedFields: [] })).toThrow('defineTools needs its tools');
  });

  it('freezes what every request shares', () => {
    expect(Object.isFrozen(ALL_TOOLS)).toBe(true);
    for (const tool of ALL_TOOLS) {
      expect([tool, tool.config, tool.config.annotations, tool.config.inputSchema].every(Object.isFrozen), tool.name).toBe(true);
    }
  });

  it('builds every tool once: each request registers the same definitions', () => {
    const first = recorder();
    const second = recorder();
    registerAllTools(first.server, contextFor('Bearer one'));
    registerAllTools(second.server, contextFor('Bearer two'));
    expect([...first.tools.keys()]).toEqual(ALL_TOOLS.map((t) => t.name));
    for (const tool of ALL_TOOLS) {
      expect(first.tools.get(tool.name)?.config).toBe(tool.config);
      expect(second.tools.get(tool.name)?.config).toBe(tool.config);
    }
  });

  it('runs each request’s handlers with that request’s client, never another’s', async () => {
    const seen: string[] = [];
    const tools = defineTools((tool) => {
      tool({ ...echo, name: 'who', title: 'Who', description: 'w', handler: async (_args, { client }) => client.get('/api/whoami') });
    });
    const calls: string[] = [];
    const context = (authorization: string): ToolContext => ({
      client: new NuggetsApiClient({
        baseUrl: 'http://test.local',
        authorization,
        fetchImpl: (async (_url: string, init?: { headers?: Record<string, string> }) => {
          calls.push(init?.headers?.authorization ?? '');
          return { ok: true, status: 200, text: async () => JSON.stringify({ authorization }) };
        }) as unknown as typeof fetch,
      }),
    });
    const one = recorder();
    const two = recorder();
    registerTools(one.server, context('Bearer one'), tools);
    registerTools(two.server, context('Bearer two'), tools);
    for (const [server, expected] of [[two, 'Bearer two'], [one, 'Bearer one']] as const) {
      const result = (await server.tools.get('who')!.callback({}, {})) as ToolResult;
      seen.push(JSON.parse(result.content[0]!.text).authorization);
      expect(calls.at(-1)).toBe(expected);
    }
    expect(seen).toEqual(['Bearer two', 'Bearer one']);
  });
});
