import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { DEFAULT_RETIREMENT_SETTINGS, projectRetirement, type RetirementModel, type RetirementModelPerson } from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { AnswerCards, yearMarkers } from '../RetirementOverview';
import { IncomeSpendingChart } from '../RetirementCharts';
import { milestoneText } from '../retirementText';
import { firstRetiredYear } from '../RetirementSpending';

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

describe('yearMarkers', () => {
  it('puts two retirements in one year on one marker', () => {
    const markers = yearMarkers(model([person({}), person({ uuid: 'b', name: 'Sasha', birth_date: '1970-09-01' })]));
    expect(markers).toEqual([{ year: 2035, label: 'Morgan and Sasha retire' }]);
  });

  it('joins a retirement and a claim in one year, and keeps other years apart', () => {
    const markers = yearMarkers(
      model([
        person({ ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 70 * 12 }),
        person({ uuid: 'b', name: 'Sasha', birth_date: '1975-03-15', retirement_age_months: 60 * 12, ss_benefit_at_fra_cents: 150_000, ss_claim_age_months: 62 * 12 }),
        person({ uuid: 'c', name: 'Riley', birth_date: '1968-01-20', retirement_age_months: 67 * 12, ss_benefit_at_fra_cents: 100_000, ss_claim_age_months: 67 * 12 }),
      ]),
    );
    expect(markers).toEqual([
      { year: 2035, label: 'Morgan, Sasha and Riley retire · Riley claims SS' },
      { year: 2037, label: 'Sasha claims SS' },
      { year: 2040, label: 'Morgan claims SS' },
    ]);
    expect(yearMarkers(model([person({ ss_benefit_at_fra_cents: 1, ss_claim_age_months: 65 * 12 })]))).toEqual([{ year: 2035, label: 'Morgan retires · Morgan claims SS' }]);
  });

  it('marks a death a scenario sets, and nothing of theirs after it', () => {
    // Morgan dies at 62 (the end of 2032), before retiring at 65 or claiming at 67.
    const markers = yearMarkers(model([person({ death_age_years: 62, ss_benefit_at_fra_cents: 200_000 }), person({ uuid: 'b', name: 'Sasha', birth_date: '1972-03-15', relationship: 'spouse' })]));
    expect(markers).toEqual([
      { year: 2032, label: 'Morgan dies (what-if)' },
      { year: 2037, label: 'Sasha retires' },
    ]);
    // The planning age is no marker: it is where the chart ends.
    expect(yearMarkers(model([person({ retirement_age_months: null })]))).toEqual([]);
  });
});

describe('the household retirement in words and years', () => {
  it('says the household’s retirement is when the last of us retires', () => {
    expect(milestoneText({ kind: 'retirement', person_uuid: null }, [])).toBe('when the last of us retires');
  });

  it('takes the last working person’s retirement for the first year retired, as the engine does', () => {
    // Morgan retires March 2035, Sasha September 2040: 2041 is the first whole year.
    const both = model([person({}), person({ uuid: 'b', name: 'Sasha', birth_date: '1975-09-15' })]);
    expect(firstRetiredYear(both)).toBe(2041);
    // A retirement in January is that year's.
    expect(firstRetiredYear(model([person({ birth_date: '1970-01-15' })]))).toBe(2035);
    expect(firstRetiredYear(model([person({ retirement_age_months: null })]))).toBeNull();
  });
});

describe('AnswerCards', () => {
  it('says “More than” when the spending search stopped at its bound', () => {
    const plan = model([person({ retirement_age_months: null })]);
    renderWithProviders(
      <Theme>
        <AnswerCards
          model={plan}
          projection={projectRetirement(plan)}
          label="Plan"
          confidence={null}
          run={null}
          solved={{ earliest: [], sustainable: { scope: 'optional', multiplier: 2, monthly_spending_cents: 500_000, year: 2027, achievable: true, capped: true } }}
        />
      </Theme>,
    );
    const band = screen.getByRole('group', { name: 'Plan' });
    expect(within(band).getByText(/More than/)).toHaveTextContent('More than $5,000');
  });
});

describe('IncomeSpendingChart', () => {
  it('splits Social Security into each one’s own and the spousal and survivor top-ups', async () => {
    // Morgan ($2,000 at 67) dies at 70, the end of 2040; Sasha, with no record, takes the spousal half while both live, then Morgan's $2,000.
    const plan = model([
      person({ retirement_age_months: null, ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 67 * 12, death_age_years: 70 }),
      person({ uuid: 'b', name: 'Sasha', relationship: 'spouse', retirement_age_months: null, ss_claim_age_months: 67 * 12 }),
    ]);
    renderWithProviders(
      <Theme>
        <IncomeSpendingChart years={projectRetirement(plan).years} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show data' }));
    expect(screen.getByRole('columnheader', { name: 'Spousal & survivor SS' })).toBeInTheDocument();
    const rowOf = (year: string) => screen.getAllByRole('row').find((row) => row.textContent?.startsWith(year));
    // 2040: Morgan's own $24,000 and Sasha's $12,000 spousal, after the 22% cut; 2041: Sasha's survivor $24,000, cut.
    expect(rowOf('2040')).toHaveTextContent('2040$18,720$9,360');
    expect(rowOf('2041')).toHaveTextContent('2041$0$18,720');
  });
});
