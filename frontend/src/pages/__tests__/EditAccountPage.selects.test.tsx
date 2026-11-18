import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { toast } from 'react-hot-toast';
import type { Account, Institution } from '../../services/api';
import EditAccountPage from '../EditAccountPage';

/**
 * The edit page loaded Institution, Group, Type and
 * Subtype blank, and Save then refused ("Please fix: ..."). Inside a <form>,
 * Radix Select keeps a hidden native <select> (SelectBubbleInput). When a controlled
 * value changed after mount and its <option> wasn't registered yet, Radix read the
 * native select back as '' and reported it through onValueChange, so the field became
 * '' (or NaN for the institution). These run the real query hooks over deferred API
 * calls, so the account and the institutions can arrive in either order.
 */

const auth = vi.hoisted(() => ({ orgRole: 'admin' as string | null, isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const api = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getInstitutions: vi.fn(),
  getAccounts: vi.fn(),
  getUsers: vi.fn(),
  updateAccountWithImage: vi.fn(),
}));
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  ...api,
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => vi.fn(),
  useParams: () => ({ uuid: 'account-1' }),
}));
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Radix Select uses pointer capture and scrollIntoView, which jsdom doesn't implement.
Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const institutions = [
  { id: 3, uuid: 'inst-3', name: 'First Bank' },
  { id: 7, uuid: 'inst-7', name: 'Example Brokerage' },
] as Institution[];

const makeAccount = (overrides: Partial<Account> = {}): Account =>
  ({
    id: 5,
    uuid: 'account-1',
    name: 'Retirement',
    type: 'Asset',
    account_type: 'investment',
    account_group: 'investments',
    institution_id: 7,
    account_number: '',
    routing_number: '',
    calculated_balance: 1000,
    close_account: false,
    notes: '',
    instructions: '',
    account_image: null,
    icon: 'PiggyBank',
    custom_sort: null,
    subtype: 'Roth IRA',
    hide_transactions: false,
    hide_account: false,
    exclude_account_balance: false,
    is_envelope_account: false,
    require_zero_balance: false,
    import_account_id: null,
    import_enabled: false,
    import_account_rebalance: false,
    ...overrides,
  }) as unknown as Account;

let accountCall: Deferred<Account>;
let institutionsCall: Deferred<Institution[]>;

beforeEach(() => {
  vi.clearAllMocks();
  accountCall = deferred<Account>();
  institutionsCall = deferred<Institution[]>();
  api.getAccount.mockReturnValue(accountCall.promise);
  api.getInstitutions.mockReturnValue(institutionsCall.promise);
  api.getAccounts.mockResolvedValue([]);
  api.getUsers.mockResolvedValue([]);
  api.updateAccountWithImage.mockResolvedValue({});
});

const renderPage = () => renderWithProviders(<Theme><EditAccountPage /></Theme>);

/** The trigger of the Select labelled `label` (a required field's label ends in " *"). */
const select = (label: string) => screen.getByRole('combobox', { name: new RegExp(`^${label}( \\*)?$`) });

const expectShown = async (shown: Record<string, string>) => {
  await screen.findByDisplayValue('Retirement');
  // The group is one of the rarely used fields, folded under "More".
  const more = screen.getByRole('button', { name: /More \(optional\)/ });
  if (more.getAttribute('aria-expanded') === 'false') await userEvent.click(more);
  await waitFor(() => {
    for (const [label, text] of Object.entries(shown)) {
      expect(select(label)).toHaveTextContent(text);
    }
  });
};

const savedBody = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(api.updateAccountWithImage).toHaveBeenCalledTimes(1));
  expect(toast.error).not.toHaveBeenCalled();
  const [uuid, formData] = api.updateAccountWithImage.mock.calls[0] as [string, FormData];
  expect(uuid).toBe('account-1');
  return formData;
};

// The class and the account type are one picker ("Type"); the group is under "More".
const storedValuesShown = {
  Institution: 'Example Brokerage',
  Group: 'Investments',
  Type: 'Investment',
  Subtype: 'Roth IRA',
};

