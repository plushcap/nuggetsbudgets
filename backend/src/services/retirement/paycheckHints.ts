import { sql } from 'kysely';
import {
  CONTRIBUTION_LIMIT_TABLES,
  contributionLimitsFor,
  paycheckCountsAs,
  type PaycheckAnnualUnavailable,
  type PaycheckCountsAs,
  type RetirementPaycheckContributionYear,
  type RetirementPaycheckHint,
  type RetirementPaycheckJob,
  type RetirementPaycheckPremium,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays, addMonths, daysBetween, firstOfMonth, lastOfMonth } from '../../utils/calendarDate.js';
import { numericToCents } from '../../utils/money.js';

/**
 * What the hints read a line item as: its category's counts_as. Regular pay is annualized;
 * irregular pay (each category its own kind) and commission are added once, never annualized,
 * but commission is a job's regular pay instead when it comes with most of its paychecks
 * ({@link commissionIsPay}). A category that counts as nothing isn't read, nor one that counts as
 * stock_vest_pay: the plan counts vests from the stock grants, so they'd count twice.
 */
const COUNTS: Readonly<Record<'regular' | 'irregular' | 'commission' | 'pretax' | 'roth' | 'afterTax' | 'match' | 'premium', PaycheckCountsAs>> = {
  regular: paycheckCountsAs.enum.regular_pay,
  irregular: paycheckCountsAs.enum.irregular_pay,
  commission: paycheckCountsAs.enum.commission_pay,
  pretax: paycheckCountsAs.enum.pretax_retirement_deferral,
  roth: paycheckCountsAs.enum.roth_retirement_deferral,
  afterTax: paycheckCountsAs.enum.after_tax_retirement_deferral,
  match: paycheckCountsAs.enum.employer_retirement_match,
  premium: paycheckCountsAs.enum.health_premium,
};

/**
 * A job is current until its own gap (365 ÷ paychecks a year) and CURRENT_GRACE_DAYS more have
 * passed since its last regular payday: CURRENT_UNKNOWN_DAYS when how often it pays isn't known.
 */
const CURRENT_GRACE_DAYS = 5;
const CURRENT_UNKNOWN_DAYS = 45;
/** The premiums count while their last payday is within max(2 of their gaps, this many days) of the job's last payday. */
const PREMIUMS_MIN_DAYS = 45;
/** How often a job pays is read from its last (up to) this many gaps, so a change of schedule shows within a couple of paydays. */
const RECENT_GAPS = 4;
/** Every four weeks: the mean of the recent gaps within these days (a holiday's 27 and 29 still 28). */
const FOUR_WEEKS_MEAN_GAP = { min: 27.5, max: 28.5 } as const;
/** Regular pay a payday, and the premiums, are the middle of the last (up to) this many paydays: a raise shows after two. */
const RECENT_PAYDAYS = 3;
/** Commission is regular pay when it came on at least COMMISSION_OF of the last COMMISSION_LAST regular paydays (all of them, with fewer). */
const COMMISSION_LAST = 4;
const COMMISSION_OF = 3;
/** The same kind of irregular pay paid twice this far apart is a yearly one paid a little early or late: only the later counts. */
const YEARLY_REPEAT_DAYS = { min: 330, max: 400 } as const;
/** A payday is on a day of the month when it is within this many days of it (a weekend or a holiday moves it). */
const DAY_OF_MONTH_SLACK = 3;
/** The mean gap from which paydays 13–16 days apart, neither on a two-week cycle nor on two days of the month, are twice a month (365 ÷ 24 ≈ 15.2). */
const HALF_MONTH_MEAN_GAP = 14.6;

/** What came off pay, as a positive amount: a deduction's (pre-signed, negative) cents negated, never -0. */
const taken = (cents: number): number => (cents === 0 ? 0 : -cents);

/** The upper middle of some numbers (0 for none): a partial first paycheck, the smaller of two, doesn't set the figure. */
function upperMiddle(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const dayOf = (date: string): number => Number(date.slice(8, 10));

/** How many days `date` is from day `day` of a month (31: the month's last day), its own month's or the one before or after. */
function daysFromDayOfMonth(date: string, day: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const months of [-1, 0, 1]) {
    const first = addMonths(firstOfMonth(date), months);
    const target = `${first.slice(0, 8)}${String(Math.min(day, dayOf(lastOfMonth(first)))).padStart(2, '0')}`;
    nearest = Math.min(nearest, Math.abs(daysBetween(target, date)));
  }
  return nearest;
}

