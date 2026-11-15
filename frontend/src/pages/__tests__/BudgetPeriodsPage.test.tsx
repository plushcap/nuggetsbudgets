import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import BudgetPeriodsPage from '../BudgetPeriodsPage';

// The API has sent DATE columns both as 'YYYY-MM-DD' and as an ISO instant at
// UTC midnight; either must show that calendar day.
const periods = [
  { id: 4, uuid: 'p4', name: 'August 2026', year: 2026, month_number: 8, start_date: '2026-08-01', end_date: '2026-08-31', archived_at: '2026-11-01T12:00:00.000Z', transaction_count: 5, budget_item_count: 2, budget_transaction_count: 2 },
  { id: 3, uuid: 'p3', name: 'September 2026', year: 2026, month_number: 9, start_date: '2026-09-01', end_date: '2026-09-30', archived_at: null, transaction_count: 0, budget_item_count: 2, budget_transaction_count: 4 },
  { id: 1, uuid: 'p1', name: 'October 2026', year: 2026, month_number: 10, start_date: '2026-10-01', end_date: '2026-10-31', archived_at: null, transaction_count: 3, budget_item_count: 2, budget_transaction_count: 2 },
  { id: 2, uuid: 'p2', name: 'November 2026', year: 2026, month_number: 11, start_date: '2026-11-01T00:00:00.000Z', end_date: '2026-11-30T00:00:00.000Z', archived_at: null, transaction_count: 0, budget_item_count: 0, budget_transaction_count: 0 },
];

const mutations = vi.hoisted(() => ({ delete: vi.fn(), archive: vi.fn(), restore: vi.fn(), closeEarlier: vi.fn() }));
// The periods the page is given; a test may replace them.
const listed = vi.hoisted(() => ({ periods: [] as unknown[], mayCloseEarlier: false }));
// The household's zone, as the general settings give it; a test may set one.
const household = vi.hoisted(() => ({ settings: undefined as { setting_key: string; setting_value: string }[] | undefined }));
vi.mock('../../hooks/queries', () => ({
  useGeneralSettingsQuery: () => ({ data: household.settings }),
  useBudgetPeriodsManagementQuery: () => ({ data: { periods: listed.periods, stats: null, may_close_earlier: listed.mayCloseEarlier }, isLoading: false }),
  useCloseEarlierBudgetPeriodsMutation: () => ({ mutateAsync: mutations.closeEarlier, isPending: false }),
  useDeleteBudgetPeriodMutation: () => ({ mutateAsync: mutations.delete, isPending: false }),
  useArchiveBudgetPeriodMutation: () => ({ mutateAsync: mutations.archive, isPending: false }),
  useRestoreBudgetPeriodMutation: () => ({ mutateAsync: mutations.restore, isPending: false }),
}));

beforeEach(() => {
  listed.periods = periods;
  listed.mayCloseEarlier = false;
  mutations.closeEarlier.mockReset().mockResolvedValue({ closed_periods: [{ uuid: 'p3', name: 'September 2026' }] });
  household.settings = undefined;
  mutations.delete.mockReset().mockResolvedValue({});
  mutations.archive.mockReset().mockResolvedValue({});
  mutations.restore.mockReset().mockResolvedValue({});
});

// Radix menus open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const renderPage = () => renderWithProviders(<Theme><BudgetPeriodsPage /></Theme>);
const button = (name: string) => screen.getByRole('button', { name });
/** Choose `item` in a period's "more" menu, where Delete is. */
const chooseInMenu = async (period: string, item: string) => {
  await userEvent.click(button(`More for ${period}`));
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
};

// A period's start/end are calendar days; read as UTC instants they show
// a day early anywhere west of UTC.
describe('BudgetPeriodsPage date ranges in Los Angeles', () => {
  pinTimeZone('America/Los_Angeles');

  it('shows each period from its first to its last day', () => {
    renderPage();
    expect(screen.getByText('Oct 1 – Oct 31, 2026')).toBeInTheDocument();
    expect(screen.getByText('Nov 1 – Nov 30, 2026')).toBeInTheDocument();
  });
});

