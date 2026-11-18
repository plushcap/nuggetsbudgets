import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { DEFAULT_RETIREMENT_SETTINGS, MODEL_TAX_TREATMENTS, projectRetirement, type ProjectionYear, type RetirementModel, type RetirementModelAnswer } from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import RetirementYearFlow, { defaultFlowYear, yearFlows } from '../RetirementYearFlow';
import { IncomeSpendingChart } from '../RetirementCharts';
import { needsSetup, setupSteps } from '../RetirementSetupGuide';
import { AnswerCards, STICKY_YEAR_CELL, yearCsvFileName, yearCsvText, yearExtraColumns } from '../RetirementOverview';
import { answerRequests } from '../workerReply';
import { projectedMoney } from '../retirementText';

describe('the year-by-year CSV in future dollars', () => {
  it('says which dollars in its file name and its header line, and inflates each year’s figures from the start', () => {
    const plan = projectRetirement(model);
    expect(yearCsvFileName('Our plan', '2026-11-16', 'future')).toBe('retirement-our-plan-2026-11-16-future-dollars.csv');
    expect(yearCsvFileName('Our plan', '2026-11-16')).toBe('retirement-our-plan-2026-11-16-todays-dollars.csv');
    const today = yearCsvText(model, 'Our plan', '2026-11-16', plan).split('\n');
    const future = yearCsvText(model, 'Our plan', '2026-11-16', plan, 'future').split('\n');
    expect(future[1]).toMatch(/^"?All amounts are in future dollars \(each year’s own, at [\d.]+% inflation a year from 2027\)/);
    expect(today[1]).toMatch(/today’s dollars/);
    const header = (future.find((line) => line.startsWith('year,')) ?? '').split(',');
    const at = header.indexOf('balance_total');
    const row = (lines: string[], year: number) => (lines.find((line) => line.startsWith(`${year},`)) ?? '').split(',');
    const factor = (1 + DEFAULT_RETIREMENT_SETTINGS.inflation_percent / 100) ** 10;
    expect(Number(row(future, 2037)[at])).toBeCloseTo(Number(row(today, 2037)[at]) * factor, -1);
    expect(row(future, 2027)[at]).toBe(row(today, 2027)[at]);
  });
});

vi.mock('../../../contexts/ThemeContext', async (importOriginal) => ({ ...(await importOriginal<object>()), useTheme: () => ({ theme: 'light' }) }));

const model: RetirementModel = {
  start_date: '2027-01-01',
  people: [
    {
      uuid: 'a',
      name: 'Morgan',
      birth_date: '1965-03-15',
      relationship: 'self',
      in_plan: true,
      retirement_age_months: 64 * 12,
      annual_salary_cents: 9_000_000,
      salary_growth_percent: 0,
      ss_benefit_at_fra_cents: 250_000,
      ss_claim_age_months: null,
      planning_age_years: 90,
      death_age_years: null,
    },
  ],
  accounts: [
    {
      uuid: 'k',
      name: '401(k)',
      balance_cents: 60_000_000,
      tax_treatment: 'traditional',
      owner_person_uuid: 'a',
      included: true,
      annual_contribution_cents: 1_000_000,
      annual_employer_contribution_cents: 0,
      allocation: { stock: 0.6, bond: 0.4, cash: 0 },
      fee_percent: 0,
      expected_return_percent: null,
      tax_split: null,
      tax_split_as_of: null,
      contribution_split: null,
      employer_contribution_treatment: 'traditional',
      gains_fraction: null,
    },
  ],
  spending: [{ budget_item_uuid: 'g', name: 'Groceries', monthly_cents: 300_000, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false }],
  cash_flows: [],
  settings: DEFAULT_RETIREMENT_SETTINGS,
} as RetirementModel;

const { years } = projectRetirement(model);

/** A year in which no money moves at all. */
const still = (year: ProjectionYear): ProjectionYear => ({
  ...year,
  income: { salary_cents: 0, social_security_cents: 0, pension_annuity_cents: 0, other_cents: 0, total_cents: 0 },
  spending: { essential_cents: 0, optional_cents: 0, total_cents: 0, healthcare_cents: 0, medical_cents: 0 },
  withdrawals: Object.fromEntries(MODEL_TAX_TREATMENTS.map((t) => [t, 0])) as ProjectionYear['withdrawals'],
  withdrawals_total_cents: 0,
  contributions_cents: 0,
  surplus_cents: 0,
  taxes_cents: 0,
  shortfall_cents: 0,
});

describe('yearFlows', () => {
  it('runs each source of money into the household and the household into each use, only where money moves', () => {
    const working = years.find((y) => y.months === 12 && y.income.salary_cents > 0) as ProjectionYear;
    const { nodes, links } = yearFlows(working);
    expect(nodes.find((n) => n.id === 'household')?.side).toBe('household');
    expect(links).toContainEqual({ source: 'salary', target: 'household', cents: working.income.salary_cents });
    expect(links).toContainEqual({ source: 'household', target: 'taxes', cents: working.taxes_cents });
    expect(links).toContainEqual({ source: 'household', target: 'saved', cents: working.contributions_cents + working.surplus_cents });
    // Healthcare premiums are their own band, out of the essential spending.
    const essential = links.find((l) => l.target === 'essential')?.cents ?? 0;
    const healthcare = links.find((l) => l.target === 'healthcare')?.cents ?? 0;
    expect(essential + healthcare).toBe(working.spending.essential_cents);
    expect(links.every((l) => l.cents > 0)).toBe(true);

    const retired = years.find((y) => y.months === 12 && y.income.salary_cents === 0 && y.withdrawals_total_cents > 0) as ProjectionYear;
    expect(yearFlows(retired).links).toContainEqual({ source: 'from_traditional', target: 'household', cents: retired.withdrawals.traditional });
    expect(defaultFlowYear(years)).toBe(retired.year);
  });

  it('balances every year of several plans: what comes in is what goes out, an employer’s money included', () => {
    const account = model.accounts[0] as RetirementModel['accounts'][number];
    const withEmployer: RetirementModel = {
      ...model,
      accounts: [{ ...account, annual_employer_contribution_cents: 600_000, employer_match: { percent: 50, up_to_percent: 6 } }],
    };
    const roth = { ...account, uuid: 'r', name: 'Roth IRA', tax_treatment: 'roth' as const, balance_cents: 5_000_000, annual_contribution_cents: 0 };
    const plans: RetirementModel[] = [
      withEmployer,
      { ...withEmployer, settings: { ...DEFAULT_RETIREMENT_SETTINGS, tax_mode: 'flat' } },
      { ...withEmployer, start_date: '2026-11-01', accounts: [...withEmployer.accounts, roth], settings: { ...DEFAULT_RETIREMENT_SETTINGS, withdrawal_order: 'proportional' } },
      { ...withEmployer, start_date: '2026-11-01', accounts: [...withEmployer.accounts, roth], settings: { ...DEFAULT_RETIREMENT_SETTINGS, withdrawal_order: 'proportional', tax_mode: 'flat' } },
      // Runs short: spending no account can pay for in the end.
      { ...withEmployer, spending: [{ ...(model.spending[0] as RetirementModel['spending'][number]), monthly_cents: 1_200_000 }] },
    ];
    let employerYears = 0;
    for (const plan of plans) {
      for (const y of projectRetirement(plan).years) {
        const { links } = yearFlows(y);
        const into = links.filter((l) => l.target === 'household').reduce((sum, l) => sum + l.cents, 0);
        const out = links.filter((l) => l.source === 'household').reduce((sum, l) => sum + l.cents, 0);
        expect({ year: y.year, into }).toEqual({ year: y.year, into: out });
        if (links.some((l) => l.source === 'employer')) employerYears += 1;
      }
    }
    expect(employerYears).toBeGreaterThan(0);
  });

  it('says in its summary the same money coming in as its bands carry', () => {
    const plan = projectRetirement({ ...model, accounts: [{ ...(model.accounts[0] as RetirementModel['accounts'][number]), annual_employer_contribution_cents: 600_000 }] });
    const working = plan.years.find((y) => y.months === 12 && y.income.salary_cents > 0) as ProjectionYear;
    const { links } = yearFlows(working);
    const out = links.filter((l) => l.source === 'household').reduce((sum, l) => sum + l.cents, 0);
    expect(links).toContainEqual({ source: 'employer', target: 'household', cents: 600_000 });
    render(
      <Theme>
        <RetirementYearFlow years={[working]} note="In today’s dollars" />
      </Theme>,
    );
    const figure = screen.getByRole('img', { name: `Where the money goes in ${working.year}` });
    const summary = document.getElementById(figure.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
    expect(summary).toContain(`${projectedMoney(out)} comes in`);
  });

  it('has no blocks for a year in which nothing moves', () => {
    expect(yearFlows(still(years[3] as ProjectionYear))).toEqual({ nodes: [], links: [] });
  });
});

describe('RetirementYearFlow', () => {
  it('draws the chosen year’s flows as a named figure with its flows as data', async () => {
    render(
      <Theme>
        <RetirementYearFlow years={years} note="In today’s dollars" />
      </Theme>,
    );
    const year = defaultFlowYear(years);
    const figure = screen.getByRole('img', { name: `Where the money goes in ${year}` });
    expect(figure).toHaveAttribute('aria-describedby');
    expect(document.getElementById(figure.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/comes in from income and savings/);
    await userEvent.click(screen.getByRole('button', { name: /Show data/ }));
    expect(screen.getByRole('rowheader', { name: 'From Traditional' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Year of the flow diagram' })).toHaveTextContent(String(year));
  });

  it('says so for a year with no flows rather than draw an empty diagram', () => {
    const quiet = years.map(still);
    render(
      <Theme>
        <RetirementYearFlow years={quiet} note="In today’s dollars" />
      </Theme>,
    );
    expect(screen.getByText(`No money moves in ${quiet[0]?.year}`)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('IncomeSpendingChart', () => {
  it('shows the taxes and what is saved beside the income and the spending, in its data and its summary', async () => {
    render(
      <Theme>
        <IncomeSpendingChart years={years} dollars="In future dollars" />
      </Theme>,
    );
    const figure = screen.getByRole('img', { name: 'Income and spending by year' });
    const summary = document.getElementById(figure.getAttribute('aria-describedby') ?? '');
    expect(summary?.textContent).toMatch(/Over the plan, \$[\d,]+ goes in taxes and \$[\d,]+ is saved\./);
    expect(screen.getByText(/^In future dollars · bars/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Show data/ }));
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Salary', 'From savings', 'Essential spending', 'All spending', 'Taxes', 'Saved']));
  });
});

describe('the year table’s columns', () => {
  it('offers each treatment’s balance and withdrawals that the years have, and the Year cell stays put', () => {
    const keys = yearExtraColumns(years).map((c) => c.key);
    expect(keys).toContain('balance_traditional');
    expect(keys).toContain('withdrawn_traditional');
    expect(keys).not.toContain('balance_roth');
    expect(STICKY_YEAR_CELL).toMatch(/\bsticky\b/);
    expect(STICKY_YEAR_CELL).toMatch(/\bleft-0\b/);
    expect(STICKY_YEAR_CELL).toMatch(/bg-\[var\(--/);
  });
});

describe('setupSteps', () => {
  const answer = (over: Partial<RetirementModel>, cashFlows: RetirementModelAnswer['cash_flows'] = []) => ({ model: { ...model, ...over }, cash_flows: cashFlows }) as unknown as RetirementModelAnswer;

  it('marks each step done by the model, Income & events and Review optional', () => {
    const steps = setupSteps(answer({ spending: [] }), false);
    expect(steps.map((s) => [s.key, s.done, s.optional])).toEqual([
      ['people', true, false],
      ['accounts', true, false],
      ['spending', false, false],
      ['events', false, true],
      ['review', false, true],
    ]);
    expect(needsSetup(answer({ spending: [] }))).toBe(true);
    expect(needsSetup(answer({}))).toBe(false);
    expect(needsSetup(answer({ accounts: model.accounts.map((a) => ({ ...a, included: false })) }))).toBe(true);
    // "None needed" settles Income & events; the review is done once the three are.
    expect(setupSteps(answer({}), true).every((s) => s.done)).toBe(true);
  });
});

describe('AnswerCards, when a worker failed', () => {
  it('says so with a retry for each answer that failed, and still gives the steady answer', async () => {
    const retry = { solve: vi.fn(), confidence: vi.fn(), simulate: vi.fn() };
    renderWithProviders(
      <Theme>
        <AnswerCards model={model} projection={projectRetirement(model)} solved={null} confidence={null} run={null} label="Plan" failures={retry} />
      </Theme>,
    );
    const band = screen.getByRole('group', { name: 'Plan' });
    expect(within(band).queryByText('Working it out…')).toBeNull();
    expect(within(band).getByText('Couldn’t work this out')).toBeInTheDocument();
    // Whether it lasts falls back to steady returns, which the page works out itself.
    expect(within(band).getByText(/^at steady returns: /)).toBeInTheDocument();
    await userEvent.click(within(band).getByRole('button', { name: 'Retry the earliest retirement' }));
    await userEvent.click(within(band).getByRole('button', { name: 'Retry the market simulation' }));
    await userEvent.click(within(band).getByRole('button', { name: 'Retry the spending supported' }));
    expect(retry.confidence).toHaveBeenCalledTimes(1);
    expect(retry.simulate).toHaveBeenCalledTimes(1);
    expect(retry.solve).toHaveBeenCalledTimes(1);
  });
});

describe('answerRequests (the workers’ loop)', () => {
  it('answers a request, and says a request failed when the engine throws, without the error', () => {
    const posted: unknown[] = [];
    const handle = answerRequests(
      (m: RetirementModel) => {
        if (m.start_date === 'bad') throw new Error('secret figures');
        return 42;
      },
      (reply) => posted.push(reply),
    );
    handle(new MessageEvent('message', { data: { id: 1, kind: 'solve', model } }));
    handle(new MessageEvent('message', { data: { id: 2, kind: 'solve', model: { ...model, start_date: 'bad' } } }));
    expect(posted).toEqual([{ id: 1, answer: 42 }, { id: 2, failed: true }]);
  });
});
