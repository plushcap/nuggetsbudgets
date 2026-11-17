import { describe, expect, it } from 'vitest';
import {
  LATEST_SSA_FIGURES,
  benefitAtFraCents,
  benefitSummary,
  computePia,
  earningsBenefit,
  earliestRetirement,
  fullRetirementAgeMonths,
  monthlyBenefitCents,
  partTimeEarnings,
  personWorks,
  planBenefitAtFraCents,
  plannedEarnings,
  projectRetirement,
  socialSecurityPlans,
  ssaBendPoints,
  ssaFiguresOn,
  ssaWageBase,
  statementAssumptionEarnings,
  statementCalibration,
  retirementModelWarnings,
  type EarningsYear,
  type RetirementModel,
  type SsEarningsRecord,
} from '@nuggets/shared';
import { account, cashFlow, model, person } from './retirementFixtures.js';

/**
 * The benefit at full retirement age from an earnings record (socialSecurityEarnings.ts), worked by
 * hand from the statute's formula with SSA's published figures, and the plan's use of it: the early
 * stop, the engine's earliest-retirement search, spousal and survivor benefits. Made-up records only.
 */

/** The figures in effect in 2026: the AWI of 2024, the 2026 bend points ($1,286 and $7,749), COLAs to December 2025. */
const IN_2026 = ssaFiguresOn('2026-06-01');

/** `dollars` a year for `count` years from `from`. */
const years = (from: number, count: number, dollars: number): EarningsYear[] => Array.from({ length: count }, (_, i) => ({ year: from + i, cents: dollars * 100 }));

/** Born 2000: turns 60 in 2060 and 62 in 2062, after every published figure, so earnings from 2024 count at face value. */
const YOUNG = '2000-07-01';

describe('the published figures', () => {
  it('derives the bend points from the AWI as SSA does', () => {
    expect(ssaBendPoints(2026)).toEqual([1286, 7749]);
    expect(ssaBendPoints(2027)).toEqual([1340, 8077]);
    expect(ssaBendPoints(2025)).toEqual([1226, 7391]);
    // Later years take the latest of the figures used.
    expect(ssaBendPoints(2040, IN_2026)).toEqual([1286, 7749]);
    expect(ssaBendPoints(2040)).toEqual([1340, 8077]);
  });

  it('uses the year’s formula on a day: the new one from January, not from its October notice', () => {
    expect(ssaFiguresOn('2026-11-30')).toEqual({ awi_year: 2024, bend_point_year: 2026, cola_year: 2025 });
    expect(ssaFiguresOn('2027-01-01')).toEqual({ awi_year: 2025, bend_point_year: 2027, cola_year: 2026 });
    expect(ssaFiguresOn('2031-05-01')).toEqual(LATEST_SSA_FIGURES);
  });

  it('holds the wage base flat after the last year given', () => {
    expect(ssaWageBase(2026)).toBe(184_500);
    expect(ssaWageBase(2040)).toBe(192_300);
    expect(ssaWageBase(2040, 2026)).toBe(184_500);
    expect(ssaWageBase(1950)).toBe(0);
  });
});

