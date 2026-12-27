import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  AGENT_TURNS_MAX,
  agentSchema,
  chatDirectorySchema,
  chatInboxResponseSchema,
  conversationCountsSchema,
  conversationDetailSchema,
  conversationListResponseSchema,
  linkedRecordsResponseSchema,
  type ChatInbox,
  type ConversationDetail,
  type ConversationList,
} from '@nuggets/shared';
import type { ZodType } from 'zod';
import { createAgentRoutes, createConversationRoutes } from '../conversations.js';
import { mintPersonalAccessToken } from '../../services/personalAccessTokens.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Agent Chat through its routes: who a message waits on, which agent answers one that names
 * nobody, what closes and reopens a conversation, and the ledger's agents. A request acts as the
 * person in `x-user`, or as the agent of the token in `x-pat`.
 */
describe('Agent Chat', () => {
  let app: Express;
  let tenant: TestTenant;
  let josh: { id: number; uuid: string };
  let ana: { id: number; uuid: string };
  let transaction: { id: number; uuid: string };
  let isAdmin = false;
  type AgentToken = { pat: number; agent: string; tokenUuid: string };
  let penny: AgentToken;
  let tenantBot: AgentToken;

  const rowsOf = async <T,>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows as T[];
  const one = async <T,>(text: string, params: unknown[] = []) => (await rowsOf<T>(text, params))[0]!;

  const mint = async (userId: number, label?: string): Promise<AgentToken> => {
    const minted = await mintPersonalAccessToken({ userId, email: 'x@example.com' }, { tenantId: tenant.tenantId, label, level: 2, expiresIn: '30d' });
    const row = await one<{ pat: number; agent: string }>(
      'SELECT p.id AS pat, a.uuid AS agent FROM personal_access_tokens p JOIN agents a ON a.id = p.agent_id WHERE p.uuid = $1',
      [minted.uuid]
    );
    return { ...row, tokenUuid: minted.uuid };
  };

  type Who = { id: number } | AgentToken;
  const as = (who: Who) => ({
    send: async (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => {
      const req = request(app)[method](path);
      if ('pat' in who) req.set('x-pat', String(who.pat));
      else req.set('x-user', String(who.id));
      return body === undefined ? req : req.send(body);
    },
  });
  const call = async <T,>(who: Who, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, schema?: ZodType<T>): Promise<T> => {
    const res = await as(who).send(method, path, body);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    // Strict: an answer has exactly what its schema names.
    if (schema) expect(schema.parse(res.body)).toEqual(res.body);
    return res.body as T;
  };
  const start = (who: Who, body: string, more: object = {}) => call<ConversationDetail>(who, 'post', '/api/conversations', { body, ...more }, conversationDetailSchema);
  const reply = (who: Who, to: { uuid: string }, body: string, more: object = {}) =>
    call<ConversationDetail>(who, 'post', `/api/conversations/${to.uuid}/messages`, { body, ...more }, conversationDetailSchema);
  const read = (who: Who, of: { uuid: string }) => call<ConversationDetail>(who, 'get', `/api/conversations/${of.uuid}`, undefined, conversationDetailSchema);
  const inbox = async (agent: AgentToken) => call<ChatInbox>(agent, 'get', '/api/conversations/inbox', undefined, chatInboxResponseSchema);
  const inboxUuids = async (agent: AgentToken) => (await inbox(agent)).inbox.map((item) => item.uuid);
  const list = (who: Who, query = '') => call<ConversationList>(who, 'get', `/api/conversations${query}`, undefined, conversationListResponseSchema);
  const waiting = (conversation: ConversationDetail) => conversation.waiting.map((wait) => `${wait.party?.name ?? 'anyone'}: ${wait.reason}`);
  const react = (who: Who, conversation: ConversationDetail, index: number, emoji: string, remove = false) =>
    call<ConversationDetail>(who, 'post', `/api/conversations/${conversation.uuid}/reactions`, { message_uuid: conversation.messages[index]!.uuid, emoji, remove }, conversationDetailSchema);
  const close = (who: Who, conversation: { uuid: string }, closed = true) => as(who).send('put', `/api/conversations/${conversation.uuid}/closed`, { closed });

  beforeAll(async () => {
    tenant = await createTestTenant('Agent Chat');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const incoming = req as unknown as { user: { userId: number }; patId?: number; tenant: object };
      if (req.headers['x-user']) incoming.user = { ...incoming.user, userId: Number(req.headers['x-user']) };
      if (req.headers['x-pat']) incoming.patId = Number(req.headers['x-pat']);
      incoming.tenant = { id: tenant.tenantId, isAdmin };
      next();
    });
    app.use('/api/conversations', createConversationRoutes());
    app.use('/api/agents', createAgentRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    josh = await one("UPDATE users SET first_name = 'Josh', last_name = 'Kay' WHERE id = $1 RETURNING id, uuid", [tenant.userId]);
    ana = await one(
      `INSERT INTO users (email, password_hash, first_name, last_name) VALUES ('ana-' || uuidv7() || '@example.com', 'x', 'Ana', 'Kay') RETURNING id, uuid`
    );
    await tenant.pool.query('INSERT INTO tenant_users (tenant_id, user_id) VALUES ($1, $2)', [tenant.tenantId, ana.id]);
    const account = await one<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`);
    transaction = await one(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -84.12, '2026-12-01', 'expense', 'AMZN MKTP') RETURNING id, uuid`,
      [account.id]
    );
    penny = await mint(josh.id, 'Penny');
    tenantBot = await mint(ana.id, 'Ledger bot');
  });

  beforeEach(async () => {
    await tenant.pool.query('DELETE FROM conversations');
    isAdmin = false;
  });

  afterAll(async () => {
    await tenant?.pool.query('DELETE FROM personal_access_tokens WHERE tenant_id = $1', [tenant.tenantId]);
    await tenant?.pool.query('DELETE FROM tenant_users WHERE user_id = $1', [ana?.id]);
    await tenant?.cleanup();
  });

  describe('who a message waits on', () => {
    it("an agent's question that names nobody waits on anyone, until a person answers it", async () => {
      const asked = await start(penny, 'Which budget is this order for?', {
        kind: 'question',
        topic: 'Amazon order',
        links: [{ type: 'transaction', uuid: transaction.uuid }],
        cards: [{ title: 'Order 112-01', date: '2026-12-01', items: [{ name: 'Desk lamp', quantity: 2, amount: '42.06', transaction_uuid: transaction.uuid }], totals: [{ label: 'Total', amount: 84.12 }] }],
      });
      expect(waiting(asked)).toEqual(['anyone: question']);
      expect(asked.messages[0]).toMatchObject({
        author: { type: 'agent', name: 'Penny', on_behalf_of: 'Josh Kay' },
        typed_by_member: false,
        links: [{ type: 'transaction', uuid: transaction.uuid, label: 'AMZN MKTP' }],
      });
      expect(asked.messages[0]!.cards[0]).toMatchObject({ title: 'Order 112-01', items: [{ name: 'Desk lamp' }] });
      for (const person of [josh, ana]) {
        expect((await read(person, asked)).waiting_on_me).toBe(true);
        expect(await call(person, 'get', '/api/conversations/counts', undefined, conversationCountsSchema)).toEqual({ open: 1, waiting: 1 });
      }

      const answered = await reply(ana, asked, 'Home office.');
      expect(waiting(answered)).toEqual(['Penny: message']);
      expect(answered.messages[1]).toMatchObject({ typed_by_member: true, mine: true, author: { type: 'person', name: 'Ana Kay', uuid: ana.uuid } });
      expect((await read(josh, asked)).waiting_on_me).toBe(false);

      const { inbox: items, agent } = await inbox(penny);
      expect(agent).toMatchObject({ uuid: penny.agent, name: 'Penny', on_behalf_of: 'Josh Kay' });
      expect(items.map((item) => [item.uuid, item.reason, item.messages.map((message) => message.body)])).toEqual([
        [asked.uuid, 'message', ['Which budget is this order for?', 'Home office.']],
      ]);
      expect(await inboxUuids(tenantBot)).toEqual([]);

      await reply(penny, asked, 'Filed under Home office.', { kind: 'summary' });
      expect(await inboxUuids(penny)).toEqual([]);
      expect(waiting(await read(josh, asked))).toEqual([]);
    });

    it('an @name waits on that person or agent alone, by full name or a first name only one has', async () => {
      const toAna = await start(penny, 'Is this yours, @Ana?');
      expect(waiting(toAna)).toEqual(['Ana Kay: mention']);
      expect((await read(ana, toAna)).waiting_on_me).toBe(true);
      expect((await read(josh, toAna)).waiting_on_me).toBe(false);

      const toBot = await start(josh, '@Ledger bot please check @Penny’s last batch');
      expect(waiting(toBot).sort()).toEqual(['Ledger bot: mention', 'Penny: mention']);
      expect(await inboxUuids(tenantBot)).toEqual([toBot.uuid]);
      const written = await reply(tenantBot, toBot, '@Penny two rows look doubled.');
      expect(waiting(written)).toEqual(['Penny: mention']);
      // Not an address, and nobody's name: no wait but the agent already in it.
      expect(waiting(await start(josh, 'mail me@ana.example or ask @Nobody'))).toEqual(['Penny: message']);
    });

    it("a person's message that names nobody goes to one agent: the latest in the conversation, else the default", async () => {
      const open = await start(josh, 'Anything odd this week?');
      expect(waiting(open)).toEqual(['Penny: message']); // the ledger's first agent is its default
      const botThread = await start(tenantBot, 'Three transactions look odd.', { kind: 'heads_up' });
      expect(waiting(botThread)).toEqual([]);
      expect(waiting(await reply(ana, botThread, 'Which three?'))).toEqual(['Ledger bot: message']);

      await call(ana, 'put', `/api/agents/${tenantBot.agent}`, { is_default: true }, agentSchema);
      expect(waiting(await start(josh, 'And now?'))).toEqual(['Ledger bot: message']);
      await call(josh, 'put', `/api/agents/${penny.agent}`, { is_default: true }, agentSchema);
      expect((await call<{ name: string; is_default: boolean }[]>(josh, 'get', '/api/agents')).filter((agent) => agent.is_default).map((agent) => agent.name)).toEqual(['Penny']);
    });

    it('a conversation people started among themselves stays among them', async () => {
      const chat = await start(josh, '@Ana did you book the flights?');
      expect(waiting(await reply(ana, chat, 'Yes, on the blue card.'))).toEqual(['Josh Kay: message']);
      expect(waiting(await reply(josh, chat, 'Thanks'))).toEqual(['Ana Kay: message']);
      expect(await inboxUuids(penny)).toEqual([]);
    });

    it("a reaction answers what asked for one, and a person's on an agent's message goes to that agent", async () => {
      const asked = await start(penny, 'Shall I file these as Groceries?', { kind: 'question' });
      const agreed = await react(josh, asked, 0, '👍');
      expect(agreed.messages[0]!.reactions).toEqual([{ emoji: '👍', mine: true, by: [expect.objectContaining({ name: 'Josh Kay' })] }]);
      expect(waiting(agreed)).toEqual(['Penny: reaction']);
      expect((await inbox(penny)).inbox[0]).toMatchObject({ reason: 'reaction', messages: [{ reactions: [{ emoji: '👍' }] }] });
      // Again is no second reaction, and taking it off leaves the agent nothing to see.
      expect((await react(josh, asked, 0, '👍')).messages[0]!.reactions[0]!.by).toHaveLength(1);
      const off = await react(josh, asked, 0, '👍', true);
      expect(off.messages[0]!.reactions).toEqual([]);
      expect(waiting(off)).toEqual([]);
      expect((await as(josh).send('post', `/api/conversations/${asked.uuid}/reactions`, { message_uuid: asked.messages[0]!.uuid, emoji: 'ok' })).status).toBe(400);
    });

    it('an agent that says how far it read keeps what came after in its inbox', async () => {
      const chat = await start(josh, 'First');
      const { last_seq } = (await inbox(penny)).inbox[0]!;
      await reply(josh, chat, 'Second, sent while it worked');
      await reply(josh, chat, 'Third');
      await reply(penny, chat, 'About the first', { seen_seq: last_seq });
      const [left] = (await inbox(penny)).inbox;
      expect(left!.messages.map((message) => message.body)).toEqual(['First', 'Second, sent while it worked', 'Third', 'About the first']);
      const early = await as(penny).send('put', `/api/conversations/${chat.uuid}/closed`, { closed: true, seen_seq: last_seq });
      expect([early.status, early.body.code]).toEqual([409, 'CONVERSATION_MOVED_ON']);
      await call(penny, 'post', `/api/conversations/${chat.uuid}/handled`, { seen_seq: (await read(penny, chat)).last_seq });
      expect(await inboxUuids(penny)).toEqual([]);
    });

    it("shows an agent each of its messages a person reacted to since, however old", async () => {
      const chat = await start(penny, 'One');
      for (const body of ['Two', 'Three']) await reply(penny, chat, body);
      const now = await read(josh, chat);
      await react(josh, now, 0, '👍');
      await react(josh, now, 1, '👎');
      const shown = async () => (await inbox(penny)).inbox.flatMap((item) => item.messages.map((message) => message.body));
      expect(await shown()).toEqual(['One', 'Two', 'Three']);
      await react(josh, now, 0, '👍', true);
      expect(await shown()).toEqual(['One', 'Two', 'Three']);
      await react(josh, now, 1, '👎', true);
      expect(await shown()).toEqual([]);
    });

    it("a person's answer to what they saw leaves what was asked since waiting", async () => {
      const chat = await start(penny, 'First?', { kind: 'question' });
      await reply(penny, chat, 'Second?', { kind: 'question' });
      const handled = await call<ConversationDetail>(josh, 'post', `/api/conversations/${chat.uuid}/handled`, { seen_seq: chat.last_seq });
      expect(waiting(handled)).toEqual(['anyone: question']);
      expect(waiting(await call<ConversationDetail>(josh, 'post', `/api/conversations/${chat.uuid}/handled`, { seen_seq: handled.last_seq }))).toEqual([]);
    });

    it('a message that names nobody goes past a default agent whose token may only read, unless it is raised', async () => {
      const level = (now: number, raised: number | null) =>
        tenant.pool.query("UPDATE personal_access_tokens SET access_level = $2, raised_level = $3::smallint, raised_until = CASE WHEN $3::smallint IS NOT NULL THEN now() + interval '1 hour' END WHERE id = $1", [penny.pat, now, raised]);
      try {
        await level(1, null);
        expect(waiting(await start(josh, 'Anyone there?'))).toEqual(['Ledger bot: message']);
        await level(0, 2);
        expect(waiting(await start(josh, 'Anyone there?'))).toEqual(['Penny: message']);
      } finally {
        await level(2, null);
      }
    });

    it('a message that names nobody goes to an agent that can connect before the default that no longer can', async () => {
      const revoked = (on: boolean) => tenant.pool.query('UPDATE personal_access_tokens SET revoked_at = CASE WHEN $2 THEN now() END WHERE id = $1', [penny.pat, on]);
      const chat = await start(josh, '@Penny hello');
      await revoked(true);
      try {
        expect(waiting(await start(josh, 'Anyone there?'))).toEqual(['Ledger bot: message']);
        expect(waiting(await reply(josh, chat, 'Still there?'))).toContain('Ledger bot: message');
        // Among people too, once an agent took part.
        const toAna = await start(tenantBot, '@Ana is this yours?');
        await tenant.pool.query('UPDATE personal_access_tokens SET revoked_at = NULL WHERE id = $1', [penny.pat]);
        await tenant.pool.query('UPDATE personal_access_tokens SET revoked_at = now() WHERE uuid = $1', [tenantBot.tokenUuid]);
        expect(waiting(await reply(ana, toAna, 'Yes, file it please'))).toEqual(['Penny: message']);
      } finally {
        await tenant.pool.query('UPDATE personal_access_tokens SET revoked_at = NULL WHERE uuid = $1', [tenantBot.tokenUuid]);
        await revoked(false);
      }
      expect(waiting(await start(josh, 'Anyone there?'))).toEqual(['Penny: message']);
    });

    it('an @name of two members with one name is the one the list tells apart', async () => {
      const added = await rowsOf<{ id: number; uuid: string }>(
        `INSERT INTO users (email, password_hash) SELECT 'm-' || uuidv7() || '@example.com', 'x' FROM generate_series(1, 2) RETURNING id, uuid`
      );
      const ids = added.map((row) => row.id);
      try {
        await tenant.pool.query('INSERT INTO tenant_users (tenant_id, user_id) SELECT $1, unnest($2::int[])', [tenant.tenantId, ids]);
        const { people } = await call(josh, 'get', '/api/conversations/people', undefined, chatDirectorySchema);
        const second = people.find((person) => person.name === 'Member 2')!;
        expect(people.find((person) => person.name === 'Member')?.uuid).not.toBe(second.uuid);
        const asked = await start(josh, '@Member 2 is this yours?');
        expect(asked.messages[0]!.mentions.map((mention) => mention.uuid)).toEqual([second.uuid]);
      } finally {
        await tenant.pool.query('DELETE FROM conversations');
        await tenant.pool.query('DELETE FROM tenant_users WHERE user_id = ANY ($1::int[])', [ids]);
      }
    });

    it('an @name is found inside markup and accents, never in an email or a web address', async () => {
      const waits = async (body: string) => waiting(await start(penny, body));
      for (const written of ['**@Ana** look', '_@Ana Kay_', '`@Ana`', '—@Ana', '¿@Ana?', '>@Ana', '|@Ana|', '@Ana the İstanbul hotel', '(@Ana)', 'Thanks.@Ana', 'and/@Ana']) expect(await waits(written), written).toEqual(['Ana Kay: mention']);
      for (const written of ['bills@Ana.example', 'first.last@Ana', 'https://medium.com/@ana/x', 'medium.com/@Ana/x', '@Anabel']) expect(await waits(written), written).toEqual([]);
      expect((await start(penny, 'cut\ud83d', { cards: [{ title: 'cut\ud83d' }] })).messages[0]!.cards[0]!.title).toBe('cut\ufffd');
      const far = await start(josh, 'Hello');
      expect((await as(josh).send('post', `/api/conversations/${far.uuid}/handled`, { seen_seq: 2 ** 31 })).status).toBe(400);
    });

    it('what waited on someone who has left waits on anyone', async () => {
      const gone = await one<{ id: number }>(`INSERT INTO users (email, password_hash, first_name) VALUES ('g-' || uuidv7() || '@example.com', 'x', 'Gone') RETURNING id`);
      await tenant.pool.query('INSERT INTO tenant_users (tenant_id, user_id) VALUES ($1, $2)', [tenant.tenantId, gone.id]);
      const asked = await start(penny, '@Gone is this yours?', { kind: 'question' });
      expect(waiting(asked)).toEqual(['Gone: question']);
      const among = await start(josh, '@Ana and @Gone, dinner?');
      await tenant.pool.query('DELETE FROM tenant_users WHERE user_id = $1', [gone.id]);
      const left = await read(josh, asked);
      expect([waiting(left), left.waiting_on_me]).toEqual([['anyone: question'], true]);
      await call(josh, 'post', `/api/conversations/${asked.uuid}/handled`, {});
      expect(waiting(await read(josh, asked))).toEqual([]);
      // Nor does a message to the people of a conversation wait on them any more, and so on its own author.
      expect(waiting(await reply(josh, among, 'Seven, then'))).toEqual(['Ana Kay: message']);
    });

    it("a reaction answers what the message's author asked, and nobody else's question", async () => {
      const asked = await start(penny, 'Which budget?', { kind: 'question' });
      const filed = await reply(tenantBot, asked, 'I filed three.');
      expect(waiting(await react(josh, filed, 1, '👍'))).toContain('anyone: question');
      expect(waiting(await react(josh, filed, 0, '👍'))).not.toContain('anyone: question');
    });

    it("an agent's reaction leaves a person's later one in its inbox", async () => {
      const asked = await start(penny, 'Shall I delete these?', { kind: 'question' });
      const answered = await reply(josh, asked, 'Let me look');
      await react(josh, answered, 0, '👎');
      await react(penny, answered, 1, '👍');
      expect((await inbox(penny)).inbox.map((item) => item.reason)).toEqual(['reaction']);
      // Its own on the message reacted to says it saw them.
      await react(penny, answered, 0, '👀');
      expect(await inboxUuids(penny)).toEqual([]);
      // A reaction taken back leaves nothing to see, whatever older ones are still there.
      const again = await react(ana, answered, 0, '❌');
      expect(await inboxUuids(penny)).toEqual([asked.uuid]);
      await react(ana, again, 0, '❌', true);
      expect(await inboxUuids(penny)).toEqual([]);
    });

    it("a person closing one where agents had their turns ends their own talk, and leaves them what a person asked", async () => {
      const chat = await start(josh, '@Penny file the lamp');
      for (let turn = 1; turn <= AGENT_TURNS_MAX; turn++) await reply(tenantBot, chat, turn === AGENT_TURNS_MAX ? '@Penny over to you' : 'Working');
      expect((await close(tenantBot, chat)).body.code).toBe('CONVERSATION_WAITING');
      expect(await inboxUuids(penny)).toEqual([]);
      await close(josh, chat);
      expect((await inbox(penny)).inbox.map((item) => item.reason)).toEqual(['mention']);
      // It can be answered: nothing is left in an inbox its agent can't clear.
      expect((await reply(penny, chat, 'Filed.')).closed_at).not.toBeNull();
      expect(await inboxUuids(penny)).toEqual([]);
    });

    it(`stops agents after ${AGENT_TURNS_MAX} messages in a row until a person writes`, async () => {
      const chat = await start(penny, '@Ledger bot can you look?');
      for (let turn = 2; turn <= AGENT_TURNS_MAX; turn++) await reply(turn % 2 === 0 ? tenantBot : penny, chat, turn % 2 === 0 ? '@Penny look at what?' : '@Ledger bot at this');
      const paused = await read(josh, chat);
      expect(waiting(paused)).toContain('anyone: agents_paused');
      expect(await inboxUuids(penny)).toEqual([]);
      const refused = await as(penny).send('post', `/api/conversations/${chat.uuid}/messages`, { body: 'One more' });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('AGENTS_PAUSED');
      // A thumbs up isn't a person writing.
      expect(waiting(await react(josh, paused, 0, '👍'))).toContain('anyone: agents_paused');
      // Nor is saying it is handled: the agents would only be refused.
      expect(waiting(await call(josh, 'post', `/api/conversations/${chat.uuid}/handled`, {}))).toContain('anyone: agents_paused');
      await close(josh, chat);
      // What they still asked each other is over; Penny has the thumbs up to see.
      expect((await inbox(penny)).inbox.map((item) => item.reason)).toEqual(['reaction']);
      expect(await inboxUuids(tenantBot)).toEqual([]);
      await reply(josh, chat, '@Penny go on');
      expect(await inboxUuids(penny)).toEqual([chat.uuid]);
      await reply(penny, chat, 'Going on');
    });
  });

  it("an agent's waiting list is its inbox: a closed conversation it has yet to read is there, a paused one is not", async () => {
    const mine = async () => [(await list(penny, '?view=waiting')).conversations.map((row) => row.uuid).sort(), (await inboxUuids(penny)).sort()];
    const closed = await start(josh, '@Penny thanks, that is all');
    await close(josh, closed);
    expect(await mine()).toEqual([[closed.uuid], [closed.uuid]]);
    expect((await read(penny, closed)).waiting_on_me).toBe(true);
    expect((await call(penny, 'get', '/api/conversations/counts', undefined, conversationCountsSchema)).waiting).toBe(1);
    const paused = await start(tenantBot, '@Penny over to you');
    for (let turn = 1; turn < AGENT_TURNS_MAX; turn += 1) await reply(tenantBot, paused, '@Penny again');
    expect(await mine()).toEqual([[closed.uuid], [closed.uuid]]);
    expect((await read(penny, paused)).waiting_on_me).toBe(false);
  });

  it('keeps how a message named someone, so a rename since still marks it', async () => {
    const asked = await start(josh, '@Ana and @Ana Kay, the flights?');
    await tenant.pool.query("UPDATE users SET first_name = 'Anna' WHERE id = $1", [ana.id]);
    try {
      expect((await read(josh, asked)).messages[0]!.mentions).toMatchObject([{ uuid: ana.uuid, name: 'Anna Kay', written_as: 'Ana Kay' }]);
    } finally {
      await tenant.pool.query("UPDATE users SET first_name = 'Ana' WHERE id = $1", [ana.id]);
    }
  });

  it("links the transactions a card's items name, and refuses one that isn't there", async () => {
    const card = (uuid: string) => ({ cards: [{ title: 'Order', items: [{ name: 'Lamp', transaction_uuid: uuid }] }] });
    expect((await start(penny, 'Done', card(transaction.uuid))).messages[0]!.links).toEqual([{ type: 'transaction', uuid: transaction.uuid, label: 'AMZN MKTP' }]);
    const refused = await as(penny).send('post', '/api/conversations', { body: 'Done', ...card('00000000-0000-7000-8000-000000000000') });
    expect([refused.status, refused.body.code]).toEqual([400, 'INVALID_REFERENCE']);
  });

  describe('closing', () => {
    it('ends what waits on people, keeps what waits on an agent, and a person writing opens it again', async () => {
      const chat = await start(penny, 'Which card?', { kind: 'question' });
      await reply(josh, chat, 'The blue one');
      const closed = await close(josh, chat);
      expect(closed.body).toMatchObject({ closed_by: { name: 'Josh Kay' }, waiting_on_me: false });
      expect((await list(josh)).total).toBe(0);
      expect((await list(josh, '?view=closed')).conversations.map((row) => row.uuid)).toEqual([chat.uuid]);
      expect(await inboxUuids(penny)).toEqual([chat.uuid]);
      // An agent's last word leaves it closed; its question, or a person, opens it.
      expect((await reply(penny, chat, 'Done.')).closed_at).not.toBeNull();
      expect((await reply(ana, chat, 'Wait')).closed_at).toBeNull();
      await close(penny, chat);
      expect((await reply(penny, chat, 'One thing?', { kind: 'question' })).closed_at).toBeNull();
    });

    it("is refused to an agent over someone else's question, though it asked the same person since", async () => {
      const toAna = await start(josh, '@Ana did you pay the plumber?');
      await reply(penny, toAna, '@Ana I see a 200 payment');
      expect((await close(penny, toAna)).body.code).toBe('CONVERSATION_WAITING');
      const open = await start(tenantBot, 'Which budget?', { kind: 'question' });
      await reply(penny, open, 'And which account?', { kind: 'question' });
      expect((await close(penny, open)).body.code).toBe('CONVERSATION_WAITING');
    });

    it('is refused to an agent while someone else waits on a person', async () => {
      const chat = await start(tenantBot, 'Is this right?', { kind: 'question' });
      const refused = await close(penny, chat);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('CONVERSATION_WAITING');
      expect((await close(tenantBot, chat)).status).toBe(200);
      expect((await close(ana, chat, false)).body.closed_at).toBeNull();
    });
  });

  it('posts an idempotency key once, and refuses it in another conversation', async () => {
    const first = await start(penny, 'Imported 12.', { idempotency_key: 'run-1' });
    expect((await start(penny, 'Imported 12.', { idempotency_key: 'run-1' })).uuid).toBe(first.uuid);
    await reply(penny, first, 'And one more', { idempotency_key: 'run-1-b' });
    expect((await reply(penny, first, 'And one more', { idempotency_key: 'run-1-b' })).messages).toHaveLength(2);
    const other = await start(penny, 'Other');
    expect((await as(penny).send('post', `/api/conversations/${other.uuid}/messages`, { body: 'x', idempotency_key: 'run-1' })).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const both = await Promise.all([1, 2].map(() => start(penny, 'At once', { idempotency_key: 'run-2' })));
    expect(both[0]!.uuid).toBe(both[1]!.uuid);
  });

  it('links records, sent or pasted as a page of the app, and keeps the name of one deleted', async () => {
    const merchant = await one<{ id: number; uuid: string }>(`INSERT INTO merchants (name) VALUES ('Corner shop') RETURNING id, uuid`);
    const body = `See https://money.example/transactions/${transaction.uuid}, and https://money.example/settings/merchants/${merchant.uuid}/view. Not https://money.example/transactions/00000000-0000-7000-8000-000000000000`;
    const chat = await start(josh, body);
    expect(chat.messages[0]!.links.map((link) => [link.type, link.label])).toEqual([['transaction', 'AMZN MKTP'], ['merchant', 'Corner shop']]);
    expect((await list(ana, `?record_type=transaction&record_uuid=${transaction.uuid}`)).conversations.map((row) => row.uuid)).toEqual([chat.uuid]);
    await tenant.pool.query('DELETE FROM merchants WHERE id = $1', [merchant.id]);
    expect((await read(ana, chat)).messages[0]!.links[1]).toEqual({ type: 'merchant', uuid: null, label: 'Corner shop' });
    const missing = await as(josh).send('post', '/api/conversations', { body: 'x', links: [{ type: 'merchant', uuid: merchant.uuid }] });
    expect(missing.body.code).toBe('INVALID_REFERENCE');
    expect((await list(ana)).total).toBe(1);
  });

  it('says which transactions the open conversations link to, the latest one first', async () => {
    const links = [{ type: 'transaction', uuid: transaction.uuid }];
    const linked = async () => (await call(ana, 'get', '/api/conversations/linked?record_type=transaction', undefined, linkedRecordsResponseSchema)).linked;
    const first = await start(josh, 'Whose is this?', { links });
    expect(await linked()).toEqual([{ record_uuid: transaction.uuid, conversation_uuid: first.uuid, open: 1, from_agent: false }]);
    // Linked in a reply, and twice in one conversation: one record, counted by conversation.
    const second = await start(josh, 'About yesterday');
    await reply(penny, second, 'This one?', { links });
    await reply(penny, second, 'Or this?', { links });
    expect(await linked()).toEqual([{ record_uuid: transaction.uuid, conversation_uuid: second.uuid, open: 2, from_agent: true }]);
    await close(josh, second);
    expect(await linked()).toEqual([{ record_uuid: transaction.uuid, conversation_uuid: first.uuid, open: 1, from_agent: false }]);
    expect(await call(ana, 'get', '/api/conversations/linked?record_type=account')).toEqual({ linked: [] });
  });

  it('lists by view, by person or agent, and by words, the latest first', async () => {
    const lamp = await start(penny, 'Desk lamp: which budget?', { kind: 'question', topic: 'Lamp 100%' });
    const flights = await start(josh, '@Ana the flights');
    expect((await list(ana)).conversations.map((row) => row.uuid)).toEqual([flights.uuid, lamp.uuid]);
    await reply(ana, lamp, 'Home');
    const { conversations } = await list(josh, '?view=all&limit=1');
    expect(conversations).toMatchObject([{ uuid: lamp.uuid, reply_count: 1 }]);
    expect((await list(josh, `?with=${penny.agent}`)).conversations.map((row) => row.uuid)).toEqual([lamp.uuid]);
    expect((await list(josh, `?with=${ana.uuid}`)).total).toBe(2);
    expect((await list(josh, '?with=00000000-0000-7000-8000-000000000000')).total).toBe(0);
    expect((await list(josh, '?view=waiting')).total).toBe(0);
    expect((await list(ana, '?view=waiting')).conversations.map((row) => row.uuid)).toEqual([flights.uuid]);
    expect((await list(josh, '?search=100%25')).conversations.map((row) => row.uuid)).toEqual([lamp.uuid]);
    expect((await list(josh, '?search=100_')).total).toBe(0);
    expect((await as(josh).send('get', '/api/conversations?record_type=account')).status).toBe(400);
  });

  it('is an inbox for agents only, and refuses a token whose agent is gone', async () => {
    expect((await as(josh).send('get', '/api/conversations/inbox')).body.code).toBe('AGENT_ONLY');
    expect((await as(penny).send('get', '/api/conversations/00000000-0000-7000-8000-000000000000')).status).toBe(404);
    const directory = await call(josh, 'get', '/api/conversations/people', undefined, chatDirectorySchema);
    expect(directory.people.map((person) => [person.name, person.me])).toEqual([['Ana Kay', false], ['Josh Kay', true]]);
    expect(directory.agents.map((agent) => agent.name)).toEqual(['Penny', 'Ledger bot']);
  });

  describe('the agents', () => {
    it("a new token of one's own agent's name is that agent; another person's is refused", async () => {
      const again = await mint(josh.id, 'penny');
      expect(again.agent).toBe(penny.agent);
      await expect(mint(ana.id, 'Penny')).rejects.toMatchObject({ code: 'AGENT_NAME_TAKEN' });
      expect(await rowsOf(`SELECT 1 FROM personal_access_tokens WHERE user_id = $1 AND label = 'Penny'`, [ana.id])).toEqual([]);
    });

    it("can't take a person's name, which an @ would then mean", async () => {
      await expect(mint(josh.id, 'ana kay')).rejects.toMatchObject({ code: 'AGENT_NAME_TAKEN' });
      const renamed = await as(josh).send('put', `/api/agents/${penny.agent}`, { name: 'Josh Kay' });
      expect([renamed.status, renamed.body.code]).toEqual([409, 'AGENT_NAME_TAKEN']);
    });

    it("are named by their token's label, which is the agent's name whatever was typed", async () => {
      const labelOf = async (token: AgentToken) => (await one<{ label: string }>('SELECT label FROM personal_access_tokens WHERE uuid = $1', [token.tokenUuid])).label;
      const [hers, his] = [await mint(ana.id), await mint(josh.id)];
      expect([await labelOf(hers), await labelOf(his)]).toEqual(['mcp', 'mcp 2']);
      await expect(mint(josh.id, 'mcp')).rejects.toMatchObject({ code: 'AGENT_NAME_TAKEN' });
      expect(await labelOf(await mint(josh.id, 'x'.repeat(80)))).toBe('x'.repeat(60));
      await tenant.pool.query("DELETE FROM personal_access_tokens WHERE tenant_id = $1 AND label ~ '^(mcp|x+)'", [tenant.tenantId]);
      await tenant.pool.query("DELETE FROM agents WHERE name ~ '^(mcp|x+)'");
    });

    it('are changed by whose they are or a ledger admin, and a rename renames their tokens', async () => {
      const path = `/api/agents/${tenantBot.agent}`;
      expect((await as(josh).send('put', path, { name: 'Mine now' })).status).toBe(403);
      isAdmin = true;
      expect(await call(josh, 'put', path, { purpose: ' Reconciles ', icon: '🧮' }, agentSchema)).toMatchObject({ purpose: 'Reconciles', icon: '🧮', connected: true });
      isAdmin = false;
      expect((await as(ana).send('put', path, { name: 'PENNY' })).body.code).toBe('AGENT_NAME_TAKEN');
      await call(ana, 'put', path, { name: 'Counter' }, agentSchema);
      expect((await one<{ label: string }>('SELECT label FROM personal_access_tokens WHERE uuid = $1', [tenantBot.tokenUuid])).label).toBe('Counter');
      await call(ana, 'put', path, { name: 'Ledger bot' }, agentSchema);
    });

    it('are retired once no token of theirs works, their messages kept under their name', async () => {
      const temp = await mint(ana.id, 'Temp');
      const chat = await start(temp, 'Hello');
      await reply(josh, chat, 'Hi');
      const shut = await start(josh, '@Temp and this');
      await close(josh, shut);
      expect((await as(ana).send('delete', `/api/agents/${temp.agent}`)).body.code).toBe('AGENT_HAS_TOKENS');
      await tenant.pool.query('UPDATE personal_access_tokens SET revoked_at = now() WHERE uuid = $1', [temp.tokenUuid]);
      expect((await as(josh).send('delete', `/api/agents/${temp.agent}`)).status).toBe(403);
      await call(ana, 'delete', `/api/agents/${temp.agent}`);
      const after = await read(josh, chat);
      expect(after.messages[0]!.author.name).toBe('Temp');
      expect((await read(josh, shut)).waiting_on_me).toBe(false);
      // What Josh wrote to it is anyone's now, not lost.
      expect(waiting(after)).toEqual(['anyone: message']);
      expect((await as(temp).send('get', '/api/conversations/inbox')).body.code).toBe('TOKEN_HAS_NO_AGENT');
    });

    it('have the skill to download', async () => {
      const res = await as(josh).send('get', '/api/agents/skill');
      expect(res.headers['content-type']).toMatch(/^text\/markdown/);
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="SKILL.md"/);
      expect(res.text).toMatch(/^---\nname: nuggets-agent\n/);
    });
  });
});
