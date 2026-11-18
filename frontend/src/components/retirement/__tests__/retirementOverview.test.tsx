import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  DISCLOSURE_TEXT,
  SCOPE_TEXT,
  projectRetirement,
  type ProjectionYear,
  type RetirementConfidence,
  type RetirementModel,
  type RetirementModelPerson,
} from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { AnswerCards, NO_DATE_TEXT, WARNING_TABS, WARNING_TITLES, comparedBalances, earliestFor, yearCsvFileName, yearCsvText } from '../RetirementOverview';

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

const couple = model([person({}), person({ uuid: 'b', name: 'Sasha', birth_date: '1972-06-01', relationship: 'spouse' })]);

const confidence = (over: Partial<RetirementConfidence>): RetirementConfidence => ({
  basis: 'simulation',
  target_success_percent: 85,
  paths: 1000,
  seed: 1,
  success_rate: 0.86,
  earliest: [
    { person_uuid: 'a', age_months: 62 * 12, date: '2032-03-01' },
    { person_uuid: 'b', age_months: 63 * 12 + 4, date: '2035-10-01' },
  ],
  joint: { date: '2034-01-01', people: [{ person_uuid: 'a', age_months: 63 * 12 + 10 }, { person_uuid: 'b', age_months: 61 * 12 + 7 }] },
  steady: {
    earliest: [
      { person_uuid: 'a', age_months: 60 * 12, date: '2030-03-15' },
      { person_uuid: 'b', age_months: 61 * 12, date: '2033-06-01' },
    ],
    joint: { date: '2032-01-01', people: [] },
  },
  ...over,
});

const renderCards = (props: Partial<React.ComponentProps<typeof AnswerCards>> & { model: RetirementModel }) =>
  renderWithProviders(
    <Theme>
      <AnswerCards projection={projectRetirement(props.model)} solved={null} confidence={null} run={null} label="Plan" {...props} />
    </Theme>,
  );

describe('earliestFor', () => {
  it('names the others held to their plans, never a pronoun, for the card’s note', () => {
    expect(earliestFor([])).toBeNull();
    expect(earliestFor(['Sasha'])).toBe('with Sasha’s plan as set');
    expect(earliestFor(['Sasha', 'Riley'])).toBe('with Sasha’s and Riley’s plans as set');
  });
});

