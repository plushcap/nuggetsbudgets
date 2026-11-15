import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import TabNav, { ParamTabPanel, ParamTabs, PillNav, ViewTabs, currentRoute, onRoute, routesOf, type RouteTab } from '../TabNav';

const TABS: readonly RouteTab[] = [
  { label: 'Overview', to: '/things', also: ['/things/:id'] },
  {
    label: 'Analysis',
    to: '/things/mix',
    pills: [
      { label: 'Mix', to: '/things/mix' },
      { label: 'Trend', to: '/things/trend', also: ['/things/trend/:year'] },
    ],
  },
  { label: 'Data', to: '/things/data', pills: [{ label: 'Only one', to: '/things/data' }] },
];

const Address: React.FC = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{`${pathname}${search}`}</output>;
};

const at = (route: string, ui: React.ReactElement) =>
  render(
    <MemoryRouter initialEntries={[route]}>
      <Theme>
        <Routes>
          <Route
            path="*"
            element={
              <>
                {ui}
                <Address />
              </>
            }
          />
        </Routes>
      </Theme>
    </MemoryRouter>,
  );

// Radix draws a tab's label twice: the second copy, hidden by its stylesheet (which jsdom doesn't
// load), holds the width of the bold label. A tab's name is the first.
const labelOf = (link: HTMLElement) => (link.querySelector('.rt-BaseTabListTriggerInner') ?? link).textContent;
const tabLink = (name: string) => screen.getAllByRole('link').find((link) => labelOf(link) === name)!;
const tab = (name: string) => screen.getAllByRole('tab').find((trigger) => labelOf(trigger) === name)!;

const currentIn = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map(labelOf);

describe('onRoute and currentRoute', () => {
  it('places an address by a tab\'s own route, by a route listed with it, or by one of its pills', () => {
    expect(onRoute(TABS[0]!, '/things')).toBe(true);
    expect(onRoute(TABS[0]!, '/things/abc')).toBe(true);
    expect(onRoute(TABS[0]!, '/things/abc/edit')).toBe(false);
    expect(currentRoute(TABS, '/things/trend/2026')).toEqual({ tab: TABS[1], pill: TABS[1]!.pills![1] });
    expect(currentRoute(TABS, '/things/mix').pill).toBe(TABS[1]!.pills![0]);
    expect(currentRoute(TABS, '/elsewhere')).toEqual({ tab: undefined, pill: undefined });
  });

  it('prefers the tab that writes the address out over an earlier tab\'s pattern that also fits it', () => {
    // "/things/mix" fits Overview's "/things/:id" too, and Overview comes first.
    expect(currentRoute(TABS, '/things/mix').tab).toBe(TABS[1]);
    expect(currentRoute(TABS, '/things/data').tab).toBe(TABS[2]);
    expect(currentRoute(TABS, '/things/anything-else').tab).toBe(TABS[0]);
  });

  it('ignores a query string or hash in a tab\'s address', () => {
    expect(onRoute({ label: 'Keys', to: '/settings/backup?tab=keys' }, '/settings/backup')).toBe(true);
  });

  it('lists every route a set answers for', () => {
    expect(routesOf(TABS)).toEqual(['/things', '/things/:id', '/things/mix', '/things/mix', '/things/trend', '/things/trend/:year', '/things/data', '/things/data']);
  });
});

