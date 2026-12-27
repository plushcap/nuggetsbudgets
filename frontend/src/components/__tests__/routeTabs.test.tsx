import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, matchRoutes } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import InvestmentsTabs, { INVESTMENT_TABS } from '../InvestmentsTabs';
import ReportTabs, { REPORT_TABS } from '../ReportTabs';
import BankConnectionTabs, { bankConnectionTabs } from '../BankConnectionTabs';
import InvestmentEventTabs, { INVESTMENT_EVENT_TABS } from '../InvestmentEventTabs';
import PaycheckTabs, { PAYCHECK_TABS } from '../paychecks/PaycheckTabs';
import { currentRoute, routesOf } from '../TabNav';

const role = vi.hoisted(() => ({ orgRole: null as 'admin' | 'member' | null, tenantRole: 'member' as 'admin' | 'member' | null, isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => role }));

beforeEach(() => {
  role.orgRole = null;
  role.tenantRole = 'member';
  role.isDeploymentAdmin = false;
});

const source = (file: string) => readFileSync(path.resolve(import.meta.dirname, '../..', file), 'utf8');
const routePaths = (text: string): string[] => [...text.matchAll(/<Route\s+path="([^"]+)"/g)].map((match) => match[1]!);

/** The app's routes: App.tsx's, and the pages mounted under /reports/* and /settings/*. */
const APP_ROUTES = new Set([
  ...routePaths(source('App.tsx')),
  ...routePaths(source('pages/ReportsPage.tsx')).map((sub) => `/reports/${sub}`),
  ...routePaths(source('pages/SettingsPage.tsx')).map((sub) => `/settings/${sub}`),
  // The hubs are their sections' index routes.
  '/reports',
]);

const at = (route: string, ui: React.ReactElement) =>
  render(
    <MemoryRouter initialEntries={[route]}>
      <Theme>{ui}</Theme>
    </MemoryRouter>,
  );

// Radix draws a tab's label twice: the second copy, hidden by its stylesheet (which jsdom doesn't
// load), holds the width of the bold label. A tab's name is the first.
const labelOf = (link: HTMLElement) => (link.querySelector('.rt-BaseTabListTriggerInner') ?? link).textContent;
const tabLink = (name: string) => screen.getAllByRole('link').find((link) => labelOf(link) === name)!;
const links = (name: string) =>
  within(screen.getByRole('navigation', { name }))
    .getAllByRole('link')
    .map(labelOf);
const current = (name: string) =>
  within(screen.getByRole('navigation', { name }))
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map(labelOf);

describe('the route check itself', () => {
  it('reads the app\'s routes', () => {
    expect(APP_ROUTES.has('/investments')).toBe(true);
    expect(APP_ROUTES.has('/reports/networth')).toBe(true);
    expect(APP_ROUTES.has('/settings/import-settings')).toBe(true);
    expect(APP_ROUTES.size).toBeGreaterThan(60);
  });
});

