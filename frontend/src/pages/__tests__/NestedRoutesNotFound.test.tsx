import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import CategoriesPage from '../CategoriesPage';
import BudgetMatchingRulesPage from '../BudgetMatchingRulesPage';
import MerchantManagementPage from '../MerchantManagementPage';
import { logger } from '../../utils/logger';

/**
 * The pages with routes of their own show "Page not found" for an address none of them
 * matches, as App, Settings and Reports do, instead of an empty page.
 * Mounted at the paths App.tsx and SettingsPage.tsx give them.
 */
const renderAt = (route: string) =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/categories/*" element={<CategoriesPage />} />
        <Route path="/settings/categories/*" element={<CategoriesPage />} />
        <Route path="/settings/budget-matching/*" element={<BudgetMatchingRulesPage />} />
        <Route path="/settings/merchants/*" element={<MerchantManagementPage />} />
      </Routes>
    </Theme>,
    { route }
  );

describe('Unknown addresses under a page with routes of its own', () => {
  it.each([
    '/categories/foo',
    '/settings/categories/foo',
    '/settings/categories/cat-1/view',
    '/settings/budget-matching/foo',
    '/settings/budget-matching/rule-1/view',
    '/settings/merchants/foo',
    '/settings/merchants/m-1/unknown',
  ])('%s says the page is not found', async (route) => {
    renderAt(route);
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go home' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Search transactions' })).toHaveAttribute('href', '/transactions');
  });

  // The path alone: a query can carry what someone typed.
  it('logs the path nothing answered, without its query', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    renderAt('/settings/merchants/foo?search=groceries');
    await screen.findByRole('heading', { level: 1, name: 'Page not found' });
    expect(warn).toHaveBeenCalledWith({ path: '/settings/merchants/foo' }, 'Page not found');
    warn.mockRestore();
  });
});