describe('computePia', () => {
  it('below the first bend point: 90% of the AIME', () => {
    // 35 years of $12,000: AIME 12,000 × 35 ÷ 420 = 1,000; PIA 0.9 × 1,000 = $900.00.
    const r = computePia(years(2024, 35, 12_000), YOUNG, IN_2026);
    expect(r.aime_dollars).toBe(1000);
    expect(r.pia_cents).toBe(90_000);
    expect(r.insured).toBe(true);
    expect(r.credits).toBe(140);
    expect(r.benefit_at_fra_cents).toBe(90_000);
  });

  it('across all three brackets, rounded down to the dime', () => {
    // AIME 10,000: 0.9 × 1,286 + 0.32 × (7,749 − 1,286) + 0.15 × (10,000 − 7,749) = 1,157.40 + 2,068.16 + 337.65 = 3,563.21 → 3,563.20.
    const r = computePia(years(2024, 35, 120_000), YOUNG, IN_2026);
    expect(r.aime_dollars).toBe(10_000);
    expect(r.bend_points).toEqual([1286, 7749]);
    expect(r.pia_cents).toBe(356_320);
  });

  it('with fewer than 35 years, the missing years count as zero', () => {
    // 20 years of $12,000: 240,000 ÷ 420 = 571.43 → 571; 0.9 × 571 = $513.90.
    const r = computePia(years(2024, 20, 12_000), YOUNG, IN_2026);
    expect(r.aime_dollars).toBe(571);
    expect(r.pia_cents).toBe(51_390);
    expect(r.years.filter((y) => y.counted)).toHaveLength(20);
  });

  it('pays nothing of their own under 40 credits', () => {
    // 9 years, 4 credits each: 36. The PIA is worked out, the benefit is 0.
    const r = computePia(years(2024, 9, 12_000), YOUNG, IN_2026);
    expect(r.credits).toBe(36);
    expect(r.insured).toBe(false);
    expect(r.pia_cents).toBe(23_130);
    expect(r.benefit_at_fra_cents).toBe(0);
  });

  it('caps a high earner at each year’s base, a later year at the current one', () => {
    // $500,000 a year: 2024 counts $168,600, 2025 $176,100, every later year 2026's $184,500.
    // 344,700 + 33 × 184,500 = 6,433,200; ÷ 420 = 15,317.14 → 15,317;
    // 1,157.40 + 2,068.16 + 0.15 × (15,317 − 7,749) = 1,135.20 → 4,360.76 → 4,360.70.
    const r = computePia(years(2024, 35, 500_000), YOUNG, IN_2026);
    expect(r.years[0]?.earnings_cents).toBe(16_860_000);
    expect(r.years[2]?.earnings_cents).toBe(18_450_000);
    expect(r.aime_dollars).toBe(15_317);
    expect(r.pia_cents).toBe(436_070);
  });

  it('indexes a year to the year they turn 60 by the AWI, and adds COLAs from 62', () => {
    // Born 1964: 60 in 2024, 62 in 2026. $30,000 in 2000 × 69,846.57 ÷ 32,154.82 = 65,165.88;
    // AIME 155; PIA 0.9 × 155 = 139.50, no COLA yet in 2026's figures; with December 2026's 3.6%: 144.52 → 144.50.
    const r = computePia([{ year: 2000, cents: 3_000_000 }], '1964-05-20', IN_2026);
    expect(r.indexing_year).toBe(2024);
    expect(r.years[0]?.indexed_cents).toBe(6_516_588);
    expect(r.aime_dollars).toBe(155);
    expect(r.pia_cents).toBe(13_950);
    expect(computePia([{ year: 2000, cents: 3_000_000 }], '1964-05-20', LATEST_SSA_FIGURES).pia_cents).toBe(14_450);
  });

  it('takes the highest 35 indexed years, whatever their order, and leaves out years before 1951', () => {
    const record = [...years(2024, 35, 12_000), ...years(2059, 5, 60_000), { year: 1950, cents: 100_000 }].reverse();
    const r = computePia(record, YOUNG, IN_2026);
    // 5 × 60,000 + 30 × 12,000 = 660,000 ÷ 420 = 1,571.43 → 1,571.
    expect(r.aime_dollars).toBe(1571);
    expect(r.years.some((y) => y.year === 1950)).toBe(false);
  });

  it('counts a Jan 1 birth in the year before (an age is reached the day before the birthday)', () => {
    expect(computePia([], '1965-01-01', IN_2026).eligibility_year).toBe(2026);
    expect(computePia([], '1965-01-02', IN_2026).eligibility_year).toBe(2027);
  });
});

// A made-up record: born 1975, earnings 1997–2025 rising from $30,000 to $90,000.
const BIRTH = '1975-06-15';
const record: SsEarningsRecord = {
  statement_date: '2026-06-01',
  earnings: Array.from({ length: 29 }, (_, i) => ({ year: 1997 + i, cents: Math.round(30_000 + (60_000 * i) / 28) * 100 })),
  fra_estimate_cents: null,
};
const worker = { birth_date: BIRTH, annual_salary_cents: 9_000_000, planning_age_years: 95, death_age_years: null };