describe('TabNav', () => {
  it('is a named nav of real links, one per tab, to the existing routes', () => {
    at('/things', <TabNav label="Things" tabs={TABS} />);
    const nav = screen.getByRole('navigation', { name: 'Things' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => [labelOf(link), link.getAttribute('href')])).toEqual([
      ['Overview', '/things'],
      ['Analysis', '/things/mix'],
      ['Data', '/things/data'],
    ]);
  });

  it('marks the tab the address belongs to, and only that one', () => {
    at('/things/trend', <TabNav label="Things" tabs={TABS} />);
    expect(currentIn(screen.getByRole('navigation', { name: 'Things' }))).toEqual(['Analysis']);
  });

  it('marks a tab on a page listed with it (a detail page)', () => {
    at('/things/abc', <TabNav label="Things" tabs={TABS} />);
    expect(currentIn(screen.getByRole('navigation', { name: 'Things' }))).toEqual(['Overview']);
  });

  it('marks no tab on an address outside the set', () => {
    at('/elsewhere', <TabNav label="Things" tabs={TABS} />);
    expect(currentIn(screen.getByRole('navigation', { name: 'Things' }))).toEqual([]);
  });

  it('shows the current tab\'s pages as pills, the current one marked', () => {
    at('/things/trend/2026', <TabNav label="Things" tabs={TABS} />);
    const pills = screen.getByRole('navigation', { name: 'Analysis' });
    expect(within(pills).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Mix', '/things/mix'],
      ['Trend', '/things/trend'],
    ]);
    expect(currentIn(pills)).toEqual(['Trend']);
  });

  it('shows no pills for a tab without pages, or with only one', () => {
    const plain = at('/things', <TabNav label="Things" tabs={TABS} />);
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    plain.unmount();
    at('/things/data', <TabNav label="Things" tabs={TABS} />);
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
  });

  it('goes to a tab\'s route on a click', async () => {
    at('/things', <TabNav label="Things" tabs={TABS} />);
    await userEvent.click(tabLink('Analysis'));
    expect(screen.getByTestId('address')).toHaveTextContent('/things/mix');
    expect(currentIn(screen.getByRole('navigation', { name: 'Things' }))).toEqual(['Analysis']);
    await userEvent.click(screen.getByRole('link', { name: 'Trend' }));
    expect(screen.getByTestId('address')).toHaveTextContent('/things/trend');
  });

  it('takes the current tab from `current` when the address can\'t say', () => {
    at('/elsewhere', <TabNav label="Things" tabs={TABS} current="/things/data" />);
    expect(currentIn(screen.getByRole('navigation', { name: 'Things' }))).toEqual(['Data']);
  });

  it('carries the query string to every tab and pill when asked', () => {
    at('/things/mix?account=7', <TabNav label="Things" tabs={TABS} keepSearch />);
    expect(tabLink('Overview')).toHaveAttribute('href', '/things?account=7');
    expect(screen.getByRole('link', { name: 'Trend' })).toHaveAttribute('href', '/things/trend?account=7');
  });

  it('drops the query string otherwise', () => {
    at('/things/mix?account=7', <TabNav label="Things" tabs={TABS} />);
    expect(tabLink('Overview')).toHaveAttribute('href', '/things');
  });
});

describe('a tab list wider than the screen', () => {
  // jsdom lays nothing out: the list is given a width, a scrolling width and a place for each tab.
  const layOut = (tabLeft: number) => {
    const boxes = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [left, width] = this.classList.contains('rt-BaseTabList') ? [0, 300] : [tabLeft, 100];
      return { left, right: left + width, width, top: 0, bottom: 40, height: 40, x: left, y: 0, toJSON: () => ({}) };
    });
    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(600);
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    return () => [boxes, scrollWidth, clientWidth].forEach((spy) => spy.mockRestore());
  };

  it('scrolls the list, not the page, to bring the current tab into view', () => {
    const restore = layOut(450);
    try {
      at('/things/data', <TabNav label="Things" tabs={TABS} />);
      const list = document.querySelector<HTMLElement>('.rt-BaseTabList')!;
      // The tab at 450 to 550 is centred in the 300px list: 450 - (300 - 100) / 2.
      expect(list.scrollLeft).toBe(350);
    } finally {
      restore();
    }
  });

  it('leaves the list alone when the current tab is already in view', () => {
    const restore = layOut(120);
    try {
      at('/things/data', <TabNav label="Things" tabs={TABS} />);
      expect(document.querySelector<HTMLElement>('.rt-BaseTabList')!.scrollLeft).toBe(0);
    } finally {
      restore();
    }
  });
});

describe('PillNav', () => {
  const items = TABS[1]!.pills!;

  it('is a named nav of pill links; the current one is filled, the others outlined', () => {
    at('/things/mix', <PillNav label="Analysis" items={items} />);
    const nav = screen.getByRole('navigation', { name: 'Analysis' });
    expect(currentIn(nav)).toEqual(['Mix']);
    expect(screen.getByRole('link', { name: 'Mix' })).toHaveClass('rt-variant-solid', 'rt-r-size-2');
    expect(screen.getByRole('link', { name: 'Trend' })).toHaveClass('rt-variant-soft');
    expect(screen.getByRole('link', { name: 'Trend' })).toHaveAttribute('data-radius', 'full');
  });

  it('takes the current pill when it is given one', () => {
    at('/elsewhere', <PillNav label="Analysis" items={items} current={items[1]} />);
    expect(currentIn(screen.getByRole('navigation', { name: 'Analysis' }))).toEqual(['Trend']);
  });
});