describe('InvestmentsTabs', () => {
  it('has the five tabs, in order', () => {
    at('/investments', <InvestmentsTabs />);
    expect(links('Investments')).toEqual(['Overview', 'Activity', 'Analysis', 'Costs & tax', 'Data']);
    expect(current('Investments')).toEqual(['Overview']);
  });

  it('gives every /investments route of the app a tab', () => {
    const investmentRoutes = [...APP_ROUTES].filter((route) => route === '/investments' || route.startsWith('/investments/'));
    expect(investmentRoutes.length).toBeGreaterThanOrEqual(22);
    const placed = new Set(routesOf(INVESTMENT_TABS));
    expect(investmentRoutes.filter((route) => !placed.has(route))).toEqual([]);
  });

  it('names only routes the app has', () => {
    expect(routesOf(INVESTMENT_TABS).filter((route) => !APP_ROUTES.has(route))).toEqual([]);
  });

  it('places each route under exactly the tab that lists it', () => {
    for (const tab of INVESTMENT_TABS) {
      for (const item of [tab, ...(tab.pills ?? [])]) {
        for (const route of [item.to, ...(item.also ?? [])]) {
          // A pattern stands for an address: fill its parameters in.
          const address = route.replace(/:\w+/g, 'abc');
          expect(currentRoute(INVESTMENT_TABS, address).tab?.label, route).toBe(tab.label);
        }
      }
    }
  });

  it.each([
    ['/investments/positions/abc', 'Overview', undefined, undefined],
    ['/investments/sell', 'Activity', 'Activity', 'Events'],
    ['/investments/activity-report/import', 'Activity', 'Activity', 'Activity report'],
    ['/investments/prices/add', 'Activity', 'Activity', 'Events'],
    ['/investments/exposure', 'Analysis', 'Analysis', 'Exposure'],
    ['/investments/value-series', 'Analysis', 'Analysis', 'Value'],
    ['/investments/tax', 'Costs & tax', 'Costs & tax', 'Tax'],
    ['/investments/planning', 'Costs & tax', 'Costs & tax', 'Tax planning'],
    ['/investments/securities/abc/edit', 'Data', 'Data', 'Securities'],
    ['/investments/freshness', 'Data', 'Data', 'Data health'],
  ])('on %s the %s tab is current', (route, tab, pillGroup, pill) => {
    at(route, <InvestmentsTabs />);
    expect(current('Investments')).toEqual([tab]);
    if (pillGroup && pill) expect(current(pillGroup)).toEqual([pill]);
    else expect(screen.getAllByRole('navigation')).toHaveLength(1);
  });

  it('shows the sub-pages of Analysis, Costs & tax and Data as pills', () => {
    const analysis = at('/investments/allocation', <InvestmentsTabs />);
    expect(links('Analysis')).toEqual(['Allocation', 'Exposure', 'Performance', 'Value']);
    analysis.unmount();
    const costs = at('/investments/costs', <InvestmentsTabs />);
    expect(links('Costs & tax')).toEqual(['Costs', 'Tax', 'Tax planning']);
    costs.unmount();
    at('/investments/securities', <InvestmentsTabs />);
    expect(links('Data')).toEqual(['Securities', 'Reconciliation', 'Data health']);
  });
});

describe('ReportTabs', () => {
  it('has All reports and every report, over routes the app has', () => {
    at('/reports', <ReportTabs />);
    expect(links('Reports')).toEqual(['All reports', 'Net worth', 'Money flow', 'Statement', 'Merchants', 'Envelopes', 'Reimbursable', 'Paychecks']);
    expect(current('Reports')).toEqual(['All reports']);
    expect(routesOf(REPORT_TABS).filter((route) => !APP_ROUTES.has(route))).toEqual([]);
  });

  it.each([
    ['/reports/networth', 'Net worth'],
    ['/reports/sankey', 'Money flow'],
    ['/reports/sankey/abc', 'Money flow'],
    ['/reports/monthly-statement', 'Statement'],
    ['/reports/spending-by-merchant', 'Merchants'],
    ['/reports/envelope-balances', 'Envelopes'],
    ['/reports/reimbursable', 'Reimbursable'],
    ['/reports/paychecks', 'Paychecks'],
  ])('on %s the %s tab is current', (route, tab) => {
    at(route, <ReportTabs />);
    expect(current('Reports')).toEqual([tab]);
  });
});

describe('BankConnectionTabs', () => {
  it('shows a member the connection and its sync history, not the organization\'s account list', () => {
    at('/settings/import-settings', <BankConnectionTabs />);
    expect(links('Bank connection')).toEqual(['Connection', 'Sync history']);
    expect(current('Bank connection')).toEqual(['Connection']);
  });

  it('hides Accounts from a ledger admin who is not an organization admin', () => {
    role.tenantRole = 'admin';
    role.orgRole = 'member';
    at('/import/sync-history', <BankConnectionTabs />);
    expect(links('Bank connection')).toEqual(['Connection', 'Sync history']);
    expect(current('Bank connection')).toEqual(['Sync history']);
  });

  it('shows Accounts to an organization admin', () => {
    role.orgRole = 'admin';
    at('/import/simplefin-accounts', <BankConnectionTabs />);
    expect(links('Bank connection')).toEqual(['Connection', 'Accounts', 'Sync history']);
    expect(current('Bank connection')).toEqual(['Accounts']);
  });

  it('shows Accounts to a deployment admin', () => {
    role.isDeploymentAdmin = true;
    at('/settings/import-settings', <BankConnectionTabs />);
    expect(links('Bank connection')).toEqual(['Connection', 'Accounts', 'Sync history']);
  });

  it('links the three existing routes', () => {
    expect(routesOf(bankConnectionTabs(true))).toEqual(['/settings/import-settings', '/import/simplefin-accounts', '/import/sync-history']);
    expect(routesOf(bankConnectionTabs(true)).filter((route) => !APP_ROUTES.has(route))).toEqual([]);
  });
});

