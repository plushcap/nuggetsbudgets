import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Routes, Route, useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { budgetPeriod } from '../../test/fixtures';
import FlexLayout, { DESKTOP_QUERY, ROOMY_HEADER_QUERY } from '../FlexLayout';
import { SETTINGS_MENU_QUERY } from '../shell/SettingsLayout';
import { useBreadcrumb, useHideGlobalSearch } from '../shell/pageChrome';
import { BOTTOM_TAB_HREFS, NAV_ITEMS } from '../navigation';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { useBudgetPeriodsQuery } from '../../hooks/queries';
import { useBudgetPeriodSelection } from '../../hooks/useBudgetPeriodSelection';
import { EMPTY_LIST } from '../../utils/emptyList';
import { ROUTE_FOCUS_TIMEOUT_MS } from '../../hooks/useRouteFocus';

const switchTenant = vi.hoisted(() => vi.fn());
const logout = vi.hoisted(() => vi.fn());
// The ledger's money gate waits for its settings (LedgerMoneyFormat.test.tsx); this test serves
// none, so its pages render as a USD ledger's would.
vi.mock('../LedgerMoneyFormat', () => ({ default: ({ children }: { children: import('react').ReactNode }) => children }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { first_name: 'Alex', last_name: 'Doe', email: 'alex@example.com', profile_image: null },
    logout,
    tenants: [
      { uuid: 't1', name: 'Household', organizationUuid: 'o1', organizationName: 'Doe family', isActiveTenant: true },
      { uuid: 't2', name: 'Holiday fund', organizationUuid: 'o1', organizationName: 'Doe family', isActiveTenant: false },
    ],
    activeTenant: { uuid: 't1', name: 'Household', organizationUuid: 'o1', organizationName: 'Doe family' },
    activeOrganization: { uuid: 'o1', name: 'Doe family' },
    organizations: [{ uuid: 'o1', name: 'Doe family', status: 'active', role: 'member' }],
    tenantRole: 'admin',
    orgRole: 'member',
    isDeploymentAdmin: false,
    switchTenant,
    loading: false,
    membershipLoading: false,
  }),
}));
vi.mock('../../hooks/queries/conversations', () => ({
  useConversationCountsQuery: () => ({ data: { open: 5, waiting: 2 } }),
}));

