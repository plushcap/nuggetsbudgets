import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { contributionLimitsFor, type RetirementPaycheckHint } from '@nuggets/shared';
import { withTenant } from '../../../db/withTenant.js';
import { paycheckHintsOf } from '../paycheckHints.js';
import { createTestTenant, type TestTenant } from '../../../test/testTenant.js';
import { addDays, addMonths, daysBetween, lastOfMonth } from '../../../utils/calendarDate.js';

/**
 * paycheckHintsOf at fixed days: the run rate of each job (a person's paychecks from one
 * employer). How often it pays, read from its regular paydays' gaps (every week, two weeks, four
 * weeks, twice a month, monthly) on month ends, leap days, paydays and the days after, and from one
 * paycheck's stated pay period; its regular pay a payday, the middle of its last three (a partial
 * first paycheck or an overtime week doesn't set it; a raise shows after two); bonuses and
 * commissions once (a yearly bonus paid early, once; commission with most paychecks, as pay); jobs
 * no longer paid left out (a change of job, someone who stopped, someone back at work); two jobs
 * at once; and the premiums now. Made-up figures, written straight into one ledger, each paycheck
 * in one statement (for the totals check at COMMIT).
 */

type Person = { id: number; uuid: string; birth_date: string };
/** A line item: its group, the default category it is filed under (by default_key), and its amount (pre-signed). */
type L = [group: string, category: string, amount: number];
const reg = (amount: number): L => ['earnings', 'regular_pay', amount];
const bonus = (amount: number): L => ['earnings', 'bonus', amount];
const commission = (amount: number): L => ['earnings', 'commission', amount];
const overtime = (amount: number): L => ['earnings', 'overtime', amount];
const traditional = (amount: number): L => ['retirement', 'pretax_retirement_deferral', -amount];
const roth = (amount: number): L => ['retirement', 'roth_retirement_deferral', -amount];
const afterTax = (amount: number): L => ['retirement', 'after_tax_retirement_deferral', -amount];
/** A day's weekday, 0 for Sunday (2023-01-01 was one). */
const weekday = (date: string) => daysBetween('2023-01-01', date) % 7;
const medical = (amount: number): L => ['health_benefits', 'medical', -amount];

