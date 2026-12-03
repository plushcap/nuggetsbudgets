import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import pg from 'pg';
import { withTenant } from '../db/withTenant.js';
import { GoalService } from '../services/GoalService.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The goals list works out every goal's progress in one query and the growth rates in one
 * more, with today read once in the list's own query. Each goal's figures are what the goal's
 * own page works out for it one goal at a time (calculateCurrentProgress, projectCompletion):
 * over goals begun this month and two years ago, with a target reached, short of it, or none,
 * with a monthly plan or none, balances growing or shrinking, accounts linked late, unlinked or
 * hidden for a while, and a goal with no account. And the number of queries doesn't grow with
 * the number of goals.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

/** Statements sent to the database while `counting`: BEGIN, the queries, COMMIT. */
let counting = false;
let statements = 0;
const query = pg.Client.prototype.query;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(pg.Client.prototype as any).query = function (this: pg.Client, ...args: any[]) {
  if (counting) statements++;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (query as any).apply(this, args);
};

describeDb('the goals list', () => {
  let t: TestTenant;
  const service = new GoalService();
  const q = async <T>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows as T[];

  /** A goal begun `monthsAgo` months ago, and its accounts: each linked from `from` months ago (to `to`), holding `step` more each month (less when negative). */
  const goal = async (
    name: string,
    monthsAgo: number,
    target: number | null,
    monthly: number | null,
    accounts: Array<{ from: number; to?: number; step: number; hiddenMonthsAgo?: [number, number] }>
  ) => {
    const [{ id }] = await q<{ id: number }>(
      `INSERT INTO goals (name, status, target_amount, monthly_amount, target_date, created_at)
       VALUES ($1, 'active', $2, $3, CASE WHEN $4::int % 2 = 0 THEN app_today() + 500 END, (app_today() - make_interval(months => $4::int))::date + time '09:00')
       RETURNING id`,
      [name, target, monthly, monthsAgo]
    );
    for (const [i, account] of accounts.entries()) {
      const [{ id: accountId }] = await q<{ id: number }>(
        `INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'savings', 'cash', 'Asset') RETURNING id`,
        [`${name} ${i}`]
      );
      await q(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description)
         SELECT $1, CASE WHEN n = 24 THEN 3000 ELSE $2::numeric END, (app_today() - make_interval(months => n))::date,
                CASE WHEN n = 24 OR $2::numeric > 0 THEN 'income' ELSE 'expense' END, 'Deposit'
           FROM generate_series(0, 24) n`,
        [accountId, account.step]
      );
      await q(
        `INSERT INTO goal_accounts (goal_id, account_id, valid_from, valid_to)
         VALUES ($1, $2, (app_today() - make_interval(months => $3::int))::date,
                 CASE WHEN $4::int IS NOT NULL THEN (app_today() - make_interval(months => $4::int))::date END)`,
        [id, accountId, account.from, account.to ?? null]
      );
      if (account.hiddenMonthsAgo) {
        await q(
          `INSERT INTO account_hidden_ranges (account_id, hidden_from, hidden_to)
           VALUES ($1, (app_today() - make_interval(months => $2::int))::date, (app_today() - make_interval(months => $3::int))::date)`,
          [accountId, ...account.hiddenMonthsAgo]
        );
      }
    }
  };

  /** What the goal's own page works out for each listed goal, one goal at a time. */
  const oneAtATime = (uuids: string[]) =>
    withTenant(t.tenantId, async () => {
      const figures = [];
      for (const uuid of uuids) {
        const id = await service.goalIdOf(uuid);
        const progress = await service.calculateCurrentProgress(id);
        const projection = await service.projectCompletion(id, progress);
        figures.push({
          uuid,
          current_progress: progress.totalProgress,
          remaining_amount: projection.remainingAmount,
          projected_completion_date:
            projection.plannedContributionMonths !== null ? projection.plannedContributionDate : projection.pastPerformanceDate,
        });
      }
      return figures;
    });

  const listed = async () => {
    counting = true;
    statements = 0;
    try {
      return await withTenant(t.tenantId, () => service.listGoals());
    } finally {
      counting = false;
    }
  };

  beforeAll(async () => {
    t = await createTestTenant('Goals list figures');
  }, 60_000);

  afterAll(async () => {
    await t?.cleanup();
  }, 60_000);

  it('answers each goal as its own page does, in a few queries whatever the number of goals', async () => {
    await goal('Emergency fund', 22, 20000, null, [{ from: 22, step: 120 }]);
    const one = await listed();
    expect(one).toHaveLength(1);
    const forOne = statements;

    await goal('New car', 0, 15000, null, [{ from: 0, step: 300 }]);
    await goal('House', 1, 60000, null, [{ from: 1, step: 900 }]);
    await goal('Wedding', 2, 30000, 400, [{ from: 2, step: 500 }]);
    await goal('Travel', 9, 8000, null, [{ from: 9, step: 200 }, { from: 2, step: 4000 }]);
    await goal('Reached', 6, 100, 50, [{ from: 6, step: 80 }]);
    await goal('No target', 12, null, 75, [{ from: 12, step: 60 }]);
    await goal('Shrinking', 7, 9000, null, [{ from: 7, step: -40 }]);
    await goal('Unlinked one', 14, 12000, null, [{ from: 14, step: 150 }, { from: 10, to: 1, step: 700 }]);
    await goal('Hidden a while', 11, 25000, 200, [{ from: 11, step: 220, hiddenMonthsAgo: [5, 2] }, { from: 11, step: 30 }]);
    await goal('Nothing linked', 5, 1000, null, []);

    const goals = await listed();
    expect(goals).toHaveLength(11);
    // Progress and growth in one query each for the whole list: no query per goal.
    expect(statements).toBe(forOne);

    const reference = await oneAtATime(goals.map((g) => g.uuid));
    expect(
      goals.map((g) => ({
        uuid: g.uuid,
        current_progress: g.current_progress,
        remaining_amount: g.remaining_amount,
        projected_completion_date: g.projected_completion_date,
      }))
    ).toEqual(reference);
    // The goals cover every kind of projection: at a plan, at past growth, reached, none.
    const dates = goals.map((g) => g.projected_completion_date);
    expect(dates.filter((d) => d === null).length).toBeGreaterThanOrEqual(3);
    expect(new Set(dates.filter((d) => d !== null)).size).toBeGreaterThanOrEqual(5);
    // The list answers no field of its own working: no first day, no today.
    expect(Object.keys(goals[0]!)).not.toContain('first_day');
    expect(Object.keys(goals[0]!)).not.toContain('today');
  }, 120_000);
});
