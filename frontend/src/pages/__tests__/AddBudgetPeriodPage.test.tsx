import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import AddBudgetPeriodPage from '../AddBudgetPeriodPage';

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

// The page's "today": the form starts on its month.
pinTimeZone('UTC', '2026-10-15T12:00:00Z');

const mutateAsync = vi.fn().mockResolvedValue({ budget_items_created: 0, transactions_associated: 0 });
const ledger = vi.hoisted(() => ({
  periods: [] as { year: number; month_number: number }[],
  items: [] as { status: string | null }[],
  importUser: null as string | null,
}));
vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useCreateManagedBudgetPeriodMutation: () => ({ mutateAsync, isPending: false }),
    useBudgetPeriodsQuery: () => ({ data: ledger.periods, isLoading: false }),
    useBudgetItemsQuery: () => ({ data: ledger.items }),
    useImportSettingsQuery: () => ({ data: { settings: { import_user_id: { value: ledger.importUser } } } }),
  };
});
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const renderPage = () => renderWithProviders(<Theme><AddBudgetPeriodPage /></Theme>);

describe('AddBudgetPeriodPage (react-hook-form)', () => {
  beforeEach(() => {
    mutateAsync.mockClear();
    navigate.mockClear();
    ledger.periods = [];
    ledger.items = [];
    ledger.importUser = null;
  });

  it('submits the default [year, month] tuple, with a button that names the month', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Create October 2026' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const arg = mutateAsync.mock.calls[0][0];
    expect(arg).toEqual([new Date().getFullYear(), new Date().getMonth() + 1]);
    expect(navigate).toHaveBeenCalledWith('/settings/budget-periods');
  });

  it('starts on the first month from this one that has no period yet', async () => {
    ledger.periods = [{ year: 2026, month_number: 9 }, { year: 2026, month_number: 10 }, { year: 2026, month_number: 11 }];
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Create December 2026' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith([2026, 12]));
  });

  it('offers only the months that have no period, and refuses one that has', async () => {
    // October exists next year, not this one: choosing 2027 leaves the form on a month that has a period.
    ledger.periods = [{ year: 2026, month_number: 9 }, { year: 2027, month_number: 10 }];
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('combobox', { name: 'Month' }));
    expect(await screen.findByRole('option', { name: 'September (already created)' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('option', { name: 'November' })).not.toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('combobox', { name: 'Year' }));
    await user.click(await screen.findByRole('option', { name: '2027' }));
    const month = screen.getByRole('combobox', { name: 'Month' });
    expect(month).toHaveAccessibleDescription('October 2027 already has a budget period.');

    await user.click(screen.getByRole('button', { name: 'Create October 2027' }));
    await waitFor(() => expect(month).toHaveFocus());
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('says what creating the period does, from the ledger as it is', () => {
    ledger.items = [{ status: 'active' }, { status: null }, { status: 'archived' }];
    renderPage();
    const panel = screen.getByRole('region', { name: 'What happens' });
    expect(within(panel).getByText('Oct 1 – Oct 31, 2026')).toBeInTheDocument();
    // An archived item gets no line in a new period.
    expect(within(panel).getByText('2 budget items, each at its default amount')).toBeInTheDocument();
    // Its short labels stay on one line beside the sentences, at a phone's width too.
    expect(within(panel).getByText('Rolls over').closest('.kv-row')).toHaveClass('kv-row-whole-label');
  });

  it('links the import user that automatic creation needs', () => {
    renderPage();
    expect(screen.getByText('Periods are not being created automatically')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Bank connection' })).toHaveAttribute('href', '/settings/import-settings');
  });

  it('says creation is normally automatic when the ledger has an import user', () => {
    ledger.importUser = '7';
    renderPage();
    expect(screen.getByText('Normally automatic')).toBeInTheDocument();
    expect(screen.queryByText('Periods are not being created automatically')).toBeNull();
  });
});
