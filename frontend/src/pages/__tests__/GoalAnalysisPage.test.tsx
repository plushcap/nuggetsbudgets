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

  // A goal counts only its linked accounts: no envelope is among what feeds it.
  it('opens the goal for editing from its header, and each account that feeds it', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'House deposit' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit goal' })).toHaveAttribute('href', `/goals/${GOAL_UUID}/edit`);

    const region = screen.getByRole('region', { name: 'Balance by account' });
    const sources = within(region);
    expect(sources.getByText('Linked accounts')).toBeInTheDocument();
    expect(sources.getByRole('link', { name: 'Coffee jar' })).toHaveAttribute('href', '/accounts/a1');
    expect(sources.getByRole('link', { name: 'Tea jar' })).toHaveAttribute('href', '/accounts/a2');
    expect(sources.getAllByRole('link')).toHaveLength(2);
    expect(region.textContent).not.toMatch(/envelope/i);
    expect(document.body.textContent).not.toMatch(/envelope/i);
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

/**
 * The band's verdict. Today is 2026-11-14, and the goal's target date Jun 30, 2027: seven
 * calendar months to save in, November to May. The projections are what the server answers for
 * each goal: the months its monthly amount takes, saved by the first day of the month after them.
 */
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
  const projection = (planned: [number, string] | null, past: [number, string] | null = null) => ({
    currentProgress: 400, targetAmount: 1000, remainingAmount: 600,
    pastPerformanceMonths: past?.[0] ?? null, plannedContributionMonths: planned?.[0] ?? null,
    pastPerformanceDate: past?.[1] ?? null, plannedContributionDate: planned?.[1] ?? null,
  });

  it('is on pace when the planned monthly amount reaches the target by its date', async () => {
    // $100 a month covers the $600 left in six months, November to April: saved by May 1.
    goal.current = {
      target_amount: 1000, current_progress: 400, remaining_amount: 600, estimated_monthly_contribution: 100,
      projection: projection([6, '2027-05-01']),
    };
    const band = await verdict();
    expect(band.getByText('On pace')).toBeInTheDocument();
    expect(band.getByText('Reached by May 1, 2027 at the planned monthly amount.')).toBeInTheDocument();
    expect(band.getByText('$400.00')).toBeInTheDocument();
    expect(band.getByText('Reaches the target in 6 months')).toBeInTheDocument();
  });

  // Seven monthly amounts of $50 fit before June 2027: $350 of the $600 left. All twelve it
  // takes are saved by Nov 1.
  it('says by how much the plan falls short when it reaches the target after its date', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, projection: projection([12, '2027-11-01']) };
    const band = await verdict();
    expect(band.getByText('Short by $250')).toBeInTheDocument();
    expect(band.getByText('Reached Nov 1, 2027 at the planned monthly amount. Raise it or move the date.')).toBeInTheDocument();
  });

  it('goes by the recent pace when no monthly amount is planned', async () => {
    goal.current = {
      target_amount: 1000, current_progress: 400, remaining_amount: 600, estimated_monthly_contribution: 0,
      projection: projection(null, [14, '2028-01-01']),
    };
    const band = await verdict();
    expect(band.getByText('Behind')).toBeInTheDocument();
    expect(band.getByText('Reached Jan 1, 2028 at its recent pace. Save more each month or move the date.')).toBeInTheDocument();
    expect(band.getByText('No monthly contribution planned')).toBeInTheDocument();
  });

  it('is on pace at a recent pace that takes no more than the months left', async () => {
    goal.current = {
      target_amount: 1000, current_progress: 400, remaining_amount: 600, estimated_monthly_contribution: 0,
      projection: projection(null, [7, '2027-06-01']),
    };
    const band = await verdict();
    expect(band.getByText('On pace')).toBeInTheDocument();
    expect(band.getByText('Reached by Jun 1, 2027 at its recent pace.')).toBeInTheDocument();
  });

  it('has no pace without a planned amount or a recent one', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, estimated_monthly_contribution: 0, projection: projection(null) };
    const band = await verdict();
    expect(band.getByText('No pace yet')).toBeInTheDocument();
  });

  it('is funded once nothing is left to save', async () => {
    goal.current = { target_amount: 1000, current_progress: 1000, remaining_amount: 0, projection: projection([0, '2026-11-14']) };
    const band = await verdict();
    expect(band.getByText('Funded')).toBeInTheDocument();
  });

  it('is overdue past its date', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, target_date: '2026-10-31', projection: projection([12, '2027-11-01']) };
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

