import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import BankImportSyncHistoryPage from '../BankImportSyncHistoryPage';

const log = (over: Record<string, unknown>) => ({
  id: 1, uuid: 'log-1', sync_type: 'automatic', sync_status: 'completed', sync_trigger: 'schedule', import_provider: 'simplefin',
  institution_id: null, account_id: null, sync_start_time: '2026-11-10T06:00:00.000Z', sync_end_time: '2026-11-10T06:00:02.500Z',
  records_processed: 4, accounts_synced: 3, transactions_imported: 2, transactions_updated: 1, balance_adjustments_created: 0,
  error_message: null, api_response_time_ms: 800, user_id: null, created_at: '2026-11-10T06:00:00.000Z', ...over,
});
const logs = [
  log({}),
  log({ id: 2, uuid: 'log-2', sync_status: 'failed', sync_trigger: 'user', account_id: 7, accounts_synced: 0, transactions_imported: 0, transactions_updated: 0, error_message: 'The bank did not answer in time.', sync_start_time: '2026-11-09T06:00:00.000Z', sync_end_time: '2026-11-09T06:01:30.000Z' }),
  log({ id: 3, uuid: 'log-3', accounts_synced: 0, transactions_imported: 0, transactions_updated: 0, sync_start_time: '2026-11-08T06:00:00.000Z', sync_end_time: null, sync_status: 'started' }),
];

vi.mock('../../hooks/queries/imports', () => ({
  useImportSyncLogQuery: () => ({ data: { syncLogs: logs, pagination: { limit: 500, offset: 0, total: logs.length } }, isLoading: false, isFetching: false, error: null, refetch: vi.fn() }),
}));
vi.mock('../../hooks/queries', () => ({ useAccountsQuery: () => ({ data: [{ id: 7, name: 'Everyday Checking' }] }) }));
vi.mock('../../hooks/queries/referenceData', () => ({ useInstitutionsQuery: () => ({ data: [] }) }));
vi.mock('../../components/BankConnectionTabs', () => ({ default: () => 'Bank connection tabs' }));

// Radix selects open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const renderPage = () => renderWithProviders(<Theme><BankImportSyncHistoryPage /></Theme>);
const rowOf = (status: string) => within(screen.getAllByRole('row').find((row) => within(row).queryByText(status))!);

describe('BankImportSyncHistoryPage', () => {
  it('says each sync, newest first, with its status and what it did in words', () => {
    renderPage();
    const statuses = screen.getAllByRole('rowheader').map((cell) => cell.textContent);
    expect(statuses).toEqual(['Completed', 'Failed', 'Running']);
    expect(rowOf('Completed').getAllByText('3 accounts · 2 imported · 1 updated').length).toBeGreaterThan(0);
    expect(rowOf('Completed').getByText('Scheduled')).toBeInTheDocument();
    expect(rowOf('Completed').getByText('2.5 s')).toBeInTheDocument();
    expect(rowOf('Failed').getAllByText('Nothing was imported').length).toBeGreaterThan(0);
    expect(rowOf('Failed').getByText('Manual')).toBeInTheDocument();
    expect(rowOf('Running').getByText('In progress…')).toBeInTheDocument();
  });

  it('counts the syncs, the completed and the failed, and those shown while filtering', async () => {
    renderPage();
    expect(screen.getByText('3 syncs · 1 completed · 1 failed')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search sync logs' }), 'schedule');
    expect(screen.getByText('3 syncs · 1 completed · 1 failed · 2 shown')).toBeInTheDocument();
  });

  it("says why a sync failed in its row, in the phone's line too, before it is opened", () => {
    renderPage();
    // Once in the Results column and once under the start time, which is all a phone shows.
    expect(rowOf('Failed').getAllByText('The bank did not answer in time.')).toHaveLength(2);
  });

  it('opens a failed sync to show which account and why', async () => {
    renderPage();
    expect(screen.queryByText('What went wrong')).not.toBeInTheDocument();
    await userEvent.click(rowOf('Failed').getByRole('button', { name: /Show details of the failed sync/ }));
    expect(screen.getByText('What went wrong')).toBeInTheDocument();
    expect(screen.getAllByText('The bank did not answer in time.').length).toBeGreaterThan(0);
    expect(screen.getByText('Everyday Checking')).toBeInTheDocument();
    expect(screen.getByText('Bank answered in')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Hide details of the failed sync/ }));
    expect(screen.queryByText('What went wrong')).not.toBeInTheDocument();
  });

  it('filters by status, by trigger and by the search', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Failed' }));
    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Failed']);

    await userEvent.click(screen.getByRole('combobox', { name: 'Trigger' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Scheduled' }));
    expect(screen.getByText('No syncs match')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getAllByRole('rowheader')).toHaveLength(3);

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search sync logs' }), 'did not answer');
    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Failed']);
  });
});
