import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  agentRunDetailSchema,
  agentRunListResponseSchema,
  chatInboxResponseSchema,
  conversationDetailSchema,
  type AgentRunDetail,
  type AgentRunList,
  type ConversationDetail,
} from '@nuggets/shared';
import { sql } from 'kysely';
import type { ZodType } from 'zod';
import { createAgentRunRoutes, createConversationRoutes } from '../conversations.js';
import { getDb, withTenant } from '../../db/withTenant.js';
import { moveConversationLinks } from '../../services/conversations/chatRecords.js';
import { mintPersonalAccessToken } from '../../services/personalAccessTokens.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Agent Chat's Activity through its routes: what a run keeps of its records, which conversations it
 * raised and which are about it, and who may log one. A request acts as the person in `x-user`, or
 * as the agent of the token in `x-pat`.
 */
describe('Agent runs', () => {
  let app: Express;
  let tenant: TestTenant;
  let ana: { id: number };
  let penny: { pat: number };
  let bot: { pat: number };
  let account: number;
  let gas: { id: number; uuid: string };
  let food: { id: number; uuid: string };

  const one = async <T,>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const spend = (description: string, budgetItem: number | null, amount = '-42.10') =>
    one<{ id: number; uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id) VALUES ($1, $2, '2026-12-01', 'expense', $3, $4) RETURNING id, uuid`,
      [account, amount, description, budgetItem]
    );
  const mint = async (label: string) => {
    const minted = await mintPersonalAccessToken({ userId: tenant.userId, email: 'x@example.com' }, { tenantId: tenant.tenantId, label, level: 2, expiresIn: '30d' });
    return one<{ pat: number }>('SELECT id AS pat FROM personal_access_tokens WHERE uuid = $1', [minted.uuid]);
  };

  type Who = { id: number } | { pat: number };
  const send = (who: Who, method: 'get' | 'post' | 'put', path: string, body?: object) => {
    const req = request(app)[method](path);
    if ('pat' in who) req.set('x-pat', String(who.pat));
    else req.set('x-user', String(who.id));
    return body === undefined ? req : req.send(body);
  };
  const call = async <T,>(who: Who, method: 'get' | 'post' | 'put', path: string, schema: ZodType<T>, body?: object): Promise<T> => {
    const res = await send(who, method, path, body);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect(schema.parse(res.body)).toEqual(res.body);
    return res.body as T;
  };
  const log = (who: Who, more: object = {}) => call<AgentRunDetail>(who, 'post', '/api/agent-runs', agentRunDetailSchema, { title: 'Daily classification', summary: 'Filed 2 of 3.', ...more });
  const read = (run: { uuid: string }, who: Who = ana) => call<AgentRunDetail>(who, 'get', `/api/agent-runs/${run.uuid}`, agentRunDetailSchema);
  const list = (query = '') => call<AgentRunList>(ana, 'get', `/api/agent-runs${query}`, agentRunListResponseSchema);
  const start = (who: Who, body: string, more: object = {}) => call<ConversationDetail>(who, 'post', '/api/conversations', conversationDetailSchema, { body, ...more });
  const waiting = (conversation: ConversationDetail) => conversation.waiting.map((wait) => wait.party?.name ?? 'anyone');

  beforeAll(async () => {
    tenant = await createTestTenant('Agent runs');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const incoming = req as unknown as { user: { userId: number }; patId?: number; tenant: object };
      if (req.headers['x-user']) incoming.user = { ...incoming.user, userId: Number(req.headers['x-user']) };
      if (req.headers['x-pat']) incoming.patId = Number(req.headers['x-pat']);
      incoming.tenant = { id: tenant.tenantId, isAdmin: false };
      next();
    });
    app.use('/api/conversations', createConversationRoutes());
    app.use('/api/agent-runs', createAgentRunRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    await tenant.pool.query("UPDATE users SET first_name = 'Josh', last_name = 'Kay' WHERE id = $1", [tenant.userId]);
    ana = await one(`INSERT INTO users (email, password_hash, first_name, last_name) VALUES ('ana-' || uuidv7() || '@example.com', 'x', 'Ana', 'Kay') RETURNING id`);
    await tenant.pool.query('INSERT INTO tenant_users (tenant_id, user_id) VALUES ($1, $2)', [tenant.tenantId, ana.id]);
    account = (await one<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`)).id;
    const item = (name: string) => one<{ id: number; uuid: string }>(`INSERT INTO budget_items (name, expense_type, type) VALUES ($1, 'Expense', 'Monthly') RETURNING id, uuid`, [name]);
    gas = await item('Gas');
    food = await item('Food');
    penny = await mint('Penny'); // the default agent
    bot = await mint('Ledger bot');
  });
  beforeEach(async () => {
    await tenant.pool.query('DELETE FROM conversations');
    await tenant.pool.query('DELETE FROM agent_runs');
  });
  afterAll(async () => {
    await tenant?.pool.query('DELETE FROM personal_access_tokens WHERE tenant_id = $1', [tenant.tenantId]);
    await tenant?.pool.query('DELETE FROM tenant_users WHERE user_id = $1', [ana?.id]);
    await tenant?.cleanup();
  });

  it('keeps each record as it was when logged, in the order sent, and says which have moved since', async () => {
    const stays = await spend('SHELL', gas.id);
    const moves = await spend('KROGER', gas.id, '-10.00');
    const unfiled = await spend('AMZN MKTP', food.id);
    const files = await spend('CASH', null);
    const goes = await spend('TWICE', food.id);
    const run = await log(penny, {
      records: [
        ...[moves, stays, unfiled, files, goes].map(({ uuid }) => ({ type: 'transaction', uuid })),
        { type: 'budget_item', uuid: gas.uuid, note: '  Raised the budget  ' },
      ],
      left_alone: 'One pending charge.',
    });
    expect(run).toMatchObject({ title: 'Daily classification', summary: 'Filed 2 of 3.', left_alone: 'One pending charge.', worth_knowing: null, agent: { type: 'agent', name: 'Penny', on_behalf_of: 'Josh Kay' } });
    expect(run.items.map((item) => [item.label, item.date, item.amount, item.filed_under, item.moved, item.note])).toEqual([
      ['KROGER', '2026-12-01', -10, 'Gas', false, null],
      ['SHELL', '2026-12-01', -42.1, 'Gas', false, null],
      ['AMZN MKTP', '2026-12-01', -42.1, 'Food', false, null],
      ['CASH', '2026-12-01', -42.1, null, false, null],
      ['TWICE', '2026-12-01', -42.1, 'Food', false, null],
      ['Gas', null, null, null, false, 'Raised the budget'],
    ]);

    const refile = (id: number, to: number | null) => tenant.pool.query('UPDATE transactions SET budget_item_id = $1, amount = -99 WHERE id = $2', [to, id]);
    await refile(moves.id, food.id);
    await refile(unfiled.id, null);
    await refile(files.id, gas.id);
    await tenant.pool.query('DELETE FROM transactions WHERE id = $1', [goes.id]);
    await tenant.pool.query(`UPDATE budget_items SET name = 'Fuel' WHERE id = $1`, [gas.id]);
    const later = await read(run);
    await tenant.pool.query(`UPDATE budget_items SET name = 'Gas' WHERE id = $1`, [gas.id]);
    // The day, amount and budget item stay as logged, and a rename is no move.
    expect(later.items.map((item) => [item.label, item.amount, item.filed_under, item.moved, item.now_under, item.record_uuid === null])).toEqual([
      ['KROGER', -10, 'Gas', true, 'Food', false],
      ['SHELL', -42.1, 'Gas', false, null, false],
      ['AMZN MKTP', -42.1, 'Food', true, null, false],
      ['CASH', -42.1, null, true, 'Fuel', false],
      ['TWICE', -42.1, 'Food', false, null, true],
      ['Gas', null, null, false, null, false],
    ]);
  });

  it('says of a split transaction where its parts are, whenever it was split', async () => {
    const records = (...of: { uuid: string }[]) => ({ records: of.map(({ uuid }) => ({ type: 'transaction', uuid })) });
    const [charge, unfiled, same] = [await spend('COSTCO', gas.id), await spend('TARGET', null), await spend('SHELL', gas.id)];
    const run = await log(penny, records(charge, unfiled, same));
    const split = (id: number, parts: readonly (readonly [number, string])[]) => withTenant(tenant.tenantId, async () => {
      await sql`UPDATE transactions SET is_split_parent = true, budget_item_id = NULL WHERE id = ${id}`.execute(getDb());
      for (const [item, amount] of parts) {
        await sql`INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, parent_transaction_id)
                  SELECT account_id, ${amount}::numeric, transaction_date, type, description, ${item}, id FROM transactions WHERE id = ${id}`.execute(getDb());
      }
    });
    const both = [[gas.id, '-40'], [food.id, '-2'], [food.id, '-0.10']] as const;
    await split(charge.id, both);
    await split(unfiled.id, both);
    await split(same.id, [[gas.id, '-40'], [gas.id, '-2.10']]);
    expect((await read(run)).items).toMatchObject([
      { filed_under: 'Gas', moved: true, now_under: 'Food, Gas' },
      { filed_under: null, moved: true, now_under: 'Food, Gas' },
      { filed_under: 'Gas', moved: false, now_under: null },
    ]);
    // Split already when it was logged.
    const after = await log(penny, records(charge, same));
    expect(after.items).toMatchObject([{ filed_under: 'Food, Gas', moved: false }, { filed_under: 'Gas', moved: false }]);
    await tenant.pool.query(`UPDATE budget_items SET name = 'Fuel' WHERE id = $1`, [gas.id]);
    expect((await read(after)).items).toMatchObject([{ moved: false, now_under: null }, { moved: false }]);
    await tenant.pool.query(`UPDATE budget_items SET name = 'Gas' WHERE id = $1`, [gas.id]);
    await tenant.pool.query('UPDATE transactions SET budget_item_id = $1 WHERE parent_transaction_id = ANY ($2)', [food.id, [charge.id, same.id]]);
    expect((await read(after)).items).toMatchObject([{ moved: true, now_under: 'Food' }, { moved: true, now_under: 'Food' }]);
  });

  it('follows a merge: what was filed under the merged item hasn’t moved', async () => {
    const filed = await spend('SHELL', gas.id);
    const run = await log(penny, { records: [{ type: 'transaction', uuid: filed.uuid }, { type: 'budget_item', uuid: gas.uuid }] });
    await withTenant(tenant.tenantId, () => moveConversationLinks('budget_item_id', [gas.id], food.id));
    await tenant.pool.query('UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [food.id, filed.id]);
    expect((await read(run)).items).toMatchObject([{ filed_under: 'Gas', moved: false }, { label: 'Gas', record_uuid: food.uuid }]);
  });

  it('tells the questions the agent raised in it from the discussions about it', async () => {
    const asked = await start(penny, 'Gas or Food?', { kind: 'question', topic: 'Shell' });
    const answered = await start(penny, 'Whose is this?', { kind: 'question' });
    const run = await log(penny, { conversations: [asked.uuid, answered.uuid.toUpperCase()] });
    await send(ana, 'put', `/api/conversations/${answered.uuid}/closed`, { closed: true });
    const about = await start(ana, 'Why not Food?', { run_uuid: run.uuid });
    expect(about.run).toEqual({ uuid: run.uuid, title: 'Daily classification', created_at: run.created_at, raised: false });

    const now = await read(run);
    expect(now.questions.map((question) => [question.uuid, question.waiting_on_me, question.closed_at === null])).toEqual([[asked.uuid, true, true], [answered.uuid, false, false]]);
    expect(now.discussions.map((discussion) => [discussion.uuid, discussion.first_message.body])).toEqual([[about.uuid, 'Why not Food?']]);
    expect((await list()).runs).toMatchObject([{ uuid: run.uuid, record_count: 0, open_questions: 1 }]);

    // A later run that names one again leaves it with the run that raised it.
    const next = await log(penny, { conversations: [asked.uuid] });
    expect(next.questions).toEqual([]);
    expect((await read(run)).questions).toHaveLength(2);
  });

  it('a discussion about a run waits on the agent that ran it, unless it is for a person', async () => {
    const run = await log(bot);
    expect(waiting(await start(ana, 'Why?'))).toEqual(['Penny']);
    const about = await start(ana, 'Why this one?', { run_uuid: run.uuid });
    expect(waiting(about)).toEqual(['Ledger bot']);
    const inbox = await call(bot, 'get', '/api/conversations/inbox', chatInboxResponseSchema);
    expect(inbox.inbox).toMatchObject([{ uuid: about.uuid, run: { uuid: run.uuid } }]);
    const between = await start(ana, '@Josh does this look right?', { run_uuid: run.uuid });
    expect(waiting(between)).toEqual(['Josh Kay']);
    const reply = await call({ id: tenant.userId }, 'post', `/api/conversations/${between.uuid}/messages`, conversationDetailSchema, { body: 'It does.' });
    expect(waiting(reply)).toEqual(['Ana Kay']);
  });

  it('lists the latest first, those with an open question, and those that list a record', async () => {
    const shell = await spend('SHELL', gas.id);
    const first = await log(penny, { title: 'First', records: [{ type: 'transaction', uuid: shell.uuid }] });
    const asked = await start(bot, 'Which?', { kind: 'question' });
    const second = await log(bot, { title: 'Second', conversations: [asked.uuid] });
    const titles = async (query = '') => {
      const { runs, total } = await list(query);
      return [runs.map((run) => run.title), total];
    };
    expect(await titles()).toEqual([['Second', 'First'], 2]);
    expect(await titles('?limit=1&page=2')).toEqual([['First'], 2]);
    expect(await titles('?open_questions=true')).toEqual([['Second'], 1]);
    expect(await titles(`?record_type=transaction&record_uuid=${shell.uuid}`)).toEqual([['First'], 1]);
    expect(await titles(`?record_type=transaction&record_uuid=${first.uuid}`)).toEqual([[], 0]);
    expect((await send(ana, 'get', '/api/agent-runs?record_type=transaction')).status).toBe(400);
    await send(ana, 'put', `/api/conversations/${asked.uuid}/closed`, { closed: true });
    expect(await titles('?open_questions=true')).toEqual([[], 0]);
    expect((await read(second)).questions).toHaveLength(1);
  });

  it('logs the same key once, from the same agent, sent twice at once too', async () => {
    const [one, two] = await Promise.all([log(penny, { idempotency_key: 'daily' }), log(penny, { idempotency_key: 'daily', title: 'Again' })]);
    expect(two.uuid).toBe(one.uuid);
    expect((await log(bot, { idempotency_key: 'daily' })).uuid).not.toBe(one.uuid);
    expect((await list()).total).toBe(2);
  });

  it('refuses what it can’t log, and logs nothing then', async () => {
    const shell = await spend('SHELL', gas.id);
    const theirs = await start(bot, 'Mine?', { kind: 'question' });
    const refusal = async (body: object, who: Who = penny) => {
      const res = await send(who, 'post', '/api/agent-runs', { title: 'T', summary: 'S', ...body });
      return [res.status, res.body.code, res.body.field];
    };
    const nowhere = '019a3b2c-1d2e-7f00-8a00-000000000001';
    expect(await refusal({}, ana)).toEqual([403, 'AGENT_ONLY', undefined]);
    expect(await refusal({ records: [{ type: 'account', uuid: shell.uuid }] })).toEqual([400, 'INVALID_REFERENCE', 'records']);
    expect(await refusal({ conversations: [nowhere] })).toEqual([400, 'INVALID_REFERENCE', 'conversations']);
    expect(await refusal({ conversations: [theirs.uuid] })).toEqual([400, 'CONVERSATION_NOT_RAISED', 'conversations']);
    const twice = { type: 'transaction', uuid: shell.uuid };
    expect((await refusal({ records: [twice, { ...twice, uuid: shell.uuid.toUpperCase() }] }))[0]).toBe(400);
    expect((await refusal({ title: ' ' }))[0]).toBe(400);
    expect((await send(ana, 'post', '/api/conversations', { body: 'x', run_uuid: nowhere })).body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'run_uuid' });
    // What a run did is logged, not posted.
    const posted = await send(penny, 'post', '/api/conversations', { body: 'Filed 3.', kind: 'summary' });
    expect([posted.status, JSON.stringify(posted.body)]).toEqual([400, expect.stringContaining('log_run')]);
    expect((await send(ana, 'get', `/api/agent-runs/${nowhere}`)).status).toBe(404);
    expect((await list()).total).toBe(0);
  });
});