describe('plannedEarnings', () => {
  it('adds the salary each year after the last posted one, the retirement year pro-rated', () => {
    // Born June 1975: 55 in June 2030. 2026–2029 whole, 2030 five months (January to May).
    const planned = plannedEarnings(record, worker, 55 * 12);
    const added = planned.filter((e) => e.year > 2025);
    expect(added.map((e) => e.year)).toEqual([2026, 2027, 2028, 2029, 2030]);
    expect(added.slice(0, 4).every((e) => e.cents === 9_000_000)).toBe(true);
    expect(added[4]?.cents).toBe(3_750_000);
  });

  it('plans a year SSA hasn’t posted yet (left out of the record), not a year of zero', () => {
    // Statement of March 2026 with 2025 not posted: 2025 is the plan's salary.
    const early = { ...record, statement_date: '2026-03-01', earnings: record.earnings.filter((e) => e.year < 2025) };
    const planned = plannedEarnings(early, worker, 55 * 12);
    expect(planned.find((e) => e.year === 2025)?.cents).toBe(9_000_000);
    // Nothing posted at all: from the statement's year.
    expect(plannedEarnings({ ...early, earnings: [] }, worker, 55 * 12)[0]?.year).toBe(2026);
  });

  it('for someone not working, a last year SSA hasn’t posted yet is the latest posted year’s earnings', () => {
    const early = { ...record, statement_date: '2026-03-01', earnings: record.earnings.filter((e) => e.year < 2025), unposted_years: [2025] };
    const latest = early.earnings.at(-1)?.cents;
    expect(plannedEarnings(early, worker, null).find((e) => e.year === 2025)?.cents).toBe(latest);
    // Without the statement saying so, nothing is added.
    expect(plannedEarnings({ ...early, unposted_years: [] }, worker, null).some((e) => e.year === 2025)).toBe(false);
    // An unposted year before the last posted one isn't the latest: left as it is.
    expect(plannedEarnings({ ...record, unposted_years: [2010] }, worker, null).filter((e) => e.year === 2010)).toHaveLength(1);
  });

  it('grows the planned salary by the plan’s raises above inflation from the plan’s start, still capped later', () => {
    const raised = plannedEarnings(record, { ...worker, salary_growth_percent: 2 }, 55 * 12, '2026-06-01');
    expect(raised.find((e) => e.year === 2026)?.cents).toBe(9_000_000);
    expect(raised.find((e) => e.year === 2028)?.cents).toBe(Math.round(9_000_000 * 1.02 ** 2));
    const capped = computePia(plannedEarnings(record, { ...worker, annual_salary_cents: 18_000_000, salary_growth_percent: 5 }, 55 * 12, '2026-06-01'), BIRTH, IN_2026);
    expect(capped.years.find((y) => y.year === 2029)?.earnings_cents).toBe(18_450_000);
  });

  it('adds no years for a plan with no salary but the part-time pay it is given, in the years it runs', () => {
    const planned = plannedEarnings(record, { ...worker, annual_salary_cents: 0 }, 56 * 12);
    expect(planned.find((e) => e.year === 2028)).toBeUndefined();
    const partTime = plannedEarnings(record, { ...worker, annual_salary_cents: 0, part_time_earnings: [{ year: 2027, cents: 1_800_000 }] }, null);
    expect(partTime.filter((e) => e.year > 2025)).toEqual([{ year: 2027, cents: 1_800_000 }]);
  });

  it('adds nothing for someone not working, or retired before the last posted year', () => {
    expect(plannedEarnings(record, worker, null)).toHaveLength(29);
    expect(plannedEarnings(record, worker, 40 * 12)).toHaveLength(29);
  });

  it('stops at a death before the retirement', () => {
    const planned = plannedEarnings(record, { ...worker, death_age_years: 52 }, 65 * 12);
    expect(Math.max(...planned.map((e) => e.year))).toBe(2027);
  });

  it('the statement’s assumption carries the latest year on to full retirement age', () => {
    const planned = statementAssumptionEarnings(record, BIRTH);
    // 67 in June 2042: 2026–2041 whole, 2042 five months.
    expect(planned.at(-1)).toEqual({ year: 2042, cents: Math.round(((record.earnings.at(-1)?.cents ?? 0) * 5) / 12) });
  });
});

