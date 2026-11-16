import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { budgetPeriod, envelopeBalances, uuidFor, type EnvelopeBalancesWire } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import EnvelopeBalancesReportPage from '../EnvelopeBalancesReportPage';

/**
 * Envelope balances: GET /reports/envelope-balances for the months up to the selected one, as a
 * band, a chart, the "By envelope" table and the month-by-month table, each exported as CSV.
 * The amounts here are made up.
 */

// The chart, drawn as nothing; how many times one was put on the page.
const chart = vi.hoisted(() => ({ mounts: 0 }));
vi.mock('@nivo/line', async () => {
  const { useEffect } = await import('react');
  return {
    ResponsiveLine: () => {
      useEffect(() => {
        chart.mounts += 1;
      }, []);
      return null;
    },
  };
});
const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }));
// What a Radix menu asks of the DOM to open, which jsdom lacks.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const periods = [budgetPeriod(2026, 1), budgetPeriod(2026, 2), budgetPeriod(2026, 3)];
const reportPeriod = (p: (typeof periods)[number]) => ({ uuid: p.uuid, name: p.name, year: p.year, month_number: p.month_number, start_date: p.start_date, end_date: p.end_date, closed: false });

const answer: EnvelopeBalancesWire = envelopeBalances({
  periods: [reportPeriod(periods[1]), reportPeriod(periods[2])],
  before: reportPeriod(periods[0]),
  envelopes: [
    { budget_item_uuid: uuidFor(3, 1), name: 'Car repairs', balances: ['-20.00', '40.00'], start_balance: null, budgeted: '120.00', spent: '-80.00' },
    { budget_item_uuid: uuidFor(3, 2), name: 'Vacation', balances: ['89.70', '189.70'], start_balance: '20.00', budgeted: '200.00', spent: '-30.30' },
  ],
  totals: { balances: ['69.70', '229.70'], start_balance: '20.00', budgeted: '320.00', spent: '-110.30' },
});

let api: ReturnType<typeof mockApi>;
const renderPage = (route = '/reports/envelope-balances?period=2026-03', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({ 'GET /budgets/periods': periods, 'GET /reports/envelope-balances': answer, 'GET /settings/general': [], ...routes });
  return renderWithProviders(<Theme><EnvelopeBalancesReportPage /></Theme>, { route });
};
const rowsOf = async (title: string) =>
  within(await screen.findByRole('region', { name: title }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  saved.files = [];
});

describe('Envelope balances', () => {
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');

  it('shows each envelope over the months up to the selected one', async () => {
    renderPage();
    expect(await rowsOf('By envelope')).toEqual([
      // No balance before the range: a dash, and an empty cell in the CSV.
      ['Car repairs', '—', '$120.00', '($80.00)', '$40.00'],
      ['Vacation', '$20.00', '$200.00', '($30.30)', '$189.70'],
      ['All envelopes', '$20.00', '$320.00', '($110.30)', '$229.70'],
    ]);
    const [asked] = api.calls('GET /reports/envelope-balances');
    expect(Object.fromEntries(asked?.query ?? [])).toEqual({ budget_period_uuid: periods[2].uuid, periods: '12' });
    // Newest month first.
    expect(await rowsOf('Month by month')).toEqual([
      ['Mar 2026', '$40.00', '$189.70', '$229.70'],
      ['Feb 2026', '($20.00)', '$89.70', '$69.70'],
    ]);
    const band = within(screen.getByRole('group', { name: 'Envelopes at the end of March 2026' }));
    expect(band.getByText('$229.70')).toBeInTheDocument();
    // Overdrawn at the end: none (the car envelope was below zero in February only).
    expect(band.getByText('Overdrawn').closest('.stat')?.querySelector('.stat-value')).toHaveTextContent(/^0$/);
    expect(band.getByText('Envelopes').closest('.stat')?.querySelector('.stat-value')).toHaveTextContent(/^2$/);
    expect(screen.getByRole('link', { name: 'Vacation' })).toHaveAttribute('href', `/budget-items/${uuidFor(3, 2)}/view`);
  });

  it('draws a new chart for another envelope, so a tooltip from the last one does not stay on it', async () => {
    renderPage();
    await rowsOf('By envelope');
    const before = chart.mounts;
    await userEvent.click(screen.getByRole('combobox', { name: 'Show' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Vacation' }));
    expect(await screen.findByText('Vacation over time')).toBeInTheDocument();
    expect(chart.mounts).toBeGreaterThan(before);
  });

  it('asks for the range chosen', async () => {
    renderPage('/reports/envelope-balances?period=2026-03&range=24');
    await rowsOf('By envelope');
    expect(api.calls('GET /reports/envelope-balances')[0]?.query.get('periods')).toBe('24');
    expect(screen.getByRole('button', { name: '2 years' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('exports each table as CSV', async () => {
    renderPage();
    await rowsOf('By envelope');
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'By envelope' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0].name).toBe('envelope-balances-2026-03.csv');
    expect(await saved.files[0].blob.text()).toBe(
      [
        'envelope,start_balance,budgeted,spent,end_balance',
        'Car repairs,,120.00,-80.00,40.00',
        'Vacation,20.00,200.00,-30.30,189.70',
        'All envelopes,20.00,320.00,-110.30,229.70',
      ].join('\n'),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Month by month' }));
    await waitFor(() => expect(saved.files).toHaveLength(2));
    expect(saved.files[1].name).toBe('envelope-balances-by-month-2026-03.csv');
    expect(await saved.files[1].blob.text()).toBe(
      [
        'period,period_end,envelope,balance',
        '2026-2,2026-02-28,Car repairs,-20.00',
        '2026-2,2026-02-28,Vacation,89.70',
        '2026-2,2026-02-28,All envelopes,69.70',
        '2026-3,2026-03-31,Car repairs,40.00',
        '2026-3,2026-03-31,Vacation,189.70',
        '2026-3,2026-03-31,All envelopes,229.70',
      ].join('\n'),
    );
  });

  it('says so when the months have no envelopes', async () => {
    renderPage('/reports/envelope-balances?period=2026-03', {
      'GET /reports/envelope-balances': envelopeBalances({ ...answer, envelopes: [], totals: { balances: ['0.00', '0.00'], start_balance: '0.00', budgeted: '0.00', spent: '0.00' } }),
    });
    expect(await screen.findByText('No envelopes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
  });
});
