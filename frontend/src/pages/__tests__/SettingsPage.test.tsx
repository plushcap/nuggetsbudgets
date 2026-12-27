import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import SettingsPage from '../SettingsPage';

/**
 * The Settings page itself (/settings): a card for each settings page the person may open, in
 * the menu's four groups, under the menu's names. Who sees which card is SettingsAccess.test.tsx's
 * to check; this file checks what the cards say and show.
 */

const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));

// What each status card's query has: undefined is "not loaded" (or failed).
const status = vi.hoisted(() => ({
  tokens: undefined as { expiresAt: string }[] | undefined,
  sync: undefined as Record<string, unknown> | null | undefined,
  backups: undefined as { runs: Record<string, unknown>[] } | undefined,
  asked: [] as string[],
}));
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/queries')>()),
  useMcpTokensQuery: () => (status.asked.push('tokens'), { data: status.tokens }),
  useLatestImportSyncQuery: () => (status.asked.push('sync'), { data: status.sync }),
  useBackupRunsQuery: () => (status.asked.push('backups'), { data: status.backups }),
}));

const ledger = { uuid: 'ledger-1', name: 'Home', organizationUuid: 'org-1', organizationName: 'Family' };
const deploymentAdmin = {
  user: { id: 1, email: 'someone@example.com' },
  loading: false,
  membershipLoading: false,
  activeTenant: ledger,
  activeOrganization: { uuid: 'org-1', name: 'Family' },
  tenants: [{ ...ledger, status: 'active', role: 'admin', isActiveTenant: true }],
  organizations: [],
  tenantRole: 'admin',
  orgRole: 'admin',
  isDeploymentAdmin: true,
};
const member = { ...deploymentAdmin, tenantRole: 'member', orgRole: 'member', isDeploymentAdmin: false };

const show = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/*" element={<SettingsPage />} />
      </Routes>
    </Theme>,
    { route: '/settings' },
  );

const group = (name: string) => screen.getByRole('region', { name });
const cardNames = (name: string) => within(group(name)).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
/** The card a settings page's link sits in, and the 3px line along its top. */
const cardOf = (name: string) => screen.getByRole('link', { name }).closest('.rt-Card') as HTMLElement;
const edgeOf = (name: string) => cardOf(name).querySelector('[aria-hidden="true"]') as HTMLElement;

