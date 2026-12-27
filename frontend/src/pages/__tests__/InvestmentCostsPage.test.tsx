import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, labelledLine } from '../../test/apiServer';
import { uuidFor } from '../../test/fixtures';
import type { CostOfOwnershipResult } from '../../services/api/investments';
import InvestmentCostsPage from '../InvestmentCostsPage';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const holding = (id: number, ticker: string, value: number, fees: number, drag: number, effective: number) => ({
  security_id: id,
  ticker,
  average_holding_value: value,
  explicitFees: fees,
  imputedDrag: drag,
  totalCost: fees + drag,
  effectiveCostPct: effective,
  imputed_drag_is_estimated: true,
});

// As the API lists them: in no order of cost.
const costs: CostOfOwnershipResult = {
  per_holding: [holding(1, 'AAA', 1000, 0, 1, 0.1), holding(2, 'BBB', 2000, 5, 15, 1), holding(3, 'CCC', 1000, 0, 0, 0)],
  account_level_fees: 4,
  total_explicit_fees: 9,
  total_imputed_drag: 16,
  total_cost: 25,
  note: 'Imputed expense-ratio drag is an estimate.',
};

const NO_STALE = { stale_prices: [], stale_compositions: [], missing_expense_ratios: [], summary: { stale_price_count: 0, stale_composition_count: 0, missing_expense_ratio_count: 0 } };

const COSTS = 'GET /investments/reports/cost-of-ownership';
const FEES = 'GET /investments/reports/fees';
const FRESHNESS = 'GET /investments/reports/data-freshness';

const answers = (overrides: Record<string, unknown> = {}) =>
  mockApi({
    [COSTS]: costs,
    [FEES]: { by_type: [{ fee_type: 'account_maintenance', total: 5, count: 2 }, { fee_type: 'advisory', total: 4, count: 1 }], by_account: [{ account_uuid: uuidFor(150, 1), account_name: 'Made-up 401(k)', total: 9, count: 3 }], total: 9 },
    [FRESHNESS]: NO_STALE,
    ...overrides,
  });

const renderPage = () => renderWithProviders(<Theme><InvestmentCostsPage /></Theme>, { route: '/investments/costs' });

describe('InvestmentCostsPage', () => {
  it('sums up the cost in the band: the total, the fees recorded, and the drag as an estimate', async () => {
    const api = answers();
    renderPage();
    const band = within(await screen.findByRole('group', { name: 'Cost of ownership' }));

    // 25 of the 4,000 the holdings are worth.
    expect(labelledLine(band.getByText('Total cost'))).toBe("Total cost$25.000.63% of the holdings' value today");
    expect(labelledLine(band.getByText('Explicit fees'))).toBe('Explicit fees$9.00All recorded fees · $4.00 account-level');
    expect(labelledLine(band.getByText('Fund drag (est.)'))).toBe("Fund drag (est.)$16.00A year at today's value");
    expect(api.unhandled).toEqual([]);
  });

  it('lists the holdings by their effective cost, highest first, with the estimates labelled', async () => {
    answers();
    renderPage();
    const table = within(await screen.findByRole('region', { name: 'By holding' }));

    expect(table.getAllByRole('rowheader').map((cell) => within(cell).getAllByText(/^[A-Z]{3}$/)[0].textContent)).toEqual(['BBB', 'AAA', 'CCC']);
    expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Security', 'Avg value (est.)', 'Fees', 'Est. drag', 'Total', 'Effective']);
    const cells = within(table.getAllByRole('row')[1]).getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells[0]).toBe('$2,000.00');
    expect(cells[1]).toBe('$5.00');
    expect(cells[2]).toBe('$15.00');
    expect(cells[3]).toBe('$20.00');
    expect(cells[4]).toBe('1.00%');
    expect(screen.getByText('Value and drag are estimates')).toBeInTheDocument();
    expect(screen.getByText('Imputed expense-ratio drag is an estimate.')).toBeInTheDocument();
  });

  it('names the fees by type', async () => {
    answers();
    renderPage();
    const table = within(await screen.findByRole('region', { name: 'Fees by type' }));
    expect(table.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['Account maintenance2$5.00', 'Advisory1$4.00']);
  });

  it('leaves the fees table out when no fee is recorded', async () => {
    answers({ [FEES]: { by_type: [], by_account: [], total: 0 } });
    renderPage();
    await screen.findByRole('region', { name: 'By holding' });
    expect(screen.queryByRole('region', { name: 'Fees by type' })).not.toBeInTheDocument();
  });

  // A fund with no expense ratio counts as no drag: the page says which, and where to fix it.
  it('points held funds without an expense ratio to data health', async () => {
    answers({
      [FRESHNESS]: {
        ...NO_STALE,
        missing_expense_ratios: [
          { security_uuid: uuidFor(7, 3), ticker: 'CCC' },
          // Not held: it has no row here, so it isn't this page's to mention.
          { security_uuid: uuidFor(7, 9), ticker: 'ZZZ' },
        ],
        summary: { ...NO_STALE.summary, missing_expense_ratio_count: 2 },
      },
    });
    renderPage();

    const notice = (await screen.findByText('1 fund has no expense ratio')).closest('[role="note"]') as HTMLElement;
    expect(notice).toHaveTextContent('CCC counts as no drag until one is recorded');
    expect(notice).not.toHaveTextContent('ZZZ');
    expect(within(notice).getByRole('link', { name: 'Open data health' })).toHaveAttribute('href', '/investments/freshness');
  });

  it('says nothing about expense ratios when none is missing', async () => {
    answers();
    renderPage();
    await screen.findByRole('region', { name: 'By holding' });
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('says so when the costs do not load, with a way to try again', async () => {
    answers({ [COSTS]: { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: "The cost of ownership didn't load" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('says which accounts the fees were charged in', async () => {
    answers();
    renderPage();
    const table = within(await screen.findByRole('region', { name: 'Fees by account' }));
    expect(table.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['Made-up 401(k)3$9.00']);
  });
});
