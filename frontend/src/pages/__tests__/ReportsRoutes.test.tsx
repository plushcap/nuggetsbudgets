import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Routes, Route, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi } from '../../test/apiServer';
import ReportsPage from '../ReportsPage';

const Where = () => <p>at {useLocation().pathname}</p>;

const renderAt = (route: string) =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/reports/*" element={<ReportsPage />} />
        <Route path="/investments/performance" element={<Where />} />
      </Routes>
    </Theme>,
    { route }
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Reports → Investment Performance showed randomly generated returns for the user's own
 * accounts. The real, API-backed page is under Investments; old links go there.
 * An unknown address shows "Page not found" instead of an empty page.
 */
describe('Report routes', () => {
  it('sends the old investment performance report to the real one', async () => {
    renderAt('/reports/investment-performance');
    expect(await screen.findByText('at /investments/performance')).toBeInTheDocument();
  });

  it('shows the hub at /reports, without a link to the investment report', async () => {
    // A ledger with nothing in it: the hub still lists its reports.
    mockApi({
      'GET /budgets/periods': [],
      'GET /net-worth/current': apiError(500, 'Internal server error', 'INTERNAL_ERROR'),
      'GET /settings/general': [],
    });
    renderAt('/reports');
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    // Each report is one row: a link named by its title, description and figure.
    const reports = within(screen.getByRole('region', { name: 'All reports' }));
    expect(reports.getByRole('link', { name: /^Net worth report/ })).toHaveAttribute('href', '/reports/networth');
    expect(reports.getByRole('link', { name: /^Money flow/ })).toHaveAttribute('href', '/reports/sankey');
    // The investment report is reached from Investments; the hub no longer offers it.
    expect(screen.queryByRole('link', { name: /Investment Performance/i })).not.toBeInTheDocument();
  });

  it('says so for a report that does not exist', async () => {
    renderAt('/reports/no-such-report');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});
