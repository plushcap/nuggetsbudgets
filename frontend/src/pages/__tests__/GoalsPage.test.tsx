import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import GoalsPage from '../GoalsPage';
import { pinTimeZone } from '../../test/timeZone';

const baseGoal = {
  name: 'Emergency fund',
  description: null,
  target_amount: 1500,
  // Far off, so the days left never read 0, which the stray-"0" check would match.
  target_date: '2099-12-15',
  status: 'active',
  image_path: null,
  current_progress: 0,
};
let goals: Array<Record<string, unknown>> = [];
let query: Record<string, unknown> = {};

vi.mock('../../hooks/queries/goals', () => ({
  useGoalsQuery: () => ({ data: { goals }, isLoading: false, ...query }),
}));

const renderPage = (route = '/goals') => renderWithProviders(<Theme><GoalsPage /></Theme>, { route });

/** The card of the goal with this name. */
const card = (name: string) => screen.getByRole('article', { name });

describe('GoalsPage goal card', () => {
  it('shows nothing for a monthly contribution of 0 (not a stray "0")', async () => {
    goals = [{ ...baseGoal, uuid: 'g-0', estimated_monthly_contribution: 0 }];
    renderPage();
    await screen.findByText('Emergency fund');
    expect(screen.queryByText(/per month/)).toBeNull();
    expect(screen.queryByText('0', { exact: true })).toBeNull();
  });

  it('shows the monthly contribution when there is one', async () => {
    goals = [{ ...baseGoal, uuid: 'g-1', estimated_monthly_contribution: 125 }];
    renderPage();
    await screen.findByText('Emergency fund');
    expect(within(card('Emergency fund')).getByText(/per month/).textContent).toBe('$125.00 per month');
  });

  it('shows what is saved against the target, and the share as a percentage', async () => {
    goals = [{ ...baseGoal, uuid: 'g-2', current_progress: 375 }];
    renderPage();
    const goal = within(await screen.findByRole('article', { name: 'Emergency fund' }));
    expect(goal.getByText('25.0%')).toBeInTheDocument();
    expect(goal.getByText('$375.00')).toBeInTheDocument();
    expect(goal.getByText('$1,500.00')).toBeInTheDocument();
    expect(goal.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  });

  it('shows no share, and an empty bar, for a goal whose saved amount is below zero', async () => {
    goals = [{ ...baseGoal, uuid: 'g-neg', current_progress: -75 }];
    renderPage();
    const goal = within(await screen.findByRole('article', { name: 'Emergency fund' }));
    expect(goal.getByText('0.0%')).toBeInTheDocument();
    expect(goal.getByText('($75.00)')).toBeInTheDocument();
    expect(goal.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  });

  it('links Details to the analysis page and Edit to the editor', async () => {
    goals = [{ ...baseGoal, uuid: 'g-3' }];
    renderPage();
    const goal = within(await screen.findByRole('article', { name: 'Emergency fund' }));
    expect(goal.getByRole('link', { name: 'Details of Emergency fund' })).toHaveAttribute('href', '/goals/g-3/view');
    expect(goal.getByRole('link', { name: 'Edit Emergency fund' })).toHaveAttribute('href', '/goals/g-3/edit');
  });

  it("shows the goal's photo, or a way to add one", async () => {
    goals = [
      { ...baseGoal, uuid: 'g-4', name: 'With a photo', image_path: '/uploads/goals/lake.jpg' },
      { ...baseGoal, uuid: 'g-5', name: 'Without one' },
    ];
    renderPage();
    await screen.findByText('With a photo');
    expect(card('With a photo').querySelector('img')).toHaveAttribute('src', '/uploads/goals/lake.jpg');
    expect(within(card('With a photo')).queryByText('Add a photo')).toBeNull();
    expect(card('Without one').querySelector('img')).toBeNull();
    expect(within(card('Without one')).getByRole('link', { name: 'Add a photo to Without one' })).toHaveAttribute('href', '/goals/g-5/edit');
  });

  it('adds up what the active goals plan each month', async () => {
    goals = [
      { ...baseGoal, uuid: 'g-6', name: 'One', estimated_monthly_contribution: 0.1 },
      { ...baseGoal, uuid: 'g-7', name: 'Two', estimated_monthly_contribution: 0.2 },
      { ...baseGoal, uuid: 'g-8', name: 'On hold', status: 'paused', estimated_monthly_contribution: 50 },
    ];
    renderPage();
    await screen.findByText('One');
    expect(screen.getByText(/planned each month across active goals/).textContent).toBe('$0.30 planned each month across active goals.');
    expect(screen.getByText('Planning · 2 active')).toBeInTheDocument();
  });
});

describe('GoalsPage status filter', () => {
  const mixed = [
    { ...baseGoal, uuid: 'f-1', name: 'Still saving' },
    { ...baseGoal, uuid: 'f-2', name: 'On hold', status: 'paused' },
    { ...baseGoal, uuid: 'f-3', name: 'Put away', status: 'archived' },
  ];
  const pressed = () => screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent);

  it('opens on the active goals', async () => {
    goals = mixed;
    renderPage();
    expect(await screen.findByText('Still saving')).toBeInTheDocument();
    expect(screen.queryByText('On hold')).toBeNull();
    expect(screen.queryByText('Put away')).toBeNull();
    expect(pressed()).toEqual(['Active']);
  });

  it('shows the goals of the status chosen, and all of them under All, each with its status', async () => {
    goals = mixed;
    renderPage();
    await screen.findByText('Still saving');
    await userEvent.click(screen.getByRole('button', { name: 'Paused' }));
    expect(screen.getByText('On hold')).toBeInTheDocument();
    expect(screen.queryByText('Still saving')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(within(card('On hold')).getByText('Paused')).toBeInTheDocument();
    expect(within(card('Put away')).getByText('Archived')).toBeInTheDocument();
    expect(within(card('Still saving')).queryByText('Active')).toBeNull();
  });

  it('takes the view from the address', async () => {
    goals = mixed;
    renderPage('/goals?status=archived');
    expect(await screen.findByText('Put away')).toBeInTheDocument();
    expect(screen.queryByText('Still saving')).toBeNull();
    expect(pressed()).toEqual(['Archived']);
  });

  it('says a view has no goals, and offers them all', async () => {
    goals = mixed;
    renderPage('/goals?status=completed');
    expect(await screen.findByText('No goals in this view')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all goals' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
  });

  it('offers a first goal when there are none', async () => {
    goals = [];
    renderPage();
    expect(await screen.findByText('No goals yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create your first goal' })).toHaveAttribute('href', '/goals/add');
    expect(screen.getByRole('link', { name: 'Add goal' })).toHaveAttribute('href', '/goals/add');
    // Nothing to filter yet.
    expect(screen.queryByRole('group', { name: 'Show goals' })).toBeNull();
    expect(screen.queryByText('No goals in this view')).toBeNull();
  });

  it('keeps the filter when a view is empty but the ledger has goals', async () => {
    goals = mixed;
    renderPage('/goals?status=completed');
    await screen.findByText('No goals in this view');
    expect(screen.getByRole('group', { name: 'Show goals' })).toBeInTheDocument();
    expect(pressed()).toEqual(['Completed']);
  });
});

describe('GoalsPage when the goals did not load', () => {
  it('says so and offers to try again, rather than "no goals"', async () => {
    const refetch = vi.fn();
    query = { data: undefined, isError: true, error: new Error('down'), refetch, isFetching: false };
    try {
      renderPage();
      expect(await screen.findByRole('heading', { name: "Couldn't load your goals" })).toBeInTheDocument();
      expect(screen.queryByText('No goals yet')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: /try again/i }));
      expect(refetch).toHaveBeenCalledTimes(1);
    } finally {
      query = {};
    }
  });
});

