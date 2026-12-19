import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { sql } from 'kysely';
import { getDb, withTenant } from '../db/withTenant.js';
import { budgetPeriodItems } from '../services/budgetPeriods/BudgetPeriodReads.js';
import { loadBudgetItemSubjects } from '../services/notifications/facts.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The Budget page's period items (budgetPeriodItems) and the notifications' budget-item facts
 * (loadBudgetItemSubjects) take every row's remaining from one call of
 * calculate_remaining_for_period_items. They answer what they answered when each row called
 * calculate_remaining_for_period_item: the same rows with the same figures (the Budget page's in
 * the same order; the notifications' have none), an archived envelope listed by the balance it
 * carries (and not once it carries none), over a tenant with envelopes and monthly items of
 * expense and income, archived ones, spending, and a closed period.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

/** budgetPeriodItems as it was, each row calling the per-item function (its listing too). */
const perRowPeriodItems = async (periodId: number, budgetItemUuid?: string) => {
  const filter = budgetItemUuid
    ? sql` AND bi.uuid = ${budgetItemUuid}`
    : sql` AND (COALESCE(bi.status, 'active') <> 'archived'
                OR EXISTS (SELECT 1 FROM budget_period_transactions bpt WHERE bpt.budget_period_item_id = bpi.id)
                OR EXISTS (SELECT 1 FROM transactions t WHERE t.budget_period_item_id = bpi.id)
                OR (bi.rollover AND calculate_remaining_for_period_item(bpi.id) <> 0))`;
  const { rows } = await sql<Record<string, unknown>>`
    SELECT bpi.*, bi.name as budget_item_name, bi.uuid as budget_item_uuid, bi.expense_type, bi.priority, bi.type,
           bi.subtype, bi.rollover, bi.rollover_target_amount, bi.isbill, bi.color, bi.icon, bi.status,
           c.name as category_name,
           calculate_budget_for_period_item(bpi.id) as calculated_budget,
           calculate_actual_for_period_item(bpi.id) as calculated_actual,
           calculate_transfers_for_period_item(bpi.id) as calculated_transfers,
           calculate_remaining_for_period_item(bpi.id) as calculated_remaining
      FROM budget_period_items bpi
      JOIN budget_items bi ON bpi.budget_item_id = bi.id
      LEFT JOIN categories c ON bi.category_id = c.id
     WHERE bpi.budget_period_id = ${periodId}${filter}
     ORDER BY bi.expense_type DESC, bi.type, bi.subtype, bi.name, bpi.id
  `.execute(getDb());
  return rows;
};

describeDb('period items read with the set remaining function', () => {
  let t: TestTenant;
  const periods: Array<{ id: number; uuid: string; start: string }> = [];
  const q = async <T>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows as T[];

  beforeAll(async () => {
    t = await createTestTenant('Period item reads');
    // Ten months, the first three closed.
    periods.push(
      ...(await q<{ id: number; uuid: string; start: string }>(
        `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date)
         SELECT to_char(d, 'YYYY-MM'), to_char(d, 'FMMonth'), extract(year from d)::int, extract(month from d)::int, d::date, (d + interval '1 month - 1 day')::date
           FROM generate_series('2025-01-01'::date, '2025-10-01'::date, interval '1 month') d
         RETURNING id, uuid, start_date::text AS start`
      )).sort((a, b) => (a.start < b.start ? -1 : 1))
    );
    await q(`UPDATE budget_period SET closed_at = now() WHERE start_date < '2025-04-01'`);
    const category = (await q<{ id: number }>(`INSERT INTO categories (name, designation) VALUES ('Household', 'expense') RETURNING id`))[0]!.id;
    // Items of every kind; two with one name and kind, whose order the period item's id decides.
    const kinds: Array<[string, string, boolean, string, string]> = [
      ['Groceries', 'Expense', true, 'Envelope', 'active'],
      ['Car repairs', 'Expense', true, 'Envelope', 'active'],
      ['Gifts received', 'Income', true, 'Envelope', 'active'],
      ['Old envelope, money left', 'Expense', true, 'Envelope', 'archived'],
      ['Old envelope, emptied', 'Expense', true, 'Envelope', 'archived'],
      ['Rent', 'Expense', false, 'Fixed', 'active'],
      ['Dining', 'Expense', false, 'Monthly', 'active'],
      ['Dining', 'Expense', false, 'Monthly', 'active'],
      ['Salary', 'Income', false, 'Monthly', 'active'],
      ['Old subscription', 'Expense', false, 'Monthly', 'archived'],
      ['Paused hobby', 'Expense', false, 'Monthly', 'paused'],
    ];
    for (const [name, expenseType, rollover, type, status] of kinds) {
      await q(`INSERT INTO budget_items (name, expense_type, rollover, type, status, category_id) VALUES ($1, $2, $3, $4, $5, $6)`, [
        name, expenseType, rollover, type, status, name === 'Rent' ? category : null,
      ]);
    }
    await q(`INSERT INTO budget_period_items (budget_period_id, budget_item_id) SELECT bp.id, bi.id FROM budget_period bp CROSS JOIN budget_items bi`);
    // Budget events in every month, but the archived items' only in the first four; the emptied
    // envelope spends all it was given.
    await q(`INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, type, transaction_type, amount)
             SELECT bpi.id, bi.id, 'budget_update', CASE WHEN m % 5 = 0 THEN 'remove' ELSE 'add' END, 40 + (m * 13 + length(bi.name)) % 70
               FROM budget_period_items bpi
               JOIN budget_items bi ON bi.id = bpi.budget_item_id
               JOIN budget_period bp ON bp.id = bpi.budget_period_id
               CROSS JOIN LATERAL (SELECT extract(month from bp.start_date)::int AS m) mm
              WHERE bi.status <> 'archived' OR bp.start_date < '2025-05-01'`);
    const account = (await q<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`))[0]!.id;
    await q(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id, description)
       SELECT $1, CASE WHEN bi.expense_type = 'Income' THEN 50 + n * 7 ELSE -(n * 9 + length(bi.name)) END, bp.start_date + n * 3,
              CASE WHEN bi.expense_type = 'Income' THEN 'income' ELSE 'expense' END, bi.id, bp.id, 'Spending'
         FROM budget_period bp CROSS JOIN budget_items bi CROSS JOIN generate_series(1, 3) n
        WHERE bi.status <> 'archived' OR bp.start_date < '2025-05-01'`,
      [account]
    );
    // The emptied envelope: whatever it holds by the end of April is spent then.
    await q(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id, description)
       SELECT $1, -calculate_remaining_for_period_item(bpi.id), bp.start_date + 20, 'expense', bi.id, bp.id, 'Emptied'
         FROM budget_period_items bpi JOIN budget_items bi ON bi.id = bpi.budget_item_id JOIN budget_period bp ON bp.id = bpi.budget_period_id
        WHERE bi.name = 'Old envelope, emptied' AND bp.start_date = '2025-04-01'`,
      [account]
    );
  }, 120_000);

  afterAll(async () => {
    await t?.cleanup();
  }, 120_000);

  it('lists each period\'s items with the figures, rows and order the per-row query gave', async () => {
    const counts: number[] = [];
    for (const period of periods) {
      const [answer, reference] = await withTenant(t.tenantId, async () => [await budgetPeriodItems(period.uuid), await perRowPeriodItems(period.id)]);
      expect(answer, period.start).toEqual(reference);
      counts.push(answer.length);
      // Asked for one item, its row, archived and emptied or not.
      for (const name of ['Old envelope, emptied', 'Old subscription', 'Groceries']) {
        const [item] = await q<{ uuid: string }>('SELECT uuid FROM budget_items WHERE name = $1', [name]);
        const [one, oneReference] = await withTenant(t.tenantId, async () => [
          await budgetPeriodItems(period.uuid, item!.uuid),
          await perRowPeriodItems(period.id, item!.uuid),
        ]);
        expect(one, `${period.start} ${name}`).toEqual(oneReference);
        expect(one).toHaveLength(1);
      }
    }
    // Every item through April; then the emptied envelope and the archived subscription drop out,
    // and the envelope with money left stays.
    expect(counts).toEqual([11, 11, 11, 11, 9, 9, 9, 9, 9, 9]);
    const may = await withTenant(t.tenantId, () => budgetPeriodItems(periods[4]!.uuid));
    expect(may.map((row) => row.budget_item_name)).toContain('Old envelope, money left');
    expect(Number(may.find((row) => row.budget_item_name === 'Old envelope, money left')!.calculated_remaining)).not.toBe(0);
  });

  it('gives the notifications the rows and remaining the per-row query gave', async () => {
    for (const period of periods) {
      const today = `${period.start.slice(0, 8)}15`;
      const [subjects, reference] = await withTenant(t.tenantId, async () => [
        await loadBudgetItemSubjects(today),
        (
          await sql<{ uuid: string; remaining: string }>`
            SELECT bpi.uuid, calculate_remaining_for_period_item(bpi.id) AS remaining
              FROM budget_period_items bpi
              JOIN budget_items bi ON bi.id = bpi.budget_item_id
              JOIN budget_period bp ON bp.id = bpi.budget_period_id
              LEFT JOIN categories c ON c.id = bi.category_id
             WHERE bpi.tenant_id = ${t.tenantId}
               AND bp.start_date <= ${today}::date
               AND bp.end_date >= ${today}::date
               AND COALESCE(bi.status, 'active') = 'active'
          `.execute(getDb())
        ).rows,
      ]);
      // By uuid, not in order: neither query has an ORDER BY, so each answers in its plan's order.
      expect(Object.fromEntries(subjects.map((s) => [s.periodItemUuid, s.facts.remaining])), today).toEqual(
        Object.fromEntries(reference.map((r) => [r.uuid, Number(r.remaining)]))
      );
      // The active items: not the archived or the paused ones.
      expect(subjects).toHaveLength(7);
    }
  });
});
