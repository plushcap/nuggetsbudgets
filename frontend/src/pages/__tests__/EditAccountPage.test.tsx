import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { toast } from 'react-hot-toast';
import { handleResponse } from '../../services/api/base';
import EditAccountPage from '../EditAccountPage';

// An org admin by default, who may connect the account to the bank.
const auth = vi.hoisted(() => ({ orgRole: 'admin' as string | null, isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const updateAccount = vi.fn().mockResolvedValue({});
const disconnectBank = vi.hoisted(() => vi.fn());
const discoverBankAccounts = vi.hoisted(() => vi.fn());
const connectBank = vi.hoisted(() => vi.fn());
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  disconnectBankAccount: disconnectBank,
  getImportAccounts: discoverBankAccounts,
  connectAccountToBank: connectBank,
}));
const updateImportSettings = vi.fn().mockResolvedValue({});

// Stable reference so the seed effect (deps include `account`) doesn't re-fire
// every render and loop.
const account = {
  id: 5,
  uuid: 'account-1',
  name: 'Checking',
  type: 'Asset',
  account_type: 'checking',
  account_group: 'cash',
  institution_id: null,
  account_number: '1234',
  routing_number: '',
  calculated_balance: 250,
  close_account: false,
  notes: 'main account',
  instructions: '',
  account_image: null,
  icon: 'CreditCard',
  custom_sort: null,
  subtype: '',
  hide_transactions: false,
  hide_account: false,
  exclude_account_balance: false,
  is_envelope_account: false,
  require_zero_balance: false,
  import_account_id: null,
  import_enabled: false,
  import_account_rebalance: false,
};
const emptyArr: never[] = [];

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useAccountQuery: () => ({ data: reread ?? account, isLoading: false }),
    useInstitutionsQuery: () => ({ data: emptyArr, isLoading: false }),
    useUsersQuery: () => ({ data: emptyArr, isLoading: false }),
    useUpdateAccountWithImageMutation: () => ({ mutateAsync: updateAccount, isPending: false }),
    useUpdateAccountImportSettingsMutation: () => ({ mutateAsync: updateImportSettings, isPending: false }),
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ uuid: 'account-1' }) };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Radix Select uses pointer capture and scrollIntoView, which jsdom doesn't implement.
Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

/** The account as a later read answers it, once a test sets it. */
let reread: object | undefined;
afterEach(() => {
  reread = undefined;
});

const renderPage = (route = '/accounts/edit/account-1') => renderWithProviders(<Theme><EditAccountPage /></Theme>, { route });
/** The page on its Bank connection tab. */
const BANK_TAB = '/accounts/edit/account-1?tab=bank';

/**
 * The Name field, once the account (named "Checking") has loaded into it. By its label: the Type
 * picker's choice for a checking account reads "Checking" too.
 */
const nameField = async () => {
  const field = await screen.findByRole('textbox', { name: /^Name/ });
  expect(field).toHaveValue('Checking');
  return field;
};