/** Whether every payday is within 3 days of one of at most two days of the month (the month's last day being one day: the 15th and the last). */
function onTwoDaysOfTheMonth(paydays: readonly string[]): boolean {
  const near = Array.from({ length: 31 }, (_, i) => paydays.map((date) => daysFromDayOfMonth(date, i + 1) <= DAY_OF_MONTH_SLACK));
  for (const [a, onA] of near.entries()) {
    for (const onB of near.slice(a)) {
      if (paydays.every((_, k) => onA[k] === true || onB[k] === true)) return true;
    }
  }
  return false;
}

/** Whether paydays (ascending) are on one two-week cycle: each a whole number of fortnights after the first, a day either way (a holiday moves one). */
function onATwoWeekCycle(paydays: readonly string[]): boolean {
  const first = paydays[0];
  return (
    first !== undefined &&
    paydays.every((date) => {
      const days = daysBetween(first, date);
      return Math.abs(days - 14 * Math.round(days / 14)) <= 1;
    })
  );
}

/**
 * Paydays a year from two or more paydays (ascending), read from the last (up to) 4 gaps between
 * them, by their middle gap (the upper middle of an even count):
 *  - 7 days: every week, 52;
 *  - 13–16 days: every two weeks, 26, when they are on one two-week cycle (a day either way);
 *    else twice a month, 24, when each is within 3 days of one of two days of the month (the
 *    month's last day being one); else 24 when their mean gap is 14.6 days or more, 26 below;
 *  - 26–35 days: every four weeks, 13, when there are two gaps or more and their mean is 27.5–28.5
 *    days; else monthly, 12 (the last Friday of the month is 28 or 35 days after the one before);
 *  - else 365 ÷ the gap, rounded (at least 1).
 */
function paydaysAYear(paydays: readonly string[]): number | null {
  const recent = paydays.slice(-(RECENT_GAPS + 1));
  const gaps = recent.slice(1).map((date, i) => daysBetween(recent[i] ?? date, date));
  if (gaps.length === 0) return null;
  const gap = upperMiddle(gaps);
  const meanGap = daysBetween(recent[0] ?? '', recent[recent.length - 1] ?? '') / gaps.length;
  if (gap === 7) return 52;
  if (gap >= 13 && gap <= 16) {
    if (onATwoWeekCycle(recent)) return 26;
    if (onTwoDaysOfTheMonth(recent)) return 24;
    return meanGap >= HALF_MONTH_MEAN_GAP ? 24 : 26;
  }
  if (gap >= 26 && gap <= 35) return gaps.length >= 2 && meanGap >= FOUR_WEEKS_MEAN_GAP.min && meanGap <= FOUR_WEEKS_MEAN_GAP.max ? 13 : 12;
  return Math.max(1, Math.round(365 / gap));
}

/**
 * Paydays a year from one paycheck's stated pay period: a calendar month (Feb 1–28) is monthly,
 * 12; half of one (the 1st–15th, the 16th–last) twice a month, 24; else by its days: 7 a week (52),
 * 13–14 two weeks (26), 15–16 half a month (24), 26–35 a month (12), others 365 ÷ its days.
 * Null for a period under 7 days (a partial first paycheck says nothing of how often).
 */
function paydaysAYearOfPeriod(period: { start: string; end: string }): number | null {
  const days = daysBetween(period.start, period.end) + 1;
  if (days < 7) return null;
  const sameMonth = period.start.slice(0, 7) === period.end.slice(0, 7);
  const [from, to, last] = [dayOf(period.start), dayOf(period.end), dayOf(lastOfMonth(period.start))];
  if (sameMonth && from === 1 && to === last) return 12;
  if (sameMonth && ((from === 1 && to === 15) || (from === 16 && to === last))) return 24;
  if (days === 7) return 52;
  if (days >= 13 && days <= 16) return days <= 14 ? 26 : 24;
  if (days >= 26 && days <= 35) return 12;
  return Math.max(1, Math.round(365 / days));
}