describe('EditAccountPage selects', () => {
  it('shows every stored value and saves them untouched when the account arrives first', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount()));
    await act(async () => institutionsCall.resolve(institutions));

    await expectShown(storedValuesShown);
    const body = await savedBody();
    expect(body.get('institution_id')).toBe('7');
    expect(body.get('account_group')).toBe('investments');
    expect(body.get('type')).toBe('Asset');
    expect(body.get('account_type')).toBe('investment');
    expect(body.get('subtype')).toBe('Roth IRA');
  });

  it('shows every stored value and saves them untouched when the institutions arrive first', async () => {
    renderPage();
    await act(async () => institutionsCall.resolve(institutions));
    await act(async () => accountCall.resolve(makeAccount()));

    await expectShown(storedValuesShown);
    const body = await savedBody();
    expect(body.get('institution_id')).toBe('7');
    expect(body.get('account_group')).toBe('investments');
    expect(body.get('account_type')).toBe('investment');
    expect(body.get('subtype')).toBe('Roth IRA');
  });

  it.each([
    // The values the form always offered keep their stored text, under the kinds' labels.
    ['Stocks', 'Brokerage'],
    ['401k', '401(k)'],
    ['IRA', 'Traditional IRA'],
    // Free text from before the list still shows, and is saved as it is.
    ['Crypto wallet', 'Crypto wallet (legacy value)'],
  ])('shows the stored subtype %s as %s and saves it untouched', async (stored, shown) => {
    renderPage();
    await act(async () => institutionsCall.resolve(institutions));
    await act(async () => accountCall.resolve(makeAccount({ subtype: stored })));
    await expectShown({ Subtype: shown });
    const body = await savedBody();
    expect(body.get('subtype')).toBe(stored);
  });

  it('offers the account kinds as subtypes', async () => {
    renderPage();
    await act(async () => institutionsCall.resolve(institutions));
    await act(async () => accountCall.resolve(makeAccount()));
    await expectShown(storedValuesShown);
    await userEvent.click(select('Subtype'));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual(['None', '401(k)', 'Roth 401(k)', '403(b)', '457(b)', 'Traditional IRA', 'Roth IRA', 'SEP IRA', 'SIMPLE IRA', 'HSA', '529', 'Brokerage', 'Pension', 'Annuity', 'Cash']);
  });

  it('keeps a liability account’s category and type', async () => {
    renderPage();
    await act(async () =>
      accountCall.resolve(
        makeAccount({ type: 'Liability', account_type: 'credit_card', account_group: 'credit_cards', subtype: '' }),
      ),
    );
    await act(async () => institutionsCall.resolve(institutions));

    await expectShown({ Type: 'Credit card', Group: 'Credit Cards' });
    expect(screen.getByText(/^A debt: net worth counts what it owes\./)).toBeInTheDocument();
    const body = await savedBody();
    expect(body.get('type')).toBe('Liability');
    expect(body.get('account_type')).toBe('credit_card');
    expect(body.get('account_group')).toBe('credit_cards');
  });

  // An account with no category is an asset to the Accounts list and net worth, but
  // the page inferred one from its account_type and showed a credit card as a Liability, and
  // saving any edit wrote that. Its type is a known one, shown by its label, not as
  // "credit_card (legacy value)".
  it.each([null, ''])('shows an account with no category (%j) as the asset it is counted as, and saves it so', async (type) => {
    renderPage();
    await act(async () =>
      accountCall.resolve(
        makeAccount({ type: type as unknown as Account['type'], account_type: 'credit_card', account_group: 'credit_cards', subtype: '' }),
      ),
    );
    await act(async () => institutionsCall.resolve(institutions));

    await expectShown({ Type: 'Credit Card · Asset' });
    expect(screen.getByText(/^An asset: net worth counts what it holds\./)).toBeInTheDocument();
    const body = await savedBody();
    expect(body.get('type')).toBe('Asset');
    expect(body.get('account_type')).toBe('credit_card');
  });

  it('saves an account whose legacy classification is unchanged', async () => {
    renderPage();
    await act(async () =>
      accountCall.resolve(makeAccount({ account_type: 'Checking', account_group: 'Banking', subtype: '' })),
    );
    await act(async () => institutionsCall.resolve(institutions));

    await expectShown({
      Group: 'Banking (legacy value)',
      Type: 'Checking (legacy value) · Asset',
    });
    const body = await savedBody();
    expect(body.get('account_group')).toBe('Banking');
    expect(body.get('account_type')).toBe('Checking');
    expect(body.get('type')).toBe('Asset');
  });

  // 'other' is no longer offered (an update files it under another group), but an account
  // stored with it still shows it and an untouched save sends it back unchanged.
  it("keeps an account stored with the group 'other' as it is", async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'savings', account_group: 'other', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));

    await expectShown({ Group: 'Other' });
    const body = await savedBody();
    expect(body.get('account_group')).toBe('other');
    expect(body.get('account_type')).toBe('savings');
  });

  const choose = async (label: string, option: string) => {
    await userEvent.click(select(label));
    await userEvent.click(await screen.findByRole('option', { name: option }));
  };

  it('sets the class, the type and the group from one choice of Type', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'checking', account_group: 'cash', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Checking', Group: 'Cash' });

    await choose('Type', 'Mortgage');
    await expectShown({ Type: 'Mortgage', Group: 'Loans' });
    const body = await savedBody();
    expect(body.get('type')).toBe('Liability');
    expect(body.get('account_type')).toBe('mortgage');
    expect(body.get('account_group')).toBe('loans');
  });

  it('keeps a group someone chose when the type changes', async () => {
    renderPage();
    // A savings account kept with the investments: "More" opens on it.
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'savings', account_group: 'investments', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await screen.findByDisplayValue('Retirement');
    expect(screen.getByRole('button', { name: /More \(optional\)/ })).toHaveAttribute('aria-expanded', 'true');
    await expectShown({ Type: 'Savings', Group: 'Investments' });

    await choose('Type', 'Checking');
    const body = await savedBody();
    expect(body.get('account_type')).toBe('checking');
    expect(body.get('account_group')).toBe('investments');
  });

  it('puts a stored group back when the stored type is chosen again', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'savings', account_group: 'investments', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Savings', Group: 'Investments' });
    await choose('Type', 'Mortgage');
    await choose('Type', 'Savings');
    await expectShown({ Type: 'Savings', Group: 'Investments' });
    const body = await savedBody();
    expect(body.get('account_group')).toBe('investments');
  });

  it('keeps a group chosen in the Group field when the stored type is chosen again', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'checking', account_group: 'cash', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Checking', Group: 'Cash' });
    await choose('Group', 'Investments');
    await choose('Type', 'Savings');
    await choose('Type', 'Checking');
    await expectShown({ Type: 'Checking', Group: 'Investments' });
    const body = await savedBody();
    expect(body.get('account_group')).toBe('investments');
  });

  it("follows the type once a stored group was changed back to the type's own in the Group field", async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'savings', account_group: 'investments', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Savings', Group: 'Investments' });
    await choose('Group', 'Cash');
    await choose('Type', 'Mortgage');
    await expectShown({ Type: 'Mortgage', Group: 'Loans' });
    await choose('Type', 'Savings');
    await expectShown({ Type: 'Savings', Group: 'Cash' });
  });

  it('keeps a group chosen for a legacy account when its legacy type is chosen again', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'Checking', account_group: 'Banking', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Checking (legacy value) · Asset', Group: 'Banking (legacy value)' });
    await choose('Group', 'Investments');
    await choose('Type', 'Loan');
    await choose('Type', 'Checking (legacy value) · Asset');
    const body = await savedBody();
    expect(body.get('account_type')).toBe('Checking');
    expect(body.get('account_group')).toBe('investments');
  });

  it('keeps a group chosen in the form through later changes of type, and follows the type again once its own is chosen', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'checking', account_group: 'cash', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Checking', Group: 'Cash' });
    await choose('Group', 'Loans');
    await choose('Type', 'Loan');
    await choose('Type', 'Business');
    await expectShown({ Type: 'Business', Group: 'Loans' });
    // Its type's own group again: the group follows the type from here.
    await choose('Group', 'Cash');
    await choose('Type', 'Investment');
    await expectShown({ Type: 'Investment', Group: 'Investments' });
    const body = await savedBody();
    expect(body.get('type')).toBe('Asset');
    expect(body.get('account_type')).toBe('investment');
    expect(body.get('account_group')).toBe('investments');
  });

  it('keeps a group chosen for an account with a legacy type when a type of today is chosen', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'Checking', account_group: 'cash', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Checking (legacy value) · Asset', Group: 'Cash' });
    await choose('Group', 'Investments');
    await choose('Type', 'Checking');
    const body = await savedBody();
    expect(body.get('account_type')).toBe('checking');
    expect(body.get('account_group')).toBe('investments');
  });

  it("saves a credit card stored under the older spelling of its group as it is, untouched", async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ type: 'Liability', account_type: 'credit_card', account_group: 'credit cards', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Credit card', Group: 'Credit Cards' });
    const body = await savedBody();
    expect(body.get('account_group')).toBe('credit cards');
  });

  it('puts a legacy classification back whole when it is chosen again', async () => {
    renderPage();
    await act(async () => accountCall.resolve(makeAccount({ account_type: 'Checking', account_group: 'Banking', subtype: '' })));
    await act(async () => institutionsCall.resolve(institutions));
    await expectShown({ Type: 'Checking (legacy value) · Asset' });

    await choose('Type', 'Loan');
    await expectShown({ Type: 'Loan', Group: 'Loans' });
    await choose('Type', 'Checking (legacy value) · Asset');
    await expectShown({ Type: 'Checking (legacy value) · Asset', Group: 'Banking (legacy value)' });
    const body = await savedBody();
    expect(body.get('type')).toBe('Asset');
    expect(body.get('account_type')).toBe('Checking');
    expect(body.get('account_group')).toBe('Banking');
  });
});