describe('the early stop', () => {
  it('lowers the benefit: years with no earnings replace earning years among the 35', () => {
    const at55 = earningsBenefit(record, worker, 55 * 12, '2026-06-01');
    const at67 = earningsBenefit(record, worker, 67 * 12, '2026-06-01');
    expect(at55.benefit_at_fra_cents).toBeLessThan(at67.benefit_at_fra_cents);
    expect(at55.years.filter((y) => y.counted)).toHaveLength(34);
    expect(at67.years.filter((y) => y.counted)).toHaveLength(35);
  });

  it('the statement’s assumption checks against SSA’s estimate', () => {
    const ours = statementCalibration(record, BIRTH).ours_cents;
    expect(ours % 100).toBe(0);
    expect(statementCalibration({ ...record, fra_estimate_cents: ours }, BIRTH)).toMatchObject({ difference_percent: 0, differs: false });
    expect(statementCalibration({ ...record, fra_estimate_cents: Math.round(ours * 1.05) }, BIRTH).differs).toBe(true);
    expect(statementCalibration({ ...record, fra_estimate_cents: Math.round(ours * 1.015) }, BIRTH).differs).toBe(false);
    expect(statementCalibration(record, BIRTH).difference_percent).toBeNull();
  });
});

describe('the plan’s benefit', () => {
  const START = '2026-06-01';
  const withStatement = person({
    uuid: 'morgan',
    name: 'Morgan',
    birth_date: BIRTH,
    retirement_age_months: 55 * 12,
    annual_salary_cents: 9_000_000,
    ss_benefit_at_fra_cents: 999_900,
    ss_earnings: record,
  });

  it('is computed from the statement at the retirement age, not the typed figure', () => {
    const benefit = benefitAtFraCents(withStatement, START);
    expect(benefit).toBe(earningsBenefit(record, withStatement, 55 * 12, START).benefit_at_fra_cents);
    expect(benefit).not.toBe(999_900);
    expect(benefitAtFraCents({ ...withStatement, ss_earnings: null }, START)).toBe(999_900);
    expect(benefitAtFraCents(withStatement, START, { person_uuid: 'morgan', age_months: 67 * 12 })).toBe(
      earningsBenefit(record, withStatement, 67 * 12, START).benefit_at_fra_cents,
    );
    // Another person's override doesn't change theirs.
    expect(benefitAtFraCents(withStatement, START, { person_uuid: 'someone', age_months: 67 * 12 })).toBe(benefit);
  });

  it('summarizes the source', () => {
    expect(benefitSummary(withStatement, START).source).toBe('statement');
    expect(benefitSummary({ ...withStatement, ss_earnings: null }, START).source).toBe('typed');
    expect(benefitSummary({ ...withStatement, ss_earnings: null, ss_benefit_at_fra_cents: null }, START)).toMatchObject({ source: 'none', computation: null });
  });

  it('credits no more years to an adult who doesn’t work in the plan, whatever their retirement age', () => {
    // At home: a retirement age (as plans were seeded) but no salary and no part-time pay.
    const atHome = { ...withStatement, annual_salary_cents: 0 };
    const stopped = earningsBenefit(record, atHome, null, START).benefit_at_fra_cents;
    const plans = socialSecurityPlans(model({ start_date: START, people: [atHome] }));
    expect(plans[0]?.own_monthly_cents).toBe(monthlyBenefitCents(stopped, BIRTH, fullRetirementAgeMonths(BIRTH)));
    // A salary carried on to 55 would have paid more.
    expect(earningsBenefit(record, withStatement, 55 * 12, START).benefit_at_fra_cents).toBeGreaterThan(stopped);
    // What the projection's answer says agrees, and the engine pays it.
    expect(benefitSummary(atHome, START, false).benefit_at_fra_cents).toBe(stopped);
    expect(personWorks(model({ start_date: START, people: [atHome] }), atHome)).toBe(false);
    // Part-time pay of their own goes on the record, the years it runs.
    const partTime = cashFlow({ uuid: 'shop', direction: 'income', kind: 'part_time', amount_cents: 200_000, owner_person_uuid: 'morgan' });
    const withShop = { ...atHome, part_time_earnings: partTimeEarnings(model({ start_date: START, people: [atHome], cash_flows: [partTime] }), atHome) };
    const working = socialSecurityPlans(model({ start_date: START, people: [atHome], cash_flows: [partTime] }));
    expect(working[0]?.own_monthly_cents).toBe(monthlyBenefitCents(earningsBenefit(record, withShop, 55 * 12, START).benefit_at_fra_cents, BIRTH, fullRetirementAgeMonths(BIRTH)));
  });

  it('drives the spousal top-up from the worker’s computed benefit', () => {
    const spouse = person({ uuid: 'sam', name: 'Sam', relationship: 'spouse', birth_date: '1976-02-10', ss_benefit_at_fra_cents: null });
    const m = model({ start_date: START, people: [withStatement, spouse] });
    const worker55 = benefitAtFraCents(withStatement, START) ?? 0;
    const plans = socialSecurityPlans(m);
    const sam = plans.find((p) => p.person_uuid === 'sam');
    // Sam claims at full retirement age, after Morgan: half of Morgan's computed benefit, rounded down to a dollar.
    expect(sam?.spousal?.monthly_cents).toBe(Math.floor(worker55 / 2 / 100) * 100);
    // At a later retirement under test, Morgan's record pays more, and so does Sam's top-up.
    const later = socialSecurityPlans(m, { person_uuid: 'morgan', age_months: 67 * 12 }).find((p) => p.person_uuid === 'sam');
    expect(later?.spousal?.monthly_cents ?? 0).toBeGreaterThan(sam?.spousal?.monthly_cents ?? 0);
  });

  it('the projection pays it, and varies it with the retirement age under test', () => {
    const m = model({ start_date: START, people: [withStatement], accounts: [account({ balance_cents: 500_000_000 })] });
    const ssIn = (age: number, year: number) =>
      projectRetirement(m, { retirement_override: { person_uuid: 'morgan', age_months: age } }).years.find((y) => y.year === year)?.income.social_security_cents ?? 0;
    // In 2043, a full year after the claim at 67 (June 2042).
    expect(ssIn(55 * 12, 2043)).toBeLessThan(ssIn(67 * 12, 2043));
    expect(ssIn(55 * 12, 2043)).toBe(Math.floor(((benefitAtFraCents(withStatement, START) ?? 0) / 100)) * 100 * 12);
  });

  it('earliest retirement finds a later age when the earlier one’s smaller benefit can’t pay for the plan', () => {
    // Spending of $3,000 a month and savings that cover the years before the claim only: the
    // benefit at the earliest age decides. A typed benefit that assumes work goes on finds an earlier one.
    const spending = { monthly_cents: 300_000 };
    const base = model({
      start_date: START,
      people: [{ ...withStatement, retirement_age_months: 60 * 12 }],
      accounts: [account({ balance_cents: 50_000_000 })],
      spending: [{ budget_item_uuid: 'item', name: 'Living', ...spending, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false }],
    });
    const statement = earliestRetirement(base)[0]?.age_months ?? Number.POSITIVE_INFINITY;
    const typedHigh = earliestRetirement({ ...base, people: base.people.map((p) => ({ ...p, ss_earnings: null, ss_benefit_at_fra_cents: benefitAtFraCents({ ...p, retirement_age_months: 67 * 12 }, START) })) })[0]?.age_months ?? Number.POSITIVE_INFINITY;
    expect(typedHigh).toBeLessThan(statement);
  });
});

