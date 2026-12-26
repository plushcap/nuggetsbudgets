import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import AccountsPage from '../AccountsPage';
import { getAccounts, getCurrentNetWorth, type Account } from '../../services/api';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return { ...actual, getAccounts: vi.fn(), getCurrentNetWorth: vi.fn() };
});

const mockedGetAccounts = vi.mocked(getAccounts);
const mockedGetCurrentNetWorth = vi.mocked(getCurrentNetWorth);

// Text in a status colour: step 11 of its scale, on the figure or around it.
const RED = '[class*="--red-11"]';
const AMBER = '[class*="--amber-11"]';

const sampleAccount = {
  id: 1,
  uuid: 'a1',
  name: 'Checking',
  type: 'Asset',
  account_group: 'cash',
  account_type: 'Checking',
  calculated_balance: 100,
} as unknown as Account;

describe('AccountsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetCurrentNetWorth.mockResolvedValue({
      current_net_worth: { snapshot_date: '2026-10-01', total_assets: 100, total_liabilities: 0, net_worth: 100, account_count: 1, active_account_count: 1 },
    });
  });

  it('renders accounts returned by the query', async () => {
    mockedGetAccounts.mockResolvedValue([sampleAccount]);
    renderWithProviders(<AccountsPage />);
    expect(await screen.findByRole('link', { name: 'Checking' })).toBeInTheDocument();
  });

  // The Institutions page's account counts lead here with the institution in the address.
  it("lists one institution's accounts when the address names it, with a way back to them all", async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, institution_uuid: 'inst-1', institution_name: 'Example Bank' } as unknown as Account,
      { ...sampleAccount, id: 2, uuid: 'a2', name: 'Elsewhere savings', institution_uuid: 'inst-2', institution_name: 'Other Bank' } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />, { route: '/accounts?institution=inst-1' });
    expect(await screen.findByRole('link', { name: 'Checking' })).toBeInTheDocument();
    expect(screen.queryByText('Elsewhere savings')).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Only the accounts at Example Bank are listed');
    expect(screen.getByRole('link', { name: 'Show all accounts' })).toHaveAttribute('href', '/accounts');
  });

  it("shows an account's own picture first, else its institution's logo, else the monogram", async () => {
    const LOGO = '/api/images/0190b0a0-0000-7000-8000-000000000003';
    const OWN = '/api/images/0190b0a0-0000-7000-8000-000000000004';
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, institution_name: 'Example Bank', institution_image: LOGO } as unknown as Account,
      { ...sampleAccount, id: 2, uuid: 'a2', name: 'Own picture', account_image: OWN, institution_name: 'Example Bank', institution_image: LOGO } as unknown as Account,
      { ...sampleAccount, id: 3, uuid: 'a3', name: 'No logo', institution_name: 'Other Bank', institution_image: null } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    const rowOf = async (name: string) => (await screen.findByRole('link', { name })).closest('li') as HTMLElement;
    expect((await rowOf('Checking')).querySelector('img')?.getAttribute('src')).toBe(`${window.location.origin}${LOGO}`);
    expect((await rowOf('Own picture')).querySelector('img')?.getAttribute('src')).toMatch(new RegExp(`${OWN}$`));
    expect((await rowOf('No logo')).querySelector('img')).toBeNull();
    expect(within(await rowOf('No logo')).getByText('OB')).toBeInTheDocument();
  });

  it('says so when the named institution has no account in the list', async () => {
    mockedGetAccounts.mockResolvedValue([sampleAccount]);
    renderWithProviders(<AccountsPage />, { route: '/accounts?institution=inst-9' });
    expect(await screen.findByText('No accounts at this institution')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Checking' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all accounts' })).toBeInTheDocument();
  });

  // The row showed the stored value ("credit_card"), not its label.
  it("shows each account's kind by its label, and a value from before the list as it is", async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, id: 7, uuid: 'c7', name: 'Travel card', type: 'Liability', account_type: 'credit_card' } as unknown as Account,
      { ...sampleAccount, id: 8, uuid: 'l8', name: 'Home line', type: 'Liability', account_type: 'line_of_credit' } as unknown as Account,
      { ...sampleAccount, id: 9, uuid: 'b9', name: 'Old bank', account_type: 'Banking' } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Travel card');
    // Once each: a row is one layout at every width.
    expect(screen.getAllByText('Credit Card')).toHaveLength(1);
    expect(screen.getAllByText('Line of Credit')).toHaveLength(1);
    expect(screen.getAllByText('Banking')).toHaveLength(1);
    expect(screen.queryByText('credit_card')).not.toBeInTheDocument();
    expect(screen.queryByText('line_of_credit')).not.toBeInTheDocument();
  });

  // Two cards of one bank read alike: the number's last four tell them apart, never the whole of it.
  it("shows the last four of an account's number beside its kind", async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, id: 7, uuid: 'c7', name: 'Travel card', type: 'Liability', account_type: 'credit_card', account_number: '4111 1111 1111 1009' } as unknown as Account,
      { ...sampleAccount, id: 8, uuid: 'c8', name: 'Grocery card', type: 'Liability', account_type: 'credit_card', account_number: null } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Travel card');
    expect(screen.getAllByText('Credit Card · ••1009')).toHaveLength(1);
    expect(screen.getAllByText('Credit Card')).toHaveLength(1); // the card with no number
    expect(screen.queryByText(/4111/)).not.toBeInTheDocument();
  });

  it("opens an account's statements page in a new tab, and shows no link for one without a page or with an unsafe one", async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, statements_url: 'https://bank.example/statements' } as unknown as Account,
      { ...sampleAccount, id: 2, uuid: 'a2', name: 'No page', statements_url: null } as unknown as Account,
      { ...sampleAccount, id: 3, uuid: 'a3', name: 'Unsafe page', statements_url: 'javascript:alert(1)' } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    const link = await screen.findByRole('link', { name: 'Checking: statements (opens in a new tab)' });
    expect(link).toHaveAttribute('href', 'https://bank.example/statements');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getAllByRole('link', { name: /statements/ })).toHaveLength(1);
  });

  it('opens each account from a link the keyboard reaches, not a clickable card', async () => {
    mockedGetAccounts.mockResolvedValue([sampleAccount]);
    renderWithProviders(<AccountsPage />);
    // One link per account, named by it, stretched over its row.
    const links = await screen.findAllByRole('link', { name: 'Checking' });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', '/accounts/a1');
  });

  it('shows an unavailable balance as Unavailable, never $0', async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, calculated_balance: null, balance_unavailable: true } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Checking');
    // The account's own balance and its group's total over it.
    expect(screen.getAllByText('Unavailable')).toHaveLength(2);
    const group = screen.getByRole('group', { name: 'Assets' });
    expect(within(group).getAllByText('Unavailable')).toHaveLength(2);
    expect(within(group).queryByText('$0.00')).not.toBeInTheDocument();
  });

  it("shows the server's net worth, not a sum of the listed balances", async () => {
    // A card overpaid by a refund lowers the debts; the server also counts a closed
    // account the list doesn't show and leaves out the points account.
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, calculated_balance: 600 } as unknown as Account,
      { ...sampleAccount, id: 2, uuid: 'c2', name: 'Card', type: 'Liability', account_group: 'credit_cards', calculated_balance: 70 } as unknown as Account,
      { ...sampleAccount, id: 3, uuid: 'l3', name: 'Loan', type: 'Liability', account_group: 'loans', calculated_balance: -500 } as unknown as Account,
      { ...sampleAccount, id: 4, uuid: 'm4', name: 'Miles', account_group: 'other', calculated_balance: 85000 } as unknown as Account,
    ]);
    mockedGetCurrentNetWorth.mockResolvedValue({
      current_net_worth: { snapshot_date: '2026-10-01', total_assets: 640, total_liabilities: 430, net_worth: 210, account_count: 4, active_account_count: 4 },
    });
    renderWithProviders(<AccountsPage />);
    expect(await screen.findByText('$640.00')).toBeInTheDocument();
    // What is owed is shown as the accounts show it, below zero: assets and liabilities add up to net worth.
    expect(screen.getByText('($430.00)')).toBeInTheDocument();
    expect(screen.getByText('$210.00')).toBeInTheDocument();
  });

  // accounts.type is nullable: such an account was grouped under the key "null", which the
  // page headed "Liabilities" (anything not 'Asset'). It goes with its kind's class.
  it('lists an account saved without a class under its kind’s class', async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, id: 5, uuid: 'n5', name: 'Old savings', type: null, account_type: 'savings' } as unknown as Account,
    ]);
    mockedGetCurrentNetWorth.mockResolvedValue({
      current_net_worth: { snapshot_date: '2026-10-01', total_assets: 100, total_liabilities: 0, net_worth: 100, account_count: 1, active_account_count: 1 },
    });
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Old savings');
    expect(within(screen.getByRole('group', { name: 'Assets' })).getByRole('link', { name: 'Old savings' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Liabilities' })).not.toBeInTheDocument();
  });

  // The page guessed a class from the kind, so a credit card saved without one was listed
  // with the liabilities, while net worth (the net_worth_accounts view: a liability only when
  // accounts.type is 'Liability') counts it as an asset. The page lists it where net worth counts it.
  it.each(['credit_card', 'loan', 'mortgage'])('lists a %s saved without a class with the assets, as net worth counts it', async (kind) => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, id: 6, uuid: 'n6', name: 'Old card', type: null, account_type: kind, account_group: 'credit_cards' } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Old card');
    expect(within(screen.getByRole('group', { name: 'Assets' })).getByRole('link', { name: 'Old card' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Liabilities' })).not.toBeInTheDocument();
  });

  // A card saved without a class beside a real one: two "Credit cards" groups, each saying
  // which class counts it, the assets' first.
  it('names the class of a group that both classes have', async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, id: 11, uuid: 'c11', name: 'Real card', type: 'Liability', account_type: 'credit_card', account_group: 'credit_cards', calculated_balance: -40 } as unknown as Account,
      { ...sampleAccount, id: 12, uuid: 'c12', name: 'Old card', type: null, account_type: 'credit_card', account_group: 'credit cards', calculated_balance: -15 } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Old card');
    const assets = screen.getByRole('group', { name: 'Assets' });
    const liabilities = screen.getByRole('group', { name: 'Liabilities' });
    expect(within(assets).getByRole('heading', { name: /^Credit cards\s*· 1 account · counted as assets$/ })).toBeInTheDocument();
    expect(within(liabilities).getByRole('heading', { name: /^Credit cards\s*· 1 account · counted as liabilities$/ })).toBeInTheDocument();
    expect(within(liabilities).getByRole('link', { name: 'Real card' })).toBeInTheDocument();
    expect(assets.compareDocumentPosition(liabilities) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('groups the accounts under their group, each with its count and its total', async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, id: 21, uuid: 'l21', name: 'Car loan', type: 'Liability', account_type: 'loan', account_group: 'loans', calculated_balance: -900 } as unknown as Account,
      { ...sampleAccount, id: 22, uuid: 'i22', name: 'Brokerage', account_type: 'investment', account_group: 'investments', calculated_balance: 5000 } as unknown as Account,
      { ...sampleAccount, id: 23, uuid: 's23', name: 'Savings', account_type: 'savings', calculated_balance: 250.25 } as unknown as Account,
      sampleAccount,
    ]);
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Car loan');
    // Assets first (cash, then investments), then what is owed.
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Cash and bank · 2 accounts',
      'Investments · 1 account',
      'Loans · 1 account',
    ]);
    const cash = screen.getByRole('region', { name: /^Cash and bank\s*· 2 accounts$/ });
    expect(within(cash).getByText('$350.25')).toBeInTheDocument();
    expect(within(cash).getAllByRole('listitem')).toHaveLength(2);
  });

  // A balance or a total was red by its float: -0.004 showed as a red $0.00, and so did
  // -0.10 - 0.20 + 0.30 (-5.6e-17). Both are $0.00 by their cents, and not red.
  it('colours a balance and a total by their cents, adding the total in cents', async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, id: 7, uuid: 'a7', name: 'Rounding', calculated_balance: -0.004 } as unknown as Account,
      { ...sampleAccount, id: 8, uuid: 'a8', name: 'Coffee', calculated_balance: -0.1 } as unknown as Account,
      { ...sampleAccount, id: 9, uuid: 'a9', name: 'Tea', calculated_balance: -0.2 } as unknown as Account,
      { ...sampleAccount, id: 10, uuid: 'a10', name: 'Refund', calculated_balance: 0.3 } as unknown as Account,
    ]);
    // Keep the summary's figures off $0.00, so the zeros counted below are the list's own.
    mockedGetCurrentNetWorth.mockResolvedValue({
      current_net_worth: { snapshot_date: '2026-10-01', total_assets: 1, total_liabilities: 1, net_worth: 0.5, account_count: 4, active_account_count: 4 },
    });
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Rounding');
    // The rounding account and its group's total.
    const zeros = screen.getAllByText('$0.00');
    expect(zeros).toHaveLength(2);
    for (const zero of zeros) expect(zero.closest(RED)).toBeNull();
    // A real debt is still red.
    const debts = screen.getAllByText('($0.10)');
    expect(debts).toHaveLength(1);
    for (const debt of debts) expect(debt.closest(RED)).not.toBeNull();
  });

  it('shows the summary as Unavailable when net worth fails to load', async () => {
    mockedGetAccounts.mockResolvedValue([sampleAccount]);
    mockedGetCurrentNetWorth.mockRejectedValue(new Error('boom'));
    renderWithProviders(<AccountsPage />);
    await screen.findAllByText('Checking');
    // Assets, liabilities and net worth.
    await waitFor(() => expect(screen.getAllByText('Unavailable')).toHaveLength(3));
  });

  it('shows an error panel when the query fails', async () => {
    mockedGetAccounts.mockRejectedValue(new Error('boom'));
    renderWithProviders(<AccountsPage />);
    await waitFor(() => expect(screen.getByRole('heading', { name: "Accounts didn't load" })).toBeInTheDocument());
    // A retry asks again, without reloading the app.
    mockedGetAccounts.mockResolvedValue([sampleAccount]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Checking' })).toBeInTheDocument();
  });

  describe('the bank’s balance beside Nuggets’', () => {
    const synced = {
      ...sampleAccount,
      import_provider: 'simplefin',
      import_enabled: true,
      import_balance_date: new Date().toISOString(),
    };

    it('says the two match when they do, by their cents', async () => {
      mockedGetAccounts.mockResolvedValue([{ ...synced, calculated_balance: 100.004, import_balance: 100 } as unknown as Account]);
      renderWithProviders(<AccountsPage />);
      const row = (await screen.findByRole('link', { name: 'Checking' })).closest('li') as HTMLElement;
      expect(within(row).getByText(/^Bank, .+ · matches$/)).toBeInTheDocument();
      expect(within(row).queryByText(/off by/)).not.toBeInTheDocument();
      expect(row.querySelector(AMBER)).toBeNull();
    });

    it('says by how much they differ, in amber', async () => {
      mockedGetAccounts.mockResolvedValue([{ ...synced, calculated_balance: 100, import_balance: 87.5 } as unknown as Account]);
      renderWithProviders(<AccountsPage />);
      const row = (await screen.findByRole('link', { name: 'Checking' })).closest('li') as HTMLElement;
      expect(within(row).getByText('In Nuggets')).toBeInTheDocument();
      const note = within(row).getByText(/off by/);
      expect(note).toHaveTextContent(/^Bank, .+ · off by \$12\.50$/);
      expect(note.closest(AMBER)).not.toBeNull();
      expect(within(row).getByText('$87.50').closest(AMBER)).not.toBeNull();
    });

    // A broker's total is securities plus cash; the account's balance in Nuggets is its cash. The gap is the holdings, not a mismatch.
    it('draws no verdict for an investment account whose balance is its cash alone', async () => {
      const brokerage = { ...synced, account_type: 'investment', account_group: 'investments', calculated_balance: 310, import_balance: 3133.7 };
      mockedGetAccounts.mockResolvedValue([
        { ...brokerage, import_account_rebalance: false } as unknown as Account,
        // One that rebalances to the imported balance holds the broker's total: there the two compare.
        { ...brokerage, id: 2, uuid: 'a2', name: 'Rebalanced', calculated_balance: 3000, import_account_rebalance: true } as unknown as Account,
      ]);
      renderWithProviders(<AccountsPage />);
      const row = (await screen.findByRole('link', { name: 'Checking' })).closest('li') as HTMLElement;
      expect(within(row).getByText(/^Bank, .+ · with holdings$/)).toBeInTheDocument();
      expect(within(row).queryByText(/matches|off by/)).not.toBeInTheDocument();
      expect(row.querySelector(AMBER)).toBeNull();
      const rebalanced = screen.getByRole('link', { name: 'Rebalanced' }).closest('li') as HTMLElement;
      expect(within(rebalanced).getByText(/off by/)).toHaveTextContent(/off by \$133\.70$/);
    });

    it('shows the bank’s figure without a verdict when Nuggets’ balance is unavailable', async () => {
      mockedGetAccounts.mockResolvedValue([
        { ...synced, calculated_balance: null, balance_unavailable: true, import_balance: 87.5 } as unknown as Account,
      ]);
      renderWithProviders(<AccountsPage />);
      const row = (await screen.findByRole('link', { name: 'Checking' })).closest('li') as HTMLElement;
      expect(within(row).getByText('Unavailable')).toBeInTheDocument();
      expect(within(row).getByText('$87.50')).toBeInTheDocument();
      expect(within(row).queryByText(/matches|off by/)).not.toBeInTheDocument();
    });

    it('shows the bank’s available figure where it differs from its balance', async () => {
      mockedGetAccounts.mockResolvedValue([
        { ...synced, import_balance: 100, import_available_balance: 80 } as unknown as Account,
        { ...synced, id: 2, uuid: 'a2', name: 'Savings', import_balance: 100, import_available_balance: 100 } as unknown as Account,
      ]);
      renderWithProviders(<AccountsPage />);
      const row = (await screen.findByRole('link', { name: 'Checking' })).closest('li') as HTMLElement;
      expect(within(row).getByText(/available$/)).toHaveTextContent('$80.00 available');
      const same = screen.getByRole('link', { name: 'Savings' }).closest('li') as HTMLElement;
      expect(within(same).queryByText(/available$/)).not.toBeInTheDocument();
    });

    it('says an account has no bank balance rather than showing $0', async () => {
      mockedGetAccounts.mockResolvedValue([sampleAccount]);
      renderWithProviders(<AccountsPage />);
      const row = (await screen.findByRole('link', { name: 'Checking' })).closest('li') as HTMLElement;
      expect(within(row).getByText('No bank balance')).toBeInTheDocument();
      expect(within(row).queryByText('$0.00')).not.toBeInTheDocument();
    });
  });

  describe('connection problems', () => {
    it('lists each account whose connection needs someone, first, leading to the bank connection page', async () => {
      mockedGetAccounts.mockResolvedValue([
        { ...sampleAccount, import_provider: 'simplefin', import_enabled: true, import_balance_date: new Date().toISOString() } as unknown as Account,
        {
          ...sampleAccount,
          id: 2,
          uuid: 'a2',
          name: 'Car loan',
          institution_name: 'Harbor Credit Union',
          import_provider: 'simplefin',
          import_enabled: true,
          import_last_error_code: 'con.auth',
        } as unknown as Account,
      ]);
      // The Theme is the tooltips' provider: a troubled connection explains itself in one.
      renderWithProviders(
        <Theme>
          <AccountsPage />
        </Theme>,
      );
      const problems = await screen.findByRole('region', { name: 'Connection problems' });
      const links = within(problems).getAllByRole('link');
      expect(links).toHaveLength(1);
      expect(links[0]).toHaveAttribute('href', '/settings/import-settings');
      expect(links[0]).toHaveTextContent('Car loan');
      expect(links[0]).toHaveTextContent('Harbor Credit Union · Reconnect needed');
      // Above every group of accounts.
      const firstGroup = screen.getByRole('group', { name: 'Assets' });
      expect(problems.compareDocumentPosition(firstGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // And in its own row, with the way to mend it.
      const row = screen.getByRole('link', { name: 'Car loan' }).closest('li') as HTMLElement;
      expect(within(row).getByText('Disconnected')).toBeInTheDocument();
      expect(within(row).getByRole('link', { name: 'Reconnect' })).toHaveAttribute('href', '/settings/import-settings');
    });

    it('has no such section while every connection is healthy', async () => {
      mockedGetAccounts.mockResolvedValue([
        { ...sampleAccount, import_provider: 'simplefin', import_enabled: true, import_balance_date: new Date().toISOString() } as unknown as Account,
      ]);
      renderWithProviders(<AccountsPage />);
      const row = (await screen.findByRole('link', { name: 'Checking' })).closest('li') as HTMLElement;
      expect(within(row).getByText('Connected')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Connection problems' })).not.toBeInTheDocument();
    });
  });

  it('keeps hidden and closed accounts behind one toggle', async () => {
    mockedGetAccounts.mockImplementation((includeHidden = false, includeClosed = false) =>
      Promise.resolve([
        sampleAccount,
        ...(includeHidden ? [{ ...sampleAccount, id: 2, uuid: 'h2', name: 'Old joint', hide_account: true } as unknown as Account] : []),
        ...(includeClosed ? [{ ...sampleAccount, id: 3, uuid: 'c3', name: 'Paid-off loan', close_account: true } as unknown as Account] : []),
      ]),
    );
    renderWithProviders(<AccountsPage />);
    await screen.findByRole('link', { name: 'Checking' });
    expect(mockedGetAccounts).toHaveBeenLastCalledWith(false, false);
    expect(screen.getByText('Ledger · 1 active account')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Old joint' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Paid-off loan' })).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: 'Show hidden and closed' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);

    const hidden = (await screen.findByRole('link', { name: 'Old joint' })).closest('li') as HTMLElement;
    expect(mockedGetAccounts).toHaveBeenLastCalledWith(true, true);
    expect(within(hidden).getByText('Hidden')).toBeInTheDocument();
    expect(within(hidden).queryByText('Closed')).not.toBeInTheDocument();
    // A closed account is listed here and nowhere else: its row is the way back to reopen it.
    const closedLink = screen.getByRole('link', { name: 'Paid-off loan' });
    expect(closedLink).toHaveAttribute('href', '/accounts/c3');
    expect(within(closedLink.closest('li') as HTMLElement).getByText('Closed')).toBeInTheDocument();
    expect(screen.getByText('Ledger · 3 accounts, hidden and closed included')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide hidden and closed' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Hide hidden and closed' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Old joint' })).not.toBeInTheDocument());
    expect(screen.queryByRole('link', { name: 'Paid-off loan' })).not.toBeInTheDocument();
  });

  // The header lost its subtitle while the list loaded, so its buttons moved when the list arrived.
  it('keeps the header whole and the summary up while the list loads', async () => {
    mockedGetAccounts.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<AccountsPage />);
    // Assets and net worth, from the summary's own query.
    expect(await screen.findAllByText('$100.00')).toHaveLength(2);
    expect(screen.getByRole('heading', { level: 1, name: 'Accounts' })).toBeInTheDocument();
    expect(screen.getByText('Balances from the transactions recorded in Nuggets.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add account' })).toHaveAttribute('href', '/accounts/add');
    expect(screen.getByText('Loading accounts…')).toBeInTheDocument();
  });

  it('says when the banks last reported, once an account has a bank balance', async () => {
    mockedGetAccounts.mockResolvedValue([
      { ...sampleAccount, import_balance: 100, import_balance_date: '2026-03-04T15:00:00.000Z' } as unknown as Account,
      { ...sampleAccount, id: 2, uuid: 'a2', name: 'Savings', import_balance: 5, import_balance_date: '2026-03-09T15:00:00.000Z' } as unknown as Account,
    ]);
    renderWithProviders(<AccountsPage />);
    await screen.findByRole('link', { name: 'Savings' });
    expect(screen.getByText(/^Balances in Nuggets beside the banks’ own, last reported .*\b9\b.*2026\.$/)).toBeInTheDocument();
    expect(screen.queryByText('Balances from the transactions recorded in Nuggets.')).not.toBeInTheDocument();
  });

  it('offers a transfer and a new account from the header, and the first account when there is none', async () => {
    mockedGetAccounts.mockResolvedValue([]);
    renderWithProviders(<AccountsPage />);
    expect(await screen.findByRole('heading', { name: 'No accounts yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Transfer' })).toHaveAttribute('href', '/transfertransaction');
    expect(screen.getByRole('link', { name: 'Add account' })).toHaveAttribute('href', '/accounts/add');
    expect(screen.getByRole('link', { name: 'Add the first account' })).toHaveAttribute('href', '/accounts/add');
  });
});
