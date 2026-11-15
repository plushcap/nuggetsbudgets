import { afterEach, describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import GoalAnalysisPage from '../GoalAnalysisPage';

const GOAL_UUID = '0190a6f2-7c1e-7b3a-9f00-000000000042';
const base = vi.hoisted(() => ({
  uuid: '0190a6f2-7c1e-7b3a-9f00-000000000042', name: 'House deposit', description: null, status: 'active',
  target_amount: 1000.3, total_from_accounts: 1000.1, target_date: '2027-06-30', estimated_monthly_contribution: 50,
  associated_accounts: [
    { uuid: 'a1', name: 'Coffee jar', subtype: 'Savings', calculated_balance: 0.1 },
    { uuid: 'a2', name: 'Tea jar', subtype: 'Savings', calculated_balance: 0.2 },
  ],
}));
// The goal the page is given: the base one, with what a test sets on top.
const goal = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

// The goal's balance history, which a test sets.
const history = vi.hoisted(() => ({ points: [] as { date: string; balance: number }[] }));

vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/queries')>()),
  useGoalQuery: () => ({ data: { goal: { ...base, ...goal.current } }, isLoading: false, isError: false }),
  useGoalBalanceHistoryQuery: () => ({ data: { history: history.points }, isFetching: false }),
  useGoalAccountBalanceHistoryQuery: () => ({ data: { accounts: [] }, isFetching: false }),
}));
// The charts need a laid-out DOM: list what they are given instead.
vi.mock('@nivo/pie', () => ({
  ResponsivePie: ({ data }: { data: { id: string; value: number }[] }) => (
    <ul>{data.map((d) => <li key={d.id} data-testid="slice" data-id={d.id} data-value={d.value} />)}</ul>
  ),
}));
interface LineProps {
  data: { id: string; dashed?: boolean; data: { x: string; y: number }[] }[];
  axisLeft: { tickValues: number[]; format: (value: number) => string };
}
vi.mock('@nivo/line', () => ({
  ResponsiveLine: ({ data, axisLeft }: LineProps) => (
    <>
      <ul>{axisLeft.tickValues.map((v) => <li key={v} data-testid="tick">{axisLeft.format(v)}</li>)}</ul>
      <ul>
        {data.map((line) => (
          <li key={line.id} data-testid="line" data-dashed={line.dashed ? 'yes' : 'no'} data-values={line.data.map((point) => point.y).join(' ')}>
            {line.id}
          </li>
        ))}
      </ul>
    </>
  ),
}));

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/goals/:uuid/view" element={<GoalAnalysisPage />} />
      </Routes>
    </Theme>,
    { route: `/goals/${GOAL_UUID}/view` },
  );

const points = (...balances: number[]) => balances.map((balance, i) => ({ date: `2026-0${i + 1}-01`, balance }));