describe('part-time pay on the record', () => {
  // 29 years at $90,000, no salary in the plan, and $1,500 a month of part-time work to January 2028.
  const START = '2026-06-01';
  const history: SsEarningsRecord = { statement_date: START, earnings: Array.from({ length: 29 }, (_, i) => ({ year: 1997 + i, cents: 9_000_000 })), fra_estimate_cents: null };
  const morgan = person({ uuid: 'm', name: 'Morgan', birth_date: '1975-06-15', retirement_age_months: 67 * 12, annual_salary_cents: 0, ss_earnings: history });
  const shop = cashFlow({ uuid: 'pt', direction: 'income', kind: 'part_time', amount_cents: 150_000, frequency: 'monthly', end: { kind: 'date', date: '2028-01-01' }, owner_person_uuid: 'm' });

  it('credits the part-time pay in the years it runs, not the latest full-time year to the retirement age', () => {
    const none = planBenefitAtFraCents(model({ start_date: START, people: [morgan] }), morgan) ?? 0;
    const withShop = planBenefitAtFraCents(model({ start_date: START, people: [morgan], cash_flows: [shop] }), morgan) ?? 0;
    // A year and a half of $18,000 a year replaces no year of the best 35 by much: barely more.
    expect(withShop).toBeGreaterThanOrEqual(none);
    expect(withShop - none).toBeLessThan(10_000);
    // Crediting the latest $90,000 a year to 67 had it at $3,714.50.
    expect(withShop).toBeLessThan(371_450);
    expect(partTimeEarnings(model({ start_date: START, people: [morgan], cash_flows: [shop] }), morgan)).toEqual([
      { year: 2026, cents: 1_050_000 },
      { year: 2027, cents: 1_800_000 },
    ]);
  });
});