describe('InvestmentEventTabs', () => {
  it('has the six event types, over the six existing routes', () => {
    at('/investments/buy', <InvestmentEventTabs />);
    expect(links('Event type')).toEqual(['Buy', 'Sell', 'Dividend', 'Fee', 'Price', 'Corporate action']);
    expect(current('Event type')).toEqual(['Buy']);
    expect(routesOf(INVESTMENT_EVENT_TABS)).toEqual([
      '/investments/buy',
      '/investments/sell',
      '/investments/dividend',
      '/investments/fee',
      '/investments/prices/add',
      '/investments/corporate-action',
    ]);
    expect(routesOf(INVESTMENT_EVENT_TABS).filter((route) => !APP_ROUTES.has(route))).toEqual([]);
  });

  it('marks the type whose page it is on', () => {
    at('/investments/prices/add', <InvestmentEventTabs />);
    expect(current('Event type')).toEqual(['Price']);
  });

  it('carries the chosen account and security to the other types', () => {
    at('/investments/buy?account=abc&security=def', <InvestmentEventTabs />);
    expect(tabLink('Sell')).toHaveAttribute('href', '/investments/sell?account=abc&security=def');
  });

  it('belongs to the Activity tab of the investment pages', () => {
    for (const route of routesOf(INVESTMENT_EVENT_TABS)) {
      expect(currentRoute(INVESTMENT_TABS, route).tab?.label, route).toBe('Activity');
    }
  });
});

describe('PaycheckTabs', () => {
  it('has Paychecks, Stock grants, W-2s, Pay years and Tax filings', () => {
    at('/paychecks', <PaycheckTabs />);
    expect(links('Pay and taxes')).toEqual(['Paychecks', 'Stock grants', 'W-2s', 'Pay years', 'Tax filings']);
    expect(current('Pay and taxes')).toEqual(['Paychecks']);
  });

  it('gives every /paychecks route of the app a tab, and names only routes the app has', () => {
    const paycheckRoutes = [...APP_ROUTES].filter((route) => route === '/paychecks' || route.startsWith('/paychecks/'));
    expect(paycheckRoutes).toHaveLength(19);
    const placed = new Set(routesOf(PAYCHECK_TABS));
    expect(paycheckRoutes.filter((route) => !placed.has(route))).toEqual([]);
    expect(routesOf(PAYCHECK_TABS).filter((route) => !APP_ROUTES.has(route))).toEqual([]);
  });

  it.each([
    ['/paychecks/new', 'Paychecks'],
    ['/paychecks/abc', 'Paychecks'],
    ['/paychecks/abc/edit', 'Paychecks'],
    ['/paychecks/stock-grants', 'Stock grants'],
    ['/paychecks/stock-grants/new', 'Stock grants'],
    ['/paychecks/stock-grants/abc', 'Stock grants'],
    ['/paychecks/stock-grants/abc/edit', 'Stock grants'],
    ['/paychecks/stock-vests/abc', 'Stock grants'],
    // Written out, /paychecks/w2s wins over the paycheck's pattern that also fits it.
    ['/paychecks/w2s', 'W-2s'],
    ['/paychecks/w2s/new', 'W-2s'],
    ['/paychecks/w2s/abc', 'W-2s'],
    ['/paychecks/w2s/abc/edit', 'W-2s'],
    // Written out, /paychecks/pay-years wins over the paycheck's pattern too.
    ['/paychecks/pay-years', 'Pay years'],
    ['/paychecks/pay-years/abc/2025', 'Pay years'],
    ['/paychecks/tax-filings', 'Tax filings'],
    ['/paychecks/tax-filings/new/2026', 'Tax filings'],
    ['/paychecks/tax-filings/abc', 'Tax filings'],
    ['/paychecks/tax-filings/abc/edit', 'Tax filings'],
  ])('on %s the %s tab is current', (route, tab) => {
    at(route, <PaycheckTabs />);
    expect(current('Pay and taxes')).toEqual([tab]);
  });

  it.each([
    ['/paychecks/pay-years', '/paychecks/pay-years'],
    ['/paychecks/pay-years/abc/2025', '/paychecks/pay-years/:personUuid/:year'],
    ['/paychecks/w2s', '/paychecks/w2s'],
    ['/paychecks/abc', '/paychecks/:uuid'],
    ['/paychecks/abc/edit', '/paychecks/:uuid/edit'],
  ])('the app opens %s on its own route, not a paycheck’s', (address, route) => {
    const routes = routePaths(source('App.tsx')).map((path) => ({ path }));
    expect(matchRoutes(routes, address)?.map((match) => match.route.path)).toEqual([route]);
  });
});