describe('AnswerCards: the headline at the plan’s confidence', () => {
  it('says it is working it out, and never shows the steady date alone, until the confidence answer comes', () => {
    renderCards({ model: couple });
    const band = screen.getByRole('group', { name: 'Plan' });
    expect(within(band).getByText('Working it out…')).toBeInTheDocument();
    expect(within(band).queryByText(/At steady returns: [A-Z]/)).toBeNull();
    expect(within(band).queryByText(/retires ·/)).toBeNull();
  });

  it('leads with the date at the confidence, the steady date under it, a card each and one for both', () => {
    renderCards({ model: couple, confidence: confidence({}) });
    const band = screen.getByRole('group', { name: 'Plan' });
    // A short label; the condition in the note.
    const morgan = within(band).getByText('Morgan retires · 85% confidence').parentElement as HTMLElement;
    expect(morgan).toHaveTextContent('Mar 2032');
    expect(morgan).toHaveTextContent('at 62');
    expect(morgan).toHaveTextContent('with Sasha’s plan as set');
    expect(morgan).toHaveTextContent('At steady returns: Mar 2030');
    expect(within(band).getByText('Sasha retires · 85% confidence').parentElement).toHaveTextContent('with Morgan’s plan as set');
    const both = within(band).getByText('Both retire · 85% confidence').parentElement as HTMLElement;
    expect(both).toHaveTextContent('Jan 2034');
    expect(both).toHaveTextContent('Morgan at 63 and 10 months, Sasha at 61 and 7 months');
    expect(both).toHaveTextContent('At steady returns: Jan 2032');
    // The share of the paths that last, to the last survivor's age.
    const lasts = within(band).getByText('Lasts to Sasha’s 95').parentElement as HTMLElement;
    expect(lasts).toHaveTextContent('86% of market paths');
    expect(lasts).toHaveTextContent('At steady returns:');
  });

  it('says the age each person planned and how often the plan as set lasts, in red below the target', () => {
    // Planned at 55, earliest at 58: the plan as set lasts in 62% of the paths, under 85%.
    const single = model([person({ retirement_age_months: 55 * 12 })]);
    renderCards({ model: single, confidence: confidence({ success_rate: 0.62, earliest: [{ person_uuid: 'a', age_months: 58 * 12, date: '2028-03-01' }], joint: null }) });
    const band = screen.getByRole('group', { name: 'Plan' });
    const card = within(band).getByText('Morgan retires · 85% confidence').parentElement as HTMLElement;
    expect(card).toHaveTextContent('at 58');
    const planned = within(card).getByText('As planned, at 55: the plan as set lasts in 62% of market paths, short of 85%');
    expect(planned).toHaveClass('text-[var(--red-11)]');
  });

  it('says the planned age in green when the plan as set reaches the target', () => {
    renderCards({ model: couple, confidence: confidence({ success_rate: 0.9 }) });
    const band = screen.getByRole('group', { name: 'Plan' });
    const card = within(band).getByText('Morgan retires · 85% confidence').parentElement as HTMLElement;
    expect(within(card).getByText('As planned, at 65: the plan as set lasts in 90% of market paths')).toHaveClass('text-[var(--green-11)]');
  });

  it('says the planned age at steady returns when the plan was too large to simulate', () => {
    const single = model([person({ retirement_age_months: 55 * 12 })]);
    const projection = { ...projectRetirement(single), summary: { ...projectRetirement(single).summary, success: false } };
    renderCards({ model: single, projection, confidence: confidence({ basis: 'steady_returns', success_rate: null, paths: 0, earliest: [{ person_uuid: 'a', age_months: 58 * 12, date: '2028-03-01' }], joint: null }) });
    const card = within(screen.getByRole('group', { name: 'Plan' })).getByText('Morgan retires · steady returns').parentElement as HTMLElement;
    expect(within(card).getByText('As planned, at 55: the plan as set runs short at steady returns')).toHaveClass('text-[var(--red-11)]');
  });

  it('says the planned age under a card that found no date', () => {
    const single = model([person({ retirement_age_months: 55 * 12 })]);
    renderCards({ model: single, confidence: confidence({ success_rate: 0.1, earliest: [{ person_uuid: 'a', age_months: null, date: null }], joint: null }) });
    expect(within(screen.getByRole('group', { name: 'Plan' })).getByText('As planned, at 55: the plan as set lasts in 10% of market paths, short of 85%')).toBeInTheDocument();
  });

  it('counts the target as the solver does: 57 of 100 paths meets 57%, in green on both cards', () => {
    const single = model([person({ retirement_age_months: 55 * 12 })]);
    const settings = { ...single.settings, simulation: { ...single.settings.simulation, target_success_percent: 57 } };
    renderCards({ model: { ...single, settings }, confidence: confidence({ target_success_percent: 57, paths: 100, success_rate: 0.57, earliest: [{ person_uuid: 'a', age_months: 55 * 12, date: '2025-03-01' }], joint: null }) });
    const band = screen.getByRole('group', { name: 'Plan' });
    expect(within(band).getByText('As planned, at 55: the plan as set lasts in 57% of market paths')).toHaveClass('text-[var(--green-11)]');
    expect(within(band).getByText('57% of market paths')).toHaveClass('text-[var(--green-11)]');
  });

  it('never says a share short of the target rounds up to it', () => {
    // 254 of 300 paths is 84.67%: shown 84.6%, not "85%, short of 85%".
    const single = model([person({ retirement_age_months: 55 * 12 })]);
    renderCards({ model: single, confidence: confidence({ paths: 300, success_rate: 254 / 300, earliest: [{ person_uuid: 'a', age_months: 58 * 12, date: '2028-03-01' }], joint: null }) });
    const band = screen.getByRole('group', { name: 'Plan' });
    expect(within(band).getByText('As planned, at 55: the plan as set lasts in 84.6% of market paths, short of 85%')).toHaveClass('text-[var(--red-11)]');
    expect(within(band).getByText('84.6% of market paths')).toHaveClass('text-[var(--red-11)]');
  });

  it('says plainly when the plan was too large to simulate', () => {
    const single = model([person({})]);
    renderCards({ model: single, confidence: confidence({ basis: 'steady_returns', success_rate: null, paths: 0, earliest: [{ person_uuid: 'a', age_months: 60 * 12, date: '2030-03-15' }], joint: null }) });
    const band = screen.getByRole('group', { name: 'Plan' });
    const card = within(band).getByText('Morgan retires · steady returns').parentElement as HTMLElement;
    expect(card).toHaveTextContent('Mar 2030');
    expect(card).toHaveTextContent('too large to simulate: at steady returns');
    // No second steady line under a steady answer, and no share of paths.
    expect(card).not.toHaveTextContent('At steady returns:');
    expect(within(band).queryByText(/of market paths/)).toBeNull();
  });

  it('says no date was found with these inputs, and opens what was assumed', async () => {
    const onShowAssumed = vi.fn();
    const single = model([person({})]);
    renderCards({ model: single, confidence: confidence({ earliest: [{ person_uuid: 'a', age_months: null, date: null }], joint: null }), onShowAssumed });
    const band = screen.getByRole('group', { name: 'Plan' });
    expect(within(band).getByText(NO_DATE_TEXT)).toBeInTheDocument();
    expect(within(band).queryByText('Not by 75')).toBeNull();
    await userEvent.click(within(band).getByRole('button', { name: 'See what was assumed' }));
    expect(onShowAssumed).toHaveBeenCalledTimes(1);
  });

  it('puts the spending at the confidence before the one at steady returns, in whole dollars', () => {
    const plan = model([person({ retirement_age_months: null })]);
    renderCards({
      model: plan,
      solved: { earliest: [], sustainable: { scope: 'optional', multiplier: 2, monthly_spending_cents: 500_049, year: 2027, achievable: true, capped: true } },
      run: { confidence_spending: { scope: 'optional', multiplier: 1, monthly_spending_cents: 412_351, year: 2027, achievable: true, capped: false } } as never,
    });
    const band = screen.getByRole('group', { name: 'Plan' });
    const labels = within(band).getAllByText(/^Spending supported/).map((el) => el.textContent);
    expect(labels).toEqual(['Spending supported at 85% confidence', 'Spending supported at steady returns']);
    expect(within(band).getByText('Spending supported at 85% confidence').parentElement).toHaveTextContent('$4,124');
    expect(within(band).getByText(/More than/)).toHaveTextContent('More than $5,000');
    expect(band.textContent).not.toMatch(/\$[\d,]+\.\d\d/);
  });
});

describe('the warnings', () => {
  it('names each new warning and the tab that fixes it', () => {
    expect(WARNING_TITLES.SS_BENEFIT_MISSING).toBe('No Social Security entered');
    expect(WARNING_TABS).toMatchObject({
      SS_BENEFIT_MISSING: 'people',
      NO_CONTRIBUTIONS: 'accounts',
      EARLY_WITHDRAWAL_PENALTY: 'accounts',
      SPENDING_UNDERSTATED: 'spending',
      HEALTHCARE_DOUBLE_COUNTED: 'spending',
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
