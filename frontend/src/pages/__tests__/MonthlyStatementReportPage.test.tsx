import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { budgetPeriod, monthlyStatement, uuidFor, type MonthlyStatementWire } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import MonthlyStatementReportPage from '../MonthlyStatementReportPage';

/**
 * The Monthly statement: the selected period's GET /reports/monthly-statement as a band, the
 * summary Close-Out shows, a chart, and the income, spending and goals tables; its CSV holds the
 * same lines. The amounts here are made up.
 */

// The chart, drawn as nothing; the props it was last given.
const bar = vi.hoisted(() => ({ props: null as null | { margin?: { bottom?: number }; axisBottom?: { tickRotation?: number } } }));
vi.mock('@nivo/bar', () => ({
  ResponsiveBar: (props: typeof bar.props) => {
    bar.props = props;
    return null;
  },
}));
const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }));

const periods = [budgetPeriod(2026, 2), budgetPeriod(2026, 3)];
const march = periods[1];

const line = (n: number, name: string, budget: string, actual: string, remaining: string) => ({
  budget_item_uuid: uuidFor(3, n),
  period_item_uuid: uuidFor(4, n),
  name,
  budget,
  actual,
  transfers: '0.00',
  remaining,
});

const statement: MonthlyStatementWire = monthlyStatement({
  period: { uuid: march.uuid, name: '2026-3', year: 2026, month_number: 3, start_date: '2026-03-01', end_date: '2026-03-31', closed: false },
  summary: {
    planned_income: '4000.00',
    actual_income: '4100.50',
    monthly_actual: '-1650.25',
    planned_monthly: '1700.00',
    envelope_budget: '300.00',
    savings_budget: '500.00',
    actual_remaining: '1650.25',
    fixed_remaining: '100.00',
    estimated_remaining: '1550.25',
  },
  income: { totals: { budget: '4000.00', actual: '4100.50', transfers: '0.00', remaining: '100.50' }, lines: [line(1, 'Salary', '4000.00', '4100.50', '100.50')] },
  spending: {
    totals: { budget: '2000.00', actual: '-1730.25', transfers: '0.00', remaining: '269.75' },
    groups: [
      { type: 'Envelope', subtype: '', totals: { budget: '300.00', actual: '-80.00', transfers: '0.00', remaining: '520.00' }, lines: [line(2, 'Car repairs', '300.00', '-80.00', '520.00')] },
      { type: 'Monthly', subtype: 'Fixed', totals: { budget: '1200.00', actual: '-1100.00', transfers: '0.00', remaining: '100.00' }, lines: [line(3, 'Rent', '1200.00', '-1100.00', '100.00')] },
      { type: 'Monthly', subtype: 'Flexible', totals: { budget: '500.00', actual: '-550.25', transfers: '0.00', remaining: '-50.25' }, lines: [line(4, '=SUM(A1) groceries', '500.00', '-550.25', '-50.25')] },
    ],
  },
  goals: { totals: { budget: '500.00', actual: '0.00', transfers: '0.00', remaining: '1500.00' }, lines: [line(5, 'Holiday', '500.00', '0.00', '1500.00')] },
  envelope_transfers: { account_name: 'Savings', net: '800.00', count: 2 },
});

let api: ReturnType<typeof mockApi>;
const renderPage = (routes: Record<string, ApiRoute> = {}, route = '/reports/monthly-statement?period=2026-03') => {
  api = mockApi({ 'GET /budgets/periods': periods, 'GET /reports/monthly-statement': statement, 'GET /settings/general': [], ...routes });
  return renderWithProviders(<Theme><MonthlyStatementReportPage /></Theme>, { route });
};

/** A table's body rows, each as its cells' text. */
const rowsOf = (title: string) =>
  within(screen.getByRole('region', { name: title }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  saved.files = [];
});

