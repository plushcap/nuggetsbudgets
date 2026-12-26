import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type express from 'express';
import request from 'supertest';
import { createApp } from '../app.js';
import { mountRoutes } from '../routes.js';
import { largeJsonBody, takesLargeJsonBody } from '../middleware/largeJsonBody.js';
import type { ApplicationLifecycleService } from '../services/ApplicationLifecycleService.js';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

/**
 * The JSON bodies over the app's 1 MB (middleware/largeJsonBody.ts): a document as
 * base64, on the library's route or a record's, and on the MCP endpoint. The app's parser leaves those paths alone, so a
 * caller who isn't signed in is answered 401 without the body being read, and their routes read
 * up to 8 MB after their guards; every other path still refuses more than 1 MB (413).
 */

const lifecycleStub = new Proxy(
  {},
  { get: (_target, prop) => (prop === 'then' ? undefined : async () => undefined) }
) as unknown as ApplicationLifecycleService;

const UUID = '019a3b2c-1d2e-7f00-8a00-000000000001';
const megabytes = (n: number) => JSON.stringify({ file_name: 'stub.pdf', content_base64: 'A'.repeat(n * 1024 * 1024) });

describe('large JSON bodies', () => {
  let app: express.Application;

  beforeAll(() => {
    app = createApp();
    // A probe at the base64 route's path, ahead of it, for the requests that ask for it (the
    // others go on to the route): what the route's parser reads.
    app.post(
      '/api/paychecks/:uuid/attachments/base64',
      (req, _res, next) => (req.get('x-probe') ? next() : next('route')),
      ...largeJsonBody,
      (req, res) => {
        res.json({ length: (req.body as { content_base64?: string }).content_base64?.length ?? null });
      },
    );
    mountRoutes(app, { lifecycleService: lifecycleStub });
  });

  it('are the document routes’ and the MCP endpoint’s, as Express routes them', () => {
    expect(takesLargeJsonBody(`/api/paychecks/${UUID}/attachments/base64`)).toBe(true);
    expect(takesLargeJsonBody(`/API/Paychecks/${UUID}/attachments/BASE64/`)).toBe(true);
    expect(takesLargeJsonBody(`/api/w2s/${UUID}/attachments/base64`)).toBe(true);
    expect(takesLargeJsonBody(`/api/stock-grants/${UUID}/attachments/base64`)).toBe(true);
    expect(takesLargeJsonBody(`/api/stock-vests/${UUID}/attachments/base64`)).toBe(true);
    expect(takesLargeJsonBody('/api/mcp')).toBe(true);
    expect(takesLargeJsonBody('/api/documents/base64')).toBe(true);
    // Every base64 route the app has (the snapshot lists them all): one added is added here too.
    const routes = readFileSync(new URL('./__snapshots__/route-authorization.routes.txt', import.meta.url), 'utf8');
    const base64 = [...routes.matchAll(/POST +(\/\S+\/base64)$/gm)].map((match) => String(match[1]).replace(':uuid', UUID));
    expect(base64.length).toBeGreaterThanOrEqual(7);
    for (const path of base64) expect(takesLargeJsonBody(path), path).toBe(true);
    expect(takesLargeJsonBody('/api/mcp/')).toBe(true);
    for (const path of [`/api/paychecks/${UUID}`, `/api/paychecks/${UUID}/attachments`, `/api/paychecks/${UUID}/attachments/base64/x`, `/api/w2s/${UUID}`, `/api/w2s/${UUID}/attachments`, `/api/stock-grants/${UUID}`, '/api/mcpx', '/api/merchants', '/api/x/api/mcp']) {
      expect(takesLargeJsonBody(path), path).toBe(false);
    }
  });

  it('aren’t read before the guards: a caller not signed in is 401, not 413', async () => {
    const body = megabytes(2);
    const base64 = await request(app).post(`/api/paychecks/${UUID}/attachments/base64`).set('Content-Type', 'application/json').send(body);
    expect(base64.status).toBe(401);
    const mcp = await request(app).post('/api/mcp').set('Content-Type', 'application/json').send(body);
    expect(mcp.status).toBe(401);
    const w2 = await request(app).post(`/api/w2s/${UUID}/attachments/base64`).set('Content-Type', 'application/json').send(body);
    expect(w2.status).toBe(401);
    // Any other route still refuses more than 1 MB, before anything else.
    const other = await request(app).post('/api/merchants').set('Content-Type', 'application/json').send(body);
    expect(other.status).toBe(413);
  });

  it('are read by their route up to 8 MB, with NUL refused as everywhere', async () => {
    const parsed = await request(app).post(`/api/paychecks/${UUID}/attachments/base64`).set('x-probe', '1').set('Content-Type', 'application/json').send(megabytes(6));
    expect(parsed.status).toBe(200);
    expect(parsed.body).toEqual({ length: 6 * 1024 * 1024 });
    const tooLarge = await request(app).post(`/api/paychecks/${UUID}/attachments/base64`).set('x-probe', '1').set('Content-Type', 'application/json').send(megabytes(9));
    expect(tooLarge.status).toBe(413);
    const nul = await request(app).post(`/api/paychecks/${UUID}/attachments/base64`).set('x-probe', '1').send({ file_name: 'a\u0000.pdf', content_base64: 'AAAA' });
    expect(nul.status).toBe(400);
    expect(nul.body).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'file_name' }] });
  });
});