describe('paycheck hints: each job’s run rate', () => {
  let tenant: TestTenant;
  let acme: number;
  let beta: number;
  const person = async (name: string, birth = '1980-01-01') =>
    (await tenant.pool.query(`INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, $2, 'self') RETURNING id, uuid, birth_date::text`, [name, birth])).rows[0] as Person;
  /** A paycheck with its line items, each under the ledger's default category: gross pay is its earnings, net pay gross plus the deductions. */
  const pay = async (who: Person, employer: number, date: string, lines: L[], period: [string, string] | null = null, sequence = 1) => {
    const gross = lines.filter(([g]) => g === 'earnings').reduce((sum, [, , a]) => sum + a, 0);
    const net = gross + lines.filter(([g]) => !['earnings', 'employer_paid'].includes(g)).reduce((sum, [, , a]) => sum + a, 0);
    await tenant.pool.query(
      `WITH pc AS (
         INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay, period_start, period_end, sequence)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id)
       INSERT INTO paycheck_line_items (paycheck_id, category_id, amount, position)
       SELECT pc.id, c.id, l.a, l.n FROM pc, jsonb_to_recordset($9::jsonb) AS l(g text, t text, a numeric, n int)
         JOIN paycheck_categories c ON c.default_key = l.t`,
      [who.id, employer, date, gross.toFixed(2), net.toFixed(2), period?.[0] ?? null, period?.[1] ?? null, sequence, JSON.stringify(lines.map(([g, t, a], n) => ({ g, t, a, n })))],
    );
  };
  const every = (from: string, to: string, days: number) => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, days)) out.push(d);
    return out;
  };
  const months = (from: string, to: string, day: (first: string) => string) => {
    const out: string[] = [];
    for (let m = from; m <= to; m = addMonths(m, 1)) out.push(day(m));
    return out;
  };
  const hint = async (today: string, who: Person): Promise<RetirementPaycheckHint> => {
    const [answer] = await withTenant(tenant.tenantId, () => paycheckHintsOf(today, [who]));
    if (!answer) throw new Error(`No hint for ${who.uuid} on ${today}`);
    return answer;
  };
  /** A year's pay and the premiums a month, as the hint has them on `today`. */
  const figures = async (today: string, who: Person) => {
    const h = await hint(today, who);
    return { today, annual: h.earnings.annual_cents, premiums: h.premiums?.monthly_cents ?? null };
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Paycheck hints run rate');
    acme = (await tenant.pool.query(`INSERT INTO employers (name) VALUES ('Acme') RETURNING id`)).rows[0].id;
    beta = (await tenant.pool.query(`INSERT INTO employers (name) VALUES ('Beta') RETURNING id`)).rows[0].id;
  });
  afterAll(async () => tenant?.cleanup());

  it('reads a monthly payee on the month’s last day the same on every day, month ends and leap days too', async () => {
    const p = await person('Month end');
    for (const d of months('2025-01-01', '2029-06-01', lastOfMonth)) await pay(p, acme, d, [reg(1000), medical(30)]);
    for (const today of ['2026-03-31', '2026-05-30', '2026-12-30', '2026-01-01', '2026-01-31', '2028-02-28', '2028-02-29', '2029-02-28', '2027-02-28', '2026-11-22']) {
      expect(await figures(today, p)).toEqual({ today, annual: 1_200_000, premiums: 3_000 });
    }
    expect((await hint('2026-11-22', p)).jobs).toEqual([
      {
        employer: { uuid: expect.any(String), name: 'Acme' },
        last_pay_date: '2026-10-31',
        regular_paydays: 12,
        paychecks_a_year: 12,
        current: true,
        regular_per_payday_cents: 100_000,
        regular_annual_cents: 1_200_000,
        irregular_cents: 0,
        premiums_monthly_cents: 3_000,
      },
    ]);
  });

  it('tells every week, every two weeks, every four weeks and twice a month apart, on a payday and after it', async () => {
    const weekly = await person('Weekly');
    const twoWeekly = await person('Two-weekly');
    const fourWeekly = await person('Four-weekly');
    const midAndEnd = await person('15th and last');
    const firstAndMid = await person('1st and 15th');
    for (const d of every('2025-01-03', '2026-12-31', 7)) await pay(weekly, acme, d, [reg(1000), medical(25)]);
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(twoWeekly, acme, d, [reg(2000), medical(100)]);
    for (const d of every('2025-01-02', '2026-12-31', 28)) await pay(fourWeekly, acme, d, [reg(4000), medical(100)]);
    for (const m of months('2025-01-01', '2026-12-01', (m) => m)) {
      await pay(midAndEnd, acme, `${m.slice(0, 8)}15`, [reg(2500), medical(50)]);
      await pay(midAndEnd, acme, lastOfMonth(m), [reg(2500), medical(50)]);
      await pay(firstAndMid, acme, m, [reg(2500)]);
      await pay(firstAndMid, acme, `${m.slice(0, 8)}15`, [reg(2500)]);
    }
    for (const today of ['2026-11-20', '2026-11-21', '2026-11-27', '2026-11-30', '2026-11-15', '2026-03-01']) {
      expect(await figures(today, weekly)).toEqual({ today, annual: 5_200_000, premiums: Math.round((2_500 * 52) / 12) });
      expect(await figures(today, twoWeekly)).toEqual({ today, annual: 5_200_000, premiums: Math.round((10_000 * 26) / 12) });
      expect(await figures(today, fourWeekly)).toEqual({ today, annual: 5_200_000, premiums: Math.round((10_000 * 13) / 12) });
      expect(await figures(today, midAndEnd)).toEqual({ today, annual: 6_000_000, premiums: 10_000 });
      // Half its gaps are 14 days, but it is paid twice a month, not every two weeks.
      expect(await figures(today, firstAndMid)).toEqual({ today, annual: 6_000_000, premiums: null });
    }
  });

  it('counts two jobs at once, each at its own pace', async () => {
    const both = await person('Two jobs');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(both, acme, d, [reg(2000), medical(100)]);
    for (const d of months('2025-01-01', '2026-12-01', (m) => `${m.slice(0, 8)}15`)) await pay(both, beta, d, [reg(1000)]);
    for (const today of ['2026-11-22', '2026-11-20', '2026-11-15', '2026-07-01', '2026-03-16']) {
      expect(await figures(today, both)).toEqual({ today, annual: 6_400_000, premiums: 21_667 });
    }
    expect((await hint('2026-11-22', both)).jobs.map((j) => [j.employer.name, j.paychecks_a_year, j.regular_annual_cents, j.premiums_monthly_cents])).toEqual([
      ['Acme', 26, 5_200_000, 21_667],
      ['Beta', 12, 1_200_000, null],
    ]);
    // Both begun in August: the same.
    const late = await person('Two jobs from August');
    for (const d of every('2026-08-07', '2026-11-22', 14)) await pay(late, acme, d, [reg(2000), medical(100)]);
    for (const d of ['2026-08-15', '2026-09-15', '2026-10-15', '2026-11-15']) await pay(late, beta, d, [reg(1000)]);
    expect(await figures('2026-11-22', late)).toEqual({ today: '2026-11-22', annual: 6_400_000, premiums: 21_667 });
  });

  it('reads only the job they have now after a change of job, and nothing of one they left', async () => {
    // Every two weeks at Acme to the end of May, then monthly at Beta.
    const changed = await person('Two-weekly then monthly');
    for (const d of every('2025-01-03', '2026-05-29', 14)) await pay(changed, acme, d, [reg(2000), medical(100)]);
    for (const d of months('2026-06-01', '2026-12-01', lastOfMonth)) await pay(changed, beta, d, [reg(6000), medical(300)]);
    for (const today of ['2026-11-22', '2026-11-30', '2027-01-05']) expect(await figures(today, changed)).toEqual({ today, annual: 7_200_000, premiums: 30_000 });
    const after = await hint('2026-11-22', changed);
    expect(after.jobs.map((j) => [j.employer.name, j.current])).toEqual([
      ['Beta', true],
      ['Acme', false],
    ]);
    expect((await hint('2027-01-05', changed)).deferrals).toBeNull();
    // Monthly at Acme (the 15th) to April, then every two weeks at Beta from May 8: Acme counts
    // until a month and 5 days after its last payday (May 20), beside Beta's first paycheck, whose
    // pace isn't known yet.
    const other = await person('Monthly then two-weekly');
    for (const d of months('2025-01-01', '2026-04-01', (m) => `${m.slice(0, 8)}15`)) await pay(other, acme, d, [reg(5000)]);
    for (const d of every('2026-05-08', '2026-12-31', 14)) await pay(other, beta, d, [reg(2500), medical(80)]);
    for (const today of ['2026-11-22', '2026-11-20']) expect(await figures(today, other)).toEqual({ today, annual: 6_500_000, premiums: 17_333 });
    expect(await figures('2026-05-07', other)).toEqual({ today: '2026-05-07', annual: 6_000_000, premiums: null });
    const early = await hint('2026-05-20', other);
    expect(early.earnings).toMatchObject({ annual_cents: 6_000_000, unavailable: null });
    expect(early.jobs.map((j) => [j.employer.name, j.current, j.regular_paydays, j.paychecks_a_year])).toEqual([
      ['Beta', true, 1, null],
      ['Acme', true, 11, 12],
    ]);
    expect(early.premiums).toBeNull();
    expect(await figures('2026-05-22', other)).toEqual({ today: '2026-05-22', annual: 6_500_000, premiums: 17_333 });
  });

  it('gives someone back at work their new job’s pace, and no pay now for someone who stopped two months ago', async () => {
    const back = await person('Back at work');
    await pay(back, acme, '2023-03-15', [reg(1500)]);
    for (const d of every('2026-09-04', '2026-11-22', 14)) await pay(back, beta, d, [reg(2000), medical(100)]);
    expect(await figures('2026-11-22', back)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: 21_667 });
    expect((await hint('2026-11-22', back)).jobs.map((j) => j.employer.name)).toEqual(['Beta']);

    const stopped = await person('Stopped');
    for (const d of every('2025-01-03', '2026-09-18', 14)) await pay(stopped, acme, d, [reg(2000), medical(100), ['retirement', 'pretax_retirement_deferral', -100]]);
    const h = await hint('2026-11-22', stopped);
    expect(h.earnings).toMatchObject({ annual_cents: null, regular_annual_cents: 0, unavailable: 'not_paid_recently' });
    expect(h.premiums).toBeNull();
    expect(h.jobs[0]).toMatchObject({ current: false, paychecks_a_year: 26, premiums_monthly_cents: null });
    // This year's deferrals still count; none at the next year's start.
    expect(h.deferrals?.total_cents).toBe(every('2026-01-02', '2026-09-18', 14).length * 10_000);
    expect((await hint('2027-01-02', stopped)).deferrals).toBeNull();
  });

  it('adds bonuses once and never annualizes them, on a day of their own or with a paycheck', async () => {
    // A 5,000.00 sign-on bonus two weeks before the first paycheck.
    const signOn = await person('Sign-on');
    await pay(signOn, acme, '2026-09-25', [bonus(5000)]);
    for (const d of every('2026-10-09', '2026-11-22', 14)) await pay(signOn, acme, d, [reg(2000), medical(100)]);
    expect((await hint('2026-11-22', signOn)).earnings).toMatchObject({ annual_cents: 5_700_000, regular_annual_cents: 5_200_000, irregular_cents: 500_000 });
    // A bonus check on the same day as a starter's second paycheck.
    const sameDay = await person('Bonus the same day');
    for (const d of every('2026-10-09', '2026-11-22', 14)) await pay(sameDay, acme, d, [reg(2000)]);
    await pay(sameDay, acme, '2026-10-23', [bonus(10000)], null, 2);
    expect((await hint('2026-11-22', sameDay)).earnings).toMatchObject({ annual_cents: 6_200_000, regular_annual_cents: 5_200_000, irregular_cents: 1_000_000 });
    // A 10,000.00 bonus, then one paycheck: with no pay period, how often isn't known yet.
    const oneSoFar = await person('One paycheck so far');
    await pay(oneSoFar, acme, '2026-11-06', [bonus(10000)]);
    await pay(oneSoFar, acme, '2026-11-20', [reg(3000), medical(100)]);
    expect((await hint('2026-11-22', oneSoFar)).earnings).toMatchObject({ annual_cents: null, unavailable: 'one_paycheck', irregular_cents: 1_000_000 });
    expect((await hint('2026-11-22', oneSoFar)).premiums).toBeNull();
    // The same with its two-week pay period on the stub: 26 a year, and the bonus once.
    const withPeriod = await person('One paycheck, its period given');
    await pay(withPeriod, acme, '2026-11-06', [bonus(10000)]);
    await pay(withPeriod, acme, '2026-11-20', [reg(3000), medical(100)], ['2026-11-03', '2026-11-16']);
    expect(await figures('2026-11-22', withPeriod)).toEqual({ today: '2026-11-22', annual: 8_800_000, premiums: 21_667 });
    // Commission only: no regular pay to run on.
    const commission = await person('Commission only');
    for (const d of ['2026-09-30', '2026-10-31']) await pay(commission, acme, d, [['earnings', 'commission', 1500]]);
    expect((await hint('2026-11-22', commission)).earnings).toMatchObject({ annual_cents: null, unavailable: 'no_regular_pay', irregular_cents: 300_000 });
  });

  it('reads a payday’s pay as the middle of the last three, so a partial first paycheck or an overtime week doesn’t set it', async () => {
    // A new hire's first paycheck covers six days, then a full two weeks.
    const partial = await person('Partial first paycheck');
    await pay(partial, acme, '2026-11-06', [reg(857.14), medical(100)], ['2026-10-29', '2026-11-03']);
    await pay(partial, acme, '2026-11-20', [reg(2000), medical(100)], ['2026-11-04', '2026-11-17']);
    expect(await figures('2026-11-22', partial)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: 21_667 });
    // Only the partial one so far: a six-day period says nothing of how often.
    const onlyPartial = await person('Only a partial paycheck');
    await pay(onlyPartial, acme, '2026-11-20', [reg(800), medical(200)], ['2026-11-10', '2026-11-15']);
    expect(await hint('2026-11-22', onlyPartial)).toMatchObject({ earnings: { annual_cents: null, unavailable: 'one_paycheck' }, premiums: null });
    // An overtime week among two-weekly paychecks.
    const overtime = await person('Overtime week');
    for (const d of every('2026-06-05', '2026-11-22', 14)) await pay(overtime, acme, d, d === '2026-11-13' ? [reg(2000), ['earnings', 'overtime', 600]] : [reg(2000)]);
    expect((await hint('2026-11-22', overtime)).earnings.annual_cents).toBe(5_200_000);
    // Monthly paychecks whose stubs print two-week periods: the pay dates say monthly.
    const periods = await person('Monthly, two-week periods');
    for (const d of ['2026-09-15', '2026-10-15', '2026-11-15']) await pay(periods, acme, d, [reg(6000), medical(300)], [addDays(d, -13), d]);
    expect(await figures('2026-11-22', periods)).toEqual({ today: '2026-11-22', annual: 7_200_000, premiums: 30_000 });
    // A weekly starter's three paychecks.
    const weekly = await person('Weekly starter');
    for (const d of ['2026-11-06', '2026-11-13', '2026-11-20']) await pay(weekly, acme, d, [reg(1000), medical(25)]);
    expect(await figures('2026-11-22', weekly)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: 10_833 });
  });

  it('after a change of job, counts the old one until its own gap and 5 days have passed, then the new one alone', async () => {
    // Monthly at Acme to April 30, then every two weeks at Beta from May 8: Acme counts to June 4.
    const toTwoWeekly = await person('Monthly, then every two weeks elsewhere');
    for (const d of months('2025-01-01', '2026-04-01', lastOfMonth)) await pay(toTwoWeekly, acme, d, [reg(5000)]);
    for (const d of every('2026-05-08', '2026-12-31', 14)) await pay(toTwoWeekly, beta, d, [reg(2500)]);
    expect((await hint('2026-05-07', toTwoWeekly)).earnings.annual_cents).toBe(6_000_000);
    // Beta's first paycheck: its pace isn't known yet, so Acme's alone.
    expect((await hint('2026-05-10', toTwoWeekly)).earnings).toMatchObject({ annual_cents: 6_000_000, unavailable: null });
    for (const today of ['2026-05-22', '2026-06-04']) {
      const h = await hint(today, toTwoWeekly);
      expect([today, h.earnings.annual_cents, h.jobs.map((j) => [j.employer.name, j.paychecks_a_year, j.current])]).toEqual([
        today,
        12_500_000,
        [
          ['Beta', 26, true],
          ['Acme', 12, true],
        ],
      ]);
    }
    for (const today of ['2026-06-05', '2026-06-12', '2026-06-20', '2026-11-22']) {
      const h = await hint(today, toTwoWeekly);
      expect([today, h.earnings.annual_cents, h.jobs.map((j) => [j.employer.name, j.paychecks_a_year, j.current])]).toEqual([
        today,
        6_500_000,
        [
          ['Beta', 26, true],
          ['Acme', 12, false],
        ],
      ]);
    }
    // Every two weeks at Acme (Fridays) to October 23, then every two weeks at Beta (Wednesdays)
    // from November 4: Acme counts to November 11.
    const twoWeeklyToTwoWeekly = await person('Every two weeks, then every two weeks elsewhere');
    for (const d of every('2025-01-03', '2026-10-23', 14)) await pay(twoWeeklyToTwoWeekly, acme, d, [reg(2000)]);
    for (const d of every('2026-11-04', '2027-01-31', 14)) await pay(twoWeeklyToTwoWeekly, beta, d, [reg(2500)]);
    for (const today of ['2026-11-01', '2026-11-06', '2026-11-11']) expect([today, (await hint(today, twoWeeklyToTwoWeekly)).earnings.annual_cents]).toEqual([today, 5_200_000]);
    for (const today of ['2026-11-18', '2026-11-22', '2026-12-05', '2026-12-14']) {
      const h = await hint(today, twoWeeklyToTwoWeekly);
      expect([today, h.earnings.annual_cents, h.jobs.map((j) => [j.employer.name, j.paychecks_a_year, j.current])]).toEqual([
        today,
        6_500_000,
        [
          ['Beta', 26, true],
          ['Acme', 26, false],
        ],
      ]);
    }
  });

  it('reads the last Friday of the month, and a new job’s Jan 31 and Feb 28, as monthly, not every four weeks', async () => {
    const lastFriday = await person('Last Friday');
    for (const m of months('2025-01-01', '2026-12-01', (m) => m)) {
      let d = lastOfMonth(m);
      while (weekday(d) !== 5) d = addDays(d, -1);
      await pay(lastFriday, acme, d, [reg(6000)]);
    }
    for (const today of ['2026-11-28', '2026-11-27', '2026-10-31']) expect(await figures(today, lastFriday)).toEqual({ today, annual: 7_200_000, premiums: null });
    expect((await hint('2026-11-28', lastFriday)).jobs[0]?.paychecks_a_year).toBe(12);
    const newMonthly = await person('New monthly job');
    for (const d of ['2026-01-31', '2026-02-28']) await pay(newMonthly, acme, d, [reg(6000)]);
    expect(await figures('2026-03-10', newMonthly)).toEqual({ today: '2026-03-10', annual: 7_200_000, premiums: null });
  });

  it('reads one paycheck’s stated period: a calendar month is monthly, half of one twice a month, two weeks every two weeks', async () => {
    const month = await person('Paid for February');
    await pay(month, acme, '2026-02-27', [reg(6000)], ['2026-02-01', '2026-02-28']);
    expect(await figures('2026-03-05', month)).toEqual({ today: '2026-03-05', annual: 7_200_000, premiums: null });
    const halfMonth = await person('Paid for the second half of February');
    await pay(halfMonth, acme, '2026-02-27', [reg(2500)], ['2026-02-16', '2026-02-28']);
    expect(await figures('2026-03-05', halfMonth)).toEqual({ today: '2026-03-05', annual: 6_000_000, premiums: null });
    const firstHalf = await person('Paid for the first half of March');
    await pay(firstHalf, acme, '2026-03-13', [reg(2500)], ['2026-03-01', '2026-03-15']);
    expect((await hint('2026-03-20', firstHalf)).jobs[0]?.paychecks_a_year).toBe(24);
    const twoWeeks = await person('Paid for two weeks');
    await pay(twoWeeks, acme, '2026-02-27', [reg(2000)], ['2026-02-09', '2026-02-22']);
    expect((await hint('2026-03-05', twoWeeks)).jobs[0]?.paychecks_a_year).toBe(26);
  });

  it('tells every two weeks from twice a month by the days of the month, a new job’s holiday-moved payday too', async () => {
    // A new job every two weeks, its third payday a day early (a holiday): every two weeks.
    const third = await person('Third payday a day early');
    for (const d of ['2026-10-23', '2026-11-06', '2026-11-19']) await pay(third, acme, d, [reg(2000)]);
    expect(await figures('2026-11-22', third)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: null });
    const fifth = await person('Fifth payday a day early');
    for (const d of ['2026-09-25', '2026-10-09', '2026-10-23', '2026-11-06', '2026-11-19']) await pay(fifth, acme, d, [reg(2000)]);
    expect(await figures('2026-11-22', fifth)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: null });
    // The 15th and the last day, each a weekday: Friday when it is on a weekend.
    const shifted = await person('15th and last, weekend moved');
    for (const m of months('2025-01-01', '2026-12-01', (m) => m)) {
      for (let d of [`${m.slice(0, 8)}15`, lastOfMonth(m)]) {
        while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, -1);
        await pay(shifted, acme, d, [reg(2500)]);
      }
    }
    for (const today of ['2026-11-22', '2026-03-01', '2026-11-30']) expect(await figures(today, shifted)).toEqual({ today, annual: 6_000_000, premiums: null });
  });

  it('shows a raise after two paychecks at it, every two weeks or monthly', async () => {
    const twoWeekly = await person('Raise in October, every two weeks');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(twoWeekly, acme, d, [reg(d >= '2026-10-09' ? 2400 : 2000)]);
    expect(await figures('2026-10-10', twoWeekly)).toEqual({ today: '2026-10-10', annual: 5_200_000, premiums: null });
    for (const today of ['2026-10-24', '2026-11-07', '2026-11-22']) expect(await figures(today, twoWeekly)).toEqual({ today, annual: 6_240_000, premiums: null });
    const monthly = await person('Raise from September 30, monthly');
    for (const d of months('2025-01-01', '2026-12-01', lastOfMonth)) await pay(monthly, acme, d, [reg(d >= '2026-09-30' ? 6000 : 5000)]);
    expect(await figures('2026-10-05', monthly)).toEqual({ today: '2026-10-05', annual: 6_000_000, premiums: null });
    for (const today of ['2026-11-05', '2026-12-05']) expect(await figures(today, monthly)).toEqual({ today, annual: 7_200_000, premiums: null });
  });

  it('reads overtime on every other paycheck as the middle of the last three: with it, or without', async () => {
    const p = await person('Overtime every other paycheck');
    for (const [k, d] of every('2025-01-03', '2026-12-31', 14).entries()) await pay(p, acme, d, k % 2 === 1 ? [reg(2000), overtime(400)] : [reg(2000)]);
    // Oct 23 and Nov 20 with overtime, Nov 6 without; then Oct 9 and Nov 6 without, Oct 23 with.
    expect(await figures('2026-11-22', p)).toEqual({ today: '2026-11-22', annual: 6_240_000, premiums: null });
    expect(await figures('2026-11-08', p)).toEqual({ today: '2026-11-08', annual: 5_200_000, premiums: null });
  });

  it('runs the premiums of 24 of 26 paychecks, none taken from a month’s third, at 24 a year', async () => {
    const p = await person('Premiums on 24 of 26');
    const paydays = every('2025-01-03', '2026-12-31', 14);
    for (const d of paydays) {
      const third = paydays.filter((other) => other.slice(0, 7) === d.slice(0, 7) && other < d).length === 2;
      await pay(p, acme, d, third ? [reg(2000)] : [reg(2000), medical(100)]);
    }
    for (const today of ['2026-11-22', '2026-08-01', '2026-02-02']) expect(await figures(today, p)).toEqual({ today, annual: 5_200_000, premiums: 20_000 });
    expect((await hint('2026-11-22', p)).premiums).toEqual({ monthly_cents: 20_000, by_category: [{ uuid: expect.any(String), name: 'Medical', monthly_cents: 20_000 }] });
    // Premiums from the first paycheck of each month only: 12 a year.
    const firsts = await person('Premiums from each month’s first paycheck');
    for (const d of paydays) {
      const first = !paydays.some((other) => other.slice(0, 7) === d.slice(0, 7) && other < d);
      await pay(firsts, acme, d, first ? [reg(2000), medical(100)] : [reg(2000)]);
    }
    expect(await figures('2026-11-22', firsts)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: 10_000 });
  });

  it('counts a yearly bonus paid a little early once, and two bonuses of a year both', async () => {
    const early = await person('Yearly bonus paid early');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(early, acme, d, d === '2025-03-14' ? [reg(2000), bonus(10000)] : [reg(2000)]);
    await pay(early, acme, '2026-03-10', [bonus(10000)]);
    const h = await hint('2026-03-12', early);
    expect(h.earnings).toMatchObject({ annual_cents: 6_200_000, regular_annual_cents: 5_200_000, irregular_cents: 1_000_000 });
    expect(h.jobs[0]?.irregular_cents).toBe(1_000_000);
    // Half a year apart: two bonuses.
    const twice = await person('Two bonuses a year');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(twice, acme, d, [reg(2000)]);
    for (const d of ['2025-12-15', '2026-06-15']) await pay(twice, acme, d, [bonus(5000)]);
    expect((await hint('2026-11-22', twice)).earnings).toMatchObject({ annual_cents: 6_200_000, irregular_cents: 1_000_000 });
  });

  it('leaves out a bonus paid under an employer record that isn’t current (a known limit)', async () => {
    const p = await person('Bonus from another record');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(p, acme, d, [reg(2000)]);
    await pay(p, beta, '2026-08-20', [bonus(10000)]);
    const h = await hint('2026-11-22', p);
    expect(h.earnings).toMatchObject({ annual_cents: 5_200_000, irregular_cents: 0 });
    expect(h.jobs.map((j) => [j.employer.name, j.current, j.irregular_cents])).toEqual([
      ['Acme', true, 0],
      ['Beta', false, 1_000_000],
    ]);
  });

  it('counts commission on most paychecks as pay, and on fewer as commission, once', async () => {
    const every14 = every('2026-09-04', '2026-11-22', 14);
    const always = await person('Commission every paycheck');
    for (const d of every14) await pay(always, acme, d, [reg(1000), commission(1000)]);
    const h = await hint('2026-11-22', always);
    expect(h.earnings).toMatchObject({ annual_cents: 5_200_000, regular_annual_cents: 5_200_000, irregular_cents: 0 });
    expect(h.jobs[0]).toMatchObject({ regular_per_payday_cents: 200_000, paychecks_a_year: 26, irregular_cents: 0 });
    // Three of the last four: pay. Two of them: commission, added once.
    const most = await person('Commission on three of four');
    for (const [k, d] of every14.entries()) await pay(most, acme, d, k === every14.length - 2 ? [reg(1000)] : [reg(1000), commission(1000)]);
    expect((await hint('2026-11-22', most)).earnings).toMatchObject({ annual_cents: 5_200_000, irregular_cents: 0 });
    const some = await person('Commission on two of four');
    for (const [k, d] of every14.entries()) await pay(some, acme, d, k % 2 === 0 ? [reg(1000)] : [reg(1000), commission(1000)]);
    expect((await hint('2026-11-22', some)).earnings).toMatchObject({ regular_annual_cents: 2_600_000, irregular_cents: 300_000, annual_cents: 2_900_000 });
  });

  it('keeps the pace through weeks unpaid and checks off the cycle, and this year’s deferrals with the catch-up at 60 to 63', async () => {
    // Weekly, three weeks unpaid in August.
    const weekly = await person('Weekly, three weeks unpaid');
    for (const d of every('2025-01-03', '2026-12-31', 7)) if (d < '2026-08-07' || d > '2026-08-21') await pay(weekly, acme, d, [reg(1000)]);
    expect(await figures('2026-11-22', weekly)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: null });
    // A 150.00 check of regular pay beside a payday's (sequence 2), and three on days of their own.
    const beside = await person('Off-cycle check on a payday');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(beside, acme, d, [reg(2000)]);
    await pay(beside, acme, '2026-11-06', [reg(150)], null, 2);
    expect(await figures('2026-11-22', beside)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: null });
    const own = await person('Off-cycle checks on days of their own');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(own, acme, d, [reg(2000)]);
    for (const d of ['2026-03-11', '2026-06-10', '2026-09-09']) await pay(own, acme, d, [reg(150)]);
    expect(await figures('2026-11-22', own)).toEqual({ today: '2026-11-22', annual: 5_200_000, premiums: null });
    // 61 at the year's end: the larger catch-up.
    const sixtyOne = await person('Sixty-one', '1965-06-01');
    const paid2026 = every('2025-01-03', '2026-12-31', 14).filter((d) => d >= '2026-01-01' && d <= '2026-11-22');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(sixtyOne, acme, d, [reg(4000), traditional(1000)]);
    const limits = contributionLimitsFor(2026, 2026, 0, 61, false);
    expect((await hint('2026-11-22', sixtyOne)).deferrals).toEqual({
      year: 2026,
      total_cents: paid2026.length * 100_000,
      roth_cents: 0,
      after_tax_cents: 0,
      limit_cents: limits.deferral_cents,
      catch_up_cents: limits.catch_up_cents,
      limit_year: 2026,
      employer_match_cents: 0,
    });
    expect(limits.catch_up_cents).toBeGreaterThan(contributionLimitsFor(2026, 2026, 0, 55, false).catch_up_cents);
  });

  it('adds up last year’s and this year’s money into a plan by source, after-tax money apart from the deferrals', async () => {
    // Every two weeks from 2024: 2024 is before last year, so left out.
    const p = await person('Mega backdoor');
    const paydays = every('2024-12-20', '2026-11-20', 14);
    for (const d of paydays) await pay(p, acme, d, [reg(5000), traditional(600), roth(300), afterTax(1500)]);
    // A person with paychecks but no money into a plan: no years.
    const none = await person('No plan money');
    await pay(none, acme, '2026-11-06', [reg(2000)]);
    const h = await hint('2026-11-22', p);
    const of = (year: string) => paydays.filter((d) => d.startsWith(year));
    expect(h.contributions_by_year).toEqual([
      { year: 2025, through: of('2025').at(-1), pretax_cents: of('2025').length * 60_000, roth_cents: of('2025').length * 30_000, after_tax_cents: of('2025').length * 150_000 },
      { year: 2026, through: '2026-11-20', pretax_cents: of('2026').length * 60_000, roth_cents: of('2026').length * 30_000, after_tax_cents: of('2026').length * 150_000 },
    ]);
    // The deferrals are pre-tax and Roth; the after-tax money is beside them, not in the total.
    expect(h.deferrals).toMatchObject({ total_cents: of('2026').length * 90_000, roth_cents: of('2026').length * 30_000, after_tax_cents: of('2026').length * 150_000 });
    expect((await hint('2026-11-22', none)).contributions_by_year).toEqual([]);
  });

  it('reads every four weeks with a holiday-moved payday (27 days, then 29) as 13 a year', async () => {
    // Every 28 days from Thursday 2025-01-02; New Year's Day 2026 paid on December 31.
    const p = await person('Every four weeks, New Year moved');
    for (const d of every('2025-01-02', '2026-12-31', 28)) await pay(p, acme, d === '2026-01-01' ? '2025-12-31' : d, [reg(4000), medical(100)]);
    for (const today of ['2026-01-10', '2026-02-01', '2026-11-22']) expect(await figures(today, p)).toEqual({ today, annual: 5_200_000, premiums: 10_833 });
    expect((await hint('2026-01-10', p)).jobs[0]?.paychecks_a_year).toBe(13);
  });

  it('counts a new side job beside a main job, monthly or every two weeks, and keeps the main job’s premiums', async () => {
    // Monthly at Acme (the last day), with 200.00 of premiums; every week at Beta from Friday November 6.
    const monthlyMain = await person('Monthly main job, weekly side job');
    for (const d of months('2025-01-01', '2026-12-01', lastOfMonth)) await pay(monthlyMain, acme, d, [reg(6000), medical(200)]);
    for (const d of every('2026-11-06', '2026-12-31', 7)) await pay(monthlyMain, beta, d, [reg(500)]);
    // Beta's first paycheck: its pace isn't known yet.
    expect(await figures('2026-11-07', monthlyMain)).toEqual({ today: '2026-11-07', annual: 7_200_000, premiums: 20_000 });
    for (const today of ['2026-11-14', '2026-11-22']) expect(await figures(today, monthlyMain)).toEqual({ today, annual: 9_800_000, premiums: 20_000 });
    expect((await hint('2026-11-22', monthlyMain)).jobs.map((j) => [j.employer.name, j.paychecks_a_year, j.current])).toEqual([
      ['Beta', 52, true],
      ['Acme', 12, true],
    ]);
    // Every two weeks at Acme (Fridays), 100.00 of premiums; every week at Beta from Wednesday November 18.
    const twoWeeklyMain = await person('Two-weekly main job, weekly side job');
    for (const d of every('2025-01-03', '2026-12-31', 14)) await pay(twoWeeklyMain, acme, d, [reg(2000), medical(100)]);
    for (const d of every('2026-11-18', '2026-12-31', 7)) await pay(twoWeeklyMain, beta, d, [reg(500)]);
    expect(await figures('2026-11-19', twoWeeklyMain)).toEqual({ today: '2026-11-19', annual: 5_200_000, premiums: 21_667 });
    expect(await figures('2026-11-25', twoWeeklyMain)).toEqual({ today: '2026-11-25', annual: 7_800_000, premiums: 21_667 });
  });

  it('ends an old job soon after its final check, though that came after the new job’s first payday', async () => {
    // Every two weeks at Acme (Fridays) to its final check on November 6; Beta (Wednesdays) from October 28.
    const p = await person('Final check after the new job began');
    for (const d of every('2025-01-03', '2026-11-06', 14)) await pay(p, acme, d, [reg(2000)]);
    for (const d of every('2026-10-28', '2026-12-31', 14)) await pay(p, beta, d, [reg(2500)]);
    // To November 25 (the final check, its two weeks and 5 days), both.
    for (const today of ['2026-11-11', '2026-11-25']) expect([today, (await hint(today, p)).earnings.annual_cents]).toEqual([today, 11_700_000]);
    for (const today of ['2026-11-26', '2026-12-14']) {
      const h = await hint(today, p);
      expect([today, h.earnings.annual_cents, h.jobs.map((j) => [j.employer.name, j.current])]).toEqual([
        today,
        6_500_000,
        [
          ['Beta', true],
          ['Acme', false],
        ],
      ]);
    }
  });

  it('reads a change from every two weeks to monthly at the same employer within two paydays', async () => {
    // Every two weeks at 2,000.00 to August 28, then 6,000.00 on the last day of each month from September 30.
    const p = await person('Every two weeks, then monthly, at Acme');
    for (const d of every('2025-01-03', '2026-08-28', 14)) await pay(p, acme, d, [reg(2000)]);
    for (const d of months('2026-09-01', '2027-06-01', lastOfMonth)) await pay(p, acme, d, [reg(6000)]);
    // One monthly payday in, its pay a payday is still the old one (the middle of the last three)
    // and its pace not settled; by the second, monthly at 6,000.00.
    expect((await hint('2026-10-05', p)).jobs[0]?.regular_per_payday_cents).toBe(200_000);
    for (const today of ['2026-11-05', '2026-12-05', '2027-01-05', '2027-06-30']) {
      const h = await hint(today, p);
      expect([today, h.earnings.annual_cents, h.jobs[0]?.paychecks_a_year]).toEqual([today, 7_200_000, 12]);
    }
  });
});