describe('part-time pay as the engine pays it', () => {
  const START = '2026-11-17';
  const alex = person({ uuid: 'a', name: 'Alex', birth_date: '1970-06-01', retirement_age_months: 60 * 12, planning_age_years: 90 });
  const pay = (over: Parameters<typeof cashFlow>[0]) => cashFlow({ uuid: 'f', direction: 'income', kind: 'part_time', amount_cents: 3_000_000, owner_person_uuid: 'a', ...over });
  const engineYears = (m: RetirementModel) =>
    projectRetirement(m)
      .years.filter((y) => y.income.other_cents > 0)
      .map((y) => ({ year: y.year, cents: y.income.other_cents }));

  it.each([
    ['a once lump before the start', pay({ frequency: 'once', end: null, start: { kind: 'date', date: '2020-03-01' } })],
    ['every two years from before the start', pay({ frequency: 'annual', every_n_years: 2, start: { kind: 'date', date: '2025-06-01' }, end: { kind: 'date', date: '2034-01-01' } })],
    ['annual from a November', pay({ frequency: 'annual', start: { kind: 'date', date: '2027-11-01' }, end: { kind: 'date', date: '2029-01-01' } })],
    ['monthly to the household’s retirement', pay({ frequency: 'monthly', amount_cents: 100_000, end: { kind: 'retirement', person_uuid: null } })],
  ] as const)('credits %s in the years the engine pays it', (_label, flow) => {
    // Bea works to 2034: the household retires then, not when Alex does (2030).
    const bea = person({ uuid: 'b', name: 'Bea', relationship: 'spouse', birth_date: '1974-01-01', retirement_age_months: 60 * 12, annual_salary_cents: 5_000_000 });
    const m = model({ start_date: START, people: [alex, bea], cash_flows: [flow] });
    expect(partTimeEarnings(m, alex)).toEqual(engineYears(m));
  });

  it('doesn’t add part-time pay to a year already filled in as not yet posted', () => {
    const unposted: SsEarningsRecord = { statement_date: '2026-06-01', earnings: [{ year: 2024, cents: 6_000_000 }], fra_estimate_cents: null, unposted_years: [2025, 2026] };
    const planned = plannedEarnings(unposted, { ...alex, part_time_earnings: [{ year: 2026, cents: 500_000 }, { year: 2027, cents: 900_000 }] }, null);
    expect(planned.filter((e) => e.year >= 2025)).toEqual([
      { year: 2025, cents: 6_000_000 },
      { year: 2026, cents: 6_000_000 },
      { year: 2027, cents: 900_000 },
    ]);
  });
});

describe('the typed benefit warning', () => {
  it('warns when a typed benefit goes with stopping work years before the claim, not with a statement', () => {
    const typed = person({ uuid: 'm', name: 'Morgan', birth_date: BIRTH, retirement_age_months: 55 * 12, annual_salary_cents: 8_000_000, ss_benefit_at_fra_cents: 200_000 });
    const codes = (p: typeof typed) => retirementModelWarnings(model({ start_date: '2026-06-01', people: [p] })).map((w) => w.code);
    expect(codes(typed)).toContain('SS_BENEFIT_ASSUMES_WORK');
    expect(codes({ ...typed, ss_earnings: record })).not.toContain('SS_BENEFIT_ASSUMES_WORK');
    expect(codes({ ...typed, retirement_age_months: 66 * 12 })).not.toContain('SS_BENEFIT_ASSUMES_WORK');
    expect(codes({ ...typed, relationship: 'child' })).not.toContain('SS_BENEFIT_ASSUMES_WORK');
    // Someone the plan pays no wages (a retirement age as plans were seeded, no salary) doesn't "stop work".
    expect(codes({ ...typed, annual_salary_cents: 0 })).not.toContain('SS_BENEFIT_ASSUMES_WORK');
  });
});
