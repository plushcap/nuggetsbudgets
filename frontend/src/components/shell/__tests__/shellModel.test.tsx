import { describe, it, expect } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { breadcrumbFor } from '../Breadcrumb';
import { roleLabel } from '../UserMenu';
import { useBreadcrumb, useHideGlobalSearch, usePageChrome, usePeriodStepper } from '../pageChrome';
import { ALL_SETTINGS_ITEMS, settingsItemFor } from '../settingsMenu';
import { settingsPageAt } from '../../settingsAccess';
import {
  BOTTOM_TAB_HREFS,
  NAV_GROUPS,
  NAV_ITEMS,
  inSettingsArea,
  navCurrent,
  navSectionFor,
} from '../../navigation';

describe('the main menu (navigation.ts)', () => {
  it('is four groups, in the design’s order, holding every entry once', () => {
    expect(NAV_GROUPS.map((group) => [group.label, group.items.map((item) => item.name)])).toEqual([
      ['Overview', ['Home', 'Tasks', 'Agent Activity']],
      ['Planning', ['Budgets', 'Goals', 'Bills', 'Retirement', 'Close-Out']],
      ['Ledger', ['Accounts', 'Investments', 'Transactions', 'Paychecks', 'Tags']],
      ['Insights', ['Reports']],
    ]);
    expect(NAV_GROUPS.flatMap((group) => group.items)).toEqual(NAV_ITEMS);
  });

  it('the phone’s tabs are four of its entries', () => {
    expect(BOTTOM_TAB_HREFS).toHaveLength(4);
    expect(BOTTOM_TAB_HREFS.map((href) => NAV_ITEMS.find((item) => item.href === href)?.name)).toEqual([
      'Home', 'Budgets', 'Transactions', 'Tasks',
    ]);
  });

  it('finds the entry a page belongs to, and the settings area', () => {
    expect(navSectionFor('/budget-items/abc/edit')?.name).toBe('Budgets');
    expect(navSectionFor('/accountsfoo')).toBeUndefined();
    expect(navCurrent('/accounts', '/accounts')).toBe('page');
    expect(navCurrent('/accounts/abc', '/accounts')).toBe(true);
    expect(inSettingsArea('/profile')).toBe(true);
    expect(inSettingsArea('/import/settings')).toBe(true);
    expect(inSettingsArea('/reports')).toBe(false);
  });
});

describe('the settings menu (settingsMenu.ts)', () => {
  it('names every page as settingsAccess.ts does, with the design’s renames', () => {
    const name = (href: string) => ALL_SETTINGS_ITEMS.find((item) => item.href === href)?.name;
    expect(name('/settings/notifications')).toBe('Email delivery');
    expect(name('/settings/utilities')).toBe('Diagnostics');
    expect(name('/settings/categories')).toBe('Budget categories');
    for (const item of ALL_SETTINGS_ITEMS.filter((entry) => entry.href.startsWith('/settings/'))) {
      expect(settingsPageAt(item.href)?.title, item.href).toBe(item.name);
    }
  });

  it('finds the entry a settings address belongs to', () => {
    expect(settingsItemFor('/settings/users/edit/abc')?.name).toBe('Users');
    expect(settingsItemFor('/import/settings')?.name).toBe('Bank connection');
    expect(settingsItemFor('/categories/add')?.name).toBe('Budget categories');
    expect(settingsItemFor('/settings')).toBeUndefined();
  });
});