describe('ParamTabs', () => {
  const PARAM_TABS = [
    { value: 'backups', label: 'Backups' },
    { value: 'keys', label: 'Keys' },
    { value: 'restore', label: 'Restore' },
  ] as const;

  const tabs = (route: string) =>
    at(
      route,
      <ParamTabs label="Backups" tabs={PARAM_TABS}>
        <ParamTabPanel value="backups">The backups</ParamTabPanel>
        <ParamTabPanel value="keys">The keys</ParamTabPanel>
        <ParamTabPanel value="restore">The restore</ParamTabPanel>
      </ParamTabs>,
    );

  it('is a named tab list showing the first tab at the page\'s plain address', () => {
    tabs('/settings/backup');
    expect(screen.getByRole('tablist', { name: 'Backups' })).toBeInTheDocument();
    expect(tab('Backups')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The backups');
    expect(screen.queryByText('The keys')).toBeNull();
  });

  it('opens on the tab the address names', () => {
    tabs('/settings/backup?tab=restore');
    expect(tab('Restore')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The restore');
  });

  it('falls back to the first tab for a name it does not know', () => {
    tabs('/settings/backup?tab=nope');
    expect(tab('Backups')).toHaveAttribute('aria-selected', 'true');
  });

  it('writes the chosen tab to the address, keeping the other parameters, and the first tab as none', async () => {
    tabs('/settings/backup?from=hub');
    await userEvent.click(tab('Keys'));
    expect(screen.getByTestId('address')).toHaveTextContent('/settings/backup?from=hub&tab=keys');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The keys');
    await userEvent.click(tab('Backups'));
    expect(screen.getByTestId('address')).toHaveTextContent('/settings/backup?from=hub');
    expect(screen.getByTestId('address')).not.toHaveTextContent('tab=');
  });

  it('can keep its tab under another parameter name', async () => {
    at(
      '/x',
      <ParamTabs label="View" tabs={PARAM_TABS} param="view">
        <ParamTabPanel value="keys">The keys</ParamTabPanel>
      </ParamTabs>,
    );
    await userEvent.click(tab('Keys'));
    expect(screen.getByTestId('address')).toHaveTextContent('/x?view=keys');
  });
});

describe('ViewTabs', () => {
  const VIEWS = [
    { value: 'all', label: 'All' },
    { value: 'open', label: 'Open' },
  ] as const;

  it('marks the view the page names, tells the page the one chosen, and keeps the one panel mounted', async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    const mounted = vi.fn();
    const List = () => {
      React.useEffect(() => {
        mounted();
      }, []);
      return <p>The list</p>;
    };
    const page = (value: 'all' | 'open' | null) => (
      <MemoryRouter>
        <Theme>
          <ViewTabs label="Views" tabs={VIEWS} value={value} onValueChange={chosen}>
            <List />
          </ViewTabs>
        </Theme>
      </MemoryRouter>
    );
    const { rerender } = render(page('all'));
    expect(screen.getByRole('tablist', { name: 'Views' })).toBeInTheDocument();
    expect(tab('All')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Open')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The list');

    // The page decides: choosing a tab only asks it.
    await user.click(tab('Open'));
    expect(chosen).toHaveBeenCalledWith('open');
    expect(tab('All')).toHaveAttribute('aria-selected', 'true');

    rerender(page('open'));
    expect(tab('Open')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The list');

    // No view: no tab is current, and the list is still there.
    rerender(page(null));
    expect(tab('All')).toHaveAttribute('aria-selected', 'false');
    expect(tab('Open')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('The list')).toBeInTheDocument();
    expect(mounted).toHaveBeenCalledTimes(1);
    // Named for the tab list while no tab names it.
    expect(screen.getByRole('tabpanel', { name: 'Views' })).toBeInTheDocument();
  });

  it('chooses a tab with a key or a click, never by focus alone', async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    render(
      <MemoryRouter>
        <Theme>
          <input aria-label="Before" />
          <ViewTabs label="Views" tabs={VIEWS} value={null} onValueChange={chosen}>
            <p>The list</p>
          </ViewTabs>
        </Theme>
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('textbox', { name: 'Before' }));
    await user.tab();
    expect(tab('All')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(tab('Open')).toHaveFocus();
    expect(chosen).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(chosen).toHaveBeenCalledWith('open');
  });
});