describe('Monthly statement', () => {
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');

  it("shows the selected period's statement: the band, the summary and each table", async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Monthly statement' })).toBeInTheDocument();
    await screen.findByRole('region', { name: 'Income' });
    expect(api.calls('GET /reports/monthly-statement')[0]?.query.get('budget_period_uuid')).toBe(march.uuid);

    const band = within(screen.getByRole('group', { name: 'March 2026 in figures' }));
    expect(band.getByText('$1,650.25')).toBeInTheDocument();
    expect(band.getByText('$4,100.50')).toBeInTheDocument();
    // Envelope plans and goal savings: 300 + 500.
    expect(band.getByText('$800.00')).toBeInTheDocument();

    const summary = within(screen.getByRole('region', { name: 'Statement' }));
    expect(summary.getByText('Less: planned envelopes').closest('.kv-row')).toHaveTextContent('($300.00)');
    expect(summary.getByText('Estimated remaining').closest('.kv-row')).toHaveTextContent('$1,550.25');
    expect(summary.getByText(/Moved to Savings \(2 transfers or savings moves\)/)).toHaveTextContent('$800.00');

    expect(rowsOf('Income')).toEqual([
      ['Salary', '$4,000.00', '$4,100.50', '$100.50'],
      ['Total income', '$4,000.00', '$4,100.50', '$100.50'],
    ]);
    expect(rowsOf('Spending')).toEqual([
      ['Car repairs', '$300.00', '($80.00)', '$520.00'],
      ['Total Envelope', '$300.00', '($80.00)', '$520.00'],
      ['Rent', '$1,200.00', '($1,100.00)', '$100.00'],
      ['Total Monthly · Fixed', '$1,200.00', '($1,100.00)', '$100.00'],
      ['=SUM(A1) groceries', '$500.00', '($550.25)', '($50.25)'],
      ['Total Monthly · Flexible', '$500.00', '($550.25)', '($50.25)'],
      ['Total spending', '$2,000.00', '($1,730.25)', '$269.75'],
    ]);
    expect(screen.getByRole('link', { name: 'Rent' })).toHaveAttribute('href', `/budget-items/${uuidFor(3, 3)}/view`);
    expect(rowsOf('Goals')).toEqual([
      ['Holiday', '$500.00', '$0.00', '$1,500.00'],
      ['Total goals', '$500.00', '$0.00', '$1,500.00'],
    ]);
    expect(screen.queryByText(/is closed/)).not.toBeInTheDocument();
  });

  it('exports the same lines as CSV, the summary after them, a formula-looking name made text', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Income' });
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0].name).toBe('monthly-statement-2026-03.csv');
    expect(await saved.files[0].blob.text()).toBe(
      [
        'section,group,line,planned,actual,remaining',
        'Income,,Salary,4000.00,4100.50,100.50',
        'Income,,Total income,4000.00,4100.50,100.50',
        'Spending,Envelope,Car repairs,300.00,-80.00,520.00',
        'Spending,Envelope,Total Envelope,300.00,-80.00,520.00',
        'Spending,Monthly · Fixed,Rent,1200.00,-1100.00,100.00',
        'Spending,Monthly · Fixed,Total Monthly · Fixed,1200.00,-1100.00,100.00',
        "Spending,Monthly · Flexible,'=SUM(A1) groceries,500.00,-550.25,-50.25",
        'Spending,Monthly · Flexible,Total Monthly · Flexible,500.00,-550.25,-50.25',
        'Spending,,Total spending,2000.00,-1730.25,269.75',
        'Goals,,Holiday,500.00,0.00,1500.00',
        'Goals,,Total goals,500.00,0.00,1500.00',
        'Summary,,Actual income,,4100.50,',
        'Summary,,"Less: spent, monthly expenses",,-1650.25,',
        'Summary,,Less: planned envelopes,,-300.00,',
        'Summary,,Less: saved to goals,,-500.00,',
        'Summary,,Actual remaining,,1650.25,',
        'Summary,,Less: unpaid fixed bills,,-100.00,',
        'Summary,,Estimated remaining,,1550.25,',
        'Envelope account,,Moved to Savings (2 transfers or savings moves),,800.00,',
      ].join('\n'),
    );
  });

  it("fits a phone: the chart's group names slant under their bars, and the tables leave Planned out", async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 519px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    renderPage();
    const income = await screen.findByRole('region', { name: 'Income' });
    expect(bar.props?.axisBottom?.tickRotation).toBeLessThan(0);
    expect(bar.props?.margin?.bottom).toBeGreaterThan(32);
    // Planned is hidden below the sm breakpoint, header and cells; Actual and Remaining stay.
    const header = within(income).getByRole('columnheader', { name: 'Planned' });
    expect(header).toHaveClass('max-sm:hidden');
    expect(within(income).getByRole('columnheader', { name: 'Remaining' })).not.toHaveClass('max-sm:hidden');
    const salary = within(income).getByRole('rowheader', { name: 'Salary' }).closest('tr');
    expect([...(salary?.querySelectorAll('td') ?? [])].map((cell) => cell.classList.contains('max-sm:hidden'))).toEqual([true, false, false]);
  });

  it('keeps the chart\'s group names level on a wider screen', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Income' });
    expect(bar.props?.axisBottom?.tickRotation).toBe(0);
  });

  it('says a closed month is closed', async () => {
    renderPage({ 'GET /reports/monthly-statement': monthlyStatement({ ...statement, period: { ...statement.period, closed: true } }) });
    expect(await screen.findByText('March 2026 is closed')).toBeInTheDocument();
  });

  it("says so when the statement doesn't load, and tries again", async () => {
    let fail = true;
    renderPage({ 'GET /reports/monthly-statement': () => (fail ? apiError(500, 'Internal server error', 'INTERNAL_ERROR') : statement) });
    expect(await screen.findByText("The statement didn't load")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Income' })).toBeInTheDocument();
  });

  it('says so for a ledger with no budget period', async () => {
    renderPage({ 'GET /budgets/periods': [] }, '/reports/monthly-statement');
    expect(await screen.findByText('No budget period yet')).toBeInTheDocument();
    expect(api.calls('GET /reports/monthly-statement')).toEqual([]);
  });
});
