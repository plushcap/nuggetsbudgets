import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { startRouteHarness, type RouteHarness } from './routeHarness.js';
import { addMonths, firstOfMonth, lastOfMonth } from '../../utils/calendarDate.js';

/**
 * A goal's projected completion is a calendar date in the years a request's may be in
 * (1800–2999), or none. A cent a month toward a million is a hundred million
 * months away: addMonths made an Invalid Date there and threw, so GET /api/goals answered 500
 * for the whole list; a dollar a month gave the year 85,000-odd as "+085359-…", which isn't a
 * 'YYYY-MM-DD' date.
 */
const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

describeDb('Goal projection range', () => {
  let h: RouteHarness;
  let tenant: TestTenant;
  let member: string;
  let today: string;

  const createGoal = async (name: string, monthly: number, target_amount: number = 1_000_000, target_date: string = '2030-01-01') => {
    const res = await h.call(member, 'post', '/api/goals', {
      name,
      target_amount,
      target_date,
      estimated_monthly_contribution: monthly,
    });
    expect(res.status, res.text).toBe(201);
    return res.body.goal.uuid as string;
  };

  beforeAll(async () => {
    h = await startRouteHarness('Goal projection range');
    tenant = await createTestTenant('Goal projection range');
    member = await h.signIn(tenant.userId, tenant.tenantId);
    today = (await tenant.pool.query<{ today: string }>('SELECT app_today()::text AS today')).rows[0].today;
  });

  afterAll(async () => {
    const settled = await Promise.allSettled([h?.close(), tenant?.cleanup()]);
    const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    if (failed) throw failed.reason;
  });

  it('has no completion date past 2999, and the goals list still answers', async () => {
    const cent = await createGoal('A cent a month', 0.01);
    const dollar = await createGoal('A dollar a month', 1);
    const plenty = await createGoal('Plenty a month', 10_000);

    const listed = await h.call(member, 'get', '/api/goals');
    expect(listed.status, listed.text).toBe(200);
    const projected = (uuid: string) =>
      listed.body.goals.find((g: { uuid: string }) => g.uuid === uuid).projected_completion_date as string | null;
    expect(projected(cent)).toBeNull();
    expect(projected(dollar)).toBeNull();
    // A hundred months is a date: saved by the first day of the month a hundred after this one.
    expect(projected(plenty)).toBe(firstOfMonth(addMonths(today, 100)));

    for (const uuid of [cent, dollar]) {
      const detail = await h.call(member, 'get', `/api/goals/${uuid}`);
      expect(detail.status, detail.text).toBe(200);
      expect(detail.body.goal.projection).toMatchObject({ plannedContributionDate: null, pastPerformanceDate: null });
    }
  });

  // A planned amount goes in once in each budget month, this month's first: the months it
  // takes are counted in cents, and saved by the first day of the month after them.
  it('projects the planned amount in calendar months, counted in cents', async () => {
    const planned = async (uuid: string) => {
      const detail = await h.call(member, 'get', `/api/goals/${uuid}`);
      expect(detail.status, detail.text).toBe(200);
      const { plannedContributionMonths: months, plannedContributionDate: date } = detail.body.goal.projection;
      return { months, date };
    };
    const monthStart = (count: number) => firstOfMonth(addMonths(today, count));

    expect(await planned(await createGoal('Ten months', 100, 1000))).toEqual({ months: 10, date: monthStart(10) });
    expect(await planned(await createGoal('A cent over', 100, 1000.01))).toEqual({ months: 11, date: monthStart(11) });
    // As floats 1.10 / 0.10 is 11.000000000000002: twelve months.
    expect(await planned(await createGoal('Dimes', 0.1, 1.1))).toEqual({ months: 11, date: monthStart(11) });

    // A date in this month: what is left of the month is the one month to save in. One amount
    // meets it, by the date; two don't, and are saved by the first of the month after next.
    const monthEnd = lastOfMonth(today);
    expect(await planned(await createGoal('This month, covered', 100, 100, monthEnd))).toEqual({ months: 1, date: monthEnd });
    expect(await planned(await createGoal('Today, covered', 100, 100, today))).toEqual({ months: 1, date: today });
    expect(await planned(await createGoal('This month, short', 50, 100, monthEnd))).toEqual({ months: 2, date: monthStart(2) });
    // The list's date is the planned one, as the goal's page reads its pace.
    const covered = await createGoal('Listed', 100, 300);
    const listed = await h.call(member, 'get', '/api/goals');
    expect(listed.body.goals.find((g: { uuid: string }) => g.uuid === covered).projected_completion_date).toBe(monthStart(3));
    // A date next month has one month too: one amount is saved by its first day.
    expect(await planned(await createGoal('Next month', 100, 100, addMonths(monthEnd, 1)))).toEqual({ months: 1, date: monthStart(1) });
  });
});
