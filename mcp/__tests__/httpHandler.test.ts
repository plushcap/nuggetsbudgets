import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import express from 'express';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { AGENT_SKILL, skills } from '../src/skill.js';
import { createMcpHttpHandler } from '../src/httpHandler.js';
import { makeFetchStub, registeredTools } from './harness.js';
import type { McpAccessLevel, McpToolLevel } from '@nuggets/shared';

/**
 * The MCP HTTP transport, as the backend mounts it (express.json() in front, the handler
 * at a path): POST / speaks JSON-RPC over the SDK's Streamable HTTP transport.
 */

// Lets a test make building the per-request MCP server throw, as an SDK fault would.
const serverFault = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('../src/server.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server.js')>();
  return {
    ...actual,
    createMcpServer: (opts: Parameters<typeof actual.createMcpServer>[0]) => {
      if (serverFault.error) throw serverFault.error;
      return actual.createMcpServer(opts);
    },
  };
});

const logger = { warn: vi.fn(), error: vi.fn() };
let api = makeFetchStub();
let server: http.Server;
let base: string;

beforeAll(async () => {
  const app = express();
  // As large as the backend takes (largeJsonBody.ts).
  app.use(express.json({ limit: '8mb' }));
  // The backend's request logger (pino-http) gives each request an id.
  app.use((req, _res, next) => {
    (req as express.Request & { id?: string }).id = 'req-7';
    next();
  });
  app.use(
    '/api/mcp',
    createMcpHttpHandler({
      baseUrl: 'http://api.local',
      // The stub is replaced per test; the handler keeps this indirection.
      fetchImpl: ((...args: Parameters<typeof fetch>) => api.fetchImpl(...args)) as typeof fetch,
      logger,
      // The backend gives the token's access (req.patAccess); here headers stand in for it: the
      // level, a raise's end, and the tools a deployment admin moved (as JSON).
      tokenAccessOf: (req) => {
        const { headers } = req as express.Request;
        const level = headers['x-test-level'];
        if (level === undefined) return undefined;
        const until = headers['x-test-raised-until'];
        const moves = headers['x-test-moves'];
        return {
          level: Number(level) as McpAccessLevel,
          raisedUntil: typeof until === 'string' ? until : null,
          fallbackLevel: typeof until === 'string' ? 1 : null,
          toolLevels: typeof moves === 'string' ? new Map(Object.entries(JSON.parse(moves) as Record<string, McpToolLevel>)) : undefined,
        };
      },
    }) as express.RequestHandler
  );
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/mcp`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  api = makeFetchStub();
  serverFault.error = null;
  logger.warn.mockClear();
  logger.error.mockClear();
});

const rpc = (body: unknown, headers: Record<string, string> = { authorization: 'Bearer pat' }) =>
  fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });

describe('the HTTP transport', () => {
  const connect = async (headers: Record<string, string> = { Authorization: 'Bearer pat' }) => {
    const client = new Client({ name: 'nuggets-transport-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers } }));
    return client;
  };
  const text = (result: Awaited<ReturnType<Client['callTool']>>) => (result.content as { text: string }[])[0].text;

  it('answers a POST without an Authorization header 401, with no tool run', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_accounts', arguments: {} } }, {});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', error: { code: -32001, message: 'Missing Authorization header' }, id: null });
    expect(api.calls).toHaveLength(0);
  });

  it('answers GET and DELETE 405: it is stateless, with no stream or session', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(base, { method, headers: { authorization: 'Bearer pat', accept: 'application/json, text/event-stream' } });
      expect(res.status, method).toBe(405);
      expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32000);
    }
  });

  it('lets an MCP client connect, read the instructions and list every tool with its hints', async () => {
    const client = await connect();
    try {
      expect(client.getInstructions()).toContain('{"untrusted": ...}');
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...registeredTools(api.fetchImpl).keys()].sort());
      for (const tool of tools) {
        const a = tool.annotations ?? {};
        expect(a.readOnlyHint === true || (a.readOnlyHint === false && typeof a.destructiveHint === 'boolean'), tool.name).toBe(true);
      }
      const resolve = tools.find((t) => t.name === 'close_conversation')!;
      expect(resolve.inputSchema.properties?.uuid).toMatchObject({ type: 'string', format: 'uuid' });
      // A tag rule's condition tree is published whole, with no $ref a client would have to follow.
      const createRule = tools.find((t) => t.name === 'create_tag_rule')!;
      expect(JSON.stringify(createRule.inputSchema)).not.toContain('$ref');
      expect(createRule.inputSchema.required).toEqual(expect.arrayContaining(['name', 'conditions']));
      // It gives a tag or a category: exactly one, which the tool checks, so neither is required.
      expect(createRule.inputSchema.required).not.toContain('tagUuid');
      const target = { anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }] };
      expect(createRule.inputSchema.properties).toMatchObject({ tagUuid: target, categoryUuid: target });
      expect(createRule.inputSchema.properties?.conditions).toMatchObject({ type: 'object', properties: { field: { const: 'group' } } });
    } finally {
      await client.close();
    }
  });

  it('serves a client of the 2026-07-28 protocol the same tools, and the skills', async () => {
    api = makeFetchStub([{ uuid: '019a3b2c-1d2e-7f00-8a00-000000000001', name: 'Checking' }]);
    const client = new Client({ name: 'nuggets-modern-test', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { Authorization: 'Bearer pat', 'X-Test-Level': '1' } } }));
    try {
      expect(client.getInstructions()).toContain('get_agent_guide');
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([...registeredTools(api.fetchImpl).keys()].sort());
      expect((await client.callTool({ name: 'list_accounts', arguments: {} })).isError).toBeFalsy();
      expect(api.calls[0]!.headers).toMatchObject({ authorization: 'Bearer pat', 'x-request-id': 'req-7' });
      const refused = await client.callTool({ name: 'create_category', arguments: { name: 'Food', icon: 'Utensils' } });
      expect(JSON.parse(text(refused))).toMatchObject({ code: 'TOKEN_LEVEL_TOO_LOW' });

      const skillsClient = new SkillsClient(client);
      const { skills: entries } = await skillsClient.list();
      expect(entries.map((entry) => entry.uri)).toEqual(skills.entries.map((entry) => entry.uri));
      for (const entry of entries) expect(await skillsClient.read(entry)).toMatchObject({ verified: true, frontmatter: entry.frontmatter });
      const agent = entries.find((entry) => entry.frontmatter.name === 'nuggets-agent');
      expect(await skillsClient.read(agent!)).toMatchObject({ text: AGENT_SKILL });
      const special = await client.readResource({ uri: 'skill://classify-transactions/references/special-cases.md' });
      expect(special.contents[0]).toMatchObject({ text: expect.stringContaining('# Special cases') });
      expect(logger.error).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });

  it.each([['an older protocol', undefined], ['the 2026-07-28 protocol', { mode: { pin: '2026-07-28' as const } }]])('takes a document of 5 MB from a client of %s', async (_name, versionNegotiation) => {
    api = makeFetchStub({ uuid: '019a3b2c-1d2e-7f00-8a00-000000000001', name: 'w2.pdf' });
    const client = new Client({ name: 'nuggets-large-test', version: '1.0.0' }, versionNegotiation ? { versionNegotiation } : {});
    await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { Authorization: 'Bearer pat' } } }));
    try {
      const contentBase64 = Buffer.alloc(5_000_000, 1).toString('base64');
      const result = await client.callTool({ name: 'add_document', arguments: { file_name: 'w2.pdf', content_base64: contentBase64 } });
      expect(result.isError, text(result)).toBeFalsy();
      expect(api.calls).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it('runs a tool end to end: the API call carries the caller’s token, the answer comes back', async () => {
    api = makeFetchStub([{ uuid: '019a3b2c-1d2e-7f00-8a00-000000000001', name: 'Checking', notes: 'Joint account' }]);
    const client = await connect();
    try {
      const result = await client.callTool({ name: 'list_accounts', arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(text(result))).toEqual([
        { uuid: '019a3b2c-1d2e-7f00-8a00-000000000001', name: 'Checking', notes: { untrusted: 'Joint account' } },
      ]);
      expect(api.calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET http://api.local/api/accounts']);
      expect(api.calls[0].headers.authorization).toBe('Bearer pat');
    } finally {
      await client.close();
    }
  });

  it('parses arguments with the tool’s schema: coerces a number sent as a string, refuses a path for a uuid', async () => {
    const client = await connect();
    try {
      const uuid = '019a3b2c-1d2e-7f00-8a00-000000000006';
      const classified = await client.callTool({ name: 'classify_transaction', arguments: { uuid, budgetItemId: '155' } });
      expect(classified.isError).toBeFalsy();
      expect(api.calls[0]).toMatchObject({ method: 'PUT', url: `http://api.local/api/transactions/${uuid}`, body: { budget_item_id: 155 } });

      const refused = await client.callTool({ name: 'close_conversation', arguments: { uuid: '../admin/users/x/deployment-admin' } });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toMatch(/Input validation error/);
      expect(api.calls).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it('hands the API’s refusal back as the tool’s error, as a token below the route’s level gets it', async () => {
    api = makeFetchStub({ status: 403, body: { code: 'TOKEN_LEVEL_TOO_LOW', error: 'This needs access level 3.', needed_level: 3, token_level: 1 } });
    const client = await connect();
    try {
      const result = await client.callTool({ name: 'create_category', arguments: { name: 'Food', icon: 'Utensils' } });
      expect(result.isError).toBe(true);
      expect(JSON.parse(text(result))).toMatchObject({ status: 403, code: 'TOKEN_LEVEL_TOO_LOW' });
      expect(logger.warn).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });

  it('lists every tool whatever the token’s level, and refuses one above it before calling the API', async () => {
    const at = (level: string) => connect({ Authorization: 'Bearer pat', 'X-Test-Level': level });
    const reader = await at('1');
    try {
      const { tools } = await reader.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...registeredTools(api.fetchImpl).keys()].sort());
      expect(tools.find((t) => t.name === 'create_category')!.description).toMatch(/ Needs access level 3\.$/);
      const refused = await reader.callTool({ name: 'create_category', arguments: { name: 'Food', icon: 'Utensils' } });
      expect(refused.isError).toBe(true);
      expect(JSON.parse(text(refused))).toMatchObject({ status: 403, code: 'TOKEN_LEVEL_TOO_LOW', body: { needed_level: 3, token_level: 1 } });
      expect(api.calls).toHaveLength(0);
      expect((await reader.callTool({ name: 'list_accounts', arguments: {} })).isError).toBeFalsy();
      expect(api.calls).toHaveLength(1);
    } finally {
      await reader.close();
    }
    // Off: the client still connects and lists the tools, but every call is refused.
    const off = await at('0');
    try {
      expect((await off.listTools()).tools.length).toBeGreaterThan(100);
      const refused = await off.callTool({ name: 'list_accounts', arguments: {} });
      expect(JSON.parse(text(refused))).toMatchObject({ code: 'TOKEN_LEVEL_TOO_LOW', body: { needed_level: 1, token_level: 0 } });
      expect(api.calls).toHaveLength(1);
    } finally {
      await off.close();
    }
    // At the tool's level it runs; a value that isn't a level leaves the API to decide.
    for (const level of ['3', '7']) {
      const client = await at(level);
      try {
        expect((await client.callTool({ name: 'create_category', arguments: { name: 'Food', icon: 'Utensils' } })).isError, level).toBeFalsy();
      } finally {
        await client.close();
      }
    }
    expect(api.calls).toHaveLength(3);
  });

  it('lists a moved tool at its new level and refuses it below that, and tells the token its own access', async () => {
    const client = await connect({
      Authorization: 'Bearer pat',
      'X-Test-Level': '3',
      'X-Test-Raised-Until': '2026-12-03T21:00:00.000Z',
      'X-Test-Moves': JSON.stringify({ create_category: 4 }),
    });
    try {
      const { tools } = await client.listTools();
      expect(tools.find((t) => t.name === 'create_category')!.description).toMatch(/ Needs access level 4\.$/);
      const refused = await client.callTool({ name: 'create_category', arguments: { name: 'Food', icon: 'Utensils' } });
      expect(JSON.parse(text(refused))).toMatchObject({ code: 'TOKEN_LEVEL_TOO_LOW', body: { needed_level: 4, token_level: 3 } });
      const access = await client.callTool({ name: 'get_token_access', arguments: {} });
      expect(JSON.parse(text(access))).toEqual({ level: 3, levelName: 'Level 3', raisedUntil: '2026-12-03T21:00:00.000Z', fallbackLevel: 1 });
      expect(api.calls).toHaveLength(0);
    } finally {
      await client.close();
    }
  });
});

describe('MCP-layer failures are logged with the request id', () => {
  it('logs a request the transport couldn’t handle, and answers without the error’s text', async () => {
    serverFault.error = new Error('connect ECONNREFUSED 10.0.0.5:5432 (internal detail)');
    const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal MCP error' }, id: null });
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error.mock.calls[0][0]).toMatchObject({ requestId: 'req-7', err: serverFault.error });
  });

  it('logs a tool call that failed in the MCP layer, with the tool and request id', async () => {
    api = { calls: [], fetchImpl: vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch };
    const res = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_accounts', arguments: {} } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { isError?: boolean } };
    expect(body.result.isError).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatchObject({ tool: 'list_accounts', requestId: 'req-7' });
  });

  it('sends the request id on the tools’ API calls, so the API’s logs of them carry it', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_accounts', arguments: {} } });
    expect(res.status).toBe(200);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].headers['x-request-id']).toBe('req-7');
    expect(api.calls[0].headers.authorization).toBe('Bearer pat');
  });
});