describe('GoalAnalysisPage', () => {
  afterEach(() => {
    history.points = [];
    goal.current = {};
  });

  // `$${(v / 1000).toFixed(0)}k` showed $0k for 250, $-2k for a debt, $1500k for 1.5M.
  it("labels the balance axis in formatMoney's compact form", async () => {
    history.points = points(-2000, 250, 1_500_000);
    renderPage();
    const ticks = (await screen.findAllByTestId('tick')).map((el) => el.textContent);
    expect(ticks).toEqual(['-$500K', '$0', '$500K', '$1M', '$1.5M']);
  });

  // On a narrow axis (every $50 from $1,000 to $1,200) the compact labels read
  // "$1K, $1.1K, $1.1K, $1.2K, ..."; the labels take the precision the step needs.
  it('labels a narrow axis so each tick reads as its own', async () => {
    history.points = points(1003, 1061, 1120, 1188);
    renderPage();
    const ticks = (await screen.findAllByTestId('tick')).map((el) => el.textContent);
    expect(ticks.slice(0, 4)).toEqual(['$1,000', '$1,050', '$1,100', '$1,150']);
    expect(ticks[ticks.length - 1]).toBe('$1,200');
    expect(new Set(ticks).size).toBe(ticks.length);
  });

  // A subtype's balances were a float sum (0.1 + 0.2 = 0.30000000000000004),
  // which the breakdown was given as its share.
  it("adds a subtype's balances in whole cents", async () => {
    renderPage();
    const byType = within(await screen.findByRole('region', { name: 'Balance by account type' }));
    expect(byType.getByText('Savings')).toBeInTheDocument();
    expect(byType.getByText('$0.30')).toBeInTheDocument();
    expect(byType.getByRole('img', { name: 'Balance by account type: Savings 100.0%' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('0.30000000000000004');
  });

  it('opens the goal for editing from its header, and each account that feeds it', async () => {
    goal.current = {
      total_from_budget_items: 40,
      associated_budget_items: [{ uuid: 'e1', name: 'Holiday pot' }],
    };
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'House deposit' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit goal' })).toHaveAttribute('href', `/goals/${GOAL_UUID}/edit`);

    const sources = within(screen.getByRole('region', { name: 'Balance by account' }));
    expect(sources.getByRole('link', { name: 'Coffee jar' })).toHaveAttribute('href', '/accounts/a1');
    expect(sources.getByRole('link', { name: 'Tea jar' })).toHaveAttribute('href', '/accounts/a2');
    expect(sources.getByRole('link', { name: 'Holiday pot' })).toHaveAttribute('href', '/budget-items/e1/view');
    // The envelope's part is what the goal counts from envelopes.
    expect(sources.getByText('$40.00')).toBeInTheDocument();
  });

  // The card is "by account type": an account without a subtype goes under its type, not "Other".
  it('groups an account without a subtype under its account type', async () => {
    goal.current = {
      associated_accounts: [
        { uuid: 'a1', name: 'Coffee jar', account_type: 'savings', subtype: null, calculated_balance: 30 },
        { uuid: 'a2', name: 'Tea jar', account_type: 'savings', subtype: null, calculated_balance: 10 },
        { uuid: 'a3', name: 'Tin', account_type: 'checking', subtype: 'Joint', calculated_balance: 10 },
      ],
    };
    renderPage();
    const byType = within(await screen.findByRole('region', { name: 'Balance by account type' }));
    expect(byType.getByRole('img', { name: 'Balance by account type: Savings Account 80.0%, Joint 20.0%' })).toBeInTheDocument();
    expect(byType.queryByText('Other')).not.toBeInTheDocument();
  });

  // An account whose balance couldn't be computed says so: it is not a $0 share.
  it('lists an account with no balance as unavailable', async () => {
    goal.current = {
      associated_accounts: [
        { uuid: 'a1', name: 'Coffee jar', subtype: 'Savings', calculated_balance: 12.5 },
        { uuid: 'a2', name: 'Tea jar', subtype: 'Savings', calculated_balance: null },
      ],
    };
    renderPage();
    const sources = within(await screen.findByRole('region', { name: 'Balance by account' }));
    expect(sources.getByText('Unavailable')).toBeInTheDocument();
    expect(sources.getByRole('img', { name: 'Balance by account: Coffee jar 100.0%' })).toBeInTheDocument();
  });

  it('draws the balance against an even pace to the target', async () => {
    // Four month starts; the target date is 2027-06-30, 545 days after the first.
    history.points = points(100, 200, 300, 400);
    goal.current = { target_amount: 1190 };
    renderPage();
    const lines = await screen.findAllByTestId('line');
    expect(lines.map((line) => [line.textContent, line.dataset.dashed])).toEqual([
      ['Balance', 'no'],
      ['Even pace to the target', 'yes'],
    ]);
    // From the first balance, 2 dollars a day: 31, 59 and 90 days on.
    expect(lines[1].dataset.values).toBe('100 162 218 280');
  });

  it('draws no pace line for a goal with no target', async () => {
    history.points = points(100, 200, 300);
    goal.current = { target_amount: null, target_date: null };
    renderPage();
    expect((await screen.findAllByTestId('line')).map((line) => line.textContent)).toEqual(['Balance']);
  });
});

/** The band's verdict, from the server's projection. Today is 2026-11-14. */
describe('GoalAnalysisPage: is the goal on pace?', () => {
  pinTimeZone('America/New_York', '2026-11-14T12:00:00-05:00');
  afterEach(() => {
    goal.current = {};
  });

  const verdict = async () => {
    renderPage();
    const band = within(await screen.findByRole('group', { name: 'Where the goal stands' }));
    return band;
  };
  const projection = (planned: string | null, past: string | null = null) => ({
    currentProgress: 400, targetAmount: 1000, remainingAmount: 600,
    pastPerformanceMonths: null, plannedContributionMonths: planned ? 12 : null,
    pastPerformanceDate: past, plannedContributionDate: planned,
  });

  it('is on pace when the planned monthly amount reaches the target by its date', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, projection: projection('2027-05-14') };
    const band = await verdict();
    expect(band.getByText('On pace')).toBeInTheDocument();
    expect(band.getByText('Reached by May 14, 2027 at the planned monthly amount.')).toBeInTheDocument();
    expect(band.getByText('$400.00')).toBeInTheDocument();
    expect(band.getByText('Reaches the target in 12 months')).toBeInTheDocument();
  });

  // Seven monthly amounts of $50 fit before Jun 30, 2027: $350 of the $600 left.
  it('says by how much the plan falls short when it reaches the target after its date', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, projection: projection('2027-11-14') };
    const band = await verdict();
    expect(band.getByText('Short by $250')).toBeInTheDocument();
    expect(band.getByText('Reached Nov 14, 2027 at the planned monthly amount. Raise it or move the date.')).toBeInTheDocument();
  });

  it('goes by the recent pace when no monthly amount is planned', async () => {
    goal.current = {
      target_amount: 1000, current_progress: 400, remaining_amount: 600, estimated_monthly_contribution: 0,
      projection: projection(null, '2028-01-14'),
    };
    const band = await verdict();
    expect(band.getByText('Behind')).toBeInTheDocument();
    expect(band.getByText('Reached Jan 14, 2028 at its recent pace. Save more each month or move the date.')).toBeInTheDocument();
    expect(band.getByText('No monthly contribution planned')).toBeInTheDocument();
  });

  it('is funded once nothing is left to save', async () => {
    goal.current = { target_amount: 1000, current_progress: 1000, remaining_amount: 0, projection: projection('2026-11-14') };
    const band = await verdict();
    expect(band.getByText('Funded')).toBeInTheDocument();
  });

  it('is overdue past its date', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, target_date: '2026-10-31', projection: projection('2027-11-14') };
    const first = await verdict();
    expect(first.getByText('Overdue')).toBeInTheDocument();
    expect(screen.getByText(/14 days past/)).toBeInTheDocument();
  });

  it('says a paused goal is paused', async () => {
    goal.current = { status: 'paused', target_amount: 1000, current_progress: 400, remaining_amount: 600, projection: projection(null) };
    const band = await verdict();
    expect(band.getByText('Paused')).toBeInTheDocument();
  });
});