/** A pay date of one job, its line items added up by what they count as, in cents (deductions as they are: negative). */
interface PayDay {
  pay_date: string;
  /** The pay period its paychecks state (from the earliest start to the latest end), when they state one. */
  period: { start: string; end: string } | null;
  /** Its regular earnings: the categories that count as regular pay. */
  regular: number;
  /** The categories that count as commission, together. */
  commission: number;
  /** Each category that counts as irregular pay, by its id: each a kind of its own. */
  irregular: ReadonlyMap<number, number>;
  traditional: number;
  roth: number;
  afterTax: number;
  match: number;
  /** Each category that counts as a premium, by its id. */
  premium: ReadonlyMap<number, number>;
}

/** How often some paydays (ascending) come: from their gaps, or with one, from the pay period it states. */
function scheduleOf(days: readonly PayDay[]): number | null {
  if (days.length >= 2) return paydaysAYear(days.map((d) => d.pay_date));
  const period = days[0]?.period ?? null;
  return period === null ? null : paydaysAYearOfPeriod(period);
}

/** Whether a job's commission is its regular pay: on at least 3 of its last 4 regular paydays, or on all of them with fewer. */
function commissionIsPay(regular: readonly PayDay[]): boolean {
  const last = regular.slice(-COMMISSION_LAST);
  const paid = last.filter((d) => d.commission > 0).length;
  return last.length > 0 && (last.length >= COMMISSION_LAST ? paid >= COMMISSION_OF : paid === last.length);
}

/**
 * A job's irregular earnings in the 12 months, each once: of the same kind (a category that counts
 * as irregular pay, or commission) paid twice 330–400 days apart (a yearly bonus paid a little
 * early), the later only. Commission that is the job's regular pay counts there instead, on its
 * regular paydays.
 */
function irregularOnce(days: readonly PayDay[], commissionPaid: boolean): number {
  const kinds: ((d: PayDay) => number)[] = [
    (d) => (commissionPaid && d.regular > 0 ? 0 : d.commission),
    ...[...new Set(days.flatMap((d) => [...d.irregular.keys()]))].map((id) => (d: PayDay) => d.irregular.get(id) ?? 0),
  ];
  let total = 0;
  for (const kind of kinds) {
    const paid = days.flatMap((d) => {
      const cents = kind(d);
      return cents === 0 ? [] : [{ date: d.pay_date, cents }];
    });
    for (const [i, one] of paid.entries()) {
      const paidAgain = paid.slice(i + 1).some((later) => {
        const apart = daysBetween(one.date, later.date);
        return apart >= YEARLY_REPEAT_DAYS.min && apart <= YEARLY_REPEAT_DAYS.max;
      });
      if (!paidAgain) total += one.cents;
    }
  }
  return total;
}

const premiumOf = (d: PayDay): number => [...d.premium.values()].reduce((sum, cents) => sum + taken(cents), 0);

/** A two-week cycle's third payday of its month: the one four weeks before it is in the same month. */
const thirdOfItsMonth = (date: string): boolean => addDays(date, -28).slice(0, 7) === date.slice(0, 7);

/**
 * Whether a job paid every two weeks takes its premiums from 24 of 26 paychecks, as benefits often
 * are: none from a month's third payday and one from each other regular payday since its first,
 * with a third among them. Read over the 12 months, as a third comes twice a year.
 */
function premiumsSkipThirds(regular: readonly PayDay[], perYear: number | null): boolean {
  const first = regular.findIndex((d) => premiumOf(d) !== 0);
  if (perYear !== 26 || first < 0) return false;
  const since = regular.slice(first);
  return since.some((d) => thirdOfItsMonth(d.pay_date)) && since.every((d) => (premiumOf(d) === 0) === thirdOfItsMonth(d.pay_date));
}

/** A job's answer, and what its premiums were read from (for the hint's premiums by category). */
interface JobRun {
  answer: RetirementPaycheckJob;
  premiumDays: readonly PayDay[];
  premiumsAYear: number | null;
}

/**
 * Each job's run rate from its pay dates (ascending) in the 12 months. A job is current until its
 * own gap and 5 days more have passed since its last regular payday (45 days when how often it
 * pays isn't known, or since its last payday when it has no regular one): a main job stays
 * current beside a new side job, and an old job ends soon after its final check, even one that
 * comes after the new job's first payday.
 */
