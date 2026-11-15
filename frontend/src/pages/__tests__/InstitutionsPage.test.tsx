import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import InstitutionsPage from '../InstitutionsPage';

const institutions = [
  { id: 1, uuid: 'inst-1', name: 'Example Bank', notes: 'A made-up bank', created_at: '2026-01-05T12:00:00.000Z', account_count: 2 },
  { id: 2, uuid: 'inst-2', name: 'Sample Brokerage', notes: null, created_at: '2026-02-05T12:00:00.000Z', account_count: 0 },
];
const deleteInstitution = vi.hoisted(() => vi.fn());
const listed = vi.hoisted(() => ({ institutions: [] as unknown[], error: null as Error | null }));
vi.mock('../../hooks/queries/referenceData', () => ({
  useInstitutionsQuery: () => ({ data: listed.error ? undefined : listed.institutions, isLoading: false, error: listed.error, refetch: vi.fn(), isRefetching: false }),
  useDeleteInstitutionMutation: () => ({ mutateAsync: deleteInstitution, isPending: false }),
}));
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Radix menus open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

beforeEach(() => {
  listed.institutions = institutions;
  listed.error = null;
  deleteInstitution.mockReset().mockResolvedValue({});
});

const renderPage = () => renderWithProviders(<Theme><InstitutionsPage /></Theme>);
const chooseDelete = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: `More for ${name}` }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
  return screen.findByRole('alertdialog');
};

describe('InstitutionsPage', () => {
  it('lists each institution as a link to its edit page, with its accounts', () => {
    renderPage();
    expect(screen.getByRole('link', { name: 'Example Bank' })).toHaveAttribute('href', '/settings/institutions/edit/inst-1');
    expect(screen.getByRole('link', { name: 'Edit Example Bank' })).toHaveAttribute('href', '/settings/institutions/edit/inst-1');
    expect(screen.getByRole('link', { name: '2 accounts at Example Bank' })).toHaveAttribute('href', '/accounts?institution=inst-1');
    expect(screen.getByRole('link', { name: 'Sample Brokerage' })).toBeInTheDocument();
  });

  it("shows an institution's logo before its name, its monogram when it has none, and never another site's image", () => {
    listed.institutions = [
      { ...institutions[0], institution_image: '/api/images/0190b0a0-0000-7000-8000-000000000001' },
      { ...institutions[1], institution_image: null },
      { id: 3, uuid: 'inst-3', name: 'Elsewhere Bank', notes: null, created_at: '2026-03-05T12:00:00.000Z', account_count: 0, institution_image: 'https://example.com/logo.png' },
    ];
    renderPage();
    const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });
    const logo = rowOf('Example Bank').querySelector('img');
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute('src', `${window.location.origin}/api/images/0190b0a0-0000-7000-8000-000000000001`);
    expect(rowOf('Sample Brokerage').querySelector('img')).toBeNull();
    expect(within(rowOf('Sample Brokerage')).getByText('SB')).toBeInTheDocument();
    expect(rowOf('Elsewhere Bank').querySelector('img')).toBeNull();
    expect(within(rowOf('Elsewhere Bank')).getByText('EB')).toBeInTheDocument();
  });

  it('narrows the list as the search is typed, by name or notes', async () => {
    renderPage();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search institutions' }), 'made-up');
    expect(screen.getByRole('link', { name: 'Example Bank' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sample Brokerage' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search institutions' }), ' nothing');
    expect(screen.getByText('No institutions match')).toBeInTheDocument();
  });

  it("doesn't delete an institution accounts belong to, and says why", async () => {
    renderPage();
    const dialog = await chooseDelete('Example Bank');
    expect(within(dialog).getByText("This institution can't be deleted")).toBeInTheDocument();
    expect(within(dialog).getByText(/2 accounts belong to "Example Bank"/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'View accounts' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(deleteInstitution).not.toHaveBeenCalled();
  });

  it('deletes an institution without accounts once confirmed', async () => {
    renderPage();
    const dialog = await chooseDelete('Sample Brokerage');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete institution' }));
    await waitFor(() => expect(deleteInstitution).toHaveBeenCalledWith('inst-2'));
  });

  it("shows the server's reason when a delete is refused", async () => {
    deleteInstitution.mockRejectedValue(new Error('Institution is in use by another record'));
    renderPage();
    const dialog = await chooseDelete('Sample Brokerage');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete institution' }));
    expect(await screen.findByText('Unable to delete institution')).toBeInTheDocument();
    expect(screen.getByText('Institution is in use by another record')).toBeInTheDocument();
  });

  it('pages the table past 25 institutions, and not before', async () => {
    renderPage();
    expect(screen.queryByRole('navigation', { name: /pagination/i })).not.toBeInTheDocument();
    listed.institutions = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1, uuid: `inst-${i + 1}`, name: `Sample Institution ${String(i + 1).padStart(2, '0')}`, notes: null, created_at: '2026-01-05T12:00:00.000Z', account_count: 0,
    }));
    renderPage();
    expect(screen.getByRole('link', { name: 'Sample Institution 25' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sample Institution 26' })).not.toBeInTheDocument();
  });

  it('says the list failed to load, with a retry, when it did', () => {
    listed.error = new Error('boom');
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: "Institutions didn't load" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
