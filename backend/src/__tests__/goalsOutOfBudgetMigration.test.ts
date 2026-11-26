import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { amountCents, calculateActualRemaining, type RemainingItem } from '@nuggets/shared';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { rollBackMigrationsAfter } from '../test/newerMigrations.js';

/**
 * The migration that moves goals out of the budget, inside one transaction that is rolled back
 * (a migration's test, so it runs alone). DOWN first takes the schema back to goals as budget
 * items; two ledgers are seeded the old way (goals with account links open and closed, envelope
 * links, period lines in a closed and an open month, budget events and a budget move, filed
 * transactions in and out of the goal's accounts, in the closed month, with no month and in a
 * split, an auto tag, rules, alert tracking, usage history, a retirement spending row, a bill
 * occurrence, a notification, tags, notes, an attachment, a goal with nothing set but its name, a
 * transaction of another item still naming a goal's rule, Savings items that aren't goals (an
 * envelope, a monthly line and a Fixed one) and a Goal-type item that isn't a Savings one). UP moves
 * the goals: each month's "Left", the closed one included, rises by its goal budgets, and moves by
 * what the kind changes restate (a Savings monthly line counted by its actual, not its budget; a
 * Fixed one in no total; a Goal-type expense counted as a monthly one; a Savings envelope as it
 * was); the envelope that took a budget
 * move keeps its figures, the goals' account-only progress is unchanged, and what goes is
 * archived. DOWN then puts back every row archived, as it was; UP runs again on it.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261123223942_goals_out_of_budget.sql');

/** The tables DOWN restores into, compared row by row (updated_at aside: the writes bump it). */
const RESTORED_TABLES = [
  'budget_items',
  'budget_period_items',
  'budget_period_transactions',
  'transactions',
  'budget_item_matching_rules',
  'budget_item_usage_history',
  'budget_alert_tracking',
  'notifications',
  'retirement_spending_items',
  'bill_occurrences',
  'bill_occurrence_transactions',
  'annotations',
  'goal_budget_items',
  'budget_item_accounts',
  'attachments',
  'budget_period_close_statements',
] as const;

/** The dates the progress is compared at: around the closed link's end and both months'. */
const PROGRESS_DATES = ['2019-12-31', '2020-01-10', '2020-01-14', '2020-01-15', '2020-01-31', '2020-02-15', '2020-02-29'];