function runsOf(jobs: readonly { employer: RetirementPaycheckJob['employer']; days: PayDay[] }[], today: string): JobRun[] {
  return jobs.map((job): JobRun => {
    const { days } = job;
    const regular = days.filter((d) => d.regular > 0);
    const commissionPaid = commissionIsPay(regular);
    const payOf = (d: PayDay) => d.regular + (commissionPaid ? d.commission : 0);
    const perYear = scheduleOf(regular);
    const last = days[days.length - 1]?.pay_date ?? today;
    const lastRegular = regular[regular.length - 1]?.pay_date ?? null;
    const current = daysBetween(lastRegular ?? last, today) <= (lastRegular === null || perYear === null ? CURRENT_UNKNOWN_DAYS : 365 / perYear + CURRENT_GRACE_DAYS);
    const perPayday = regular.length > 0 ? upperMiddle(regular.slice(-RECENT_PAYDAYS).map(payOf)) : null;

    // The premiums: the middle of the last three paydays that took any, at how often those come
    // (24 of 26, or by the same rules from their recent gaps; with one, its pay period's, else the
    // job's), while the last of them is recent.
    const premiumDays = days.filter((d) => premiumOf(d) !== 0);
    const lastPremium = premiumDays[premiumDays.length - 1]?.pay_date ?? null;
    const premiumsAYear = premiumsSkipThirds(regular, perYear) ? 24 : premiumDays.length >= 2 ? scheduleOf(premiumDays) : (scheduleOf(premiumDays) ?? perYear);
    const premiumsNow =
      current && lastPremium !== null && premiumsAYear !== null && daysBetween(lastPremium, last) <= Math.max((2 * 365) / premiumsAYear, PREMIUMS_MIN_DAYS);
    const recentPremiums = premiumDays.slice(-RECENT_PAYDAYS);
    return {
      answer: {
        employer: job.employer,
        last_pay_date: last,
        regular_paydays: regular.length,
        paychecks_a_year: perYear,
        current,
        regular_per_payday_cents: perPayday,
        regular_annual_cents: perPayday !== null && perYear !== null ? Math.round(perPayday * perYear) : null,
        irregular_cents: irregularOnce(days, commissionPaid),
        premiums_monthly_cents: premiumsNow ? Math.round((upperMiddle(recentPremiums.map(premiumOf)) * (premiumsAYear ?? 0)) / 12) : null,
      },
      premiumDays: premiumsNow ? recentPremiums : [],
      premiumsAYear: premiumsNow ? premiumsAYear : null,
    };
  });
}

/** The year of the IRS table a year's limits come from: the year's own, else the nearest (as contributionLimitsFor reads them). */
function limitTableYear(year: number): number {
  const years = CONTRIBUTION_LIMIT_TABLES.map((t) => t.year);
  if (years.includes(year)) return year;
  return year < Math.min(...years) ? Math.min(...years) : Math.max(...years);
}

/**
 * What each household person's paychecks say for the retirement plan (RetirementPaycheckHint in
 * @nuggets/shared): one per person with a paycheck dated on or before `today` (the household's),
 * in the order of `people`. On the request's transaction (getDb(), the ledger's RLS), one query
 * after the other.
 *
 * A run rate per job (a person's paychecks from one employer) in the 12 months ({@link runsOf}):
 * how often it pays ({@link paydaysAYear}, from its last four gaps), its regular pay a payday (the
 * middle of its last three regular paydays, so a raise shows after two), and whether it still
 * pays; a year's pay is
 * the current jobs' regular pay a year plus their bonuses, commissions and other earnings of the
 * 12 months, once ({@link irregularOnce}). A line item means what its category counts as
 * (counts_as), whatever the category or its group is called: regular, irregular and commission pay,
 * pre-tax and Roth deferrals, after-tax money, the employer's match and premiums; a category that
 * counts as nothing means nothing here. Last year's and this year's own money into workplace plans
 * is added up by source, a calendar year each (`contributions_by_year`).
 *
 * Known limits:
 *  - two categories that count as irregular pay are two kinds, so a yearly bonus filed under one
 *    category one year and another the next counts twice;
 *  - a job is a person's paychecks from one employer record, so a bonus paid under a second record
 *    of the same employer (a payroll company's name, a parent company) is that record's, and once
 *    that record isn't current, its bonus is left out of a year's pay;
 *  - a new monthly job paid on the month's last Friday reads as every four weeks (13) while its
 *    gaps so far are all 28 days, until a 35-day one;
 *  - a weekly payroll that takes premiums on four Fridays a month (none on a fifth) reads its
 *    premiums as weekly, 52 a year;
 *  - a new job paid on the 10th and the 25th, at three paydays, can read its middle gap off the
 *    weekend-moved ones (13 and 18 days) and so not as twice a month;
 *  - twice-a-month paydays that happen to fall a fortnight apart, a day either way, five times
 *    running (the 15th and the last day moved to Fridays from mid-January 2026 to mid-March) read
 *    as every two weeks until they don't;
 *  - one payday into a change of schedule at the same employer (every two weeks to monthly), its
 *    pace isn't settled; it is by the second;
 *  - right after a change of job the old one still counts until its own gap and 5 days have passed.
 */
