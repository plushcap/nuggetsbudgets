import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The migration that gave agents' runs a log of their own: run down and up again over the
 * summaries agents had posted as conversations, inside one transaction that is rolled back (a
 * migration's test, so it runs alone).
 */
const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;
const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261227183000_agent_runs.sql');

describeDb('the agent runs migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('Agent runs migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });
  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('makes a run of each summary an agent posted, closes it unless it waits on a person, and leaves every other conversation alone', async () => {
    const client = await owner.connect();
    const rows = async (text: string, params: unknown[] = []) => (await client.query(text, params)).rows;
    const one = async (text: string, params: unknown[] = []) => (await rows(text, params))[0];
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      await client.query(down);
      const agent = await one(`INSERT INTO agents (name, user_id) VALUES ('Penny', $1) RETURNING id`, [tenant.userId]);
      const account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`);
      const gas = await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Gas', 'Expense', 'Monthly') RETURNING id`);
      const transaction = await one(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id) VALUES ($1, -9, '2026-12-01', 'expense', 'SHELL', $2) RETURNING id`,
        [account.id, gas.id]
      );
      const chat = async (topic: string | null, kind: string, body: string, more: { person?: boolean; closed?: boolean; told?: boolean; turns?: number } = {}) => {
        const conversation = await one(
          `INSERT INTO conversations (topic, last_seq, closed_at, closed_by_user_id, agent_turns) VALUES ($1, 1, $2, $3, $4) RETURNING id, uuid`,
          [topic, more.closed ? '2026-12-20T00:00:00Z' : null, more.closed ? tenant.userId : null, more.turns ?? 1]
        );
        const message = await one(
          `INSERT INTO conversation_messages (conversation_id, seq, kind, author_kind, author_user_id, agent_id, on_behalf_of_user_id, author_name, body, typed_by_member, created_at)
           VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, '2026-12-25T11:00:00Z') RETURNING id`,
          [conversation.id, kind, more.person ? 'person' : 'agent', more.person ? tenant.userId : null, more.person ? null : agent.id, more.person ? null : tenant.userId, more.person ? 'Josh Kay' : 'Penny', body, more.person === true]
        );
        const wait = (target: 'user_id' | 'agent_id', id: number) =>
          one(`INSERT INTO conversation_waits (conversation_id, ${target}, reason, message_id, seq) VALUES ($1, $2, 'message', $3, 1) RETURNING id`, [conversation.id, id, message.id]);
        if (!more.told) await wait('user_id', tenant.userId);
        await wait('agent_id', agent.id);
        return { ...conversation, message: message.id as number };
      };
      const daily = await chat('Daily classification', 'summary', 'Filed 2.\nOne left.', { told: true });
      const asking = await chat('Weekly check', 'summary', '@Josh was this gas?');
      const paused = await chat('Two agents', 'summary', 'Over to you.', { told: true, turns: 6 });
      const untitled = await chat(null, 'summary', '**\n  **Recorded 3** grants.\nDetails follow.', { closed: true, told: true });
      const asked = await chat('Gas?', 'question', 'Which car?');
      const persons = await chat('Mine', 'summary', 'I tidied up.', { person: true });
      for (const [type, column, id] of [['transaction', 'transaction_id', transaction.id], ['budget_item', 'budget_item_id', gas.id], ['transaction', 'transaction_id', null]] as const) {
        await one(`INSERT INTO conversation_message_links (message_id, record_type, label, ${column}) VALUES ($1, $2, $3, $4) RETURNING id`, [daily.message, type, id === null ? 'GONE' : `${type} then`, id]);
      }
      const state = () => rows('SELECT uuid, closed_at, closed_by_user_id FROM conversations WHERE tenant_id = $1 ORDER BY id', [tenant.tenantId]);
      const before = await state();

      await client.query(up);

      expect(await rows('SELECT uuid, agent_id, on_behalf_of_user_id AS by, agent_name, title, summary, created_at FROM agent_runs WHERE tenant_id = $1 ORDER BY id', [tenant.tenantId])).toEqual([
        { uuid: daily.uuid, agent_id: agent.id, by: tenant.userId, agent_name: 'Penny', title: 'Daily classification', summary: 'Filed 2.\nOne left.', created_at: new Date('2026-12-25T11:00:00Z') },
        { uuid: asking.uuid, agent_id: agent.id, by: tenant.userId, agent_name: 'Penny', title: 'Weekly check', summary: '@Josh was this gas?', created_at: new Date('2026-12-25T11:00:00Z') },
        { uuid: paused.uuid, agent_id: agent.id, by: tenant.userId, agent_name: 'Penny', title: 'Two agents', summary: 'Over to you.', created_at: new Date('2026-12-25T11:00:00Z') },
        { uuid: untitled.uuid, agent_id: agent.id, by: tenant.userId, agent_name: 'Penny', title: 'Recorded 3 grants.', summary: '**\n  **Recorded 3** grants.\nDetails follow.', created_at: new Date('2026-12-25T11:00:00Z') },
      ]);
      expect(
        await rows(`SELECT i.record_type, i.label, i.record_date::text, i.amount, i.filed_under, i.filed_budget_item_id, i.transaction_id, i.budget_item_id
                      FROM agent_run_items i WHERE i.tenant_id = $1 ORDER BY i.id`, [tenant.tenantId])
      ).toEqual([
        { record_type: 'transaction', label: 'transaction then', record_date: '2026-12-01', amount: '-9.00', filed_under: 'Gas', filed_budget_item_id: gas.id, transaction_id: transaction.id, budget_item_id: null },
        { record_type: 'budget_item', label: 'budget_item then', record_date: null, amount: null, filed_under: null, filed_budget_item_id: null, transaction_id: null, budget_item_id: gas.id },
        { record_type: 'transaction', label: 'GONE', record_date: null, amount: null, filed_under: null, filed_budget_item_id: null, transaction_id: null, budget_item_id: null },
      ]);
      const after = await rows(
        `SELECT c.uuid, c.closed_at IS NOT NULL AS closed, r.uuid AS run, (SELECT array_agg(w.agent_id ORDER BY w.id) FROM conversation_waits w WHERE w.conversation_id = c.id) AS waits
           FROM conversations c LEFT JOIN agent_runs r ON r.id = c.agent_run_id WHERE c.tenant_id = $1 ORDER BY c.id`,
        [tenant.tenantId]
      );
      // What an agent has yet to read stays in its inbox.
      expect(after).toEqual([
        { uuid: daily.uuid, closed: true, run: daily.uuid, waits: [agent.id] },
        { uuid: asking.uuid, closed: false, run: asking.uuid, waits: [null, agent.id] },
        { uuid: paused.uuid, closed: false, run: paused.uuid, waits: [agent.id] },
        { uuid: untitled.uuid, closed: true, run: untitled.uuid, waits: [agent.id] },
        { uuid: asked.uuid, closed: false, run: null, waits: [null, agent.id] },
        { uuid: persons.uuid, closed: false, run: null, waits: [null, agent.id] },
      ]);

      await client.query(down);
      expect(await state()).toEqual(before);
      expect(await rows('SELECT count(*)::int AS waits FROM conversation_waits WHERE tenant_id = $1', [tenant.tenantId])).toEqual([{ waits: 9 }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
