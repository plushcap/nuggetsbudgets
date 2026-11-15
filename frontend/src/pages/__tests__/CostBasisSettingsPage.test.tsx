import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi } from '../../test/apiServer';
import { account, accountsResponse, security } from '../../test/fixtures';
import CostBasisSettingsPage from '../CostBasisSettingsPage';

/**
 * Saving a cost-basis method: a refusal keeps the member on the page and says why, the
 * server's reason rather than a fixed "Failed to save settings", as the other
 * investment forms do.
 */

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

// The page reads the member's roles to decide whether to link to the organization's price sync.
const auth = vi.hoisted(() => ({
  orgRole: 'member' as 'admin' | 'member',
  tenantRole: 'member' as const,
  isDeploymentAdmin: false,
  organizations: [],
  activeOrganization: { uuid: '01a1dbe9-0000-7000-8000-000000000001', name: 'Family' },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const brokerage = account({ id: 1, name: 'Brokerage', account_type: 'investment', account_group: 'investments' });

const stock = security({ id: 1, ticker: 'STKIDX', name: 'Total Stock Market' });

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/investments/settings" element={<CostBasisSettingsPage />} />
        <Route path="/investments" element={<p>Investments overview</p>} />
      </Routes>
    </Theme>,
    { route: '/investments/settings' },
  );

describe('CostBasisSettingsPage', () => {
  it("toasts the server's reason when the settings are refused", async () => {
    mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stock],
      'POST /investments/cost-basis-method': apiError(409, 'This account has sales recorded with another method', 'METHOD_LOCKED'),
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('combobox', { name: /Account/ }));
    await user.click(await screen.findByRole('option', { name: 'Brokerage' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const { default: toast } = await import('react-hot-toast');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This account has sales recorded with another method'));
    expect(screen.queryByText('Investments overview')).not.toBeInTheDocument();
  });

  it("saves an account's default method, with no security and no reinvestment", async () => {
    const api = mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stock],
      'POST /investments/cost-basis-method': { uuid: '01a1dbe9-0000-7000-8000-00000000000a' },
    });
    const user = userEvent.setup();
    renderPage();

    // Nothing to save until an account is chosen.
    expect(await screen.findByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: /Account/ }));
    await user.click(await screen.findByRole('option', { name: 'Brokerage' }));
    await user.click(screen.getByRole('combobox', { name: 'Method' }));
    await user.click(await screen.findByRole('option', { name: 'HIFO (highest cost first)' }));
    // Reinvestment is read security by security: the whole-account scope can't turn it on.
    expect(screen.getByRole('switch', { name: /Reinvest dividends \(DRIP\)/ })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const { default: toast } = await import('react-hot-toast');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Settings saved'));
    expect(api.calls('POST /investments/cost-basis-method').map((request) => request.body)).toEqual([
      { account_uuid: brokerage.uuid, security_uuid: null, method: 'hifo', drip_enabled: false },
    ]);
  });

  it("saves one security's method and its reinvestment", async () => {
    const api = mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stock],
      'POST /investments/cost-basis-method': { uuid: '01a1dbe9-0000-7000-8000-00000000000a' },
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('combobox', { name: /Account/ }));
    await user.click(await screen.findByRole('option', { name: 'Brokerage' }));
    await user.click(screen.getByRole('radio', { name: 'One security' }));
    // A security scope needs its security.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: 'Security' }));
    await user.click(await screen.findByRole('option', { name: 'STKIDX' }));
    await user.click(screen.getByRole('switch', { name: /Reinvest dividends \(DRIP\)/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.calls('POST /investments/cost-basis-method').map((request) => request.body)).toEqual([
        { account_uuid: brokerage.uuid, security_uuid: stock.uuid, method: 'fifo', drip_enabled: true },
      ]),
    );
  });

  it("links to the organization's price sync only for someone who may open it", async () => {
    mockApi({ 'GET /accounts': accountsResponse([brokerage]), 'GET /investments/securities': [stock] });
    const first = renderPage();
    await screen.findByRole('heading', { level: 1, name: 'Cost-basis settings' });
    expect(screen.queryByRole('link', { name: 'Price sync' })).not.toBeInTheDocument();
    first.unmount();

    auth.orgRole = 'admin';
    try {
      renderPage();
      expect(await screen.findByRole('link', { name: 'Price sync' })).toHaveAttribute('href', '/settings/price-sync');
    } finally {
      auth.orgRole = 'member';
    }
  });
});
