import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { UNREADABLE_AMOUNT_MESSAGE } from '../../components/forms/optionalAmount';
import AddAccountPage from '../AddAccountPage';

const renderPage = () => renderWithProviders(<Theme><AddAccountPage /></Theme>);

// Capture what the create mutation receives.
const mutateAsync = vi.fn().mockResolvedValue({ uuid: 'new-account' });
vi.mock('../../hooks/queries', () => ({
  useInstitutionsQuery: () => ({ data: [], isLoading: false }),
  useCreateAccountWithImageMutation: () => ({ mutateAsync, isPending: false }),
}));

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Radix Select uses pointer capture and scrollIntoView, which jsdom doesn't implement.
Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

describe('AddAccountPage (react-hook-form)', () => {
  beforeEach(() => {
    mutateAsync.mockClear();
    navigate.mockClear();
  });

  it('blocks submit and shows a validation error when the name is empty', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    // The shared accountCreateSchema's name message is surfaced.
    expect(await screen.findByText(/name is required/i)).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('submits a FormData payload with the entered + default values', async () => {
    renderPage();

    await userEvent.type(screen.getByLabelText(/^Name/), 'My Checking');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const fd = mutateAsync.mock.calls[0][0] as FormData;
    expect(fd.get('name')).toBe('My Checking');
    expect(fd.get('type')).toBe('Asset');
    expect(fd.get('account_type')).toBe('checking');
    expect(fd.get('account_group')).toBe('cash');
    // close_account defaults false -> is_active true
    expect(fd.get('is_active')).toBe('true');
    expect(fd.get('hide_account')).toBe('false');
    // On to the new account's page, marked as just created (it offers the next step there).
    expect(navigate).toHaveBeenCalledWith('/accounts/new-account', { state: { created: true } });
  });

  // One "Type" picker stands for the class, the account type and the group.
  it.each([
    ['Savings', 'Asset', 'savings', 'cash'],
    ['Investment', 'Asset', 'investment', 'investments'],
    ['Credit card', 'Liability', 'credit_card', 'credit_cards'],
    ['Line of credit', 'Liability', 'line_of_credit', 'loans'],
    ['Mortgage', 'Liability', 'mortgage', 'loans'],
    ['Other asset', 'Asset', 'other', 'cash'],
    ['Other liability', 'Liability', 'other', 'loans'],
  ])('sends the class, type and group of the Type chosen: %s', async (label, type, accountType, group) => {
    renderPage();
    expect(screen.queryByRole('combobox', { name: /Category/ })).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Name/), 'An account');
    await userEvent.click(screen.getByRole('combobox', { name: /^Type/ }));
    await userEvent.click(await screen.findByRole('option', { name: label }));
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const fd = mutateAsync.mock.calls[0][0] as FormData;
    expect(fd.get('type')).toBe(type);
    expect(fd.get('account_type')).toBe(accountType);
    expect(fd.get('account_group')).toBe(group);
  });

  it('files the account under another group when one is chosen under "More", and keeps it as the type changes', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/^Name/), 'Rainy day');
    await userEvent.click(screen.getByRole('combobox', { name: /^Type/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'Savings' }));
    await userEvent.click(screen.getByRole('button', { name: /More \(optional\)/ }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Group' }));
    // Today's groups, the credit-card one once, and not 'other', which an update would move.
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Cash', 'Credit Cards', 'Investments', 'Loans']);
    await userEvent.click(screen.getByRole('option', { name: 'Investments' }));
    await userEvent.click(screen.getByRole('combobox', { name: /^Type/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'Business' }));
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const fd = mutateAsync.mock.calls[0][0] as FormData;
    expect(fd.get('type')).toBe('Asset');
    expect(fd.get('account_type')).toBe('business');
    expect(fd.get('account_group')).toBe('investments');
  });

  it('refuses an opening balance it can\'t read, beside the field, and sends nothing', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/^Name/), 'My Checking');
    const box = screen.getByLabelText(/opening balance/i);
    await userEvent.type(box, '1,2oo');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));
    expect(await screen.findByText(UNREADABLE_AMOUNT_MESSAGE)).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveFocus());
    expect(mutateAsync).not.toHaveBeenCalled();

    await userEvent.clear(box);
    await userEvent.type(box, '1,200');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect((mutateAsync.mock.calls[0][0] as FormData).get('initial_balance')).toBe('1200');
  });
});

// The add form asks for what POST /accounts keeps; the rest of it is folded under "More".
describe('AddAccountPage sections', () => {
  it('folds the rarely used fields under "More", and sends what is set there', async () => {
    mutateAsync.mockClear();
    renderPage();
    const more = screen.getByRole('button', { name: /More \(optional\)/ });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    // Folded, its fields stay in the form (their values are sent) but out of sight.
    expect(screen.getByLabelText('Account number')).not.toBeVisible();

    await userEvent.click(more);
    expect(screen.getByLabelText('Account number')).toBeVisible();
    await userEvent.type(screen.getByLabelText('Account number'), '4321');
    await userEvent.click(screen.getByRole('switch', { name: /Exclude from net worth/ }));
    await userEvent.type(screen.getByLabelText(/^Name/), 'My Checking');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const fd = mutateAsync.mock.calls[0][0] as FormData;
    expect(fd.get('account_number')).toBe('4321');
    expect(fd.get('exclude_account_balance')).toBe('true');
  });

  // POST /accounts keeps no subtype, sort order or month-end rule: the edit form has them.
  it('leaves out the fields only an update keeps', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: /More \(optional\)/ }));
    expect(screen.queryByLabelText('Subtype')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Sort order')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /Zero balance at month-end/ })).not.toBeInTheDocument();
  });
});

// The image's checks were toasts, and took any image type the server then refused; they
// show beside its button, read with it, by the server's types, names and size.
describe('AddAccountPage image', () => {
  it("says beside the image's button why a file wasn't taken, and sends the next one", async () => {
    mutateAsync.mockClear();
    const { toast } = await import('react-hot-toast');
    vi.mocked(toast.error).mockClear();
    const user = userEvent.setup({ applyAccept: false });
    renderPage();
    // The photo is one of the rarely used fields, folded under "More".
    await user.click(screen.getByRole('button', { name: /More \(optional\)/ }));
    const button = screen.getByRole('button', { name: 'Choose image' });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    // The file dialog offers the four types the server takes, as My Profile's does, not image/*.
    expect(input).toHaveAttribute('accept', 'image/jpeg,image/png,image/gif,image/webp');
    const hint = 'JPEG, PNG, GIF or WebP, up to 5 MB.';
    await user.upload(input, new File(['svg'], 'logo.svg', { type: 'image/svg+xml' }));
    expect(button).toHaveAccessibleDescription(`Choose a JPEG, PNG, GIF or WebP image. ${hint}`);
    await user.upload(input, new File(['jpg'], 'logo.jfif', { type: 'image/jpeg' }));
    expect(button).toHaveAccessibleDescription(/^A picture named \.jfif isn't taken/);
    expect(toast.error).not.toHaveBeenCalled();

    await user.upload(input, new File(['png'], 'logo.png', { type: 'image/png' }));
    expect(screen.queryByText(/isn't taken/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Name/), 'My Checking');
    await user.click(screen.getByRole('button', { name: /create account/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(JSON.stringify([...(mutateAsync.mock.calls[0][0] as FormData).values()].map((v) => (v instanceof File ? v.name : v)))).toContain('logo.png');
  });
});
