import { describe, expect, it } from 'vitest';
import { acaAgeFactor, defaultPre65MonthlyCents, projectRetirement, type ProjectionYear, type RetirementModelPerson } from '@nuggets/shared';
import { model, person } from './retirementFixtures.js';

/**
 * A child's or dependent's healthcare (retirementHealthcare.ts): a Marketplace premium from the
 * month the household's employer cover ends (the last working adult's retirement; the plan's start
 * when no adult works) to the month before their cover-until age (26 unless set), never Medicare.
 *
 * Made-up households. Healthcare's extra inflation is 0 here, so a premium is the same in real
 * terms every year and the figures can be worked out by hand: months × the premium a month.
 */

const flatHealth = { healthcare_extra_inflation_percent: 0 };

/** A working adult: a salary to the retirement age (in months), no healthcare of their own (so only the child's shows). */
const worker = (uuid: string, birth: string, retireMonths: number, relationship: RetirementModelPerson['relationship'] = 'self'): RetirementModelPerson =>
  person({ uuid, name: uuid, birth_date: birth, relationship, retirement_age_months: retireMonths, annual_salary_cents: 10_000_000 });

const child = (over: Partial<RetirementModelPerson> = {}): RetirementModelPerson =>
  person({
    uuid: 'child',
    name: 'Mia',
    relationship: 'child',
    birth_date: '2013-01-15',
    healthcare: { pre65_monthly_cents: null, medicare_monthly_cents: null },
    ...over,
  });

const yearOf = (years: ProjectionYear[], year: number) => {
  const found = years.find((y) => y.year === year);
  if (!found) throw new Error(`no year ${year}`);
  return found;
};
const childOf = (y: ProjectionYear) => y.healthcare_by_person.find((p) => p.person_uuid === 'child');
const childTotal = (years: ProjectionYear[]) => years.reduce((sum, y) => sum + (childOf(y)?.pre65_cents ?? 0), 0);
const childMonths = (years: ProjectionYear[]) => years.reduce((sum, y) => sum + (childOf(y)?.pre65_months ?? 0), 0);

