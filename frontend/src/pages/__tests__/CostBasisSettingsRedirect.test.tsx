import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { account, accountsResponse } from '../../test/fixtures';
import CostBasisSettingsRedirect from '../CostBasisSettingsRedirect';

// /investments/settings, where the cost-basis settings were, goes to an account's Edit account → Investments.
const brokerage = account({ id: 1, name: 'Index brokerage', account_type: 'investment', account_group: 'investments' });
const ira = account({ id: 2, name: 'Roth savings', account_type: 'investment', account_group: 'investments', subtype: 'Roth IRA' });
const checking = account({ id: 3, name: 'Checking' });

const Where = () => <output data-testid="where">{`${useLocation().pathname}${useLocation().search}`}</output>;
const renderAt = (route: string) =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/investments/settings" element={<CostBasisSettingsRedirect />} />
        <Route path="/accounts/edit/:uuid" element={<Where />} />
      </Routes>
    </Theme>,
    { route },
  );

afterEach(() => vi.unstubAllGlobals());

describe('CostBasisSettingsRedirect', () => {
  it('goes to the ledger’s one investment account’s Investments tab', async () => {
    mockApi({ 'GET /accounts': accountsResponse([brokerage, checking]) });
    renderAt('/investments/settings');
    expect(await screen.findByTestId('where')).toHaveTextContent(`/accounts/edit/${brokerage.uuid}?tab=investments`);
  });

  it('goes to the account the address names', async () => {
    mockApi({ 'GET /accounts': accountsResponse([brokerage, ira]) });
    renderAt(`/investments/settings?account=${ira.uuid}`);
    expect(await screen.findByTestId('where')).toHaveTextContent(`/accounts/edit/${ira.uuid}?tab=investments`);
  });

  it('asks which account when there are several', async () => {
    mockApi({ 'GET /accounts': accountsResponse([brokerage, ira, checking]) });
    renderAt('/investments/settings');
    expect(await screen.findByRole('link', { name: 'Index brokerage' })).toHaveAttribute('href', `/accounts/edit/${brokerage.uuid}?tab=investments`);
    expect(screen.getByRole('link', { name: 'Roth savings' })).toHaveAttribute('href', `/accounts/edit/${ira.uuid}?tab=investments`);
    expect(screen.queryByRole('link', { name: 'Checking' })).toBeNull();
  });
});
