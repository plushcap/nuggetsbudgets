import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  DISCLOSURE_TEXT,
  SCOPE_TEXT,
  projectRetirement,
  type ProjectionYear,
  type RetirementModel,
  type RetirementModelPerson,
} from '@nuggets/shared';
import { comparedBalances, yearCsvFileName, yearCsvText } from '../RetirementOverview';
import { WARNING_TABS, WARNING_TITLES } from '../overviewFigures';

const person = (over: Partial<RetirementModelPerson>): RetirementModelPerson => ({
  uuid: 'a',
  name: 'Morgan',
  birth_date: '1970-03-15',
  relationship: 'self',
  in_plan: true,
  retirement_age_months: 65 * 12,
  annual_salary_cents: 5_000_000,
  salary_growth_percent: 0,
  ss_benefit_at_fra_cents: null,
  ss_claim_age_months: null,
  planning_age_years: 95,
  death_age_years: null,
  ...over,
});

const model = (people: RetirementModelPerson[]): RetirementModel => ({
  start_date: '2027-01-01',
  people,
  accounts: [],
  spending: [],
  cash_flows: [],
  settings: DEFAULT_RETIREMENT_SETTINGS,
});

describe('the warnings', () => {
  it('names each new warning and the tab that fixes it', () => {
    expect(WARNING_TITLES.SS_BENEFIT_MISSING).toBe('No Social Security entered');
    expect(WARNING_TABS).toMatchObject({
      SS_BENEFIT_MISSING: 'social-security',
      NO_CONTRIBUTIONS: 'accounts',
      EARLY_WITHDRAWAL_PENALTY: 'accounts',
      SPENDING_UNDERSTATED: 'spending',
      HEALTHCARE_DOUBLE_COUNTED: 'healthcare',
      LOAN_END_UNSET: 'spending',
      NOT_US_CURRENCY: 'assumptions',
    });
  });
});

describe('the year-by-year CSV', () => {
  it('says what it is first, then whole-dollar columns with healthcare and the early-withdrawal tax, an age empty after a death', () => {
    const plan = model([person({ death_age_years: 80 }), person({ uuid: 'b', name: 'Sasha', birth_date: '1972-06-01', relationship: 'spouse' })]);
    const projection = projectRetirement(plan);
    const csv = yearCsvText(plan, 'Our plan', '2026-11-16', projection);
    const lines = csv.split('\n');
    expect(lines[0]).toBe('"Retirement plan: Our plan, projected on 2026-11-16"');
    expect(lines[1]).toContain('today’s dollars');
    expect(csv).toContain(DISCLOSURE_TEXT);
    expect(csv).toContain(SCOPE_TEXT.slice(0, 40));
    const headerAt = lines.findIndex((line) => line.startsWith('year,'));
    const header = (lines[headerAt] ?? '').split(',');
    expect(header.slice(0, 3)).toEqual(['year', 'age_morgan', 'age_sasha']);
    // The page calls people by first name; the CSV's age columns take the household's whole names.
    const whole = yearCsvText(plan, 'Our plan', '2026-11-16', projection, 'today', (uuid, fallback) => (uuid === 'b' ? 'Sasha Example' : fallback));
    expect(whole.split('\n').find((line) => line.startsWith('year,'))?.split(',').slice(0, 3)).toEqual(['year', 'age_morgan', 'age_sasha_example']);
    expect(header).toContain('healthcare');
    expect(header).toContain('early_withdrawal_penalty');
    const rowOf = (year: number) => (lines.find((line) => line.startsWith(`${year},`)) ?? '').split(',');
    // Morgan dies at the end of 2050 (80): no age from 2051.
    expect(rowOf(2050)[1]).toBe('80');
    expect(rowOf(2051)[1]).toBe('');
    expect(rowOf(2051)[2]).toBe('79');
    // Whole dollars: no amount has cents.
    const balanceAt = header.indexOf('balance_total');
    const first = projection.years[0] as ProjectionYear;
    expect(rowOf(first.year)[balanceAt]).toBe(String(Math.round(first.total_balance_cents / 100)));
    expect(lines.slice(headerAt + 1).join('\n')).not.toMatch(/\d\.\d\d(,|$)/m);
  });

  it('names the file by the plan, the day and today’s dollars', () => {
    expect(yearCsvFileName('Retire Early', '2026-11-16')).toBe('retirement-retire-early-2026-11-16-todays-dollars.csv');
  });
});

describe('comparedBalances', () => {
  it('stops the shorter plan where its years end, rather than fill them with $0', () => {
    const years = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, at) => ({ year: from + at, total_balance_cents: 100 * (at + 1) }) as ProjectionYear);
    expect(comparedBalances(years(2027, 2029), years(2027, 2030))).toEqual([
      { year: 2027, mine: 100, theirs: 100 },
      { year: 2028, mine: 200, theirs: 200 },
      { year: 2029, mine: 300, theirs: 300 },
      { year: 2030, mine: null, theirs: 400 },
    ]);
  });
});
