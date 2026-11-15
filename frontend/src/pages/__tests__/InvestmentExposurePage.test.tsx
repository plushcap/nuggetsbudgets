import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { holding, uuidFor } from '../../test/fixtures';
import type { UnderlyingExposureResult } from '../../services/api/investments';
import InvestmentExposurePage from '../InvestmentExposurePage';

// What the page hands the browser to save, read as text.
const saved = vi.hoisted(() => [] as { blob: Blob; fileName: string }[]);
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, fileName: string) => saved.push({ blob, fileName }) }));

// What the page formats: formatMoney's amounts (the page's own Intl copy before).
const formatted = vi.hoisted(() => [] as unknown[]);
vi.mock('@nuggets/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nuggets/shared')>();
  return {
    ...actual,
    formatMoney: (amount: Parameters<typeof actual.formatMoney>[0], options?: Parameters<typeof actual.formatMoney>[1]) => {
      formatted.push(amount);
      return actual.formatMoney(amount, options);
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// $0.30 in all, $0.10 of it in a fund with no holdings data.
const exposure: UnderlyingExposureResult = {
  total_value: 0.3,
  unknown_value: 0.1,
  below_a_cent: { securities: 0, amount: 0, percentage: 0 },
  exposures: [{ security_uuid: null, ticker: 'ACMEC', name: 'Acme Corp.', amount: 0.2, percentage: 66.67 }],
};

describe('InvestmentExposurePage', () => {
  // The total resolved was total − unknown as floats: 0.3 − 0.1 is 0.19999999999999998.
  // The page's currency format rounds that back to $0.20, so what it formats is checked too.
  it('works out the total resolved in whole cents', async () => {
    mockApi({ 'GET /investments/reports/underlying-exposure': exposure, 'GET /investments/holdings': [] });
    formatted.length = 0;

    renderWithProviders(<Theme><InvestmentExposurePage /></Theme>, { route: '/investments/exposure' });

    expect(await screen.findByText('Total resolved: $0.20 of $0.30')).toBeInTheDocument();
    expect(formatted).toContain(0.2);
    expect(formatted).not.toContain(0.3 - 0.1);
  });

  // The securities worth less than a cent were dropped from the table, and their value
  // was nowhere, though "Total resolved" counted it.
  it('says how much the securities worth less than a cent each come to', async () => {
    mockApi({
      'GET /investments/reports/underlying-exposure': {
        ...exposure,
        total_value: 10,
        unknown_value: 0.2,
        below_a_cent: { securities: 2000, amount: 4.8, percentage: 48 },
        exposures: [{ security_uuid: null, ticker: 'AAA', name: null, amount: 5, percentage: 50 }],
      },
      'GET /investments/holdings': [],
    });
    renderWithProviders(<Theme><InvestmentExposurePage /></Theme>, { route: '/investments/exposure' });
    expect(await screen.findByText(/And 2000 securities worth less than a cent each, not listed: \$4\.80 \(48\.00%\) in all\./)).toBeInTheDocument();
    expect(screen.getByText('Total resolved: $9.80 of $10.00')).toBeInTheDocument();
  });
  const renderPage = (route = '/investments/exposure') => renderWithProviders(<Theme><InvestmentExposurePage /></Theme>, { route });
  /** A body row by its security's ticker, and its figures: direct, through funds, total, share. */
  const figuresOf = (ticker: string) => {
    const row = screen.getByRole('rowheader', { name: new RegExp(`^${ticker}`) }).closest('tr') as HTMLElement;
    return within(row).getAllByRole('cell').map((cell) => cell.textContent);
  };

  // The point of the page: a security past a tenth of the portfolio is named above everything else.
  it('leads with the concentration callout when a security passes 10% of the portfolio', async () => {
    mockApi({
      'GET /investments/reports/underlying-exposure': {
        total_value: 100,
        unknown_value: 20,
        below_a_cent: { securities: 0, amount: 0, percentage: 0 },
        exposures: [
          { security_uuid: null, ticker: 'AAA', name: 'Alder Works', amount: 70, percentage: 70 },
          { security_uuid: null, ticker: 'BBB', name: null, amount: 10, percentage: 10 },
        ],
      },
      'GET /investments/holdings': [],
    });
    renderPage();

    const callout = (await screen.findByText('Concentration')).closest('[role="note"]') as HTMLElement;
    expect(callout).toHaveTextContent('Alder Works is 70.00% of your portfolio once fund holdings are included.');
    // Exactly 10% isn't past it.
    expect(callout).not.toHaveTextContent('BBB');
    const unresolved = screen.getByText('Not everything could be resolved');
    const table = screen.getByRole('table');
    expect(callout.compareDocumentPosition(unresolved) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(callout.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows no concentration callout when nothing passes 10%', async () => {
    mockApi({
      'GET /investments/reports/underlying-exposure': {
        total_value: 100,
        unknown_value: 0,
        below_a_cent: { securities: 0, amount: 0, percentage: 0 },
        exposures: Array.from({ length: 10 }, (_, at) => ({ security_uuid: null, ticker: `T${at}`, name: null, amount: 10, percentage: 10 })),
      },
      'GET /investments/holdings': [],
    });
    renderPage();
    await screen.findByRole('table');
    expect(screen.queryByText('Concentration')).not.toBeInTheDocument();
  });

  // Direct is what the ledger holds of the security itself, over every account; the rest came through funds.
  it('splits an exposure into what is held directly and what came through funds', async () => {
    const held = uuidFor(7, 1);
    mockApi({
      'GET /investments/reports/underlying-exposure': {
        total_value: 30,
        unknown_value: 0,
        below_a_cent: { securities: 0, amount: 0, percentage: 0 },
        exposures: [
          { security_uuid: held, ticker: 'AAA', name: null, amount: 20.3, percentage: 67.67 },
          { security_uuid: uuidFor(7, 2), ticker: 'BBB', name: null, amount: 9.7, percentage: 32.33 },
        ],
      },
      'GET /investments/holdings': [
        holding({ security_id: 1, ticker: 'AAA', account_id: 1, market_value: 10.1 }),
        holding({ security_id: 1, ticker: 'AAA', account_id: 2, market_value: 5.2 }),
        // A fund, resolved to what it holds: it has no exposure row of its own.
        holding({ security_id: 3, ticker: 'FUND', market_value: 14.7 }),
      ],
    });
    renderPage();
    await screen.findByRole('table');

    expect(figuresOf('AAA').slice(0, 3)).toEqual(['$15.30', '$5.00', expect.stringMatching(/^\$20\.30/)]);
    expect(figuresOf('BBB').slice(0, 2)).toEqual(['—', '$9.70']);
    // Held directly: the row opens the position. Held only through a fund: there is no position to open.
    expect(screen.getByRole('link', { name: 'AAA' })).toHaveAttribute('href', `/investments/positions/${held}`);
    expect(screen.queryByRole('link', { name: 'BBB' })).not.toBeInTheDocument();
  });

  it('lists the top 25 first and pages through the rest', async () => {
    mockApi({
      'GET /investments/reports/underlying-exposure': {
        total_value: 30,
        unknown_value: 0,
        below_a_cent: { securities: 0, amount: 0, percentage: 0 },
        exposures: Array.from({ length: 30 }, (_, at) => ({ security_uuid: null, ticker: `T${at + 1}`, name: null, amount: 1, percentage: 3.33 })),
      },
      'GET /investments/holdings': [],
    });
    renderPage();

    expect(await screen.findByText('Showing 1 to 25 of 30 securities')).toBeInTheDocument();
    expect(screen.getAllByRole('rowheader')).toHaveLength(25);
    await userEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(screen.getByText('Showing 26 to 30 of 30 securities')).toBeInTheDocument();
    expect(screen.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['T26', 'T27', 'T28', 'T29', 'T30']);
  });

  it('opens on the page the address names', async () => {
    mockApi({
      'GET /investments/reports/underlying-exposure': {
        total_value: 30,
        unknown_value: 0,
        below_a_cent: { securities: 0, amount: 0, percentage: 0 },
        exposures: Array.from({ length: 30 }, (_, at) => ({ security_uuid: null, ticker: `T${at + 1}`, name: null, amount: 1, percentage: 3.33 })),
      },
      'GET /investments/holdings': [],
    });
    renderPage('/investments/exposure?page=2');
    expect(await screen.findByText('Showing 26 to 30 of 30 securities')).toBeInTheDocument();
  });

  // Every security, not the page on screen, with a name a spreadsheet would run kept as text.
  it('exports every security as CSV', async () => {
    saved.length = 0;
    mockApi({
      'GET /investments/reports/underlying-exposure': {
        total_value: 30,
        unknown_value: 0,
        below_a_cent: { securities: 0, amount: 0, percentage: 0 },
        exposures: [
          { security_uuid: uuidFor(7, 1), ticker: 'AAA', name: '=Alder, Works', amount: 4, percentage: 13.33 },
          ...Array.from({ length: 26 }, (_, at) => ({ security_uuid: null, ticker: `T${at + 1}`, name: null, amount: 1, percentage: 3.33 })),
        ],
      },
      'GET /investments/holdings': [holding({ security_id: 1, ticker: 'AAA', market_value: 1.5 })],
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));
    expect(saved).toHaveLength(1);
    expect(saved[0].fileName).toBe('stock-exposure.csv');
    const lines = (await saved[0].blob.text()).split('\n');
    expect(lines[0]).toBe('ticker,name,direct,through_funds,total,percent_of_portfolio');
    expect(lines[1]).toBe(`AAA,"'=Alder, Works",1.50,2.50,4.00,13.33`);
    expect(lines).toHaveLength(28);
    expect(lines[27]).toBe('T26,,0.00,1.00,1.00,3.33');
  });

  it('says so when the exposure does not load, with a way to try again', async () => {
    mockApi({ 'GET /investments/reports/underlying-exposure': { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } }, 'GET /investments/holdings': [] });
    renderPage();
    expect(await screen.findByRole('heading', { name: "Stock exposure didn't load" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });
});