describe('Deleting a budget period', () => {
  // An envelope's balance runs through every period up to each one, so deleting a period
  // with budgets changes the later periods' balances.
  const ENVELOPES = "Envelope balances in later periods include this period's budgets, so they will change";

  it("doesn't delete one that has transactions: it offers to archive it instead", async () => {
    renderPage();
    await chooseInMenu('October 2026', 'Delete…');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText("This period can't be deleted")).toBeInTheDocument();
    expect(within(dialog).getByText(/"October 2026" has 3 transactions, so it can't be deleted/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Archive period' }));
    expect(mutations.archive).toHaveBeenCalledWith('p1');
    expect(mutations.delete).not.toHaveBeenCalled();
  });

  it('deletes one without transactions, warning that later envelope balances change', async () => {
    renderPage();
    await chooseInMenu('September 2026', 'Delete…');
    expect(await screen.findByText(ENVELOPES)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete period' }));
    expect(mutations.delete).toHaveBeenCalledWith('p3');
    expect(mutations.archive).not.toHaveBeenCalled();
  });

  it("doesn't warn for the latest period", async () => {
    renderPage();
    await chooseInMenu('November 2026', 'Delete…');
    expect(await screen.findByText('This action cannot be undone')).toBeInTheDocument();
    expect(screen.queryByText(ENVELOPES)).not.toBeInTheDocument();
  });
});

describe('Archiving a budget period', () => {
  it('archives a period from its row', async () => {
    renderPage();
    await userEvent.click(button('Archive November 2026'));
    expect(mutations.archive).toHaveBeenCalledWith('p2');
  });

  it('hides archived periods until asked, then shows them marked, to restore', async () => {
    renderPage();
    expect(screen.queryByText('August 2026')).not.toBeInTheDocument();
    expect(screen.queryByText('Archived')).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: 'Show archived (1)' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(screen.getAllByText('August 2026').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Archived').length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: 'Archive August 2026' })).toEqual([]);
    expect(within(screen.getByRole('row', { name: /August 2026/ })).getAllByText('Archived').length).toBeGreaterThan(0);

    await userEvent.click(button('Restore August 2026'));
    expect(mutations.restore).toHaveBeenCalledWith('p4');

    await userEvent.click(screen.getByRole('button', { name: 'Hide archived' }));
    expect(screen.queryByText('August 2026')).not.toBeInTheDocument();
  });

  it('says every period is archived, not that there are none, when all of them are', async () => {
    listed.periods = periods.map((p) => ({ ...p, archived_at: '2026-11-01T12:00:00.000Z' }));
    renderPage();
    expect(screen.getByText('Every budget period is archived')).toBeInTheDocument();
    expect(screen.queryByText('No budget periods yet')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: `Show archived (${periods.length})` }));
    expect(screen.queryByText('Every budget period is archived')).not.toBeInTheDocument();
    expect(screen.getAllByText('October 2026').length).toBeGreaterThan(0);
  });
});