describe('The Settings page', () => {
  beforeEach(() => {
    auth.current = deploymentAdmin;
    Object.assign(status, { tokens: undefined, sync: undefined, backups: undefined, asked: [] });
  });

  it('has one h1 and the four groups, each named for whose data it holds', () => {
    show();
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Settings']);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'You',
      'This ledger · Home',
      'Organization · Family',
      'Deployment · admins only',
    ]);
  });

  it("names each card as the settings menu does, in the menu's order", () => {
    show();
    expect(cardNames('You')).toEqual(['Profile', 'MCP access']);
    expect(cardNames('This ledger · Home')).toEqual([
      'Ledger & members', 'General', 'Notifications', 'Bank connection', 'Merchants', 'Categories', 'Paycheck categories',
      'Institutions', 'Household people', 'Employers', 'Activity types', 'Budget matching', 'Tag rules', 'Category rules', 'Budget periods', 'Export', 'Data management', 'Net worth rebuild',
    ]);
    expect(cardNames('Organization · Family')).toEqual(['Organization', 'Price sync']);
    // Test data is a development build's page; the tests run as one.
    expect(cardNames('Deployment · admins only')).toEqual(['Organizations', 'Users', 'Email delivery', 'Backups', 'Diagnostics', 'Test data']);
  });

  it('makes each card one link to its page, described by its line', () => {
    show();
    const link = screen.getByRole('link', { name: 'Email delivery' });
    expect(link).toHaveAttribute('href', '/settings/notifications');
    expect(link).toHaveAccessibleDescription('SMTP and the email queue');
    expect(screen.getByRole('link', { name: 'Diagnostics' })).toHaveAttribute('href', '/settings/utilities');
    expect(screen.getByRole('link', { name: 'Profile' })).toHaveAttribute('href', '/profile');
    // One link a card, and nothing else on the page to follow.
    expect(screen.getAllByRole('link')).toHaveLength(screen.getAllByRole('heading', { level: 3 }).length);
  });

  it('gives a page that deletes data a red top edge, and the others a gold one', () => {
    show();
    expect(edgeOf('Data management')).toHaveClass('bg-[var(--red-10)]');
    expect(edgeOf('Test data')).toHaveClass('bg-[var(--red-10)]');
    for (const name of ['Profile', 'General', 'Export', 'Organization', 'Backups']) {
      expect(edgeOf(name)).toHaveClass('bg-[var(--accent-9)]');
    }
  });

  /** A card's status line: the words beside its dot (StatusDot's), or null for none. */
  const statusOf = (name: string) => cardOf(name).querySelector('[data-tone]')?.parentElement ?? null;
  const toneOf = (name: string) => cardOf(name).querySelector('[data-tone]')?.getAttribute('data-tone');
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  it('shows no status while none has loaded, or when one could not be', () => {
    show();
    expect(document.querySelector('[data-tone]')).toBeNull();
    // The cards are there all the same, and still lead to their pages.
    expect(screen.getByRole('link', { name: 'Backups' })).toHaveAttribute('href', '/settings/backup');
  });

  it('says how many MCP tokens still work and when the first to stop soon stops, and nothing for none', () => {
    status.tokens = [{ expiresAt: daysFromNow(6.5) }, { expiresAt: daysFromNow(80) }];
    const { unmount } = show();
    expect(statusOf('MCP access')).toHaveTextContent('2 active tokens · 1 expires in 7 days');
    expect(toneOf('MCP access')).toBe('amber');
    unmount();

    status.tokens = [];
    show();
    expect(statusOf('MCP access')).toBeNull();
  });

  it("says when the ledger's newest sync was, toned by how it went", () => {
    status.sync = { sync_status: 'failed', sync_start_time: hoursAgo(2.2), sync_end_time: hoursAgo(2), created_at: hoursAgo(2.2) };
    const { unmount } = show();
    expect(statusOf('Bank connection')).toHaveTextContent('Last sync 2 hours ago · failed');
    expect(toneOf('Bank connection')).toBe('red');
    unmount();

    status.sync = { sync_status: 'completed', sync_start_time: hoursAgo(0.6), sync_end_time: hoursAgo(0.5), created_at: hoursAgo(0.6) };
    show();
    expect(statusOf('Bank connection')).toHaveTextContent('Last sync 30 minutes ago');
    expect(toneOf('Bank connection')).toBe('green');
  });

  it('shows nothing on Bank connection for a ledger that has never imported', () => {
    status.sync = null;
    show();
    expect(statusOf('Bank connection')).toBeNull();
  });

  it('says when the newest backup was made and that it passed a verify, or that it failed', () => {
    status.backups = { runs: [{ outcome: 'succeeded', finishedAt: hoursAgo(26), passedVerifyAt: hoursAgo(20), verifyOutcome: 'passed' }] };
    const { unmount } = show();
    const day = new Date(hoursAgo(26)).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      ...(new Date(hoursAgo(26)).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    });
    expect(statusOf('Backups')).toHaveTextContent(`Last backup ${day} · verified`);
    expect(toneOf('Backups')).toBe('green');
    unmount();

    status.backups = { runs: [{ outcome: 'failed', finishedAt: hoursAgo(3) }, { outcome: 'succeeded', finishedAt: hoursAgo(30) }] };
    show();
    expect(statusOf('Backups')).toHaveTextContent('Last backup failed · 3 hours ago');
    expect(toneOf('Backups')).toBe('red');
  });

  it('says how long it has been since the last backup once that is too long', () => {
    status.backups = { runs: [{ outcome: 'succeeded', finishedAt: hoursAgo(9 * 24 + 1) }] };
    show();
    expect(statusOf('Backups')).toHaveTextContent('No backup in 9 days');
    expect(toneOf('Backups')).toBe('amber');
  });

  it("asks only for the status of cards the person sees: a member's page asks for neither the import nor the backups", () => {
    auth.current = member;
    status.tokens = [{ expiresAt: daysFromNow(60) }];
    show();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['You']);
    expect(statusOf('MCP access')).toHaveTextContent('1 active token');
    expect(new Set(status.asked)).toEqual(new Set(['tokens']));
  });
});
