import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { DEFAULT_RETIREMENT_SETTINGS, projectRetirement, type RetirementModel } from '@nuggets/shared';
import { IncomeSpendingChart } from '../RetirementCharts';
import { STICKY_YEAR_CELL, yearCsvFileName, yearCsvText, yearExtraColumns } from '../RetirementOverview';
import { answerRequests } from '../workerReply';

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

describe('IncomeSpendingChart', () => {
  it('shows the taxes and what is saved beside the income and the spending, in its data and its summary', async () => {
    render(
      <Theme>
        <IncomeSpendingChart years={years} dollars="In future dollars" />
      </Theme>,
    );
    const figure = screen.getByRole('img', { name: 'Income and spending' });
    const summary = document.getElementById(figure.getAttribute('aria-describedby') ?? '');
    expect(summary?.textContent).toMatch(/Over the plan, \$[\d,]+ goes in taxes and \$[\d,]+ is saved\./);
    expect(screen.getByText(/^A year, in future dollars$/)).toBeInTheDocument();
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
