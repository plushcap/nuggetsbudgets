import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi } from '../../test/apiServer';
import { created, security } from '../../test/fixtures';
import AddSecurityPage from '../AddSecurityPage';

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

const renderPage = () => renderWithProviders(<Theme><AddSecurityPage /></Theme>);

describe('AddSecurityPage', () => {
  it('creates the security as typed, active and in USD', async () => {
    const api = mockApi({ 'POST /investments/securities': created(security({ id: 1, ticker: 'ACMEC' })) });
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox', { name: /^Ticker/ }), 'ACMEC');
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Acme Corp.');
    await user.click(screen.getByRole('combobox', { name: 'Type' }));
    await user.click(await screen.findByRole('option', { name: 'ETF' }));
    await user.type(screen.getByRole('textbox', { name: 'Notes' }), '  Large blend ');
    await user.click(screen.getByRole('button', { name: 'Add security' }));

    await waitFor(() => expect(api.calls('POST /investments/securities')).toHaveLength(1));
    expect(api.calls('POST /investments/securities')[0].body).toEqual({
      ticker: 'ACMEC',
      name: 'Acme Corp.',
      security_type: 'etf',
      is_pass_through: false,
      notes: 'Large blend',
      currency: 'USD',
      is_active: true,
      is_custom: false,
      track_underlying_holdings: false,
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/investments/securities'));
  });

  it('keeps the pass-through switch under More', async () => {
    const api = mockApi({ 'POST /investments/securities': created(security({ id: 1, ticker: 'FUNDX', is_pass_through: true })) });
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox', { name: /^Ticker/ }), 'FUNDX');
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Fund X');
    await user.click(screen.getByRole('button', { name: /More \(optional\)/ }));
    await user.click(screen.getByRole('switch', { name: /Pass-through fund/ }));
    await user.click(screen.getByRole('button', { name: 'Add security' }));

    await waitFor(() => expect(api.calls('POST /investments/securities')).toHaveLength(1));
    expect(api.calls('POST /investments/securities')[0].body).toMatchObject({ ticker: 'FUNDX', is_pass_through: true, notes: null });
  });

  it('asks for a ticker and a name, and sends nothing without them', async () => {
    const api = mockApi({ 'POST /investments/securities': created(security({ id: 1, ticker: 'ACMEC' })) });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Add security' }));
    const ticker = screen.getByRole('textbox', { name: /^Ticker/ });
    await waitFor(() => expect(ticker).toHaveAccessibleDescription('Ticker is required'));
    expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveAccessibleDescription('Name is required');
    expect(api.calls('POST /investments/securities')).toHaveLength(0);
  });

  it('says a ticker the ledger already has beside the ticker', async () => {
    mockApi({ 'POST /investments/securities': apiError(409, 'A security with the ticker ACMEC and no exchange is already recorded: Acme Corp.', 'SECURITY_EXISTS') });
    const user = userEvent.setup();
    renderPage();
    const ticker = screen.getByRole('textbox', { name: /^Ticker/ });
    await user.type(ticker, 'ACMEC');
    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Acme Corp.');
    await user.click(screen.getByRole('button', { name: 'Add security' }));

    await waitFor(() => expect(ticker).toHaveAccessibleDescription(/already recorded: Acme Corp\./));
    expect(ticker).toHaveFocus();
    expect(navigate).not.toHaveBeenCalled();
    const { default: toast } = await import('react-hot-toast');
    expect(toast.error).not.toHaveBeenCalled();
  });
});
