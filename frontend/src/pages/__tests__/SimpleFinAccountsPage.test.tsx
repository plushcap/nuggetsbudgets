import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import SimpleFinAccountsPage from '../SimpleFinAccountsPage';

const bank = (over: Record<string, unknown>) => ({
  simplefin_account_id: 'bank-1', simplefin_name: 'Sample Checking', simplefin_org: 'Example Bank', nuggets_account_name: 'Everyday',
  status: 'Connected', last_transaction_date: '2026-11-10T12:00:00.000Z', balance_date: '2026-11-11T12:00:00.000Z', balance: '10.00', ...over,
});
const bankAccounts = [
  bank({}),
  bank({ simplefin_account_id: 'bank-2', simplefin_name: 'Sample Savings', nuggets_account_name: null, status: 'Stale', last_transaction_date: null }),
  bank({ simplefin_account_id: 'bank-3', simplefin_name: 'Sample Loan', nuggets_account_name: 'Car Loan', status: 'Disconnected' }),
];
const ledgerAccounts = [
  { id: 1, uuid: 'acc-1', name: 'Everyday', import_account_id: 'bank-1', close_account: false, institution_name: 'Example Bank' },
  { id: 2, uuid: 'acc-2', name: 'Car Loan', import_account_id: 'bank-3', close_account: false, institution_name: null },
  { id: 3, uuid: 'acc-3', name: 'Holiday Fund', import_account_id: null, close_account: false, institution_name: null },
  { id: 4, uuid: 'acc-4', name: 'Closed Account', import_account_id: null, close_account: true, institution_name: null },
];

