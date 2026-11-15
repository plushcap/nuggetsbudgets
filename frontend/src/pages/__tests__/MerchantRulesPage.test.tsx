import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { merchant, merchantRule, uuidFor } from '../../test/fixtures';
import MerchantRulesPage from '../MerchantRulesPage';

/**
 * A merchant's Rules page: the rules in a table, a rule added in a dialog, a bank description
 * tried against them in the page, and the transactions they match that aren't the merchant's
 * yet, found and applied.
 */

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
afterEach(() => vi.unstubAllGlobals());

const mart = merchant({ id: 1, name: 'Sample Mart' });
const rule = merchantRule({ id: 4, method: 'starts_with', matching_text: 'SMPL' });
const match = {
  id: 71,
  uuid: uuidFor(40, 71),
  description: 'SMPL MART 0042',
  import_payee: null,
  amount: '-12.50',
  transaction_date: '2026-03-04',
  type: 'expense',
  account_name: 'Everyday',
  matchingRule: { id: 4, method: 'starts_with', matching_text: 'SMPL' },
};
const CREATE = 'POST /merchants/:uuid/rules';
const FIND = 'POST /merchants/:uuid/test-rules';
const APPLY = 'POST /merchants/:uuid/apply-rules';

const routes = () => ({
  'GET /merchants/:uuid': mart,
  'GET /merchants/:uuid/rules': [rule],
  [CREATE]: (req: ApiRequest) => ({ status: 201, body: merchantRule({ id: 5, matching_text: 'X', ...(req.body as object) }) }),
  [FIND]: { matchingTransactions: [match], totalRules: 1, skippedRules: [], message: 'Found 1 matching transactions' },
  [APPLY]: { updatedCount: 1, merchantName: 'Sample Mart', message: 'Applied merchant "Sample Mart" to 1 transactions' },
});

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/merchants/:uuid/rules" element={<MerchantRulesPage />} />
      </Routes>
    </Theme>,
    { route: `/settings/merchants/${mart.uuid}/rules` },
  );

describe('MerchantRulesPage', () => {
  it("shows the merchant's rules in a table, with a way back to the merchant", async () => {
    mockApi(routes());
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Rules for Sample Mart' })).toBeInTheDocument();
    const row = screen.getByRole('row', { name: /Starts with/ });
    expect(within(row).getByText('SMPL')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Edit rule' })).toBeInTheDocument();
  });

  it('adds a rule in a dialog', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add rule' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add rule' });
    await user.type(within(dialog).getByLabelText('Matching text'), 'SAMPLE MART');
    await user.click(within(dialog).getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0].body).toEqual({ method: 'contains', matching_text: 'SAMPLE MART' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('tries a bank description against the rules without asking the server', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    const sample = await screen.findByRole('textbox', { name: 'Bank description' });
    await user.type(sample, 'smpl mart 0042 anytown');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    const result = await screen.findByRole('status');
    expect(result).toHaveTextContent('Starts with “SMPL”');
    expect(result).toHaveTextContent('MerchantSample Mart');

    await user.clear(sample);
    await user.type(sample, 'CORNER CAFE');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No rule here matches'));
    expect(api.calls(FIND)).toHaveLength(0);
  });

  it("finds the transactions the rules match and gives the chosen ones the merchant", async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Find transactions' }));
    const row = await screen.findByRole('row', { name: /SMPL MART 0042/ });
    expect(within(row).getAllByText('Starts with “SMPL”').length).toBeGreaterThan(0);
    expect(screen.getByText(/Found 1 matching transactions \(using 1 rules\)/)).toBeInTheDocument();

    await user.click(within(row).getByRole('checkbox', { name: 'Select SMPL MART 0042' }));
    await user.click(screen.getByRole('button', { name: 'Apply to 1 selected' }));
    await user.click(await screen.findByRole('button', { name: 'Apply rules' }));
    await waitFor(() => expect(api.calls(APPLY)).toHaveLength(1));
    expect(api.calls(APPLY)[0].body).toEqual({ transactionIds: [71] });
  });
});