type Screen = 'phone' | 'desktop' | 'roomy' | 'widest';
/** Answers the shell's width queries: a phone, a desktop, one with a roomy header, one with room for the settings menu. */
const setScreen = (size: Screen) => {
  const matching: Record<Screen, string[]> = {
    phone: [],
    desktop: [DESKTOP_QUERY],
    roomy: [DESKTOP_QUERY, ROOMY_HEADER_QUERY],
    widest: [DESKTOP_QUERY, ROOMY_HEADER_QUERY, SETTINGS_MENU_QUERY],
  };
  window.matchMedia = ((query: string) => ({
    matches: matching[size].includes(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
};

const Page = ({ title }: { title: string }) => <h1>{title}</h1>;

/** A page that shows a budget period, as the Budget page does: it names the one selected. */
const PeriodPage = ({ title }: { title: string }) => {
  const { data: periods = EMPTY_LIST } = useBudgetPeriodsQuery();
  const { currentPeriod } = useBudgetPeriodSelection(periods);
  return (
    <>
      <h1>{title}</h1>
      <p data-testid="page-period">{currentPeriod?.name ?? 'none'}</p>
    </>
  );
};

/** A page below a menu entry that names its parents, and has a search box of its own. */
const TagPage = () => {
  useBreadcrumb([{ label: 'Spending', to: '/tags/parent' }]);
  useHideGlobalSearch();
  return <h1>Groceries</h1>;
};

const Address = () => {
  const { pathname, search } = useLocation();
  return <p data-testid="address">{pathname + search}</p>;
};

const renderShell = (route: string) =>
  renderWithProviders(
    <ThemeProvider>
    <Theme>
      <FlexLayout>
        <Address />
        <Routes>
          <Route path="/dashboard" element={<Page title="Dashboard" />} />
          <Route path="/accounts" element={<Page title="Accounts" />} />
          <Route path="/accounts/:uuid" element={<Page title="Everyday checking" />} />
          <Route path="/tasks" element={<Page title="Tasks" />} />
          <Route path="/goals" element={<h1 data-page-name="Goals">Four goals, one nearly there</h1>} />
          <Route path="/transactions" element={<Page title="All Transactions" />} />
          <Route path="/budgets" element={<PeriodPage title="Budget Plan" />} />
          <Route path="/reports/spending" element={<PeriodPage title="Spending" />} />
          <Route path="/tags/:uuid" element={<TagPage />} />
          <Route path="/settings/general" element={<Page title="General Settings" />} />
          <Route path="/profile" element={<Page title="Your profile" />} />
          <Route path="*" element={<p>No heading here</p>} />
        </Routes>
      </FlexLayout>
    </Theme>
    </ThemeProvider>,
    { route }
  );

const crumbs = () =>
  within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getAllByRole('listitem').map((item) => item.textContent?.replace('/', '').trim());

describe('FlexLayout (the app shell)', () => {
  const originalMatchMedia = window.matchMedia;
  beforeEach(() => {
    document.title = 'Nuggets';
    mockApi({
      'GET /budgets/periods': [budgetPeriod(2026, 9), budgetPeriod(2026, 10), budgetPeriod(2026, 11)],
      'GET /settings/general': [],
    });
  });
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  describe('on a wide screen', () => {
    beforeEach(() => setScreen('roomy'));

    it('has a banner, a named main menu and a main region, and the skip link comes first', async () => {
      renderShell('/dashboard');
      expect(screen.getByRole('banner')).toBeInTheDocument();
      expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
      expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');

      await userEvent.tab();
      expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveFocus();
    });

    it('the skip link moves the focus into the page', async () => {
      renderShell('/dashboard');
      await userEvent.tab();
      await userEvent.keyboard('{Enter}');
      expect(screen.getByRole('main')).toHaveFocus();
    });

    it('lists the menu in its four groups, in order, with the count and Investments marked Beta', () => {
      renderShell('/accounts');
      const menu = screen.getByRole('navigation', { name: 'Main' });
      const group = (name: string) =>
        within(within(menu).getByRole('list', { name })).getAllByRole('link').map((link) => link.textContent?.trim());
      expect(within(menu).getAllByRole('list').map((list) => list.getAttribute('aria-labelledby')).length).toBe(4);
      expect(group('Overview')).toEqual(['Home', 'Tasks', 'Agent Chat 2']);
      expect(group('Planning')).toEqual(['Budgets', 'Goals', 'Loans', 'Bills', 'Retirement', 'Close-Out']);
      expect(group('Ledger')).toEqual(['Accounts', 'Investments Beta', 'Transactions', 'Orders', 'Pay & Taxes', 'Documents', 'Tags']);
      expect(group('Insights')).toEqual(['Reports']);
    });

    it('marks the current page, and the section of a page inside one, with aria-current', () => {
      const { unmount } = renderShell('/accounts');
      const menu = screen.getByRole('navigation', { name: 'Main' });
      expect(within(menu).getByRole('link', { name: 'Accounts' })).toHaveAttribute('aria-current', 'page');
      expect(within(menu).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
      unmount();

      renderShell('/accounts/abc');
      expect(
        within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Accounts' })
      ).toHaveAttribute('aria-current', 'true');
    });

    it('always shows the menu: there is no button to hide it, and no tab bar', () => {
      renderShell('/dashboard');
      expect(screen.queryByRole('button', { name: 'Main menu' })).not.toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Shortcuts' })).not.toBeInTheDocument();
    });

    it('names the activity count it shows', () => {
      renderShell('/dashboard');
      expect(screen.getByRole('link', { name: 'Agent Chat, 2 waiting' })).toBeInTheDocument();
    });

    it('after following a menu link, focuses the new page’s heading and names the page', async () => {
      renderShell('/dashboard');
      await waitFor(() => expect(document.title).toBe('Dashboard – Nuggets'));
      // The first page shown keeps the focus where the browser put it.
      expect(screen.getByRole('heading', { name: 'Dashboard' })).not.toHaveFocus();

      await userEvent.click(screen.getByRole('link', { name: 'Tasks' }));
      const heading = await screen.findByRole('heading', { level: 1, name: 'Tasks' });
      await waitFor(() => expect(heading).toHaveFocus());
      expect(document.title).toBe('Tasks – Nuggets');
    });

    it('names the tab after the page, not its heading, where the heading says something else', async () => {
      renderShell('/goals');
      expect(await screen.findByRole('heading', { level: 1, name: 'Four goals, one nearly there' })).toBeInTheDocument();
      await waitFor(() => expect(document.title).toBe('Goals – Nuggets'));
    });

    it('a page without a heading is named after its section, and main takes the focus', async () => {
      // The shell looks for the page's heading for ROUTE_FOCUS_TIMEOUT_MS by the clock (Date.now), then
      // settles for main. The test moves the clock instead of waiting the 5 s out: on a busy machine
      // the real wait ran past what the test gave it.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        renderShell('/dashboard');
        await userEvent.click(screen.getByRole('link', { name: 'Settings' }));
        const main = screen.getByRole('main');
        // Short of the wait, it is still looking for a heading, a look every 50 ms.
        vi.advanceTimersByTime(ROUTE_FOCUS_TIMEOUT_MS - 1);
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(main).not.toHaveFocus();
        expect(document.title).toBe('Dashboard – Nuggets');
        vi.advanceTimersByTime(1);
        await waitFor(() => expect(main).toHaveFocus());
        expect(document.title).toBe('Settings – Nuggets');
      } finally {
        vi.useRealTimers();
      }
    });

    it('the ledger switcher is labelled Ledger, names the current one and checks it in the menu', async () => {
      renderShell('/dashboard');
      const switcher = screen.getByRole('button', { name: 'Switch ledger (current: Household)' });
      expect(switcher).toHaveTextContent('LedgerHousehold');
      await userEvent.click(switcher);
      const group = await screen.findByRole('group', { name: 'Doe family' });
      expect(within(group).getByRole('menuitemradio', { name: 'Household' })).toHaveAttribute('aria-checked', 'true');
      expect(within(group).getByRole('menuitemradio', { name: 'Holiday fund' })).toHaveAttribute('aria-checked', 'false');

      await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
      expect(switchTenant).toHaveBeenCalledWith('t2');
    });

    it('the footer names the person and their role, and its menu has Profile and Sign out', async () => {
      renderShell('/dashboard');
      const person = screen.getByRole('button', { name: 'User menu' });
      expect(person).toHaveTextContent('Alex Doe');
      expect(person).toHaveTextContent('Ledger admin');

      await userEvent.click(person);
      expect(await screen.findByRole('menuitem', { name: 'Profile' })).toHaveAttribute('href', '/profile');
      await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
      expect(logout).toHaveBeenCalled();
    });

    describe('the breadcrumb', () => {
      it('is the ledger, the menu group and the menu entry on an entry’s own page', async () => {
        renderShell('/budgets');
        // The entry's name, not the page's heading ("Budget Plan").
        await waitFor(() => expect(crumbs()).toEqual(['Household', 'Planning', 'Budgets']));
        const trail = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(within(trail).getByText('Budgets')).toHaveAttribute('aria-current', 'page');
        expect(within(trail).getByRole('link', { name: 'Household' })).toHaveAttribute('href', '/dashboard');
      });

      it('ends with the page’s heading below an entry, after a link to the entry', async () => {
        renderShell('/accounts/abc');
        await waitFor(() => expect(crumbs()).toEqual(['Household', 'Ledger', 'Accounts', 'Everyday checking']));
        expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Accounts' })).toHaveAttribute('href', '/accounts');
      });

      it('takes the parents a page names (useBreadcrumb)', async () => {
        renderShell('/tags/abc');
        await waitFor(() => expect(crumbs()).toEqual(['Household', 'Ledger', 'Tags', 'Spending', 'Groceries']));
        expect(screen.getByRole('link', { name: 'Spending' })).toHaveAttribute('href', '/tags/parent');
      });

      it('puts a settings page under Settings, by its name in the settings menu', async () => {
        renderShell('/settings/general');
        await waitFor(() => expect(crumbs()).toEqual(['Household', 'Settings', 'General']));
      });

      it('leaves the group out on a narrower header', async () => {
        setScreen('desktop');
        renderShell('/accounts/abc');
        await waitFor(() => expect(crumbs()).toEqual(['Household', 'Accounts', 'Everyday checking']));
      });
    });

    describe('the period stepper', () => {
      it('is in the header on a page that shows a period, and nowhere else', async () => {
        const { unmount } = renderShell('/budgets?period=2026-10');
        const stepper = await screen.findByRole('group', { name: 'Budget period' });
        expect(within(stepper).getByRole('button', { name: 'Budget period: October 2026' })).toBeInTheDocument();
        unmount();

        renderShell('/accounts');
        await screen.findByRole('heading', { name: 'Accounts' });
        expect(screen.queryByRole('group', { name: 'Budget period' })).not.toBeInTheDocument();
      });

      it('a page below the menu gets it by reading the period (useBudgetPeriodSelection)', async () => {
        renderShell('/reports/spending?period=2026-10');
        expect(await screen.findByRole('group', { name: 'Budget period' })).toBeInTheDocument();
      });

      it('steps the page’s period: the address, the page and this session’s choice follow', async () => {
        renderShell('/budgets?period=2026-10');
        await waitFor(() => expect(screen.getByTestId('page-period')).toHaveTextContent('2026-10'));

        await userEvent.click(screen.getByRole('button', { name: 'Next period' }));
        await waitFor(() => expect(screen.getByTestId('page-period')).toHaveTextContent('2026-11'));
        expect(screen.getByTestId('address')).toHaveTextContent('/budgets?period=2026-11');
        expect(screen.getByRole('button', { name: 'Budget period: November 2026' })).toBeInTheDocument();
        // The newest period has none after it.
        expect(screen.getByRole('button', { name: 'Next period' })).toBeDisabled();

        await userEvent.click(screen.getByRole('button', { name: 'Previous period' }));
        await userEvent.click(screen.getByRole('button', { name: 'Previous period' }));
        await waitFor(() => expect(screen.getByTestId('page-period')).toHaveTextContent('2026-9'));
        expect(screen.getByRole('button', { name: 'Previous period' })).toBeDisabled();

        // Another page that shows a period opens on the same one.
        await userEvent.click(screen.getByRole('link', { name: 'Accounts' }));
        await screen.findByRole('heading', { name: 'Accounts' });
        await userEvent.click(screen.getByRole('link', { name: 'Budgets' }));
        await waitFor(() => expect(screen.getByTestId('page-period')).toHaveTextContent('2026-9'));
      });

      it('the name between the arrows lists the periods, newest first, for a jump', async () => {
        renderShell('/budgets?period=2026-11');
        await userEvent.click(await screen.findByRole('button', { name: 'Budget period: November 2026' }));
        const choices = await screen.findAllByRole('menuitemradio');
        expect(choices.map((choice) => choice.textContent)).toEqual(['November 2026', 'October 2026', 'September 2026']);
        await userEvent.click(choices[2]);
        await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/budgets?period=2026-09'));
      });
    });

    describe('the search box', () => {
      it('sends its words to the Transactions page’s search', async () => {
        renderShell('/dashboard');
        const box = screen.getByRole('searchbox', { name: 'Search the ledger' });
        await userEvent.type(box, 'coffee & tea{Enter}');
        await screen.findByRole('heading', { name: 'All Transactions' });
        expect(screen.getByTestId('address')).toHaveTextContent('/transactions?search=coffee+%26+tea');
      });

      it('is left out where the page has its own: the entries that say so, and a page that asks', async () => {
        for (const route of ['/transactions', '/tasks', '/tags/abc']) {
          const { unmount } = renderShell(route);
          await screen.findByRole('heading', { level: 1 });
          await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search the ledger' })).not.toBeInTheDocument());
          unmount();
        }
      });

      it('is left out on a narrower header', () => {
        setScreen('desktop');
        renderShell('/dashboard');
        expect(screen.queryByRole('searchbox', { name: 'Search the ledger' })).not.toBeInTheDocument();
      });
    });

    describe('around a settings page', () => {
      it('has the settings menu beside it at 1440px, with only the groups and pages this person may open', async () => {
        setScreen('widest');
        renderShell('/settings/general');
        const menu = screen.getByRole('navigation', { name: 'Settings' });
        const group = (name: string) =>
          within(within(menu).getByRole('list', { name })).getAllByRole('link').map((link) => link.textContent);
        expect(group('You')).toEqual(['Profile', 'MCP access']);
        expect(group('This ledger')).toEqual([
          'Ledger & members', 'General', 'Notifications', 'Bank connection', 'Merchants', 'Categories',
          'Paycheck categories', 'Institutions', 'Household people', 'Employers', 'Activity types', 'Budget matching', 'Tag rules', 'Category rules', 'Budget periods', 'Export',
          'Data management',
        ]);
        // A ledger admin who administers neither the organization nor the deployment.
        expect(within(menu).queryByRole('list', { name: 'Organization' })).not.toBeInTheDocument();
        expect(within(menu).queryByRole('list', { name: 'Deployment' })).not.toBeInTheDocument();
        expect(within(menu).getByRole('link', { name: 'General' })).toHaveAttribute('aria-current', 'page');
        expect(within(menu).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
      });

      it('has a "Go to" picker above it on a narrower screen', async () => {
        renderShell('/settings/general');
        const bar = screen.getByRole('navigation', { name: 'Settings' });
        expect(within(bar).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
        const picker = within(bar).getByRole('combobox', { name: 'Go to' });
        expect(picker).toHaveTextContent('General');
        expect(within(bar).queryByRole('list')).not.toBeInTheDocument();
      });

      it('the profile page is in the settings area; the Settings page itself has neither', () => {
        setScreen('widest');
        const { unmount } = renderShell('/profile');
        expect(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page');
        unmount();

        renderShell('/settings');
        expect(screen.queryByRole('navigation', { name: 'Settings' })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
      });
    });
  });

  describe('on a narrow screen', () => {
    beforeEach(() => setScreen('phone'));

    it('has the top bar and the tab bar: the shortcuts of BOTTOM_TAB_HREFS, then More', () => {
      renderShell('/tasks');
      expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Nuggets, home' })).toHaveAttribute('href', '/dashboard');
      expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).not.toBeInTheDocument();

      const shortcuts = screen.getByRole('navigation', { name: 'Shortcuts' });
      expect(within(shortcuts).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(BOTTOM_TAB_HREFS);
      expect(within(shortcuts).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Home', 'Budgets', 'Activity', 'Tasks', 'More']);
      expect(within(shortcuts).getByRole('link', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
      expect(within(shortcuts).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
      expect(within(shortcuts).getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'false');
    });

    it('every shortcut is a menu entry', () => {
      const hrefs = NAV_ITEMS.map((item) => item.href);
      expect(BOTTOM_TAB_HREFS.filter((href) => !hrefs.includes(href))).toEqual([]);
    });

    it('More opens the whole menu as a modal dialog on the current page’s link; Escape returns the focus', async () => {
      renderShell('/tasks');
      const more = screen.getByRole('button', { name: 'More' });
      await userEvent.click(more);

      const sheet = await screen.findByRole('dialog', { name: 'Menu' });
      expect(more).toHaveAttribute('aria-expanded', 'true');
      expect(more).toHaveAttribute('aria-controls', sheet.id);
      expect(within(within(sheet).getByRole('navigation', { name: 'Main' })).getAllByRole('link').map((link) => link.textContent?.trim())).toEqual([
        ...NAV_ITEMS.map((item) => (item.href === '/agent-chat' ? 'Agent Chat 2' : item.beta ? `${item.name} Beta` : item.name)),
        'Settings',
      ]);
      const current = within(sheet).getByRole('link', { name: 'Tasks' });
      await waitFor(() => expect(current).toHaveFocus());

      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(more).toHaveFocus());
    });

    it('the sheet keeps the keyboard inside it', async () => {
      renderShell('/tasks');
      await userEvent.click(screen.getByRole('button', { name: 'More' }));
      const sheet = await screen.findByRole('dialog', { name: 'Menu' });
      for (let i = 0; i < 20; i += 1) {
        await userEvent.tab();
        expect(sheet).toContainElement(document.activeElement as HTMLElement);
      }
    });

    it('following a link in the sheet closes it and focuses the new page’s heading', async () => {
      renderShell('/tasks');
      await userEvent.click(screen.getByRole('button', { name: 'More' }));
      const sheet = await screen.findByRole('dialog', { name: 'Menu' });
      await userEvent.click(within(sheet).getByRole('link', { name: 'Accounts' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Accounts' })).toHaveFocus());
      expect(document.title).toBe('Accounts – Nuggets');
    });

    it('the person’s picture opens their menu, with Settings and the light/dark switch too', async () => {
      renderShell('/tasks');
      await userEvent.click(screen.getByRole('button', { name: 'User menu' }));
      expect(await screen.findByRole('menuitem', { name: 'Profile' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Settings' })).toHaveAttribute('href', '/settings');
      expect(screen.getByRole('menuitem', { name: 'Dark mode' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
    });

    it('a page that shows a period has the stepper under the top bar', async () => {
      renderShell('/budgets?period=2026-10');
      const stepper = await screen.findByRole('group', { name: 'Budget period' });
      expect(screen.getByRole('banner')).toContainElement(stepper);
      await userEvent.click(within(stepper).getByRole('button', { name: 'Next period' }));
      await waitFor(() => expect(screen.getByTestId('page-period')).toHaveTextContent('2026-11'));
    });
  });
});