const auth = vi.hoisted(() => ({ current: { orgRole: 'admin' as string | null, isDeploymentAdmin: false } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));
const queries = vi.hoisted(() => ({ simpleFin: vi.fn(), transactions: vi.fn(), refetch: vi.fn() }));
vi.mock('../../hooks/queries', () => ({
  useSimpleFinAccountsQuery: (options: unknown) => queries.simpleFin(options),
  useAccountsQuery: () => ({ data: ledgerAccounts }),
  useSimpleFinAccountTransactionsQuery: (accountId: string | null, days: number) => queries.transactions(accountId, days),
}));
const api = vi.hoisted(() => ({ connectAccountToBank: vi.fn(), disconnectBankAccount: vi.fn() }));
vi.mock('../../services/api', () => api);
vi.mock('../../components/BankConnectionTabs', () => ({ default: () => 'Bank connection tabs' }));
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

// Radix menus and selects open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

beforeEach(() => {
  auth.current = { orgRole: 'admin', isDeploymentAdmin: false };
  queries.refetch.mockReset();
  queries.simpleFin.mockReset().mockReturnValue({ data: { accounts: bankAccounts, errors: [] }, isLoading: false, isFetching: false, isError: false, error: null, refetch: queries.refetch });
  queries.transactions.mockReset().mockReturnValue({
    data: { transactions: [{ id: 'txn-1', posted: 1794000000, amount: '-5.00', description: 'SAMPLE STORE', payee: 'Sample Store', memo: '', pending: false, extra: { category: 'sample' } }], errors: [] },
    isLoading: false, isError: false, error: null,
  });
  api.connectAccountToBank.mockReset().mockResolvedValue(undefined);
  api.disconnectBankAccount.mockReset().mockResolvedValue(undefined);
});

const renderPage = (route = '/import/simplefin-accounts') => renderWithProviders(<Theme><SimpleFinAccountsPage /></Theme>, { route });
const rowOf = (name: string) => within(screen.getByRole('row', { name: new RegExp(name) }));

describe('SimpleFinAccountsPage', () => {
  it("tells someone who isn't an organization admin why the list isn't shown, and doesn't ask for it", () => {
    auth.current = { orgRole: 'member', isDeploymentAdmin: false };
    renderPage();
    expect(screen.getByText(/only an organization admin can see them here/)).toBeInTheDocument();
    expect(queries.simpleFin).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('lists the accounts that need attention first, each with the Nuggets account it feeds', () => {
    renderPage();
    const names = screen.getAllByRole('rowheader').map((cell) => within(cell).getAllByRole('button')[0]!.textContent);
    expect(names).toEqual(['Sample Loan', 'Sample Savings', 'Sample Checking']);
    expect(rowOf('Sample Loan').getByText('Disconnected')).toBeInTheDocument();
    expect(rowOf('Sample Checking').getAllByRole('link', { name: 'Everyday' })[0]).toHaveAttribute('href', '/accounts/acc-1');
    expect(rowOf('Sample Savings').getAllByText('Not mapped').length).toBeGreaterThan(0);
  });

  it('counts the mapped, connected, stale and disconnected accounts, and prints a long bank id whole', () => {
    const longId = 'ACT-0123456789-abcdefghij-0123456789-zzzz';
    queries.simpleFin.mockReturnValue({
      data: { accounts: [...bankAccounts, bank({ simplefin_account_id: longId, simplefin_name: 'Sample Card' })], errors: [] },
      isLoading: false, isFetching: false, isError: false, error: null, refetch: queries.refetch,
    });
    renderPage();
    expect(screen.getByText('3 of 4 mapped · 2 connected · 1 stale · 1 disconnected')).toBeInTheDocument();
    // Whole for a phone; cut, with the whole id as its title, on a wider screen.
    expect(rowOf('Sample Card').getByText(longId)).toBeInTheDocument();
    expect(rowOf('Sample Card').getByTitle(longId)).toHaveTextContent('ACT-0123456789-abcdefghij-0123…');
  });

  it('shows what SimpleFin says is wrong with the connection', () => {
    queries.simpleFin.mockReturnValue({ data: { accounts: bankAccounts, errors: [{ code: 'con.auth', msg: 'Sign in to the bank again.' }] }, isLoading: false, isFetching: false, isError: false, error: null, refetch: queries.refetch });
    renderPage();
    expect(screen.getByText('SimpleFin connection issues')).toBeInTheDocument();
    expect(screen.getByText(/Sign in to the bank again\. \(con\.auth\)/)).toBeInTheDocument();
  });

  it('maps an unmapped bank account to an open, unmapped account of the ledger', async () => {
    renderPage();
    await userEvent.click(rowOf('Sample Savings').getAllByRole('button', { name: 'Map to…' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Map to a Nuggets account' });
    expect(within(dialog).getByRole('button', { name: 'Map account' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Nuggets account' }));
    // Only what can take it: not the mapped accounts, not the closed one.
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Holiday Fund']);
    await userEvent.click(screen.getByRole('option', { name: 'Holiday Fund' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Map account' }));
    await waitFor(() => expect(api.connectAccountToBank).toHaveBeenCalledWith('acc-3', 'bank-2'));
    await waitFor(() => expect(queries.refetch).toHaveBeenCalled());
  });

  // The step offered after creating an account leads here with it (`?account=<uuid>`).
  it('names the account it was opened for, and has it chosen already in "Map to…"', async () => {
    renderPage('/import/simplefin-accounts?account=acc-3');
    expect(screen.getByRole('note')).toHaveTextContent('Choose the bank account that feeds Holiday Fund');
    await userEvent.click(rowOf('Sample Savings').getAllByRole('button', { name: 'Map to…' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Map to a Nuggets account' });
    expect(within(dialog).getByRole('combobox', { name: 'Nuggets account' })).toHaveTextContent('Holiday Fund');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Map account' }));
    await waitFor(() => expect(api.connectAccountToBank).toHaveBeenCalledWith('acc-3', 'bank-2'));
  });

  it.each([
    ['is mapped already', 'acc-1'],
    ['is closed', 'acc-4'],
    ["isn't one of this ledger's", 'someone-elses'],
  ])('ignores an account in the address that %s', async (_why, uuid) => {
    renderPage(`/import/simplefin-accounts?account=${uuid}`);
    expect(screen.queryByText(/Choose the bank account that feeds/)).not.toBeInTheDocument();
    await userEvent.click(rowOf('Sample Savings').getAllByRole('button', { name: 'Map to…' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Map to a Nuggets account' });
    expect(within(dialog).getByRole('button', { name: 'Map account' })).toBeDisabled();
  });

  it("shows nothing of the account in the address to someone who isn't an organization admin", () => {
    auth.current = { orgRole: 'member', isDeploymentAdmin: false };
    renderPage('/import/simplefin-accounts?account=acc-3');
    expect(screen.queryByText(/Holiday Fund/)).not.toBeInTheDocument();
  });

  it('unmaps a bank account from its menu, once confirmed', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'More for Sample Loan' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Unmap…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/"Sample Loan" will stop feeding "Car Loan"/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Unmap' }));
    await waitFor(() => expect(api.disconnectBankAccount).toHaveBeenCalledWith('acc-2'));
  });

  it("opens an account's bank history over the chosen window, with the raw fields behind Show raw", async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: '90 days' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show bank history for Sample Checking' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sample Checking' });
    expect(queries.transactions).toHaveBeenLastCalledWith('bank-1', 90);
    expect(within(dialog).getByRole('columnheader', { name: 'Description' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('columnheader', { name: 'extra.category' })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Show raw' }));
    expect(within(dialog).getByRole('columnheader', { name: 'extra.category' })).toBeInTheDocument();
    expect(within(dialog).getByRole('columnheader', { name: 'id' })).toBeInTheDocument();
    // The window can be changed from inside the dialog too.
    await userEvent.click(within(dialog).getByRole('button', { name: '30 days' }));
    expect(queries.transactions).toHaveBeenLastCalledWith('bank-1', 30);
  });
});
