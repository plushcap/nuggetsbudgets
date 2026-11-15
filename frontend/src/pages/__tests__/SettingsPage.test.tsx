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
  tokens: undefined as unknown[] | undefined,
  sync: undefined as { sync_status: string; sync_end_time: string | null } | null | undefined,
  backups: undefined as { runs: { outcome: string; finishedAt: string }[] } | undefined,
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

/** An instant on this day, and one on a day of another year, wherever the test runs. */
const earlierToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 1).toISOString();
};
const LONG_AGO = '2020-03-15T12:00:00.000Z';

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
      'Ledger & members', 'General', 'Notifications', 'Bank connection', 'Merchants', 'Budget categories',
      'Institutions', 'Budget matching', 'Budget periods', 'Export', 'Data management', 'Net worth rebuild',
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

  it('shows no status while none has loaded, or when one could not be', () => {
    show();
    expect(document.querySelector('.rt-Badge')).toBeNull();
  });

  it('says how many MCP tokens still work, and nothing for none', () => {
    status.tokens = [{}, {}];
    const { unmount } = show();
    expect(within(cardOf('MCP access')).getByText('2 active')).toBeInTheDocument();
    unmount();

    status.tokens = [];
    show();
    expect(cardOf('MCP access').querySelector('.rt-Badge')).toBeNull();
  });

  it("says when the ledger's newest import finished: the time today, else the day", () => {
    const today = earlierToday();
    status.sync = { sync_status: 'completed', sync_end_time: today };
    const { unmount } = show();
    const time = new Date(today).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    expect(within(cardOf('Bank connection')).getByText(`Synced ${time}`)).toBeInTheDocument();
    unmount();

    status.sync = { sync_status: 'partial', sync_end_time: LONG_AGO };
    show();
    const day = new Date(LONG_AGO).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    expect(within(cardOf('Bank connection')).getByText(`Synced ${day}`)).toBeInTheDocument();
  });

  it.each([
    ['failed', 'Sync failed'],
    ['started', null],
  ] as const)('for a newest import that %s shows %s', (sync_status, badge) => {
    status.sync = { sync_status, sync_end_time: sync_status === 'failed' ? LONG_AGO : null };
    show();
    const shown = cardOf('Bank connection').querySelector('.rt-Badge');
    if (badge) expect(shown).toHaveTextContent(badge);
    else expect(shown).toBeNull();
  });

  it('shows nothing on Bank connection for a ledger that has never imported', () => {
    status.sync = null;
    show();
    expect(cardOf('Bank connection').querySelector('.rt-Badge')).toBeNull();
  });

  it('says when the newest backup that succeeded was made, passing over a failed one', () => {
    status.backups = { runs: [{ outcome: 'failed', finishedAt: earlierToday() }, { outcome: 'succeeded', finishedAt: LONG_AGO }] };
    const { unmount } = show();
    const day = new Date(LONG_AGO).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    expect(within(cardOf('Backups')).getByText(`Last: ${day}`)).toBeInTheDocument();
    unmount();

    status.backups = { runs: [{ outcome: 'succeeded', finishedAt: earlierToday() }] };
    show();
    expect(within(cardOf('Backups')).getByText('Last: today')).toBeInTheDocument();
  });

  it('shows nothing on Backups when no backup has succeeded', () => {
    status.backups = { runs: [{ outcome: 'failed', finishedAt: LONG_AGO }] };
    show();
    expect(cardOf('Backups').querySelector('.rt-Badge')).toBeNull();
  });

  it("asks only for the status of cards the person sees: a member's page asks for neither the import nor the backups", () => {
    auth.current = member;
    status.tokens = [{}];
    show();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['You']);
    expect(within(cardOf('MCP access')).getByText('1 active')).toBeInTheDocument();
    expect(new Set(status.asked)).toEqual(new Set(['tokens']));
  });
});
