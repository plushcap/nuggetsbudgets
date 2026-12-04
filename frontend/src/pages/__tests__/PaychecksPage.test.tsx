import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { categoryAt, defaultTree, employer, groupOf, lineItem, listItem, paycheck, paycheckPage, person, report, totalsFrom } from '../../test/paycheckFixtures';
import PaychecksPage from '../PaychecksPage';

/**
 * Paychecks: the year's figures by effect on pay (gross, what came off it, take-home, and what was
 * paid on top) and a chart of where the gross pay went, both from one GET /paychecks/summary (the
 * year's by month, everyone's paychecks from every employer together; every year's by year), the
 * filters in the address, and a table of GET /paychecks with each one's gross, what came off it (as
 * printed) and net.
 */

const bar = vi.hoisted(() => ({
  props: null as null | { data: Record<string, unknown>[]; keys: string[]; indexBy: string; tooltip: (bar: { id: string; value: number; indexValue: string }) => ReactNode },
}));
vi.mock('@nivo/bar', () => ({
  ResponsiveBar: (props: typeof bar.props) => {
    bar.props = props;
    return null;
  },
}));

Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const kit = person(2, 'Kit');
const acme = employer(1, 'Acme Corp', { paycheck_count: 2 });

const first = paycheck({
  n: 1,
  person: robin,
  employer: acme,
  line_items: [
    lineItem(1, categoryAt('Earnings › Regular pay'), 'REGULAR', '2500.00', { hours: '80.00', rate: '31.2500' }),
    lineItem(2, categoryAt('Taxes › Federal income tax'), 'FED WH', '-300.00'),
    lineItem(3, categoryAt('Taxes › Social Security'), 'FICA', '-155.00'),
    lineItem(4, categoryAt('Retirement › Traditional 401(k)/403(b)'), '401K', '-125.00'),
    lineItem(5, categoryAt('Health & benefits › Medical'), 'MED PRETAX', '-80.50'),
  ],
  attachment_count: 1,
});
const second = paycheck({
  n: 2,
  person: robin,
  employer: acme,
  pay_date: '2026-10-30',
  sequence: 2,
  line_items: [lineItem(6, categoryAt('Earnings › Bonus'), 'BONUS', '500.00'), lineItem(7, categoryAt('Taxes › Federal income tax'), 'FED WH', '-110.00')],
});

const tree = defaultTree();
const yearTotals = (earnings: string, taxes: string, retirement: string, health: string, employerPaid: string) =>
  totalsFrom([
    [groupOf(tree, 'Earnings'), earnings],
    [groupOf(tree, 'Taxes'), taxes],
    [groupOf(tree, 'Retirement'), retirement],
    [groupOf(tree, 'Health & benefits'), health],
    [groupOf(tree, 'Employer-paid'), employerPaid],
  ]);
const yearSummary = report({
  period: 'year',
  periods: [
    { period: '2025', paycheck_count: 20, gross_pay: '50000.00', net_pay: '36000.00', ...yearTotals('50000.00', '-9000.00', '-4000.00', '-1000.00', '2000.00') },
    { period: '2026', paycheck_count: 2, gross_pay: '3000.00', net_pay: '2229.50', ...yearTotals('3000.00', '-565.00', '-125.00', '-80.50', '0.00') },
  ],
  rows: [],
});
/** 2026 by month: October's paycheck and November's, each month everyone's, every employer's. */
const monthSummary = report({
  period: 'month',
  periods: [
    { period: '2026-10', paycheck_count: 1, gross_pay: '500.00', net_pay: '390.00', ...yearTotals('500.00', '-110.00', '0.00', '0.00', '0.00') },
    { period: '2026-11', paycheck_count: 1, gross_pay: '2500.00', net_pay: '1839.50', ...yearTotals('2500.00', '-455.00', '-125.00', '-80.50', '0.00') },
  ],
  rows: [],
});
const summaries = (req: ApiRequest) => (req.query.get('period') === 'month' ? monthSummary : yearSummary);