describeDb('the goals out of the budget migration', () => {
  let a: TestTenant;
  let b: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    a = await createTestTenant('goals out migration A');
    b = await createTestTenant('goals out migration B');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await a?.cleanup();
    await b?.cleanup();
  });

  it('moves the goals out, archives what goes, and DOWN puts it all back', async () => {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    const one = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => {
      const rows = await q<T>(text, params);
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };
    const id = async (text: string, params: unknown[] = []) => (await one<{ id: number }>(text, params)).id;
    const asTenant = (tenant: TestTenant) => client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
    const tenants = () => [a.tenantId, b.tenantId];

    /** Every row of both ledgers in the tables DOWN restores, and their tags and notes. */
    const snapshot = async () => {
      const out: Record<string, unknown[]> = {};
      for (const table of RESTORED_TABLES) {
        out[table] = (await q<{ row: unknown }>(`SELECT to_jsonb(t) - 'updated_at' AS row FROM ${table} t WHERE t.tenant_id = ANY($1) ORDER BY t.id`, [tenants()])).map((r) => r.row);
      }
      // An auto tag is written again (a new row) when a transaction's budget item comes back: by what it tags.
      out.taggings = (await q<{ row: unknown }>(
        `SELECT CASE WHEN t.type = 'auto' THEN jsonb_build_object('auto', t.taggable_type, 'of', t.taggable_id, 'tag', t.tag_id) ELSE to_jsonb(t) END AS row
           FROM taggings t WHERE t.tenant_id = ANY($1) ORDER BY t.taggable_type, t.taggable_id, t.tag_id`,
        [tenants()],
      )).map((r) => r.row);
      return out;
    };

    /** A period's "Left this month": with goal budgets taken off (before), or as the shared code works it out now. */
    const periodItems = async (periodId: number) =>
      q<RemainingItem & { name: string }>(
        `SELECT bi.name, bi.expense_type, bi.type, bi.subtype,
                calculate_budget_for_period_item(bpi.id)::text AS calculated_budget,
                calculate_actual_for_period_item(bpi.id)::text AS calculated_actual,
                calculate_remaining_for_period_item(bpi.id)::text AS calculated_remaining
           FROM budget_period_items bpi JOIN budget_items bi ON bi.id = bpi.budget_item_id
          WHERE bpi.budget_period_id = $1 ORDER BY bi.name`,
        [periodId],
      );
    const leftBefore = async (periodId: number) => {
      const items = await periodItems(periodId);
      const goals = items.filter((item) => item.expense_type === 'Savings').reduce((sum, item) => sum + amountCents(item.calculated_budget), 0);
      // The old formula took every Savings item's budget off too; the shared code no longer reads Savings.
      return amountCents(calculateActualRemaining(items).remaining) - goals;
    };
    const leftNow = async (periodId: number) => amountCents(calculateActualRemaining(await periodItems(periodId)).remaining);

    /** A goal's progress from its accounts at each date, by the links of `table` (its goal column `goalColumn`). */
    const accountProgress = async (table: string, goalColumn: string, goalId: number) =>
      (await q<{ as_of: string; total: string }>(
        `SELECT d.as_of::text, COALESCE((
             SELECT SUM(b.balance) FROM (SELECT DISTINCT l.account_id FROM ${table} l
                                          WHERE l.${goalColumn} = $1 AND l.valid_from <= d.as_of AND (l.valid_to IS NULL OR d.as_of < l.valid_to)) c
               JOIN account_balances_as_of(ARRAY[c.account_id], ARRAY[d.as_of]) b ON true), 0)::text AS total
           FROM unnest($2::date[]) AS d(as_of) ORDER BY d.as_of`,
        [goalId, PROGRESS_DATES],
      )).map((row) => `${row.as_of} ${row.total}`);

    try {
      await client.query('BEGIN');
      // From the schema this migration was the newest of.
      await rollBackMigrationsAfter(client, '20261123223942');
      await client.query(down);

      // ---- Ledger A, the old way --------------------------------------------------------
      await asTenant(a);
      const checking = await id(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`);
      const savings1 = await id(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Savings one', 'savings', 'cash', 'Asset') RETURNING id`);
      const savings2 = await id(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Savings two', 'savings', 'cash', 'Asset') RETURNING id`);
      const jan = await id(`INSERT INTO budget_period (name, month, year, month_number, start_date, end_date) VALUES ('January 2020', 'January', 2020, 1, '2020-01-01', '2020-01-31') RETURNING id`);
      const feb = await id(`INSERT INTO budget_period (name, month, year, month_number, start_date, end_date) VALUES ('February 2020', 'February', 2020, 2, '2020-02-01', '2020-02-29') RETURNING id`);
      const goalTag = await id(`INSERT INTO tags (name) VALUES ('Goal auto tag') RETURNING id`);
      const manualTag = await id(`INSERT INTO tags (name) VALUES ('Emergency Fund') RETURNING id`);
      const merchantTag = await id(`INSERT INTO tags (name) VALUES ('Shop tag') RETURNING id`);
      const category = await id(`INSERT INTO categories (name) VALUES ('Saving') RETURNING id`);
      const merchant = await id(`INSERT INTO merchants (name, transaction_auto_tag_id) VALUES ('Corner shop', $1) RETURNING id`, [merchantTag]);
      const goal = await id(
        `INSERT INTO budget_items (name, expense_type, type, subtype, rollover, default_budget_amount, goal_target_amount, goal_target_date,
                                   image_path, transaction_auto_tag_id, category_id, notes, instructions, description, status)
         VALUES ('Emergency fund', 'Savings', 'Goal', 'Goal', false, 100, 1000, '2021-01-01', '/api/images/0190a000-0000-7000-8000-0000000000aa',
                 $1, $2, 'A note', 'For agents', 'Six months', 'active') RETURNING id`,
        [goalTag, category],
      );
      const oldGoal = await id(`INSERT INTO budget_items (name, expense_type, type, status, default_budget_amount) VALUES ('Old goal', 'Savings', 'Goal', 'archived', 0) RETURNING id`);
      // Nothing set but its name: a NULL status, monthly amount and updated_at go back as they were.
      const bareGoal = await id(
        `INSERT INTO budget_items (name, expense_type, type, status, default_budget_amount, updated_at) VALUES ('Bare goal', 'Savings', 'Goal', NULL, NULL, NULL) RETURNING id`,
      );
      const envelope = await id(`INSERT INTO budget_items (name, expense_type, type, subtype, rollover) VALUES ('Car envelope', 'Expense', 'Envelope', 'Flexible', true) RETURNING id`);
      // An item that isn't a goal but kept a goal's target and picture (a goal changed to an expense): they're archived, and DOWN puts them back.
      const groceries = await id(
        `INSERT INTO budget_items (name, expense_type, type, subtype, goal_target_amount, goal_target_date, image_path)
         VALUES ('Groceries', 'Expense', 'Monthly', 'Flexible', 500, '2020-06-30', '/api/images/0190a000-0000-7000-8000-0000000000bb') RETURNING id`,
      );
      const pay = await id(`INSERT INTO budget_items (name, expense_type, type, subtype) VALUES ('Pay', 'Income', 'Monthly', 'Paycheck') RETURNING id`);
      const holiday = await id(`INSERT INTO budget_items (name, expense_type, type, subtype, rollover) VALUES ('Holiday savings', 'Savings', 'Envelope', 'Flexible', true) RETURNING id`);
      const oddType = await id(`INSERT INTO budget_items (name, expense_type, type, subtype) VALUES ('Odd goal type', 'Expense', 'Goal', 'Fixed') RETURNING id`);
      const savingsLine = await id(`INSERT INTO budget_items (name, expense_type, type, subtype) VALUES ('Savings line', 'Savings', 'Monthly', 'Fixed') RETURNING id`);
      // A Savings item of another type (Fixed is the column's default): as an Expense of that type no total counts it.
      const savingsFixed = await id(`INSERT INTO budget_items (name, expense_type) VALUES ('Savings, fixed', 'Savings') RETURNING id`);

      const line = async (item: number, period: number) => id(`INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id`, [period, item]);
      const lines: Record<string, number> = {};
      for (const [name, item] of [['goal', goal], ['envelope', envelope], ['groceries', groceries], ['pay', pay], ['holiday', holiday]] as const) {
        lines[`${name}Jan`] = await line(item, jan);
        lines[`${name}Feb`] = await line(item, feb);
      }
      lines.oldGoalJan = await line(oldGoal, jan);
      lines.oddTypeFeb = await line(oddType, feb);
      lines.savingsLineJan = await line(savingsLine, jan);
      lines.savingsFixedJan = await line(savingsFixed, jan);
      const event = async (lineId: number, item: number, amount: number, kind: 'add' | 'move_in' | 'move_out' = 'add', related: number | null = null) =>
        id(
          `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount, event_type, source_system, related_transaction_id)
           VALUES ($1, $2, $3, $4, $5, $6, 'nuggets_app', $7) RETURNING id`,
          [lineId, item, kind, kind === 'add' ? 'budget_update' : 'transfer', amount, kind === 'add' ? 'budget_update' : 'user_transfer', related],
        );
      await event(lines.goalJan!, goal, 100);
      await event(lines.goalFeb!, goal, 100);
      await event(lines.oldGoalJan!, oldGoal, 25);
      await event(lines.envelopeJan!, envelope, 50);
      await event(lines.holidayJan!, holiday, 40);
      await event(lines.holidayFeb!, holiday, 40);
      await event(lines.groceriesJan!, groceries, 300);
      await event(lines.payJan!, pay, 1000);
      await event(lines.savingsLineJan!, savingsLine, 50);
      await event(lines.savingsFixedJan!, savingsFixed, 40);
      // A budget move from the goal to the envelope: only the goal's side may go.
      const moveOut = await event(lines.goalFeb!, goal, 30, 'move_out');
      const moveIn = await event(lines.envelopeFeb!, envelope, 30, 'move_in', moveOut);

      await client.query(
        `INSERT INTO budget_item_accounts (budget_item_id, account_id, valid_from, valid_to) VALUES
           ($1, $2, '2019-12-01', NULL), ($1, $3, '2019-12-01', '2020-01-15'), ($4, $3, '2019-12-01', NULL)`,
        [goal, savings1, savings2, groceries],
      );
      await client.query(
        `INSERT INTO goal_budget_items (goal_id, budget_item_id, valid_from, valid_to) VALUES ($1, $2, '2019-12-01', NULL), ($1, $3, '2019-12-01', '2020-01-20')`,
        [goal, envelope, holiday],
      );

      const txn = async (account: number, amount: number, type: string, date: string, item: number | null, period: number | null, extra: Record<string, unknown> = {}) => {
        const columns = ['account_id', 'amount', 'type', 'transaction_date', 'budget_item_id', 'budget_period_id', 'review_status', ...Object.keys(extra)];
        const values = [account, amount, type, date, item, period, 'reviewed', ...Object.values(extra)];
        return id(`INSERT INTO transactions (${columns.join(', ')}) VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, values);
      };
      await txn(checking, 1000, 'income', '2020-01-03', pay, jan);
      await txn(checking, 1000, 'income', '2020-02-03', pay, feb);
      await txn(checking, -200, 'expense', '2020-01-05', groceries, jan);
      await txn(savings1, 500, 'income', '2019-12-05', null, null);
      await txn(savings2, 300, 'income', '2019-12-05', null, null);
      const intoGoalAccount = await txn(savings1, 200, 'income', '2020-02-05', goal, feb);
      const outOfIt = await txn(checking, -50, 'expense', '2020-02-06', goal, feb, { merchant_id: merchant });
      const inClosedMonth = await txn(checking, -40, 'expense', '2020-01-10', goal, jan);
      const splitParent = await txn(checking, -100, 'expense', '2020-02-07', null, null, { is_split_parent: true });
      const splitChild = await txn(checking, -60, 'expense', '2020-02-07', goal, feb, { parent_transaction_id: splitParent });
      await txn(checking, -40, 'expense', '2020-02-07', groceries, feb, { parent_transaction_id: splitParent });
      const noMonth = await txn(checking, -10, 'expense', '2020-02-08', goal, null);
      const afterClosedLink = await txn(savings2, 20, 'income', '2020-02-01', goal, feb);
      await txn(checking, -30, 'expense', '2020-01-12', savingsLine, jan);
      await txn(checking, -15, 'expense', '2020-02-12', oddType, feb);
      const refiled = await txn(checking, -25, 'expense', '2020-02-13', groceries, feb);
      // A savings move whose checking side was filed under the goal.
      const moveFrom = await txn(checking, -75, 'savings move', '2020-02-09', goal, feb);
      const moveTo = await txn(savings1, 75, 'savings move', '2020-02-09', null, feb, { transfer_transaction_id: moveFrom });
      await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [moveTo, moveFrom]);

      const rule = await id(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) VALUES ($1, 'contains', 'SAVE') RETURNING id`, [goal]);
      await client.query(`UPDATE transactions SET budget_matching_rule_id = $1, budget_matching_method = 'description-rule' WHERE id = ANY($2)`, [rule, [outOfIt, refiled]]);
      await client.query(`INSERT INTO budget_item_usage_history (budget_item_id, merchant_id, usage_count) VALUES ($1, $2, 3)`, [goal, merchant]);
      const alert = await id(
        `INSERT INTO budget_alert_tracking (budget_period_id, user_id, budget_period_item_id, budget_item_id, over_amount, budget_amount, spent_amount)
         VALUES ($1, $2, $3, $4, 1, 100, 101) RETURNING id`,
        [feb, a.userId, lines.goalFeb, goal],
      );
      const notification = await id(
        `INSERT INTO notifications (recipient_email, notification_type, template_data, subject, user_id, related_budget_item_id, related_alert_tracking_id)
         VALUES ('someone@example.com', 'budget_alert', '{}', 'Over', $1, $2, $3) RETURNING id`,
        [a.userId, goal, alert],
      );
      const plan = await id(`INSERT INTO retirement_plans (name) VALUES ('Plan') RETURNING id`);
      await client.query(`INSERT INTO retirement_spending_items (plan_id, budget_item_id, fate) VALUES ($1, $2, 'continues')`, [plan, goal]);
      const bill = await id(`INSERT INTO bill_occurrences (budget_item_id, due_date, expected_amount) VALUES ($1, '2020-02-15', 100) RETURNING id`, [goal]);
      await client.query(`INSERT INTO bill_occurrence_transactions (bill_occurrence_id, transaction_id, matched_by) VALUES ($1, $2, 'manual')`, [bill, outOfIt]);
      await client.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id, type) VALUES ($1, 'budget_item', $2, 'manual')`, [manualTag, goal]);
      const note = await id(`INSERT INTO annotations (subject_type, subject_id, kind, body) VALUES ('budget_item', $1, 'note', 'Goal note') RETURNING id`, [goal]);
      await client.query(`INSERT INTO annotations (subject_type, subject_id, kind, body, parent_id) VALUES ('budget_item', $1, 'note', 'A reply', $2)`, [goal, note]);
      await client.query(`INSERT INTO annotations (subject_type, subject_id, kind, body) VALUES ('budget_period_item', $1, 'note', 'Line note')`, [lines.goalFeb]);
      const attachment = await id(
        `INSERT INTO attachments (budget_item_id, name, original_filename, safe_filename, file_extension, file_name)
         VALUES ($1, 'Statement', 'statement.pdf', 'statement.pdf', 'pdf', 'statement.pdf') RETURNING id`,
        [goal],
      );
      // January is closed, with the statement its close saved.
      await client.query(`UPDATE budget_period SET closed_at = '2020-02-01T00:00:00Z' WHERE id = $1`, [jan]);
      await client.query(
        `INSERT INTO budget_period_close_statements (budget_period_id, closed_at, statement) VALUES ($1, '2020-02-01T00:00:00Z', '{"version": 1, "statement": {"savings_budget_cents": 12500}}')`,
        [jan],
      );

      // ---- Ledger B -----------------------------------------------------------------------
      await asTenant(b);
      const savingsB = await id(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('B savings', 'savings', 'cash', 'Asset') RETURNING id`);
      const febB = await id(`INSERT INTO budget_period (name, month, year, month_number, start_date, end_date) VALUES ('February 2020', 'February', 2020, 2, '2020-02-01', '2020-02-29') RETURNING id`);
      const goalB = await id(`INSERT INTO budget_items (name, expense_type, type, default_budget_amount, goal_target_amount, goal_target_date) VALUES ('B goal', 'Savings', 'Goal', 50, 500, '2020-12-31') RETURNING id`);
      const lineB = await line(goalB, febB);
      await event(lineB, goalB, 50);
      await client.query(`INSERT INTO budget_item_accounts (budget_item_id, account_id, valid_from) VALUES ($1, $2, '2020-01-01')`, [goalB, savingsB]);
      const intoGoalB = await txn(savingsB, 10, 'income', '2020-02-10', goalB, febB);

      // The splits' check at COMMIT runs now, so nothing is left pending before the DDL.
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');

      await asTenant(a);
      const before = await snapshot();
      const janBefore = await leftBefore(jan);
      const febBefore = await leftBefore(feb);
      const envelopeFeb = async () => one(`SELECT calculate_budget_for_period_item($1)::text AS budget, calculate_remaining_for_period_item($1)::text AS remaining`, [lines.envelopeFeb]);
      const envelopeBefore = await envelopeFeb();
      const progressBefore = await accountProgress('budget_item_accounts', 'budget_item_id', goal);
      const progressBBefore = await accountProgress('budget_item_accounts', 'budget_item_id', goalB);
      const linksBefore = await q(`SELECT id, uuid, account_id, created_at, valid_from::text, valid_to::text FROM budget_item_accounts WHERE budget_item_id = ANY($1) ORDER BY id`, [[goal, goalB]]);
      const uuidOf = async (item: number) => (await one<{ uuid: string }>('SELECT uuid FROM budget_items WHERE id = $1', [item])).uuid;
      const goalUuid = await uuidOf(goal);

      /** The checks at COMMIT (splits, transfers, savings moves) pass on what a part wrote. */
      const commitChecks = async () => {
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        await client.query('SET CONSTRAINTS ALL DEFERRED');
      };

      // ---- UP ------------------------------------------------------------------------------
      await client.query(up);
      await commitChecks();
      await asTenant(a);

      // The goals, by id and uuid, with their own fields.
      expect(await q(`SELECT id, uuid, tenant_id, name, description, notes, instructions, target_amount::text, target_date::text, monthly_amount::text, image_path, status FROM goals WHERE tenant_id = ANY($1) ORDER BY id`, [tenants()])).toEqual([
        {
          id: goal, uuid: goalUuid, tenant_id: a.tenantId, name: 'Emergency fund', description: 'Six months', notes: 'A note', instructions: 'For agents',
          target_amount: '1000.00', target_date: '2021-01-01', monthly_amount: '100.00', image_path: '/api/images/0190a000-0000-7000-8000-0000000000aa', status: 'active',
        },
        {
          id: oldGoal, uuid: expect.any(String), tenant_id: a.tenantId, name: 'Old goal', description: null, notes: null, instructions: null,
          target_amount: null, target_date: null, monthly_amount: null, image_path: null, status: 'archived',
        },
        {
          id: bareGoal, uuid: expect.any(String), tenant_id: a.tenantId, name: 'Bare goal', description: null, notes: null, instructions: null,
          target_amount: null, target_date: null, monthly_amount: null, image_path: null, status: 'active',
        },
        {
          id: goalB, uuid: expect.any(String), tenant_id: b.tenantId, name: 'B goal', description: null, notes: null, instructions: null,
          target_amount: '500.00', target_date: '2020-12-31', monthly_amount: '50.00', image_path: null, status: 'active',
        },
      ]);
      // Nothing goal-type is left among the budget items.
      expect(await q(`SELECT id FROM budget_items WHERE id = ANY($1)`, [[goal, oldGoal, bareGoal, goalB]])).toEqual([]);
      expect(await q(`SELECT name, expense_type, type FROM budget_items WHERE id = ANY($1) ORDER BY id`, [[holiday, oddType, savingsLine, savingsFixed]])).toEqual([
        { name: 'Holiday savings', expense_type: 'Expense', type: 'Envelope' },
        { name: 'Odd goal type', expense_type: 'Expense', type: 'Monthly' },
        { name: 'Savings line', expense_type: 'Expense', type: 'Monthly' },
        { name: 'Savings, fixed', expense_type: 'Expense', type: 'Fixed' },
      ]);
      expect(await q(`SELECT 1 FROM budget_items WHERE expense_type = 'Savings' OR type = 'Goal'`)).toEqual([]);

      // Each month's "Left", the closed one included, rises by its goal budgets (January: 100
      // and 25; February: 100 less the 30 moved out), and moves by what the kind changes restate:
      // in January the Savings line is counted by its 30.00 spent, not its 50.00 budget (+20.00),
      // and the Fixed Savings item's 40.00 comes off no more (+40.00); in February the Goal-type
      // expense's 15.00 counts, as a monthly one's does (-15.00). The Savings envelope's budget
      // comes off as it did. The envelope's figures don't move.
      expect((await leftNow(jan)) - janBefore).toBe(12500 + 2000 + 4000);
      expect((await leftNow(feb)) - febBefore).toBe(7000 - 1500);
      expect(await envelopeFeb()).toEqual(envelopeBefore);
      expect(await one(`SELECT related_transaction_id FROM budget_period_transactions WHERE id = $1`, [moveIn])).toEqual({ related_transaction_id: null });
      expect(await q(`SELECT id FROM budget_period_transactions WHERE id = $1`, [moveOut])).toEqual([]);
      expect(await q(`SELECT id FROM budget_period_items WHERE id = ANY($1)`, [[lines.goalJan, lines.goalFeb, lines.oldGoalJan, lineB]])).toEqual([]);
      // The closed month's saved statement is as it was.
      expect(await one(`SELECT statement FROM budget_period_close_statements WHERE budget_period_id = $1`, [jan])).toEqual({
        statement: { version: 1, statement: { savings_budget_cents: 12500 } },
      });

      // The goals' progress from their accounts is the same at every date.
      expect(await accountProgress('goal_accounts', 'goal_id', goal)).toEqual(progressBefore);
      expect(await accountProgress('goal_accounts', 'goal_id', goalB)).toEqual(progressBBefore);
      expect(await q(`SELECT id, uuid, account_id, created_at, valid_from::text, valid_to::text FROM goal_accounts WHERE goal_id = ANY($1) ORDER BY id`, [[goal, goalB]])).toEqual(linksBefore);
      // The link of an item that isn't a goal is archived and gone; so is the envelope links' table.
      expect(await q(`SELECT 1 FROM goal_accounts WHERE goal_id = $1`, [groceries])).toEqual([]);
      expect(await one(`SELECT to_regclass('public.goal_budget_items') AS t, to_regclass('public.budget_item_accounts') AS old`)).toEqual({ t: null, old: null });

      // The transactions, unfiled; their periods stay. Into the goal's account on a linked day,
      // or in the closed month: reviewed. Out of it (the closed link's account after it ended
      // included), in no month, or a split's child (its parent): back to review.
      const reviews = await q(
        `SELECT id, budget_item_id, budget_period_id, budget_period_item_id, review_status FROM transactions WHERE id = ANY($1) ORDER BY id`,
        [[intoGoalAccount, outOfIt, inClosedMonth, splitParent, splitChild, noMonth, afterClosedLink, moveFrom, intoGoalB]],
      );
      expect(reviews).toEqual([
        { id: intoGoalAccount, budget_item_id: null, budget_period_id: feb, budget_period_item_id: null, review_status: 'reviewed' },
        { id: outOfIt, budget_item_id: null, budget_period_id: feb, budget_period_item_id: null, review_status: 'needs review' },
        { id: inClosedMonth, budget_item_id: null, budget_period_id: jan, budget_period_item_id: null, review_status: 'reviewed' },
        { id: splitParent, budget_item_id: null, budget_period_id: null, budget_period_item_id: null, review_status: 'needs review' },
        { id: splitChild, budget_item_id: null, budget_period_id: feb, budget_period_item_id: null, review_status: 'reviewed' },
        { id: noMonth, budget_item_id: null, budget_period_id: null, budget_period_item_id: null, review_status: 'needs review' },
        { id: afterClosedLink, budget_item_id: null, budget_period_id: feb, budget_period_item_id: null, review_status: 'needs review' },
        { id: moveFrom, budget_item_id: null, budget_period_id: feb, budget_period_item_id: null, review_status: 'needs review' },
        { id: intoGoalB, budget_item_id: null, budget_period_id: febB, budget_period_item_id: null, review_status: 'reviewed' },
      ]);
      // The goal's auto tag goes with its filing; a merchant's stays.
      expect(await q(`SELECT taggable_id, tag_id FROM taggings WHERE taggable_type = 'transaction' AND type = 'auto' AND taggable_id = ANY($1) ORDER BY taggable_id`, [[outOfIt, noMonth]]))
        .toEqual([{ taggable_id: outOfIt, tag_id: merchantTag }]);

      // Another item's transaction that named the goal's rule loses only that (kept in the archive).
      expect(await one(`SELECT budget_item_id, budget_matching_rule_id FROM transactions WHERE id = $1`, [refiled])).toEqual({ budget_item_id: groceries, budget_matching_rule_id: null });
      // What else named the goal: gone, unlinked or moved; its tags and notes too (the tags themselves stay).
      for (const table of ['budget_item_matching_rules', 'budget_item_usage_history', 'budget_alert_tracking', 'retirement_spending_items', 'bill_occurrences']) {
        expect(await q(`SELECT id FROM ${table} WHERE budget_item_id = $1`, [goal])).toEqual([]);
      }
      expect(await one(`SELECT related_budget_item_id, related_alert_tracking_id FROM notifications WHERE id = $1`, [notification])).toEqual({
        related_budget_item_id: null,
        related_alert_tracking_id: null,
      });
      expect(await one(`SELECT budget_item_id, goal_id FROM attachments WHERE id = $1`, [attachment])).toEqual({ budget_item_id: null, goal_id: goal });
      expect(await q(`SELECT id FROM taggings WHERE taggable_type = 'budget_item' AND taggable_id = $1`, [goal])).toEqual([]);
      expect(await q(`SELECT id FROM annotations WHERE tenant_id = $1 AND subject_type IN ('budget_item', 'budget_period_item')`, [a.tenantId])).toEqual([]);
      expect(await q(`SELECT id FROM tags WHERE id = $1`, [manualTag])).toEqual([{ id: manualTag }]);

      // The archive: each ledger's rows only, by kind.
      const kinds = await q<{ tenant_id: number; kind: string; n: number }>(
        `SELECT tenant_id, kind, count(*)::int AS n FROM goal_history_archive WHERE tenant_id = ANY($1) GROUP BY 1, 2 ORDER BY 1, 2`,
        [tenants()],
      );
      expect(Object.fromEntries(kinds.filter((k) => k.tenant_id === a.tenantId).map((k) => [k.kind, k.n]))).toEqual({
        account_link: 1,
        alert_tracking: 1,
        annotation: 3,
        attachment: 1,
        bill_occurrence: 1,
        bill_occurrence_transaction: 1,
        envelope_link: 2,
        event: 4,
        event_link: 1,
        filing: 7,
        goal_item: 3,
        item_goal_fields: 1,
        item_kind: 4,
        notification: 1,
        period_line: 3,
        retirement_spending_item: 1,
        review_status: 5,
        rule: 1,
        rule_ref: 1,
        tagging: 1,
        usage_history: 1,
      });
      expect(Object.fromEntries(kinds.filter((k) => k.tenant_id === b.tenantId).map((k) => [k.kind, k.n]))).toEqual({
        event: 1,
        filing: 1,
        goal_item: 1,
        period_line: 1,
      });
      expect(await one(`SELECT row_data->>'in_goal_account' AS linked, row_data->>'in_closed_period' AS closed FROM goal_history_archive WHERE kind = 'filing' AND source_id = $1`, [afterClosedLink]))
        .toEqual({ linked: 'false', closed: 'false' });

      // A month made after the migration: DOWN gives the goals that aren't archived a line there, with no budget.
      await asTenant(a);
      // (Made after UP's archive, as its own request's clock says: this test's one transaction has one now().)
      const mar = await id(
        `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date, created_at)
         VALUES ('March 2020', 'March', 2020, 3, '2020-03-01', '2020-03-31', clock_timestamp()) RETURNING id`,
      );

      // ---- DOWN: every row archived goes back ---------------------------------------------------
      await client.query(down);
      await commitChecks();
      await asTenant(a);
      expect(await q(`SELECT budget_item_id FROM budget_period_items WHERE budget_period_id = $1 ORDER BY budget_item_id`, [mar])).toEqual([
        { budget_item_id: goal }, { budget_item_id: bareGoal },
      ]);
      expect(await q(`SELECT 1 FROM budget_period_transactions bpt JOIN budget_period_items bpi ON bpi.id = bpt.budget_period_item_id WHERE bpi.budget_period_id = $1`, [mar])).toEqual([]);
      await client.query('DELETE FROM budget_period WHERE id = $1', [mar]);
      expect(await snapshot()).toEqual(before);
      expect(await one(`SELECT expense_type, type, goal_target_amount::text, goal_target_date::text, image_path FROM budget_items WHERE id = $1`, [goal])).toEqual({
        expense_type: 'Savings', type: 'Goal', goal_target_amount: '1000.00', goal_target_date: '2021-01-01', image_path: '/api/images/0190a000-0000-7000-8000-0000000000aa',
      });
      expect(await one(`SELECT status, default_budget_amount, updated_at FROM budget_items WHERE id = $1`, [bareGoal])).toEqual({
        status: null, default_budget_amount: null, updated_at: null,
      });
      expect((await leftBefore(jan)) - janBefore).toBe(0);
      expect((await leftBefore(feb)) - febBefore).toBe(0);
      expect(await one(`SELECT to_regclass('public.goals') AS goals, to_regclass('public.goal_accounts') AS links`)).toEqual({ goals: null, links: null });

      // ---- UP again, on what DOWN put back ------------------------------------------------------
      await client.query(up);
      await commitChecks();
      await asTenant(a);
      expect(await q(`SELECT id FROM goals WHERE tenant_id = ANY($1) ORDER BY id`, [tenants()])).toEqual([{ id: goal }, { id: oldGoal }, { id: bareGoal }, { id: goalB }]);
      expect((await leftNow(jan)) - janBefore).toBe(12500 + 2000 + 4000);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('DOWN leaves out an envelope link whose envelope was deleted since, rather than fail, and links made after get new ids', async () => {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    const id = async (text: string, params: unknown[] = []) => {
      const rows = await q<{ id: number }>(text, params);
      expect(rows).toHaveLength(1);
      return rows[0]!.id;
    };
    const asA = () => client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(a.tenantId)]);
    try {
      await client.query('BEGIN');
      // From the schema this migration was the newest of.
      await rollBackMigrationsAfter(client, '20261123223942');
      await client.query(down);
      await asA();
      const goal = await id(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Linked goal', 'Savings', 'Goal') RETURNING id`);
      const kept = await id(`INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ('Kept envelope', 'Expense', 'Envelope', true) RETURNING id`);
      const gone = await id(`INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ('Deleted envelope', 'Expense', 'Envelope', true) RETURNING id`);
      await client.query(`INSERT INTO goal_budget_items (goal_id, budget_item_id, valid_from) VALUES ($1, $2, '2020-01-01'), ($1, $3, '2020-01-01')`, [goal, kept, gone]);

      await client.query(up);
      await asA();
      // The envelope, with no history, is deleted as the budget item page's Delete does.
      await client.query('DELETE FROM budget_items WHERE id = $1', [gone]);

      await client.query(down);
      await asA();
      expect(await q(`SELECT budget_item_id FROM goal_budget_items WHERE goal_id = $1 ORDER BY budget_item_id`, [goal])).toEqual([{ budget_item_id: kept }]);
      // The links came back with their ids: the next one made gets a new id, not one of theirs.
      const another = await id(`INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ('Another envelope', 'Expense', 'Envelope', true) RETURNING id`);
      await client.query(`INSERT INTO goal_budget_items (goal_id, budget_item_id, valid_from) VALUES ($1, $2, '2020-02-01')`, [goal, another]);
      expect(await q(`SELECT expense_type, type FROM budget_items WHERE id = $1`, [goal])).toEqual([{ expense_type: 'Savings', type: 'Goal' }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