describe('a child’s healthcare in the plan', () => {
  it('uses the federal curve’s child factors under 21', () => {
    expect(acaAgeFactor(0)).toBe(0.765);
    expect(acaAgeFactor(14)).toBe(0.765);
    expect(acaAgeFactor(15)).toBe(0.833);
    expect(acaAgeFactor(17)).toBe(0.885);
    expect(acaAgeFactor(20)).toBe(0.97);
    expect(acaAgeFactor(21)).toBe(1);
    expect(acaAgeFactor(40)).toBe(1.278);
    expect(acaAgeFactor(70)).toBe(3);
    // $625 × 0.885 ÷ 1.278 = $432.805…, to the cent $432.81.
    expect(defaultPre65MonthlyCents(17)).toBe(43_281);
  });

  it('covers a child of 17 from when both parents have retired to the month before 25', () => {
    // Sam retires January 2029 (47), Alex January 2030 (50): the family's employer cover ends then.
    // Mia (born January 2013) is 17 in 2030 and covered to 25: January 2030 to December 2037, 96 months.
    const { years } = projectRetirement(
      model({
        people: [worker('alex', '1980-01-15', 50 * 12), worker('sam', '1982-01-15', 47 * 12, 'spouse'), child({ healthcare_cover_until_age: 25 })],
        settings: flatHealth,
      }),
    );
    expect(childOf(yearOf(years, 2029))).toBeUndefined();
    expect(childOf(yearOf(years, 2030))).toEqual({ person_uuid: 'child', pre65_months: 12, pre65_cents: 43_281 * 12, medicare_months: 0, medicare_cents: 0 });
    expect(childOf(yearOf(years, 2037))?.pre65_months).toBe(12);
    expect(childOf(yearOf(years, 2038))).toBeUndefined();
    expect(childMonths(years)).toBe(96);
    // The premium a month at each age, × 12: 17 $432.81, 18 $446.50, 19 $460.19, 20 $474.37, 21 to 24 $489.05.
    // 5,193.72 + 5,358.00 + 5,522.28 + 5,692.44 + 4 × 5,868.60 = $45,240.84.
    expect(childTotal(years)).toBe(4_524_084);
    // It is the plan's healthcare, in its spending.
    expect(yearOf(years, 2030).spending.healthcare_cents).toBe(43_281 * 12);
  });

  it('costs nothing while a working spouse keeps the family covered', () => {
    // Sam stops in January 2029; Alex works to January 2033. Mia's premium starts then, at her
    // own figure, $500 a month: 2033 to 2037 (to 25), 60 months, $30,000.
    const { years } = projectRetirement(
      model({
        people: [
          worker('alex', '1983-01-15', 50 * 12),
          worker('sam', '1982-01-15', 47 * 12, 'spouse'),
          child({ healthcare_cover_until_age: 25, healthcare: { pre65_monthly_cents: 50_000, medicare_monthly_cents: null } }),
        ],
        settings: flatHealth,
      }),
    );
    for (const year of [2027, 2028, 2029, 2030, 2031, 2032]) expect(childOf(yearOf(years, year))).toBeUndefined();
    expect(childOf(yearOf(years, 2033))?.pre65_cents).toBe(600_000);
    expect(childMonths(years)).toBe(60);
    expect(childTotal(years)).toBe(3_000_000);
  });

  it('covers to 26 when no age is set, from the plan’s start when no adult works', () => {
    // No one works: the cover starts with the plan, January 2027. Mia, born June 2012, turns 26 in
    // June 2038: covered to May 2038. 11 whole years and 5 months: 137 months at $400, $54,800.
    const { years } = projectRetirement(
      model({
        people: [person({ uuid: 'alex', birth_date: '1960-01-15' }), child({ birth_date: '2012-06-15', healthcare: { pre65_monthly_cents: 40_000, medicare_monthly_cents: null } })],
        settings: flatHealth,
      }),
    );
    expect(childOf(yearOf(years, 2027))?.pre65_months).toBe(12);
    expect(childOf(yearOf(years, 2038))).toEqual({ person_uuid: 'child', pre65_months: 5, pre65_cents: 200_000, medicare_months: 0, medicare_cents: 0 });
    expect(childOf(yearOf(years, 2039))).toBeUndefined();
    expect(childMonths(years)).toBe(137);
    expect(childTotal(years)).toBe(5_480_000);
  });

  it('buys nothing for a child left out of the plan’s healthcare', () => {
    const adults = [worker('alex', '1980-01-15', 50 * 12)];
    const without = projectRetirement(model({ people: adults, settings: flatHealth }));
    const leftOut = projectRetirement(model({ people: [...adults, child({ healthcare: null, healthcare_cover_until_age: 25 })], settings: flatHealth }));
    expect(leftOut.years.every((y) => y.healthcare_by_person.length === 0 && y.spending.healthcare_cents === 0)).toBe(true);
    expect(leftOut.years.map((y) => y.spending.total_cents)).toEqual(without.years.map((y) => y.spending.total_cents));
  });

  it('buys nothing for a child already past their cover-until age', () => {
    // Born 1999: 28 in 2027, past 26.
    const { years } = projectRetirement(model({ people: [person({ uuid: 'alex', birth_date: '1960-01-15' }), child({ birth_date: '1999-03-15' })], settings: flatHealth }));
    expect(years.every((y) => y.healthcare_by_person.length === 0)).toBe(true);
  });

  it('grows a child’s premium at healthcare’s inflation, as an adult’s', () => {
    // Healthcare 1.5% over the default 2.4% inflation: a real (1.039 ÷ 1.024) a year. $500 a month
    // for a child covered from 2027; its second year: $6,000 × 1.0146484… = $6,087.89.
    const { years } = projectRetirement(
      model({ people: [person({ uuid: 'alex', birth_date: '1960-01-15' }), child({ birth_date: '2015-01-15', healthcare: { pre65_monthly_cents: 50_000, medicare_monthly_cents: null } })] }),
    );
    expect(childOf(yearOf(years, 2027))?.pre65_cents).toBe(600_000);
    expect(childOf(yearOf(years, 2028))?.pre65_cents).toBe(608_789);
  });

  it('ends a non-working adult’s employer cover with the working adults’, not a working child’s', () => {
    // Alex doesn't work; Mia (a child) earns until 60. Alex is on no employer's plan: a Marketplace
    // premium from the plan's start (2027) to 65, then Medicare, as when no one works.
    const alex = person({ uuid: 'alex', birth_date: '1967-03-15', healthcare: { pre65_monthly_cents: 100_000, medicare_monthly_cents: 50_000 } });
    const working = child({ birth_date: '2005-01-15', retirement_age_months: 60 * 12, annual_salary_cents: 5_000_000, healthcare: null });
    const { years } = projectRetirement(model({ people: [alex, working], settings: flatHealth }));
    const alexIn = (year: number) => yearOf(years, year).healthcare_by_person.find((p) => p.person_uuid === 'alex');
    // 60 in 2027: 12 months at $1,000; 65 in March 2032: January and February before, March on Medicare.
    expect(alexIn(2027)).toEqual({ person_uuid: 'alex', pre65_months: 12, pre65_cents: 1_200_000, medicare_months: 0, medicare_cents: 0 });
    expect(alexIn(2032)).toEqual({ person_uuid: 'alex', pre65_months: 2, pre65_cents: 200_000, medicare_months: 10, medicare_cents: 500_000 });
  });

  it('never gives a dependent Medicare', () => {
    // A dependent of 70 with cover to 30 is past it: nothing, and no Medicare.
    const { years } = projectRetirement(
      model({ people: [person({ uuid: 'alex', birth_date: '1960-01-15' }), child({ relationship: 'dependent', birth_date: '1957-01-15', healthcare_cover_until_age: 30 })], settings: flatHealth }),
    );
    expect(years.every((y) => y.healthcare_by_person.length === 0)).toBe(true);
  });
});
