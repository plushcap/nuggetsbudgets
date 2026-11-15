import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { security, uuidFor } from '../../test/fixtures';
import EditSecurityPage from '../EditSecurityPage';

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

const FUND = uuidFor(7, 1);
const fund = security({ id: 1, ticker: 'FUNDX', name: 'Fund X', is_pass_through: true, notes: 'a note' });
const composition = [
  { dimension: 'asset_class', dimension_value: 'Domestic Stock', weight_percentage: 60, snapshot_date: '2026-10-15' },
  { dimension: 'asset_class', dimension_value: 'Domestic Bond', weight_percentage: 40, snapshot_date: '2026-10-15' },
  { dimension: 'region', dimension_value: 'North America', weight_percentage: 100, snapshot_date: '2026-09-30' },
];

const renderPage = (routes: Parameters<typeof mockApi>[0]) => {
  const api = mockApi(routes);
  renderWithProviders(
    <Theme><Routes><Route path="/investments/securities/:uuid/edit" element={<EditSecurityPage />} /></Routes></Theme>,
    { route: `/investments/securities/${FUND}/edit` },
  );
  return api;
};

describe('EditSecurityPage', () => {
  it('names the page after the ticker and saves the whole form', async () => {
    const api = renderPage({
      'GET /investments/securities/:uuid': fund,
      'GET /investments/securities/:uuid/composition': composition,
      'PUT /investments/securities/:uuid': (req: ApiRequest) => ({ ...fund, ...(req.body as object) }),
    });
    const user = userEvent.setup();
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit FUNDX' })).toBeInTheDocument();
    const name = await screen.findByDisplayValue('Fund X');
    await user.clear(name);
    await user.type(name, 'Fund Ten');
    await user.clear(screen.getByDisplayValue('a note'));
    // A switch away from its default opens More: the switches are in reach.
    await user.click(screen.getByRole('switch', { name: /^Active/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.calls('PUT /investments/securities/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /investments/securities/:uuid')[0].body).toEqual({
      ticker: 'FUNDX',
      name: 'Fund Ten',
      security_type: 'etf',
      notes: null,
      is_pass_through: true,
      is_active: false,
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/investments/securities'));
  });

  it('shows the saved classification as a table, each dimension with its date', async () => {
    renderPage({
      'GET /investments/securities/:uuid': fund,
      'GET /investments/securities/:uuid/composition': composition,
    });
    const table = within(await screen.findByRole('region', { name: 'Classification' }));
    expect(await table.findByText('Domestic Stock')).toBeInTheDocument();
    expect(table.getByText('60%')).toBeInTheDocument();
    expect(table.getByText('40%')).toBeInTheDocument();
    expect(table.getByText('As of Oct 15, 2026')).toBeInTheDocument();
    expect(table.getByText('Totals 100%')).toBeInTheDocument();
    expect(table.getByText('As of Sep 30, 2026')).toBeInTheDocument();
    // A fund can have all eight; two are saved.
    expect(table.getByText('2 of 8 dimensions set')).toBeInTheDocument();
    expect(table.getAllByText('Not set')).toHaveLength(6);
  });

  it('starts the form on the dimension a row’s Edit names', async () => {
    renderPage({
      'GET /investments/securities/:uuid': fund,
      'GET /investments/securities/:uuid/composition': composition,
    });
    const user = userEvent.setup();
    expect(await screen.findByDisplayValue('Domestic Stock')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit region' }));
    expect(await screen.findByDisplayValue('North America')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Edit region' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Dimension' })).toHaveTextContent('Region');

    await user.click(screen.getByRole('button', { name: 'Set sector' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Edit sector' })).toBeInTheDocument();
  });

  it('says a security that is not there is not found', async () => {
    renderPage({ 'GET /investments/securities/:uuid': apiError(404, 'Security not found', 'NOT_FOUND') });
    expect(await screen.findByText('Security not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to securities' })).toHaveAttribute('href', '/investments/securities');
  });

  it('offers a retry when the security does not load', async () => {
    renderPage({ 'GET /investments/securities/:uuid': apiError(500, 'Internal error', 'INTERNAL_ERROR') });
    expect(await screen.findByRole('button', { name: /try again|retry/i })).toBeInTheDocument();
    expect(screen.queryByText('Security not found')).toBeNull();
  });
});