export async function paycheckHintsOf(today: string, people: readonly { id: number; uuid: string; birth_date: string }[]): Promise<RetirementPaycheckHint[]> {
  // The 12 months: the day after today, 12 months back, to today (so those to 2029-02-28 start 2028-03-01).
  const windowStart = addMonths(addDays(today, 1), -12);
  const year = Number(today.slice(0, 4));
  const yearStart = `${today.slice(0, 4)}-01-01`;

  const paid = await sql<{ person_id: number; last_pay_date: string }>`
    SELECT p.person_id, max(p.pay_date) AS last_pay_date
      FROM paychecks p
     WHERE p.pay_date <= ${today}::date
     GROUP BY p.person_id
  `.execute(getDb());
  if (paid.rows.length === 0) return [];

  // Each job's pay dates in the 12 months (this year's are among them), the line items added up
  // by what their categories count as; and, by category, the irregular pay and the premiums.
  const sumOf = (countsAs: PaycheckCountsAs) => sql`sum(l.amount) FILTER (WHERE c.counts_as = ${countsAs})`;
  const days = await sql<{
    person_id: number;
    employer_id: number;
    employer_uuid: string;
    employer_name: string;
    pay_date: string;
    period_start: string | null;
    period_end: string | null;
    regular: string | null;
    commission: string | null;
    traditional: string | null;
    roth: string | null;
    after_tax: string | null;
    match: string | null;
  }>`
    SELECT p.person_id, p.employer_id, e.uuid AS employer_uuid, e.name AS employer_name, p.pay_date,
           min(p.period_start) FILTER (WHERE p.period_end IS NOT NULL) AS period_start,
           max(p.period_end) FILTER (WHERE p.period_start IS NOT NULL) AS period_end,
           ${sumOf(COUNTS.regular)} AS regular,
           ${sumOf(COUNTS.commission)} AS commission,
           ${sumOf(COUNTS.pretax)} AS traditional,
           ${sumOf(COUNTS.roth)} AS roth,
           ${sumOf(COUNTS.afterTax)} AS after_tax,
           ${sumOf(COUNTS.match)} AS match
      FROM paychecks p
      JOIN employers e ON e.tenant_id = p.tenant_id AND e.id = p.employer_id
      JOIN paycheck_line_items l ON l.tenant_id = p.tenant_id AND l.paycheck_id = p.id
      JOIN paycheck_categories c ON c.tenant_id = l.tenant_id AND c.id = l.category_id
     WHERE p.pay_date >= ${windowStart}::date AND p.pay_date <= ${today}::date
     GROUP BY p.person_id, p.employer_id, e.uuid, e.name, p.pay_date
     ORDER BY p.person_id, p.employer_id, p.pay_date
  `.execute(getDb());
  const byCategory = await sql<{
    person_id: number;
    employer_id: number;
    pay_date: string;
    category_id: number;
    category_uuid: string;
    category_name: string;
    counts_as: string;
    category_position: number;
    group_position: number;
    group_name: string;
    group_id: number;
    amount: string;
  }>`
    SELECT p.person_id, p.employer_id, p.pay_date, c.id AS category_id, c.uuid AS category_uuid, c.name AS category_name, c.counts_as,
           c.position AS category_position, g.position AS group_position, g.name AS group_name, g.id AS group_id, sum(l.amount) AS amount
      FROM paychecks p
      JOIN paycheck_line_items l ON l.tenant_id = p.tenant_id AND l.paycheck_id = p.id
      JOIN paycheck_categories c ON c.tenant_id = l.tenant_id AND c.id = l.category_id
      JOIN paycheck_categories g ON g.tenant_id = c.tenant_id AND g.id = c.parent_id
     WHERE p.pay_date >= ${windowStart}::date AND p.pay_date <= ${today}::date AND c.counts_as IN (${COUNTS.irregular}, ${COUNTS.premium})
     GROUP BY p.person_id, p.employer_id, p.pay_date, c.id, g.id
  `.execute(getDb());
  const dayKey = (row: { person_id: number; employer_id: number; pay_date: string }) => `${row.person_id}:${row.employer_id}:${row.pay_date}`;
  const irregularOf = new Map<string, Map<number, number>>();
  const premiumOfDay = new Map<string, Map<number, number>>();
  /** The premium categories, with their place in the tree, for the hint's breakdown. */
  const premiumCategories = new Map<number, { uuid: string; name: string; order: [number, string, number, number, string, number] }>();
  for (const row of byCategory.rows) {
    const into = row.counts_as === COUNTS.premium ? premiumOfDay : irregularOf;
    const of = into.get(dayKey(row)) ?? new Map<number, number>();
    of.set(row.category_id, numericToCents(row.amount));
    into.set(dayKey(row), of);
    if (row.counts_as === COUNTS.premium) {
      premiumCategories.set(row.category_id, {
        uuid: row.category_uuid,
        name: row.category_name,
        order: [row.group_position, row.group_name, row.group_id, row.category_position, row.category_name, row.category_id],
      });
    }
  }
  const premiumOrder = [...premiumCategories.entries()].sort(([, a], [, b]) => {
    const [ga, gna, gia, pa, na, ia] = a.order;
    const [gb, gnb, gib, pb, nb, ib] = b.order;
    return ga - gb || gna.localeCompare(gnb) || gia - gib || pa - pb || na.localeCompare(nb) || ia - ib;
  });

  // Last year's own money into workplace plans, by source (a calendar year, under one year's
  // limits); this year's is the days' above.
  const lastYear = await sql<{ person_id: number; through: string; pretax: string | null; roth: string | null; after_tax: string | null }>`
    SELECT p.person_id, max(p.pay_date) AS through,
           ${sumOf(COUNTS.pretax)} AS pretax,
           ${sumOf(COUNTS.roth)} AS roth,
           ${sumOf(COUNTS.afterTax)} AS after_tax
      FROM paychecks p
      JOIN paycheck_line_items l ON l.tenant_id = p.tenant_id AND l.paycheck_id = p.id
      JOIN paycheck_categories c ON c.tenant_id = l.tenant_id AND c.id = l.category_id
     WHERE p.pay_date >= ${`${year - 1}-01-01`}::date AND p.pay_date < ${yearStart}::date
       AND c.counts_as IN (${COUNTS.pretax}, ${COUNTS.roth}, ${COUNTS.afterTax})
     GROUP BY p.person_id
  `.execute(getDb());
  const lastYearOf = new Map(
    lastYear.rows.map((row): [number, RetirementPaycheckContributionYear] => [
      row.person_id,
      { year: year - 1, through: row.through, pretax_cents: taken(numericToCents(row.pretax)), roth_cents: taken(numericToCents(row.roth)), after_tax_cents: taken(numericToCents(row.after_tax)) },
    ]),
  );

  // By person, then by job.
  const jobsOf = new Map<number, Map<number, { employer: RetirementPaycheckJob['employer']; days: PayDay[] }>>();
  for (const row of days.rows) {
    const ofPerson = jobsOf.get(row.person_id) ?? new Map<number, { employer: RetirementPaycheckJob['employer']; days: PayDay[] }>();
    const job = ofPerson.get(row.employer_id) ?? { employer: { uuid: row.employer_uuid, name: row.employer_name }, days: [] };
    job.days.push({
      pay_date: row.pay_date,
      period: row.period_start !== null && row.period_end !== null ? { start: row.period_start, end: row.period_end } : null,
      regular: numericToCents(row.regular),
      commission: numericToCents(row.commission),
      irregular: irregularOf.get(dayKey(row)) ?? new Map(),
      traditional: numericToCents(row.traditional),
      roth: numericToCents(row.roth),
      afterTax: numericToCents(row.after_tax),
      match: numericToCents(row.match),
      premium: premiumOfDay.get(dayKey(row)) ?? new Map(),
    });
    ofPerson.set(row.employer_id, job);
    jobsOf.set(row.person_id, ofPerson);
  }
  const paidOf = new Map(paid.rows.map((row) => [row.person_id, row]));

  const hints: RetirementPaycheckHint[] = [];
  for (const person of people) {
    const row = paidOf.get(person.id);
    if (!row) continue;
    const ofPerson = [...(jobsOf.get(person.id)?.values() ?? [])];
    const runs = runsOf(ofPerson, today);
    const jobs = runs.map((run) => run.answer).sort((a, b) => b.last_pay_date.localeCompare(a.last_pay_date) || a.employer.name.localeCompare(b.employer.name));

    // A year's pay now: the current jobs', each with a schedule, and their irregular earnings once.
    const current = jobs.filter((j) => j.current);
    const known = current.filter((j) => j.regular_annual_cents !== null);
    const irregularCents = current.reduce((sum, j) => sum + j.irregular_cents, 0);
    const regularAnnual = known.reduce((sum, j) => sum + (j.regular_annual_cents ?? 0), 0);
    const unavailable: PaycheckAnnualUnavailable | null =
      known.length > 0 ? null : current.length === 0 ? 'not_paid_recently' : current.some((j) => j.regular_paydays === 1) ? 'one_paycheck' : 'no_regular_pay';

    // This year's, every job's.
    const thisYear = ofPerson.flatMap((job) => job.days.filter((d) => d.pay_date >= yearStart));
    let deferrals: RetirementPaycheckHint['deferrals'] = null;
    let thisYearBySource: RetirementPaycheckContributionYear | undefined;
    if (thisYear.length > 0) {
      // The limits for their age at the year's end, in the year's own dollars.
      const limits = contributionLimitsFor(year, year, 0, year - Number(person.birth_date.slice(0, 4)), false);
      const total = (pick: (d: PayDay) => number) => thisYear.reduce((sum, d) => sum + pick(d), 0);
      thisYearBySource = {
        year,
        through: thisYear.reduce((last, d) => (d.pay_date > last ? d.pay_date : last), yearStart),
        pretax_cents: taken(total((d) => d.traditional)),
        roth_cents: taken(total((d) => d.roth)),
        after_tax_cents: taken(total((d) => d.afterTax)),
      };
      deferrals = {
        year,
        total_cents: thisYearBySource.pretax_cents + thisYearBySource.roth_cents,
        roth_cents: thisYearBySource.roth_cents,
        after_tax_cents: thisYearBySource.after_tax_cents,
        limit_cents: limits.deferral_cents,
        catch_up_cents: limits.catch_up_cents,
        limit_year: limitTableYear(year),
        employer_match_cents: total((d) => d.match),
      };
    }

    // The premiums now: each current job's that takes them, and each premium category's the same
    // way (those with a figure, in the tree's order).
    const premiumRuns = runs.filter((run) => run.answer.premiums_monthly_cents !== null && run.premiumsAYear !== null);
    const byCategoryNow: RetirementPaycheckPremium[] = premiumOrder.flatMap(([id, category]) => {
      const monthly = premiumRuns.reduce(
        (sum, run) => sum + Math.round((upperMiddle(run.premiumDays.map((d) => taken(d.premium.get(id) ?? 0))) * (run.premiumsAYear ?? 0)) / 12),
        0,
      );
      return monthly === 0 ? [] : [{ uuid: category.uuid, name: category.name, monthly_cents: monthly }];
    });
    const premiums: RetirementPaycheckHint['premiums'] =
      premiumRuns.length === 0
        ? null
        : { monthly_cents: premiumRuns.reduce((sum, run) => sum + (run.answer.premiums_monthly_cents ?? 0), 0), by_category: byCategoryNow };

    hints.push({
      person_uuid: person.uuid,
      last_pay_date: row.last_pay_date,
      jobs,
      earnings: {
        window_start: windowStart,
        window_end: today,
        annual_cents: unavailable === null ? regularAnnual + irregularCents : null,
        regular_annual_cents: regularAnnual,
        irregular_cents: irregularCents,
        unavailable,
      },
      deferrals,
      premiums,
      // Years with some money into a plan.
      contributions_by_year: [lastYearOf.get(person.id), thisYearBySource].filter(
        (y): y is RetirementPaycheckContributionYear => y !== undefined && (y.pretax_cents !== 0 || y.roth_cents !== 0 || y.after_tax_cents !== 0),
      ),
    });
  }
  return hints;
}