describe('breadcrumbFor', () => {
  const none = { ledger: 'Household', heading: '', trail: null };

  it('stops at the entry’s link until a page below it has its heading', () => {
    expect(breadcrumbFor('/accounts/abc', none)).toEqual([
      { label: 'Household', to: '/dashboard' },
      { label: 'Ledger' },
      { label: 'Accounts', to: '/accounts' },
    ]);
  });

  it('a page’s own name (useBreadcrumb’s second argument) replaces its heading', () => {
    const crumbs = breadcrumbFor('/accounts/abc/edit', {
      ledger: 'Household',
      heading: 'Edit account',
      trail: { parents: [{ label: 'Everyday checking', to: '/accounts/abc' }], current: 'Edit' },
    });
    expect(crumbs.map((crumb) => crumb.label)).toEqual(['Household', 'Ledger', 'Accounts', 'Everyday checking', 'Edit']);
  });

  it('a page outside the menu and the settings is its heading alone', () => {
    expect(breadcrumbFor('/invitations/accept', { heading: 'Invitation', trail: null })).toEqual([{ label: 'Invitation' }]);
  });

  it('a page below a settings entry links the entry', () => {
    expect(breadcrumbFor('/settings/users/add', { ...none, heading: 'Add user' })).toEqual([
      { label: 'Household', to: '/dashboard' },
      { label: 'Settings', to: '/settings' },
      { label: 'Users', to: '/settings/users' },
      { label: 'Add user' },
    ]);
    expect(breadcrumbFor('/settings', none).map((crumb) => crumb.label)).toEqual(['Household', 'Settings']);
  });

  it('a settings entry’s other address is the entry itself, and a page below it links the entry', () => {
    const labels = (path: string, heading: string) => breadcrumbFor(path, { ...none, heading }).map((crumb) => crumb.label);
    expect(labels('/categories', 'Budget categories')).toEqual(['Household', 'Settings', 'Budget categories']);
    expect(labels('/categories/abc/edit', 'Edit Food')).toEqual(['Household', 'Settings', 'Budget categories', 'Edit Food']);
  });
});

describe('roleLabel', () => {
  it('names the widest thing the person administers', () => {
    expect(roleLabel({ isDeploymentAdmin: true, orgRole: 'admin', tenantRole: 'admin' })).toBe('Deployment admin');
    expect(roleLabel({ orgRole: 'admin', tenantRole: 'admin' })).toBe('Organization admin');
    expect(roleLabel({ orgRole: 'member', tenantRole: 'admin' })).toBe('Ledger admin');
    expect(roleLabel({ orgRole: 'member', tenantRole: 'member' })).toBe('Member');
    // No ledger yet: an organization they administer still counts.
    expect(roleLabel({ tenantRole: null, organizations: [{ uuid: 'o', name: 'O', status: 'active', role: 'admin' }] })).toBe('Organization admin');
  });
});

describe('what a page asks of the shell (pageChrome.ts)', () => {
  it('holds while a page that asks is mounted, and for as long as any does', () => {
    const shell = renderHook(() => usePageChrome());
    expect(shell.result.current).toEqual({ usesPeriod: false, hidesSearch: false, trail: null });

    const first = renderHook(() => {
      usePeriodStepper();
      useHideGlobalSearch();
    });
    const second = renderHook(() => usePeriodStepper());
    expect(shell.result.current).toMatchObject({ usesPeriod: true, hidesSearch: true });

    act(() => first.unmount());
    expect(shell.result.current).toMatchObject({ usesPeriod: true, hidesSearch: false });
    act(() => second.unmount());
    expect(shell.result.current).toMatchObject({ usesPeriod: false, hidesSearch: false });
  });

  it('a page may keep the header’s search (useHideGlobalSearch(false))', () => {
    const shell = renderHook(() => usePageChrome());
    const page = renderHook(({ hide }: { hide: boolean }) => useHideGlobalSearch(hide), { initialProps: { hide: false } });
    expect(shell.result.current.hidesSearch).toBe(false);
    page.rerender({ hide: true });
    expect(shell.result.current.hidesSearch).toBe(true);
    act(() => page.unmount());
    expect(shell.result.current.hidesSearch).toBe(false);
  });

  it('the breadcrumb’s steps follow the page’s data, and go when it does', () => {
    const shell = renderHook(() => usePageChrome());
    const page = renderHook(({ parent }: { parent: string }) => useBreadcrumb([{ label: parent, to: '/tags/p' }], 'Edit'), {
      initialProps: { parent: 'Loading' },
    });
    expect(shell.result.current.trail).toEqual({ parents: [{ label: 'Loading', to: '/tags/p' }], current: 'Edit' });
    const before = shell.result.current.trail;
    // The same steps in a new array are no change.
    page.rerender({ parent: 'Loading' });
    expect(shell.result.current.trail).toBe(before);
    page.rerender({ parent: 'Spending' });
    expect(shell.result.current.trail?.parents).toEqual([{ label: 'Spending', to: '/tags/p' }]);
    act(() => page.unmount());
    expect(shell.result.current.trail).toBeNull();
  });
});