let api: ReturnType<typeof mockApi>;
const show = (route = '/paychecks', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin, kit] },
    'GET /employers': { employers: [acme] },
    'GET /paychecks/summary': summaries,
    'GET /paychecks': paycheckPage([listItem(first), listItem(second)]),
    'GET /paycheck-categories': tree,
    ...routes,
  });
  return renderWithProviders(<Theme><PaychecksPage /></Theme>, { route });
};

/** The last request the list asked for. */
const lastList = () => {
  const calls = api.calls('GET /paychecks');
  return calls[calls.length - 1];
};
const taxes = groupOf(tree, 'Taxes').uuid;
const retirement = groupOf(tree, 'Retirement').uuid;
const health = groupOf(tree, 'Health & benefits').uuid;

const rows = () =>
  within(screen.getByRole('region', { name: 'Paychecks' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Paychecks', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');

  it('shows this year’s figures and its paychecks, what came off them as printed', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Paychecks' })).toBeInTheDocument();
    await screen.findByRole('link', { name: /Nov 13, 2026, Robin, Acme Corp/ });

    // The list, the band and the chart are this year's: the list one page of it, the band and the
    // chart its months, from one summary (the other is every year's, for the year filter).
    expect(api.calls('GET /paychecks').map((req) => Object.fromEntries(req.query))).toEqual([{ page: '1', limit: '50', from: '2026-01-01', to: '2026-12-31' }]);
    const summaryCalls = api.calls('GET /paychecks/summary').map((req) => Object.fromEntries(req.query));
    expect(summaryCalls).toHaveLength(2);
    expect(summaryCalls).toEqual(expect.arrayContaining([{ period: 'year' }, { period: 'month', from: '2026-01-01', to: '2026-12-31' }]));

    const band = within(screen.getByRole('group', { name: 'Paychecks, 2026 to date' }));
    await waitFor(() => expect(band.getByText('$3,000.00')).toBeInTheDocument());
    // The months added up. Taxes 565, retirement 125, health 80.50: 770.50 came off; nothing paid on top this year.
    expect(band.getByText('Taken out').closest('.stat')).toHaveTextContent('$770.50');
    expect(band.getByText('$2,229.50')).toBeInTheDocument();
    expect(band.getByText(/2 paychecks/)).toBeInTheDocument();
    expect(band.queryByText('Paid on top')).toBeNull();

    expect(rows()).toEqual([
      ['Nov 13, 2026Robin · Acme Corp', 'Robin', 'Acme Corp', '$2,500.00', '$660.50', '$1,839.50', ''],
      ['Oct 30, 2026 · check 2Robin · Acme Corp', 'Robin', 'Acme Corp', '$500.00', '$110.00', '$390.00', ''],
    ]);
    // A paperclip where a document is attached.
    expect(screen.getByRole('img', { name: '1 document' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Nov 13, 2026, Robin, Acme Corp/ })).toHaveAttribute('href', `/paychecks/${first.uuid}`);

    // The chart: the year month by month, everyone's paychecks together, split into take-home and
    // each group that came off it, as printed; a month without a group has 0 of it.
    expect(screen.getByRole('region', { name: 'Where gross pay went, by month' })).toHaveTextContent('$3,000.00 gross pay in 2 months, $2,229.50 of it taken home.');
    expect(bar.props?.keys).toEqual(['take_home', taxes, retirement, health]);
    expect(bar.props?.data).toEqual([
      { bar: '2026-10', take_home: 390, [taxes]: 110, [retirement]: 0, [health]: 0 },
      { bar: '2026-11', take_home: 1839.5, [taxes]: 455, [retirement]: 125, [health]: 80.5 },
    ]);
    // Its hover names the month and the part, no paycheck, person or employer.
    render(<>{bar.props?.tooltip({ id: taxes, value: 455, indexValue: '2026-11' })}</>);
    expect(screen.getByText('November 2026 · Taxes: $455.00')).toBeInTheDocument();
    // Its data table, a month a row.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show data' }));
    const figure = screen.getByRole('table', { name: 'Where gross pay went, by month' });
    expect(within(figure).getAllByRole('row').map((row) => row.textContent)).toEqual([
      'MonthTake-homeTaxesRetirementHealth & benefits',
      'October 2026$390.00$110.00$0.00$0.00',
      'November 2026$1,839.50$455.00$125.00$80.50',
    ]);
  });

  it('takes the chart away when the filters leave the year no paychecks, never showing the last filter’s', async () => {
    const user = userEvent.setup();
    show('/paychecks', {
      'GET /paychecks/summary': (req: ApiRequest) => (req.query.get('person') === kit.uuid ? { ...monthSummary, periods: [] } : summaries(req)),
    });
    expect(await screen.findByRole('region', { name: 'Where gross pay went, by month' })).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    await user.click(await screen.findByRole('option', { name: 'Kit' }));
    await waitFor(() => expect(api.calls('GET /paychecks/summary').some((req) => req.query.get('person') === kit.uuid)).toBe(true));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Where gross pay went, by month' })).not.toBeInTheDocument());
  });

  it('shows a month without pay as an empty bar, not by leaving it out', async () => {
    const [october, november] = monthSummary.periods;
    show('/paychecks', {
      'GET /paychecks/summary': (req: ApiRequest) =>
        req.query.get('period') === 'month' ? { ...monthSummary, periods: [{ ...october, period: '2026-08' }, november] } : yearSummary,
    });
    const chart = await screen.findByRole('region', { name: 'Where gross pay went, by month' });
    // August and November had pay; September and October none. The count is of the months with pay.
    expect(bar.props?.data.map((row) => [row.bar, row.take_home])).toEqual([
      ['2026-08', 390],
      ['2026-09', 0],
      ['2026-10', 0],
      ['2026-11', 1839.5],
    ]);
    expect(chart).toHaveTextContent('$3,000.00 gross pay in 2 months, $2,229.50 of it taken home.');
  });

  it('filters by person, and by every year, through the address', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('link', { name: /Nov 13, 2026/ });
    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    await user.click(await screen.findByRole('option', { name: 'Kit' }));
    await waitFor(() => expect(lastList()?.query.get('person')).toBe(kit.uuid));

    await user.click(screen.getByRole('combobox', { name: 'Year' }));
    // The years with paychecks, newest first, then every year.
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['2026', '2025', 'All years']);
    await user.click(screen.getByRole('option', { name: 'All years' }));
    await waitFor(() => {
      const last = lastList();
      expect(last?.query.get('from')).toBeNull();
      expect(last?.query.get('person')).toBe(kit.uuid);
    });
    // Every year's figures: 2025's and 2026's, with what the employer paid on top in 2025.
    const all = within(screen.getByRole('group', { name: 'Paychecks, All years' }));
    expect(await all.findByText('$53,000.00')).toBeInTheDocument();
    expect(all.getByText('Paid on top').closest('.stat')).toHaveTextContent('$2,000.00');
    // The chart goes by year, from the band's summary: no months of every year are asked for.
    expect(await screen.findByRole('region', { name: 'Where gross pay went, by year' })).toBeInTheDocument();
    expect(bar.props?.data.map((row) => row.bar)).toEqual(['2025', '2026']);
    expect(api.calls('GET /paychecks/summary').filter((req) => req.query.get('period') === 'month' && req.query.get('from') === null)).toEqual([]);
  });

  it('says when there are none yet, and offers to add one', async () => {
    show('/paychecks', { 'GET /paychecks': paycheckPage([]), 'GET /paychecks/summary': report({ period: 'year', periods: [], rows: [] }) });
    expect(await screen.findByRole('heading', { name: 'No paychecks yet' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Add paycheck' })[0]).toHaveAttribute('href', '/paychecks/new');
  });

  it('says when the list didn’t load, as one page: one heading, one container, and a retry', async () => {
    const user = userEvent.setup();
    const { container } = show('/paychecks', { 'GET /paychecks': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    expect(await screen.findByRole('heading', { level: 1, name: "Paychecks didn't load" })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(container.querySelectorAll('[data-page-width]')).toHaveLength(1);
    expect(screen.getByText('Reference req-500')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.calls('GET /paychecks')).toHaveLength(2));
  });
});
