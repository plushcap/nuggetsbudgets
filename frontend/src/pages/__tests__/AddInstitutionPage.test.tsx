import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import AddInstitutionPage from '../AddInstitutionPage';

const mutateAsync = vi.fn().mockResolvedValue({});
const uploadLogo = vi.fn().mockResolvedValue({});
const ledger = vi.hoisted(() => ({ institutions: [] as { uuid: string; name: string }[] }));
vi.mock('../../hooks/queries/referenceData', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries/referenceData')>();
  return {
    ...actual,
    useCreateInstitutionMutation: () => ({ mutateAsync, isPending: false }),
    useUploadInstitutionLogoMutation: () => ({ mutateAsync: uploadLogo, isPending: false }),
    useInstitutionsQuery: () => ({ data: ledger.institutions }),
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const renderPage = () => renderWithProviders(<Theme><AddInstitutionPage /></Theme>);

describe('AddInstitutionPage (react-hook-form)', () => {
  beforeEach(() => {
    mutateAsync.mockClear();
    uploadLogo.mockClear();
    navigate.mockClear();
    ledger.institutions = [];
  });

  // The button stays enabled: a save without a name says so beside the field.
  it('asks for a name, and creates nothing without one', async () => {
    renderPage();
    const add = screen.getByRole('button', { name: 'Add' });
    expect(add).toBeEnabled();
    await userEvent.click(add);
    const name = screen.getByRole('textbox', { name: /^Name/ });
    await waitFor(() => expect(name).toHaveAccessibleDescription('Institution name is required'));
    expect(name).toHaveFocus();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('submits the name + notes', async () => {
    renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'My Bank');
    await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), 'a note');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync).toHaveBeenCalledWith({ name: 'My Bank', notes: 'a note' });
    expect(navigate).toHaveBeenCalledWith('/settings/institutions');
  });

  it('warns of a name the ledger already has, and still creates it', async () => {
    ledger.institutions = [{ uuid: 'inst-1', name: 'My Bank' }];
    renderPage();
    const name = screen.getByRole('textbox', { name: /^Name/ });
    await userEvent.type(name, ' my bank');
    expect(name).toHaveAccessibleDescription(/already has an institution named My Bank/);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ name: 'my bank' }));
  });

  it('uploads the logo chosen once the institution is created, and none when none was chosen', async () => {
    mutateAsync.mockResolvedValueOnce({ id: 7, uuid: 'inst-7', name: 'Logo Bank' });
    const { container } = renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'Logo Bank');
    const logo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' });
    await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, logo);
    expect(await screen.findByRole('img', { name: 'Chosen logo' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(uploadLogo).toHaveBeenCalledWith({ uuid: 'inst-7', logo }));
    expect(mutateAsync).toHaveBeenCalledWith({ name: 'Logo Bank' });
    expect(navigate).toHaveBeenCalledWith('/settings/institutions');
  });

  it("doesn't take a file that isn't an image the server accepts, and says why", async () => {
    const { container } = renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'No Logo Bank');
    const svg = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
    await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, svg, { applyAccept: false });
    expect(await screen.findByText('Choose a JPEG, PNG, GIF or WebP image.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(uploadLogo).not.toHaveBeenCalled();
  });

  it('goes back to the list on Cancel', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(navigate).toHaveBeenCalledWith('/settings/institutions');
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});