/** What the card says of the goal's date: "65 days left", "Overdue", … */
const pace = (name = 'Emergency fund') => within(card(name)).queryByText(/days? left|Overdue|Due today|Funded/)?.textContent;

// A goal's target_date is a calendar day. The API has sent it both as
// 'YYYY-MM-DD' and as an ISO instant at UTC midnight.
describe('GoalsPage target date in Los Angeles, 9 pm on Oct 27', () => {
  pinTimeZone('America/Los_Angeles', '2026-10-27T21:00:00-07:00');

  it.each(['2026-12-31', '2026-12-31T00:00:00.000Z'])('shows %s as Dec 31, with 65 days left', async (target_date) => {
    goals = [{ ...baseGoal, uuid: 'g-la', target_date }];
    renderPage();
    expect(await screen.findByText('By Dec 31, 2026')).toBeInTheDocument();
    expect(pace()).toBe('65 days left');
  });

  it('is due, not overdue, on its target day', async () => {
    goals = [{ ...baseGoal, uuid: 'g-today', target_date: '2026-10-27' }];
    renderPage();
    expect(await screen.findByText('By Oct 27, 2026')).toBeInTheDocument();
    expect(screen.queryByText('Overdue')).toBeNull();
    expect(pace()).toBe('Due today');
  });

  it('counts one day in the singular', async () => {
    goals = [{ ...baseGoal, uuid: 'g-tomorrow', target_date: '2026-10-28' }];
    renderPage();
    await screen.findByText('By Oct 28, 2026');
    expect(pace()).toBe('1 day left');
  });

  it('marks a date within 30 days as due soon, and not one further off', async () => {
    goals = [
      { ...baseGoal, uuid: 'g-soon', name: 'Soon', target_date: '2026-11-26' },
      { ...baseGoal, uuid: 'g-later', name: 'Later', target_date: '2026-11-27' },
    ];
    renderPage();
    await screen.findByText('By Nov 26, 2026');
    expect(within(card('Soon')).getByText('30 days left').className).toMatch(/amber/);
    expect(within(card('Later')).getByText('31 days left').className).not.toMatch(/amber/);
  });

  it('says a goal past its date is overdue, in words', async () => {
    goals = [{ ...baseGoal, uuid: 'g-late', target_date: '2026-10-26' }];
    renderPage();
    await screen.findByText('By Oct 26, 2026');
    expect(pace()).toBe('Overdue');
  });

  it('says a goal saved in full is funded, even past its date', async () => {
    goals = [{ ...baseGoal, uuid: 'g-full', target_date: '2026-10-26', current_progress: 1600 }];
    renderPage();
    await screen.findByText('By Oct 26, 2026');
    expect(pace()).toBe('Funded');
    expect(within(card('Emergency fund')).getByText('100.0%')).toBeInTheDocument();
  });

  it.each(['completed', 'archived'])('shows a %s goal past its date with its status, not as overdue', async (status) => {
    goals = [{ ...baseGoal, uuid: 'g-done', status, target_date: '2026-10-26' }];
    renderPage(`/goals?status=${status}`);
    await screen.findByText('By Oct 26, 2026');
    expect(within(card('Emergency fund')).getByText(status === 'completed' ? 'Completed' : 'Archived')).toBeInTheDocument();
    expect(screen.queryByText('Overdue')).toBeNull();
    expect(pace()).toBeUndefined();
  });

  it('still counts the days of a paused goal', async () => {
    goals = [{ ...baseGoal, uuid: 'g-held', status: 'paused', target_date: '2026-12-31' }];
    renderPage('/goals?status=paused');
    await screen.findByText('By Dec 31, 2026');
    expect(pace()).toBe('65 days left');
  });
});

describe('GoalsPage target date in Kiritimati (UTC+14), 8 am on Oct 28', () => {
  pinTimeZone('Pacific/Kiritimati', '2026-10-28T08:00:00+14:00');

  it('counts 64 days to Dec 31', async () => {
    goals = [{ ...baseGoal, uuid: 'g-ki', target_date: '2026-12-31' }];
    renderPage();
    expect(await screen.findByText('By Dec 31, 2026')).toBeInTheDocument();
    expect(pace()).toBe('64 days left');
  });
});
