import { beforeEach, describe, it, expect, vi } from 'vitest';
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

const updateGoal = vi.fn().mockResolvedValue({});

vi.mock('../../hooks/queries/goals', () => ({
  useGoalsQuery: () => ({ data: { goals }, isLoading: false, ...query }),
  useUpdateGoalMutation: () => ({ mutateAsync: updateGoal, isPending: false }),
}));
/** The household's day when a test sets one; otherwise the hook's own answer (the browser's day until settings load). */
let householdToday: string | null = null;
vi.mock('../../hooks/useHouseholdToday', async (original) => {
  const real = await original<typeof import('../../hooks/useHouseholdToday')>();
  return {
    ...real,
    useHouseholdToday: (...args: Parameters<typeof real.useHouseholdToday>) =>
      householdToday ? { today: householdToday, known: true } : real.useHouseholdToday(...args),
  };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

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
    const PHOTO = '/api/images/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
    goals = [
      { ...baseGoal, uuid: 'g-4', name: 'With a photo', image_path: PHOTO },
      { ...baseGoal, uuid: 'g-5', name: 'Without one' },
      // A path from before images moved into the database, which the server no longer serves.
      { ...baseGoal, uuid: 'g-6', name: 'Old path', image_path: '/uploads/goal-images/lake.jpg' },
    ];
    renderPage();
    await screen.findByText('With a photo');
    expect(card('With a photo').querySelector('img')).toHaveAttribute('src', `${window.location.origin}${PHOTO}`);
    expect(within(card('With a photo')).queryByText('Add a photo')).toBeNull();
    expect(card('Without one').querySelector('img')).toBeNull();
    expect(within(card('Without one')).getByRole('link', { name: 'Add a photo to Without one' })).toHaveAttribute('href', '/goals/g-5/edit');
    expect(card('Old path').querySelector('img')).toBeNull();
    expect(within(card('Old path')).getByRole('link', { name: 'Add a photo to Old path' })).toHaveAttribute('href', '/goals/g-6/edit');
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
  // The view chosen: the pressed button of the status filter (the sort beside it has its own).
  const pressed = () =>
    within(screen.getByRole('group', { name: 'Show goals' })).getAllByRole('button', { pressed: true }).map((button) => button.textContent);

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

describe('GoalsPage: mark a funded goal complete', () => {
  beforeEach(() => updateGoal.mockClear());

  it('offers it on an active goal whose target is saved, and sets its status to completed', async () => {
    const { default: toast } = await import('react-hot-toast');
    goals = [{ ...baseGoal, uuid: 'g-full', current_progress: 1500 }];
    renderPage();
    const goal = within(await screen.findByRole('article', { name: 'Emergency fund' }));
    await userEvent.click(goal.getByRole('button', { name: 'Mark complete: Emergency fund' }));
    expect(updateGoal).toHaveBeenCalledTimes(1);
    // The status alone: nothing else of the goal is sent, so nothing else changes.
    expect(updateGoal).toHaveBeenCalledWith({ uuid: 'g-full', data: { status: 'completed' } });
    expect(toast.success).toHaveBeenCalledWith('Emergency fund marked complete');
    // No dialog to answer first.
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('says so when it could not be saved', async () => {
    const { default: toast } = await import('react-hot-toast');
    updateGoal.mockRejectedValueOnce(new Error('down'));
    goals = [{ ...baseGoal, uuid: 'g-full', current_progress: 1500 }];
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Mark complete: Emergency fund' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('goes by the cents: a cent short is not funded, and a float sum of the target is', async () => {
    goals = [
      { ...baseGoal, uuid: 'g-short', name: 'A cent short', current_progress: 1499.99 },
      { ...baseGoal, uuid: 'g-sum', name: 'Float sum', target_amount: 0.3, current_progress: 0.1 + 0.2 },
    ];
    renderPage();
    await screen.findByText('A cent short');
    expect(within(card('A cent short')).queryByRole('button', { name: /^Mark complete/ })).toBeNull();
    expect(within(card('Float sum')).getByRole('button', { name: 'Mark complete: Float sum' })).toBeInTheDocument();
  });

  it('does not offer it on a goal that is not active, has no target, or is not funded', async () => {
    goals = [
      { ...baseGoal, uuid: 'g-a', name: 'Saving' },
      { ...baseGoal, uuid: 'g-b', name: 'Held', status: 'paused', current_progress: 1500 },
      { ...baseGoal, uuid: 'g-c', name: 'Done', status: 'completed', current_progress: 1500 },
      { ...baseGoal, uuid: 'g-d', name: 'Open ended', target_amount: null, current_progress: 1500 },
    ];
    renderPage('/goals?status=all');
    await screen.findByText('Saving');
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /^Mark complete/ })).toBeNull();
    // Each still has its Details and Edit.
    expect(screen.getAllByRole('link', { name: /^Details of / })).toHaveLength(4);
    expect(screen.getAllByRole('link', { name: /^Edit / })).toHaveLength(4);
  });
});

describe('GoalsPage sort', () => {
  pinTimeZone('America/Los_Angeles', '2026-10-27T21:00:00-07:00');

  // As the server sends them: by target date, the ones without a date last.
  const listed = [
    { ...baseGoal, uuid: 's-1', name: 'Done long ago', status: 'completed', target_date: '2026-01-31' },
    { ...baseGoal, uuid: 's-2', name: 'Late', target_date: '2026-10-01' },
    { ...baseGoal, uuid: 's-3', name: 'Saved up', target_date: '2026-11-15', current_progress: 1500 },
    { ...baseGoal, uuid: 's-4', name: 'Next month', target_date: '2026-11-30' },
    { ...baseGoal, uuid: 's-5', name: 'On hold', status: 'paused', target_date: '2026-12-31' },
    { ...baseGoal, uuid: 's-6', name: 'Next year', target_date: '2027-06-30' },
    { ...baseGoal, uuid: 's-7', name: 'Some day', target_date: null },
  ];
  const names = () => screen.getAllByRole('article').map((article) => within(article).getByRole('heading').textContent);
  const sortChoice = () =>
    within(screen.getByRole('group', { name: 'Sort goals by' })).getAllByRole('button', { pressed: true }).map((button) => button.textContent);

  it('opens in the order the list came in', async () => {
    goals = listed;
    renderPage('/goals?status=all');
    await screen.findByText('Late');
    expect(names()).toEqual(listed.map((goal) => goal.name));
    expect(sortChoice()).toEqual(['Target date']);
  });

  it('by days left: fewest first, then no date, then funded, then completed', async () => {
    goals = listed;
    renderPage('/goals?status=all');
    await screen.findByText('Late');
    await userEvent.click(screen.getByRole('button', { name: 'Days left' }));
    expect(names()).toEqual(['Late', 'Next month', 'On hold', 'Next year', 'Some day', 'Saved up', 'Done long ago']);
    expect(sortChoice()).toEqual(['Days left']);
    // Back to the list's own order.
    await userEvent.click(screen.getByRole('button', { name: 'Target date' }));
    expect(names()).toEqual(listed.map((goal) => goal.name));
  });

  it('takes the order from the address, and keeps it with the view', async () => {
    // Out of date order, so the sort shows.
    goals = [listed[5], listed[6], listed[3], listed[1]];
    renderPage('/goals?sort=days-left');
    await screen.findByText('Late');
    expect(names()).toEqual(['Late', 'Next month', 'Next year', 'Some day']);
    expect(sortChoice()).toEqual(['Days left']);
    // Changing the view keeps the order chosen.
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(sortChoice()).toEqual(['Days left']);
    expect(names()).toEqual(['Late', 'Next month', 'Next year', 'Some day']);
  });

  it('reads an order it does not know as the default', async () => {
    goals = listed;
    renderPage('/goals?status=all&sort=sideways');
    await screen.findByText('Late');
    expect(sortChoice()).toEqual(['Target date']);
    expect(names()).toEqual(listed.map((goal) => goal.name));
  });

  it('keeps goals due the same day in the order they came in', async () => {
    goals = [
      { ...baseGoal, uuid: 't-1', name: 'First', target_date: '2026-12-31' },
      { ...baseGoal, uuid: 't-2', name: 'Second', target_date: '2026-12-31' },
      { ...baseGoal, uuid: 't-3', name: 'Sooner', target_date: '2026-12-01' },
    ];
    renderPage('/goals?sort=days-left');
    await screen.findByText('First');
    expect(names()).toEqual(['Sooner', 'First', 'Second']);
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

  it('counts from the household\'s day, not the browser\'s', async () => {
    // 9 pm on Oct 27 in Los Angeles is already Oct 28 for a household in New York.
    householdToday = '2026-10-28';
    try {
      goals = [{ ...baseGoal, uuid: 'g-zone', target_date: '2026-10-27' }];
      renderPage();
      await screen.findByText('By Oct 27, 2026');
      expect(pace()).toBe('Overdue');
    } finally {
      householdToday = null;
    }
  });

  it('never calls a paused goal overdue: its status says where it stands', async () => {
    goals = [{ ...baseGoal, uuid: 'g-held', status: 'paused', target_date: '2026-10-26' }];
    renderPage('/goals?status=paused');
    await screen.findByText('By Oct 26, 2026');
    expect(pace()).toBeUndefined();
    expect(within(card('Emergency fund')).getByText('Paused')).toBeInTheDocument();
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
