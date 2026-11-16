import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import EditInstitutionPage from '../EditInstitutionPage';

const mutateAsync = vi.fn().mockResolvedValue({});
const uploadLogo = vi.fn().mockResolvedValue({});
const removeLogo = vi.fn().mockResolvedValue({});
// One object, as the query keeps it between renders (the form is seeded when it changes).
const institution = { uuid: 'inst-1', name: 'Old Bank', notes: 'old notes', institution_image: null as string | null };
const SAVED_LOGO = '/api/images/0190b0a0-0000-7000-8000-000000000002';
const ledger = vi.hoisted(() => ({
  institutions: [] as { uuid: string; name: string }[],
  accounts: [] as { uuid: string; name: string; account_type: string; institution_uuid: string | null; close_account: boolean; hide_account: boolean }[],
}));
vi.mock('../../hooks/queries/referenceData', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries/referenceData')>();
  return {
    ...actual,
    useInstitutionQuery: () => ({ data: institution, isLoading: false, error: null }),
    useInstitutionsQuery: () => ({ data: ledger.institutions }),
    useUpdateInstitutionMutation: () => ({ mutateAsync, isPending: false }),
    useUploadInstitutionLogoMutation: () => ({ mutateAsync: uploadLogo, isPending: false }),
    useDeleteInstitutionLogoMutation: () => ({ mutateAsync: removeLogo, isPending: false }),
  };
});
vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return { ...actual, useAccountsQuery: () => ({ data: ledger.accounts, isLoading: false, isError: false }) };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ uuid: 'inst-1' }) };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const renderPage = () => renderWithProviders(<Theme><EditInstitutionPage /></Theme>);

describe('EditInstitutionPage (react-hook-form)', () => {
  beforeEach(() => {
    mutateAsync.mockClear();
    uploadLogo.mockClear();
    removeLogo.mockClear();
    navigate.mockClear();
    institution.institution_image = null;
    ledger.institutions = [];
    ledger.accounts = [];
  });

  it('seeds the form from the loaded institution and saves edits', async () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Old Bank' })).toBeInTheDocument();
    const nameInput = await screen.findByDisplayValue('Old Bank');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'New Bank');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync).toHaveBeenCalledWith({ uuid: 'inst-1', data: { name: 'New Bank', notes: 'old notes' } });
    expect(navigate).toHaveBeenCalledWith('/settings/institutions');
  });

  it('does not warn of its own name, but of another institution’s', async () => {
    ledger.institutions = [{ uuid: 'inst-1', name: 'Old Bank' }, { uuid: 'inst-2', name: 'Other Bank' }];
    renderPage();
    const nameInput = await screen.findByDisplayValue('Old Bank');
    expect(nameInput).not.toHaveAccessibleDescription();
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'other bank');
    expect(nameInput).toHaveAccessibleDescription(/already has an institution named Other Bank/);
  });

  it('lists the accounts held at it, each a link to its page', () => {
    ledger.accounts = [
      { uuid: 'acct-1', name: 'Everyday', account_type: 'checking', institution_uuid: 'inst-1', close_account: false, hide_account: false },
      { uuid: 'acct-2', name: 'Old Card', account_type: 'credit_card', institution_uuid: 'inst-1', close_account: true, hide_account: true },
      { uuid: 'acct-3', name: 'Elsewhere', account_type: 'savings', institution_uuid: 'inst-2', close_account: false, hide_account: false },
    ];
    renderPage();
    const section = screen.getByRole('region', { name: 'Accounts at this institution' });
    expect(within(section).getByText('2 accounts')).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: 'Everyday' })).toHaveAttribute('href', '/accounts/acct-1');
    expect(within(section).getByRole('link', { name: 'Old Card' })).toHaveAttribute('href', '/accounts/acct-2');
    expect(within(section).getByText('Closed')).toBeInTheDocument();
    expect(within(section).queryByText('Elsewhere')).toBeNull();
  });

  it('says so when no account is held at it', () => {
    renderPage();
    const section = screen.getByRole('region', { name: 'Accounts at this institution' });
    expect(within(section).getByText('No accounts yet')).toBeInTheDocument();
    expect(within(section).queryByRole('link')).toBeNull();
  });
  it('shows the saved logo, and removes it when Remove logo is saved', async () => {
    institution.institution_image = SAVED_LOGO;
    renderPage();
    expect(screen.getByRole('img', { name: 'Current logo' })).toHaveAttribute('src', `${window.location.origin}${SAVED_LOGO}`);
    await userEvent.click(screen.getByRole('button', { name: 'Remove logo' }));
    expect(screen.getByText('The logo is removed when you save.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Current logo' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(removeLogo).toHaveBeenCalledWith('inst-1'));
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(uploadLogo).not.toHaveBeenCalled();
  });

  it('keeps the saved logo when the removal is taken back, and changes nothing about it on save', async () => {
    institution.institution_image = SAVED_LOGO;
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Remove logo' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByRole('img', { name: 'Current logo' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(removeLogo).not.toHaveBeenCalled();
    expect(uploadLogo).not.toHaveBeenCalled();
  });

  it('uploads a new logo chosen in place of the saved one', async () => {
    institution.institution_image = SAVED_LOGO;
    const { container } = renderPage();
    const logo = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'new.jpg', { type: 'image/jpeg' });
    await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, logo);
    expect(await screen.findByRole('img', { name: 'Chosen logo' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(uploadLogo).toHaveBeenCalledWith({ uuid: 'inst-1', logo }));
    expect(removeLogo).not.toHaveBeenCalled();
  });
});
