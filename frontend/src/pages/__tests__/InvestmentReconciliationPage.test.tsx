import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { uuidFor } from '../../test/fixtures';
import type { ReconciliationResult } from '../../services/api/investments';
import InvestmentReconciliationPage from '../InvestmentReconciliationPage';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Account = ReconciliationResult['accounts'][number];

const REBALANCES = 'The account auto-rebalances to the imported balance: there is nothing separate to compare.';

/** An account that matches its broker to the cent, unless overridden. */
const account = (n: number, name: string, overrides: Partial<Account> = {}): Account => ({
  account_uuid: uuidFor(1, n),
  account_name: name,
  calculated_value: 1000,
  holdings_value: 900,
  cash_value: 100,
  imported_balance: 1000,
  imported_balance_date: '2026-10-01T12:00:00.000Z',
  difference: 0,
  absDifference: 0,
  pctDifference: 0,
  threshold: 50,
  flagged: false,
  reason: null,
  ...overrides,
});

const gap = (difference: number): Partial<Account> => ({
  calculated_value: 1000 + difference,
  difference,
  absDifference: Math.abs(difference),
  pctDifference: difference / 10,
  flagged: true,
});

// As the API lists them: by name.
const accounts: Account[] = [
  account(1, 'Alder brokerage'),
  account(2, 'Birch IRA', { calculated_value: null, cash_value: null, difference: 0, pctDifference: null, reason: REBALANCES }),
  account(3, 'Cedar HSA', gap(-60.5)),
  account(4, 'Dogwood 401(k)', { imported_balance: null, imported_balance_date: null, pctDifference: null, reason: "No imported balance: the account isn't synced." }),
  account(5, 'Elm brokerage', gap(210)),
];

const answer = (list: Account[] = accounts): ReconciliationResult => ({
  accounts: list,
  flagged_count: list.filter((each) => each.flagged).length,
  note: 'Imported balance is the broker\'s total.',
});

const renderPage = () => renderWithProviders(<Theme><InvestmentReconciliationPage /></Theme>, { route: '/investments/reconciliation' });
const rowOf = (name: string) => screen.getByRole('rowheader', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).closest('tr') as HTMLElement;
/** A row's figures: calculated, broker, difference, status. */
const cells = (name: string) => within(rowOf(name)).getAllByRole('cell').map((cell) => cell.textContent);

describe('InvestmentReconciliationPage', () => {
  it('lists the mismatches first, the widest gap on top, then the matched, then what was not compared', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': answer() });
    renderPage();
    await screen.findByRole('table');

    const names = screen.getAllByRole('rowheader').map((cell) => within(cell).getAllByRole('link')[0].textContent);
    expect(names).toEqual(['Elm brokerage', 'Cedar HSA', 'Alder brokerage', 'Birch IRA', 'Dogwood 401(k)']);
  });

  it('says how many accounts differ, above the table', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': answer() });
    renderPage();
    const notice = (await screen.findByText("2 accounts differ from the broker's balance")).closest('[role="note"]') as HTMLElement;
    expect(notice.compareDocumentPosition(screen.getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says nothing above the table when every account matches', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': answer([account(1, 'Alder brokerage')]) });
    renderPage();
    await screen.findByRole('table');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(cells('Alder brokerage')[3]).toBe('Matched');
  });

  it('shows each side with what it is made of, the gap against its threshold, and when the broker reported', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': answer() });
    renderPage();
    await screen.findByRole('table');

    const [calculated, broker, difference, status] = cells('Cedar HSA');
    expect(calculated).toBe('$939.50Holdings $900.00 + cash $100.00');
    expect(broker).toMatch(/^\$1,000\.00as of [A-Z][a-z]{2} \d{1,2}, 2026$/);
    expect(difference).toMatch(/^\(\$60\.50\)-6\.05% · threshold \$50\.00/);
    expect(status).toBe('Review');
    expect(cells('Elm brokerage')[2]).toMatch(/^\+\$210\.00/);
  });

  // An account with nothing to compare has no difference: never a $0.00 that reads as a match.
  it('shows no difference for an account it could not compare, and says why', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': answer() });
    renderPage();
    await screen.findByRole('table');

    const [calculated, , difference, status] = cells('Birch IRA');
    expect(calculated).toBe('—Holdings $900.00');
    expect(difference).toMatch(/^—/);
    expect(difference).not.toContain('$0.00');
    expect(status).toBe('Not compared');
    expect(cells('Dogwood 401(k)')[3]).toBe('No import');

    await userEvent.click(within(rowOf('Birch IRA')).getAllByRole('button', { name: "Why Birch IRA isn't compared" })[0]);
    expect(await screen.findByText(REBALANCES)).toBeInTheDocument();
  });

  it('offers to record the missing event on a mismatch only, and opens the account from its name', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': answer() });
    renderPage();
    await screen.findByRole('table');

    const record = within(rowOf('Cedar HSA')).getAllByRole('link', { name: 'Record event' });
    expect(record.length).toBeGreaterThan(0);
    for (const link of record) expect(link).toHaveAttribute('href', '/investments/buy');
    expect(within(rowOf('Alder brokerage')).queryByRole('link', { name: 'Record event' })).not.toBeInTheDocument();
    expect(within(rowOf('Cedar HSA')).getByRole('link', { name: 'Cedar HSA' })).toHaveAttribute('href', `/accounts/${uuidFor(1, 3)}`);
    expect(screen.getByText("Imported balance is the broker's total.")).toBeInTheDocument();
  });

  it('says there is nothing to reconcile without investment accounts', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': answer([]) });
    renderPage();
    expect(await screen.findByText('No investment accounts to reconcile')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('says so when the reconciliation does not load, with a way to try again', async () => {
    mockApi({ 'GET /investments/reports/reconciliation': { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: "The reconciliation didn't load" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });
});