describe('GoalAnalysisPage: the monthly amount needed', () => {
  pinTimeZone('America/New_York', '2026-11-14T12:00:00-05:00');
  afterEach(() => {
    goal.current = {};
  });

  const needed = async () => {
    const { unmount } = renderPage();
    await screen.findByRole('group', { name: 'Where the goal stands' });
    const said = screen.queryByText('Monthly amount needed')?.closest('[role="note"]')?.textContent;
    unmount();
    return said;
  };

  // $600 left over the 7 months from November to June: $85.72 a month (85.71 falls 3¢ short).
  it('says what it takes each month from what is saved, and how the plan compares', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600 };
    expect(await needed()).toBe(
      'Monthly amount needed$85.72 a month gets there by Jun 30, 2027: $600.00 left over 7 months. The planned $50.00 a month is $35.72 short.',
    );
  });

  it('says a plan that gets there covers it', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, estimated_monthly_contribution: 90 };
    expect(await needed()).toMatch(/^Monthly amount needed\$85\.72 a month gets there .* The planned \$90\.00 a month covers it\.$/);
  });

  // The linked accounts' balances, as the band's Saved: 1000.10 of 1000.30. A figure for envelopes
  // in an answer from before goals left the budget counts for nothing.
  it("counts the linked accounts' balances when the goal sends no progress, and nothing else", async () => {
    goal.current = { total_from_budget_items: 0.1 };
    expect(await needed()).toMatch(/\$0\.03 a month gets there by Jun 30, 2027: \$0\.20 left over 7 months\./);
  });

  // The case that once split the count in two. Jan 1 is two calendar months from Nov 14
  // (November and December), for the amount suggested and for the verdict alike: $100 a month
  // covers the $200 left, and the goal is on pace. Each projection is the server's for the goal.
  const stands = async (monthly: number, targetDate: string, projection: { months: number; date: string }) => {
    goal.current = {
      target_amount: 1000, current_progress: 800, remaining_amount: 200, target_date: targetDate, estimated_monthly_contribution: monthly,
      projection: {
        currentProgress: 800, targetAmount: 1000, remainingAmount: 200, pastPerformanceMonths: null, plannedContributionMonths: projection.months,
        pastPerformanceDate: null, plannedContributionDate: projection.date,
      },
    };
    const { unmount } = renderPage();
    const band = await screen.findByRole('group', { name: 'Where the goal stands' });
    const onPace = within(band).queryByText('On pace') !== null;
    const short = within(band).queryByText(/^Short by /)?.textContent ?? null;
    const note = within(band).queryByText(/Reached /)?.textContent ?? null;
    const said = screen.getByText('Monthly amount needed').closest('[role="note"]')?.textContent ?? '';
    unmount();
    return { onPace, short, note, said };
  };

  it('counts the months as the verdict does, so the two never disagree', async () => {
    const covered = await stands(100, '2027-01-01', { months: 2, date: '2027-01-01' });
    expect(covered.onPace).toBe(true);
    expect(covered.note).toBe('Reached by Jan 1, 2027 at the planned monthly amount.');
    expect(covered.said).toBe(
      'Monthly amount needed$100.00 a month gets there by Jan 1, 2027: $200.00 left over 2 months. The planned $100.00 a month covers it.',
    );

    // A cent a month less takes a third month: saved by Feb 1, after the date.
    const short = await stands(99.99, '2027-01-01', { months: 3, date: '2027-02-01' });
    expect(short.onPace).toBe(false);
    expect(short.short).toBe('Short by $0.02');
    expect(short.note).toBe('Reached Feb 1, 2027 at the planned monthly amount. Raise it or move the date.');
    expect(short.said).toBe(
      'Monthly amount needed$100.00 a month gets there by Jan 1, 2027: $200.00 left over 2 months. The planned $99.99 a month is $0.01 short.',
    );
  });

  // "Covers it" exactly when "On pace", whatever the day of the target's month and however
  // near the date: the verdict is read from the suggestion's own sum.
  it.each([
    // target, months left, the monthly amount that just covers it
    ['2026-11-14', 1, 200],
    ['2026-11-30', 1, 200],
    ['2026-12-01', 1, 200],
    ['2026-12-31', 1, 200],
    ['2027-01-13', 2, 100],
    ['2027-01-14', 2, 100],
    ['2027-01-31', 2, 100],
    ['2027-02-28', 3, 66.67],
    ['2027-11-14', 12, 16.67],
  ] as const)('says on pace exactly when the plan covers it: by %s', async (targetDate, months, enough) => {
    // The server's day: the first of the month after the months it takes, or the target date
    // itself when one amount this month meets a date in this month.
    const firstOf = (count: number) => {
      const index = 2026 * 12 + 10 + count;
      return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
    };
    const dateFor = (count: number) => (count <= months && firstOf(count) > targetDate ? targetDate : firstOf(count));
    for (const monthly of [enough, Math.round(enough * 100 - 1) / 100, enough + 25]) {
      const takes = Math.ceil(20000 / Math.round(monthly * 100));
      const page = await stands(monthly, targetDate, { months: takes, date: dateFor(takes) });
      const covers = page.said.includes('covers it.');
      expect(page.said).toContain(`left over ${months} ${months === 1 ? 'month' : 'months'}.`);
      expect({ monthly, onPace: page.onPace }).toEqual({ monthly, onPace: covers });
      expect({ monthly, covers }).toEqual({ monthly, covers: monthly >= enough });
      expect({ monthly, short: page.short !== null }).toEqual({ monthly, short: !covers });
      // The day in the note is on the right side of the target date.
      if (page.note) expect(page.note.startsWith('Reached by ')).toBe(covers);
    }
  });

  it('asks for a date when the goal has none', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, target_date: null };
    expect(await needed()).toBe('Monthly amount needed$600.00 is left to save. Set a target date to see what it takes each month.');
  });

  it('says the date has passed, with what is left', async () => {
    goal.current = { target_amount: 1000, current_progress: 400, remaining_amount: 600, target_date: '2026-10-31' };
    expect(await needed()).toBe(
      'Monthly amount neededThe target date, Oct 31, 2026, has passed with $600.00 left to save. Move the date to see what it takes each month.',
    );
  });

  it('says a funded goal needs nothing more, even past its date', async () => {
    goal.current = { target_amount: 1000, current_progress: 1000, remaining_amount: 0, target_date: '2026-10-31' };
    expect(await needed()).toBe('Monthly amount neededThe target is saved: nothing more is needed each month.');
  });

  it('asks for a target when the goal has none', async () => {
    goal.current = { target_amount: null, target_date: null };
    expect(await needed()).toBe('Monthly amount neededSet a target amount to see what it takes each month.');
  });

  it('still says it for a paused goal, and not for one completed or archived', async () => {
    goal.current = { status: 'paused', target_amount: 1000, current_progress: 400, remaining_amount: 600 };
    expect(await needed()).toMatch(/\$85\.72 a month gets there/);
    for (const status of ['completed', 'archived']) {
      goal.current = { status, target_amount: 1000, current_progress: 400, remaining_amount: 600 };
      expect(await needed()).toBeUndefined();
    }
  });
});