describe('EditAccountPage (react-hook-form)', () => {
  beforeEach(() => {
    updateAccount.mockClear();
    navigate.mockClear();
    vi.mocked(toast.error).mockClear();
  });

  it('seeds the form from the loaded account and saves edits as multipart', async () => {
    renderPage();
    const nameInput = await nameField();
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Primary Checking');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    const arg = updateAccount.mock.calls[0][0];
    expect(arg.uuid).toBe('account-1');
    expect(arg.formData).toBeInstanceOf(FormData);
    expect(arg.formData.get('name')).toBe('Primary Checking');
    expect(arg.formData.get('account_type')).toBe('checking');
    // The page stays open: the other tabs' edits, if any, are still to be saved.
    expect(toast.success).toHaveBeenCalledWith('Account updated');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('sends the statements page, emptied too, and refuses one that is no website', async () => {
    renderPage();
    await nameField();
    const field = screen.getByRole('textbox', { name: 'Statements page' });
    await userEvent.type(field, 'javascript:alert(1)');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(field).toBeInvalid());
    expect(updateAccount).not.toHaveBeenCalled();

    await userEvent.clear(field);
    await userEvent.type(field, 'https://bank.example/statements');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    expect(updateAccount.mock.calls[0][0].formData.get('statements_url')).toBe('https://bank.example/statements');
    await userEvent.clear(field);
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(2));
    expect(updateAccount.mock.calls[1][0].formData.get('statements_url')).toBe('');
  });

  it('sends the statement steps when they changed, and leaves out what an agent may have saved since', async () => {
    renderPage();
    const name = await nameField();
    await userEvent.type(name, ' 2');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    expect(updateAccount.mock.calls[0][0].formData.has('statement_instructions')).toBe(false);
    expect(updateAccount.mock.calls[0][0].formData.has('statements_url')).toBe(false);

    const field = screen.getByRole('textbox', { name: 'How to download statements' });
    await userEvent.type(field, 'Documents, then PDF');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(2));
    expect(updateAccount.mock.calls[1][0].formData.get('statement_instructions')).toBe('Documents, then PDF');
    await userEvent.clear(field);
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(3));
    expect(updateAccount.mock.calls[2][0].formData.get('statement_instructions')).toBe('');
  });

  it('shows what an agent saved since the page opened, unless that field is being edited', async () => {
    const { rerender } = renderPage();
    const page = <Theme><EditAccountPage /></Theme>;
    await nameField();
    const steps = () => screen.getByRole('textbox', { name: 'How to download statements' });
    const link = screen.getByRole('textbox', { name: 'Statements page' });
    await userEvent.type(link, 'https://mine.example');
    reread = { ...account, statement_instructions: 'From the agent', statements_url: 'https://agent.example' };
    rerender(page);
    await waitFor(() => expect(steps()).toHaveValue('From the agent'));
    expect(link).toHaveValue('https://mine.example');
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    expect(updateAccount.mock.calls[0][0].formData.has('statement_instructions')).toBe(false);
    expect(updateAccount.mock.calls[0][0].formData.get('statements_url')).toBe('https://mine.example');
  });

  it('goes back to the newer text on Cancel, when an agent saved it during an edit', async () => {
    const { rerender } = renderPage();
    await nameField();
    const steps = screen.getByRole('textbox', { name: 'How to download statements' });
    await userEvent.type(steps, 'Mine');
    reread = { ...account, statement_instructions: 'From the agent' };
    rerender(<Theme><EditAccountPage /></Theme>);
    expect(steps).toHaveValue('Mine');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(steps).toHaveValue('From the agent');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('keeps following an agent whose text arrived while another field was being saved', async () => {
    let answer: (value: object) => void = () => undefined;
    updateAccount.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { rerender } = renderPage();
    const readAgain = () => rerender(<Theme><EditAccountPage /></Theme>);
    await userEvent.type(await nameField(), ' 2');
    const steps = screen.getByRole('textbox', { name: 'How to download statements' });
    const save = screen.getByRole('button', { name: 'Save details' });
    await userEvent.click(save);
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    reread = { ...account, statement_instructions: 'First' };
    readAgain();
    await waitFor(() => expect(steps).toHaveValue('First'));
    answer({});
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    reread = { ...account, statement_instructions: 'Second' };
    readAgain();
    await waitFor(() => expect(steps).toHaveValue('Second'));
  });

  // Not connected: an org admin finds the organization's bank accounts (a live SimpleFin call, so only
  // when asked) and picks one.
  it('offers an org admin the bank accounts to connect, found only when asked, with the hint that statements work instead', async () => {
    discoverBankAccounts.mockReset().mockResolvedValue({ success: true, errors: [], connections: [], accounts: [] });
    renderPage(BANK_TAB);
    await userEvent.click(await screen.findByRole('button', { name: 'Find bank accounts' }));
    expect(await screen.findByRole('combobox', { name: 'SimpleFin account' })).toBeInTheDocument();
    expect(screen.getByText('Not connected. The balance comes from statements you enter.')).toBeInTheDocument();
    expect(screen.getByText(/typing the balance from statements works/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    await waitFor(() => expect(discoverBankAccounts).toHaveBeenCalled());
  });

  it('tells a ledger member that an org admin connects the bank', async () => {
    auth.orgRole = 'member';
    try {
      renderPage(BANK_TAB);
      expect(await screen.findByText(/an organization admin can connect this account/i)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Find bank accounts' })).not.toBeInTheDocument();
    } finally {
      auth.orgRole = 'admin';
    }
  });

  // The bank connection is a section of its own: linked, it names the SimpleFin account and
  // has the import switches; unlinking is one of the "Hide or close" buttons, and asks first.
  it('shows the linked SimpleFin account, and disconnects it only once confirmed', async () => {
    const connected = account as { import_account_id: string | null };
    connected.import_account_id = 'ACT-1';
    disconnectBank.mockReset().mockResolvedValue(undefined);
    try {
      renderPage(BANK_TAB);
      const section = (await screen.findByRole('heading', { name: 'Bank connection' })).closest('section') as HTMLElement;
      expect(within(section).getByLabelText('SimpleFin account')).toHaveValue('ACT-1');
      expect(within(section).getByRole('switch', { name: /Import automatically/ })).not.toBeChecked();
      expect(screen.queryByRole('combobox', { name: 'SimpleFin account' })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Disconnect bank' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('Disconnect Checking from the bank?');
      expect(dialog).toHaveTextContent('Its transactions and balance stay as they are');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(disconnectBank).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole('button', { name: 'Disconnect bank' }));
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect bank' }));
      await waitFor(() => expect(disconnectBank).toHaveBeenCalledWith('account-1'));
      // Unlinked: the section offers the connection again, and the button is gone.
      expect(await screen.findByRole('button', { name: 'Find bank accounts' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Disconnect bank' })).not.toBeInTheDocument();
    } finally {
      connected.import_account_id = null;
    }
  });

  // Each import switch saves as it changes; "No one" clears the default assignee (null:
  // left out of the body, the server answered "No valid settings provided").
  it('saves an import setting as it changes', async () => {
    const connected = account as { import_account_id: string | null; import_default_assigned_to?: number | null };
    connected.import_account_id = 'ACT-1';
    connected.import_default_assigned_to = 7;
    updateImportSettings.mockClear();
    try {
      renderPage(BANK_TAB);
      await userEvent.click(await screen.findByRole('switch', { name: /Import automatically/ }));
      await waitFor(() => expect(updateImportSettings).toHaveBeenCalledWith({ uuid: 'account-1', settings: { import_enabled: true } }));
      await waitFor(() => expect(screen.getByRole('switch', { name: /Import automatically/ })).toBeChecked());

      await userEvent.click(screen.getByRole('switch', { name: /Mark as reviewed/ }));
      await waitFor(() => expect(updateImportSettings).toHaveBeenCalledWith({ uuid: 'account-1', settings: { import_auto_review: true } }));
      expect(updateAccount).not.toHaveBeenCalled();
    } finally {
      connected.import_account_id = null;
      delete connected.import_default_assigned_to;
    }
  });

  // An org admin finds the organization's bank accounts and links one. One already linked to
  // another Nuggets account can't be chosen: it would import the same transactions twice.
  it('lists the bank accounts found, and connects the one chosen', async () => {
    discoverBankAccounts.mockReset().mockResolvedValue({
      success: true,
      errors: [],
      connections: [],
      accounts: [
        { id: 'BANK-1', name: 'Joint checking', balance: '120.50', org: { name: 'First Bank' }, mappings: [] },
        { id: 'BANK-2', name: 'Linked elsewhere', balance: '9.00', mappings: [{ accountUuid: 'account-9', accountName: 'Old checking', tenantUuid: 't-2', tenantName: 'Other ledger' }] },
      ],
    });
    connectBank.mockReset().mockResolvedValue(undefined);
    renderPage(BANK_TAB);
    // Nothing is asked of SimpleFin until the admin asks.
    await screen.findByRole('button', { name: 'Find bank accounts' });
    expect(discoverBankAccounts).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Find bank accounts' }));
    const picker = await screen.findByRole('combobox', { name: 'SimpleFin account' });
    await waitFor(() => expect(picker).toBeEnabled());
    const connect = screen.getByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled();
    await userEvent.click(picker);
    // One already linked to another Nuggets account says where, and can't be chosen.
    expect(await screen.findByRole('option', { name: /Linked elsewhere .*already linked to Old checking in Other ledger/ })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('option', { name: /Joint checking/ }));
    await userEvent.click(connect);
    await waitFor(() => expect(connectBank).toHaveBeenCalledWith('account-1', 'BANK-1'));
    // Linked: the section names the SimpleFin account, with automatic import on.
    expect(await screen.findByLabelText('SimpleFin account')).toHaveValue('BANK-1');
    expect(screen.getByRole('switch', { name: /Import automatically/ })).toBeChecked();
  });

  it('says why when the organization has no bank connection, without a toast', async () => {
    discoverBankAccounts.mockReset().mockRejectedValue(new Error('No SimpleFin connection for this organization.'));
    renderPage(BANK_TAB);
    await userEvent.click(await screen.findByRole('button', { name: 'Find bank accounts' }));
    expect(await screen.findByText(/No SimpleFin connection for this organization|bank connection didn’t answer/)).toBeInTheDocument();
    expect(discoverBankAccounts).toHaveBeenCalledTimes(1);
  });

  it('offers no Disconnect bank on an account with no bank connection', async () => {
    renderPage();
    await nameField();
    expect(screen.queryByRole('button', { name: 'Disconnect bank' })).not.toBeInTheDocument();
  });

  // Hiding and closing are flags saved by their own buttons: the account as it is stored
  // with that flag changed, not the edits waiting in the form above.
  it('closes the account once confirmed, as a flag, without the unsaved edits', async () => {
    renderPage();
    const nameInput = await nameField();
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Not saved yet');

    await userEvent.click(screen.getByRole('button', { name: 'Close account' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Close Checking?');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close account' }));

    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    const { uuid, formData } = updateAccount.mock.calls[0][0] as { uuid: string; formData: FormData };
    expect(uuid).toBe('account-1');
    expect(formData.get('is_active')).toBe('false');
    expect(formData.get('hide_account')).toBe('false');
    expect(formData.get('name')).toBe('Checking');
    // It stays on the page, which now offers to reopen it; the edit is still in the form.
    expect(navigate).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Reopen account' })).toBeInTheDocument();
    expect(nameInput).toHaveValue('Not saved yet');

    // Reopening asks nothing.
    await userEvent.click(screen.getByRole('button', { name: 'Reopen account' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(2));
    expect((updateAccount.mock.calls[1][0] as { formData: FormData }).formData.get('is_active')).toBe('true');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('hides the account once confirmed, and sends nothing when the confirmation is cancelled', async () => {
    renderPage();
    await nameField();
    await userEvent.click(screen.getByRole('button', { name: 'Hide account' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(updateAccount).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Hide account' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Hide account' }));
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
    const { formData } = updateAccount.mock.calls[0][0] as { formData: FormData };
    expect(formData.get('hide_account')).toBe('true');
    // Not the page's copy of the link: one saved elsewhere meanwhile stays.
    expect(formData.has('statements_url')).toBe(false);
    expect(formData.has('statement_instructions')).toBe(false);
    expect(formData.get('is_active')).toBe('true');
    expect(await screen.findByRole('button', { name: 'Show account' })).toBeInTheDocument();
  });

  it('blocks save when the name is cleared', async () => {
    renderPage();
    const nameInput = await nameField();
    await userEvent.clear(nameInput);
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    expect(await screen.findByText(/name is required/i)).toBeInTheDocument();
    expect(updateAccount).not.toHaveBeenCalled();
    // The blocked submit must surface feedback — the bug was a silent no-op (no toast).
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it('seeds a valid default for a null type instead of rendering blank and silently failing', async () => {
    // Legacy/drifted accounts can have a null `type`; the form schema requires it.
    // Without coalescing this seeded null, the Select renders blank and save is a
    // silent no-op. With the fix it seeds 'Asset' and saves normally.
    account.type = null as unknown as string;
    try {
      renderPage();
      await nameField();
      await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
      await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1));
      expect(updateAccount.mock.calls[0][0].formData.get('type')).toBe('Asset');
      expect(toast.error).not.toHaveBeenCalled();
    } finally {
      account.type = 'Asset';
    }
  });

  // An account with incomes can't become a liability; the server says how many, and
  // what to do. The page said only "Failed to update account".
  it("shows the server's reason when it refuses the change, and stays on the page", async () => {
    const reason =
      'This account has 2 incomes, and a liability account takes no income. Change them to a payment or an expense first (money paid toward a card or loan is a payment, a charge on it an expense), then make the account a liability.';
    updateAccount.mockImplementationOnce(() =>
      handleResponse(new Response(JSON.stringify({ error: reason, code: 'ACCOUNT_HAS_INCOME', incomeCount: 2 }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })),
    );
    renderPage();
    await nameField();
    await userEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(navigate).not.toHaveBeenCalled();
  });
});

// The image's checks were toasts, and took any image type the server then refused.
describe('EditAccountPage image', () => {
  it("says beside the image's button why a file wasn't taken", async () => {
    vi.mocked(toast.error).mockClear();
    const user = userEvent.setup({ applyAccept: false });
    renderPage();
    await nameField();
    const button = screen.getByRole('button', { name: 'Choose image' });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    // The file dialog offers the four types the server takes, as My Profile's does, not image/*.
    expect(input).toHaveAttribute('accept', 'image/jpeg,image/png,image/gif,image/webp');
    await user.upload(input, new File(['svg'], 'logo.svg', { type: 'image/svg+xml' }));
    expect(button).toHaveAccessibleDescription('Choose a JPEG, PNG, GIF or WebP image. JPEG, PNG, GIF or WebP, up to 5 MB.');
    const big = new File(['x'], 'logo.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 5 * 1024 * 1024 + 1 });
    await user.upload(input, big);
    expect(button).toHaveAccessibleDescription(/^Choose an image of 5 MB or less\./);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
