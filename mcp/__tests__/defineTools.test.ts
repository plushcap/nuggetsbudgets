import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { NuggetsApiClient } from '../src/client.js';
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

const echo = { readOnly: true as const, inputSchema: {}, handler: async () => ({}) };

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
      tool({ name: 'write', title: 'Write', description: 'w', inputSchema: { id: z.string() }, destructive: true, handler: async () => ({}) });
      tool({ name: 'add', title: 'Add', description: 'a', inputSchema: {}, destructive: false, handler: async () => ({}) });
    });
    expect(read!.config.annotations).toEqual({ title: 'Read', readOnlyHint: true });
    expect(write!.config.annotations).toEqual({ title: 'Write', readOnlyHint: false, destructiveHint: true });
    expect(add!.config.annotations).toEqual({ title: 'Add', readOnlyHint: false, destructiveHint: false });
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