describe('The list of budget periods', () => {
  // Mid-October in the household's zone, whatever the browser's day is.
  pinTimeZone('America/Los_Angeles', '2026-10-15T12:00:00Z');

  it('lists the newest period first, each a link to the Budget page on its month', () => {
    renderPage();
    const names = screen.getAllByRole('link', { name: /2026$/ }).map((link) => link.textContent);
    expect(names).toEqual(['November 2026', 'October 2026', 'September 2026']);
    expect(screen.getByRole('link', { name: 'October 2026' })).toHaveAttribute('href', '/budgets?period=2026-10');
  });

  it("says where each period stands, by the household's day", async () => {
    household.settings = [{ setting_key: 'application_timezone', setting_value: 'America/New_York' }];
    renderPage();
    const status = (period: string) => within(screen.getByRole('row', { name: new RegExp(period) }));
    expect(status('November 2026').getByText('Upcoming')).toBeInTheDocument();
    expect(status('October 2026').getByText('Current')).toBeInTheDocument();
    expect(status('September 2026').getByText('Open')).toBeInTheDocument();
    await userEvent.click(button('Show archived (1)'));
    expect(status('August 2026').getAllByText('Archived').length).toBeGreaterThan(0);
  });

  it('says a closed period is Closed, and keeps Delete from it until it is reopened', async () => {
    listed.periods = periods.map((p) => (p.uuid === 'p3' ? { ...p, closed_at: '2026-10-04T12:00:00.000Z' } : p));
    renderPage();
    const row = within(screen.getByRole('row', { name: /September 2026/ }));
    expect(row.getByText('Closed')).toBeInTheDocument();
    expect(row.queryByText('Open')).toBeNull();

    await userEvent.click(button('More for September 2026'));
    const remove = await screen.findByRole('menuitem', { name: 'Delete… (reopen it first)' });
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    // Its close-out, where an admin reopens it, is one click away.
    expect(screen.getByRole('menuitem', { name: 'Open its close-out' })).toHaveAttribute('href', '/close-out?period=2026-09');
    expect(mutations.delete).not.toHaveBeenCalled();
  });

  it('archives and restores from the menu too, and opens the close-out', async () => {
    renderPage();
    await userEvent.click(button('More for October 2026'));
    expect(await screen.findByRole('menuitem', { name: 'Open its close-out' })).toHaveAttribute('href', '/close-out?period=2026-10');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(mutations.archive).toHaveBeenCalledWith('p1');
  });

  // Periods are closed in order and reopened newest first; the server says each one's place.
  describe('in the order periods are closed in', () => {
    const september = { uuid: 'p3', name: 'September 2026', year: 2026, month_number: 9 };
    const october = { uuid: 'p1', name: 'October 2026', year: 2026, month_number: 10 };
    // August and September are closed (August as it was); October has ended and waits for nothing;
    // November waits for October.
    const ordered = () => periods.map((p) => {
      if (p.uuid === 'p4') return { ...p, archived_at: null, closed_at: '2026-11-02T12:00:00.000Z', closed_unchecked: true, ended: true, reopen_first: september, close_first: null };
      if (p.uuid === 'p3') return { ...p, closed_at: '2026-11-02T12:00:00.000Z', closed_unchecked: false, ended: true, reopen_first: null, close_first: null };
      if (p.uuid === 'p1') return { ...p, ended: true, close_first: null, reopen_first: null, earlier_closable: 0 };
      return { ...p, ended: true, close_first: october, reopen_first: null, earlier_closable: 1 };
    });
    // By the start of its name: November's row also names October, the period it waits for.
    const row = (period: string) => within(screen.getByRole('row', { name: new RegExp(`^${period}`) }));

    it('marks a period closed without checks, and says which period an ended one waits for', () => {
      listed.periods = ordered();
      renderPage();
      expect(row('August 2026').getByText('Closed without checks')).toBeInTheDocument();
      expect(row('September 2026').queryByText('Closed without checks')).toBeNull();
      expect(row('November 2026').getByText('Close October 2026 first')).toBeInTheDocument();
      expect(row('October 2026').queryByText(/first$/)).toBeNull();
    });

    it('links to the period to close first, and to the one to reopen first', async () => {
      listed.periods = ordered();
      renderPage();
      await userEvent.click(button('More for November 2026'));
      expect(await screen.findByRole('menuitem', { name: 'Close October 2026 first' })).toHaveAttribute('href', '/close-out?period=2026-10');
      // A member isn't offered the admin's bulk close.
      expect(screen.queryByRole('menuitem', { name: 'Close all earlier months as they are…' })).toBeNull();
      await userEvent.keyboard('{Escape}');

      await userEvent.click(button('More for August 2026'));
      expect(await screen.findByRole('menuitem', { name: 'To reopen it, reopen September 2026 first' })).toHaveAttribute('href', '/close-out?period=2026-09');
    });

    it('lets an admin close all earlier months as they are from a period\'s menu, after the warning', async () => {
      listed.periods = ordered();
      listed.mayCloseEarlier = true;
      renderPage();
      // October has nothing open before it: no offer there.
      await userEvent.click(button('More for October 2026'));
      await screen.findByRole('menuitem', { name: 'Open its close-out' });
      expect(screen.queryByRole('menuitem', { name: 'Close all earlier months as they are…' })).toBeNull();
      await userEvent.keyboard('{Escape}');

      await chooseInMenu('November 2026', 'Close all earlier months as they are…');
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('Close 1 month before November 2026?')).toBeInTheDocument();
      expect(within(dialog).getByText(/Their close-out checks are skipped\./)).toBeInTheDocument();
      expect(within(dialog).getByText('An admin of this ledger can reopen it, newest first')).toBeInTheDocument();
      expect(mutations.closeEarlier).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Close 1 month' }));
      expect(mutations.closeEarlier).toHaveBeenCalledWith('p2');
    });
  });
});
