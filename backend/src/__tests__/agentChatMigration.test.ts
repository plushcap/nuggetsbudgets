import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { rollBackMigration } from '../test/newerMigrations.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The migration that turned the notes on records (annotations) into Agent Chat's conversations and
 * named the ledger's agents: run down and up again over an earlier release's rows, inside one
 * transaction that is rolled back (a migration's test, so it runs alone).
 */
const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;
const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261223151500_agent_chat.sql');

describeDb('the Agent Chat migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('Agent Chat migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });
  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('brings every thread in as a closed conversation, and gives each working token an agent', async () => {
    const client = await owner.connect();
    const rows = async (text: string, params: unknown[] = []) => (await client.query(text, params)).rows;
    const one = async (text: string, params: unknown[] = []) => (await rows(text, params))[0];
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      // Agents' runs, which came later, hang off its tables.
      await rollBackMigration(client, '20261227183000');
      await client.query(down);
      await client.query(`UPDATE users SET first_name = 'Josh', last_name = 'Kay' WHERE id = $1`, [tenant.userId]);
      const account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`);
      const transaction = await one(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -9, '2026-12-01', 'expense', 'AMZN MKTP') RETURNING id, uuid`,
        [account.id]
      );
      const security = await one(`INSERT INTO securities (ticker, name) VALUES ('ACM', 'Acme fund') RETURNING id`);
      const note = (values: Record<string, unknown>) => {
        const columns = Object.keys(values);
        return one(`INSERT INTO annotations (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id, uuid`, Object.values(values));
      };
      const on = { subject_type: 'transaction', subject_id: transaction.id };
      const asked = await note({ ...on, kind: 'question', body: 'Which budget?', author_kind: 'agent', agent_name: 'Household Finance Agent', status: 'open', created_at: '2026-12-01T10:00:00Z', feedback: 'incorrect', feedback_reason: 'It was a gift' });
      const answer = await note({ ...on, kind: 'answer', body: 'Gifts', author_kind: 'user', author_user_id: tenant.userId, parent_id: asked.id, created_at: '2026-12-01T11:00:00Z' });
      const settled = await note({ subject_type: 'account', subject_id: account.id, kind: 'note', body: 'Statement read', author_kind: 'agent', author_user_id: tenant.userId, status: 'resolved', resolved_at: '2026-11-02T00:00:00Z', resolved_by_user_id: tenant.userId, created_at: '2026-11-01T00:00:00Z' });
      const onSecurity = await note({ subject_type: 'security', subject_id: security.id, kind: 'flag', body: 'No price', author_kind: 'system' });
      const token = (label: string, more: { revoked?: boolean; used?: string } = {}) =>
        one(
          `INSERT INTO personal_access_tokens (user_id, tenant_id, jti, label, audience, access_level, expires_at, revoked_at, last_used_at)
           VALUES ($1, $2, uuidv7(), $3, 'mcp', 2, now() + interval '30 days', $4, $5) RETURNING id`,
          [tenant.userId, tenant.tenantId, label, more.revoked ? new Date() : null, more.used ?? null]
        );
      const claude = await token('Claude');
      const claudeAgain = await token(' claude ', { used: '2026-12-20T00:00:00Z' });
      const other = await token('Desktop', { used: '2026-12-02T00:00:00Z' });
      const gone = await token('Gone', { revoked: true });
      // Named as a person of the ledger is.
      const asPerson = await token('josh kay', { used: '2026-12-01T00:00:00Z' });
      const before = await rows('SELECT * FROM annotations WHERE tenant_id = $1 ORDER BY id', [tenant.tenantId]);

      await client.query(up);

      const conversations = await rows(
        `SELECT c.uuid, c.closed_at, c.closed_by_user_id, c.last_seq, c.last_activity_at,
                (SELECT json_agg(json_build_array(m.seq, m.kind, m.author_kind, m.author_name, m.body, m.typed_by_member) ORDER BY m.seq)
                   FROM conversation_messages m WHERE m.conversation_id = c.id) AS messages,
                (SELECT json_agg(json_build_array(l.record_type, l.label, l.transaction_id, l.account_id))
                   FROM conversation_message_links l JOIN conversation_messages m ON m.id = l.message_id WHERE m.conversation_id = c.id) AS links
           FROM conversations c WHERE c.tenant_id = $1 ORDER BY c.id`,
        [tenant.tenantId]
      );
      expect(conversations.map((c) => c.uuid)).toEqual([asked.uuid, settled.uuid, onSecurity.uuid]);
      expect(conversations.every((c) => c.closed_at !== null)).toBe(true);
      expect(conversations[0]).toMatchObject({
        last_seq: 3,
        messages: [
          [1, 'question', 'agent', 'Household Finance Agent', 'Which budget?', false],
          [2, 'message', 'person', 'Josh Kay', 'Gifts', false],
          [3, 'message', 'system', 'Nuggets', 'Marked as wrong: It was a gift', false],
        ],
        links: [['transaction', 'AMZN MKTP', transaction.id, null]],
      });
      expect(conversations[1]).toMatchObject({ closed_by_user_id: tenant.userId, closed_at: new Date('2026-11-02T00:00:00Z'), links: [['account', 'Card', null, account.id]] });
      expect(conversations[2]).toMatchObject({ messages: [[1, 'message', 'system', 'Nuggets', 'No price', false]], links: null });
      expect((await one('SELECT uuid FROM conversation_messages WHERE uuid = $1', [answer.uuid]))?.uuid).toBe(answer.uuid);
      expect((await one('SELECT on_behalf_of_user_id AS by FROM conversation_messages WHERE uuid = $1', [settled.uuid])).by).toBe(tenant.userId);
      expect(await rows('SELECT 1 FROM conversation_waits WHERE tenant_id = $1', [tenant.tenantId])).toEqual([]);

      const agents = await rows('SELECT id, name, user_id, is_default FROM agents WHERE tenant_id = $1 ORDER BY id', [tenant.tenantId]);
      expect(agents.map(({ id: _id, ...agent }) => agent)).toEqual([
        { name: 'Claude', user_id: tenant.userId, is_default: true },
        { name: 'Desktop', user_id: tenant.userId, is_default: false },
        { name: 'josh kay 2', user_id: tenant.userId, is_default: false },
      ]);
      const agentOf = async (id: number) => (await one('SELECT agent_id FROM personal_access_tokens WHERE id = $1', [id])).agent_id;
      expect([await agentOf(claude.id), await agentOf(claudeAgain.id), await agentOf(other.id), await agentOf(gone.id), await agentOf(asPerson.id)]).toEqual([agents[0].id, agents[0].id, agents[1].id, null, agents[2].id]);

      // A token that works is labelled with its agent's name.
      expect((await one('SELECT label FROM personal_access_tokens WHERE id = $1', [claudeAgain.id])).label).toBe('Claude');

      // Undone, the notes are as they were.
      expect(await rows('SELECT * FROM annotations WHERE tenant_id = $1 ORDER BY id', [tenant.tenantId])).toEqual(before);
      await client.query(down);
      expect(await rows('SELECT * FROM annotations WHERE tenant_id = $1 ORDER BY id', [tenant.tenantId])).toEqual(before);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
