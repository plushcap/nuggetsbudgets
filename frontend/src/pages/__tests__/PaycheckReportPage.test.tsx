import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { builtin, detailNode, employer, person, refOf, report, tree } from '../../test/paycheckFixtures';
import PaycheckReportPage from '../PaycheckReportPage';

/**
 * Reports → Paychecks: GET /paychecks/summary by month for a year (or by year), filtered by
 * person and employer: the band, the chart's parts of gross pay, and a table of categories by
 * period as printed, earnings with their hours.
 */

const bar = vi.hoisted(() => ({ props: null as null | { data: Record<string, unknown>[]; keys: string[] } }));
vi.mock('@nivo/bar', () => ({
  ResponsiveBar: (props: typeof bar.props) => {
    bar.props = props;
    return null;
  },
}));
const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const acme = employer(1, 'Acme Corp');
const anthem = detailNode(1, 'medical', 'Anthem PPO');
const totals = (earnings: string, taxes: string, retirement: string, health: string) => ({
  earnings,
  taxes,
  retirement,
  health_benefits: health,
  other_deductions: '0.00',
  employer_paid: '100.00',
});

const byMonth = report({
  period: 'month',
  periods: [
    { period: '2026-01', paycheck_count: 2, gross_pay: '5200.00', net_pay: '3800.00', totals: totals('5200.00', '-1000.00', '-300.00', '-100.00') },
    { period: '2026-02', paycheck_count: 2, gross_pay: '5000.00', net_pay: '3660.00', totals: totals('5000.00', '-960.00', '-280.00', '-100.00') },
  ],
  rows: [
    { period: '2026-01', category: refOf(builtin('regular_pay')), amount: '5000.00', hours: '160.00' },
    { period: '2026-01', category: refOf(builtin('overtime')), amount: '200.00', hours: '4.00' },
    { period: '2026-02', category: refOf(builtin('regular_pay')), amount: '5000.00', hours: '160.00' },
    { period: '2026-01', category: refOf(builtin('federal_income_tax')), amount: '-1000.00', hours: null },
    { period: '2026-02', category: refOf(builtin('federal_income_tax')), amount: '-960.00', hours: null },
    { period: '2026-01', category: refOf(builtin('traditional_401k')), amount: '-300.00', hours: null },
    { period: '2026-02', category: refOf(builtin('traditional_401k')), amount: '-280.00', hours: null },
    { period: '2026-01', category: refOf(anthem), amount: '-100.00', hours: null },
    { period: '2026-02', category: refOf(anthem), amount: '-100.00', hours: null },
    { period: '2026-01', category: refOf(builtin('employer_401k_match')), amount: '100.00', hours: null },
    { period: '2026-02', category: refOf(builtin('employer_401k_match')), amount: '100.00', hours: null },
  ],
});
const years = report({
  period: 'year',
  periods: [
    { period: '2025', paycheck_count: 26, gross_pay: '60000.00', net_pay: '44000.00', totals: totals('60000.00', '-11000.00', '-3600.00', '-1400.00') },
    { period: '2026', paycheck_count: 4, gross_pay: '10200.00', net_pay: '7460.00', totals: totals('10200.00', '-1960.00', '-580.00', '-200.00') },
  ],
  rows: [],
});

let api: ReturnType<typeof mockApi>;
const show = (route = '/reports/paychecks', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin] },
    'GET /employers': { employers: [acme] },
    'GET /paycheck-categories': tree(anthem),
    'GET /paychecks/summary': (req: ApiRequest) => (req.query.get('period') === 'year' ? years : byMonth),
    ...routes,
  });
  return renderWithProviders(<Theme><PaycheckReportPage /></Theme>, { route });
};

const rowsOf = (title: string) =>
  within(screen.getByRole('region', { name: title }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  bar.props = null;
  saved.files = [];
});

describe('The paychecks report', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');

  it('shows this year by month: categories as printed, earnings with their hours, gross and net', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Paychecks' })).toBeInTheDocument();
    await screen.findByRole('region', { name: 'By category' });
    const monthly = api.calls('GET /paychecks/summary').find((req) => req.query.get('period') === 'month');
    expect(Object.fromEntries(monthly?.query ?? [])).toEqual({ period: 'month', from: '2026-01-01', to: '2026-12-31' });

    const band = within(screen.getByRole('group', { name: 'Paychecks, 2026' }));
    expect(band.getByText('$10,200.00')).toBeInTheDocument();
    expect(band.getByText('$1,960.00')).toBeInTheDocument();
    expect(band.getByText('$580.00')).toBeInTheDocument();
    expect(band.getByText('$7,460.00')).toBeInTheDocument();

    expect(rowsOf('By category')).toEqual([
      ['Gross pay', '$5,200.00', '$5,000.00', '$10,200.00'],
      ['Earnings'],
      ['Regular pay', '$5,000.00160 h', '$5,000.00160 h', '$10,000.00320 h'],
      ['Overtime', '$200.004 h', '—', '$200.004 h'],
      ['Taxes'],
      ['Federal income tax', '$1,000.00', '$960.00', '$1,960.00'],
      ['Retirement'],
      ['Traditional 401(k)/403(b)', '$300.00', '$280.00', '$580.00'],
      ['Health & benefits'],
      ['Medical › Anthem PPO', '$100.00', '$100.00', '$200.00'],
      ['Employer-paid (not in gross or net pay)'],
      ['401(k) match', '$100.00', '$100.00', '$200.00'],
      ['Net pay', '$3,800.00', '$3,660.00', '$7,460.00'],
    ]);
    // The chart: each month's take-home and what came off its gross pay.
    expect(bar.props?.keys).toEqual(['Take-home', 'Taxes', 'Retirement', 'Health & benefits', 'Other deductions']);
    expect(bar.props?.data[0]).toEqual({ period: 'Jan', 'Take-home': 3800, Taxes: 1000, Retirement: 300, 'Health & benefits': 100, 'Other deductions': 0 });
  });

  it('exports the table as it shows it: gross pay, each category, net pay', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('region', { name: 'By category' });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0]?.name).toBe('paychecks-2026.csv');
    expect((await saved.files[0]?.blob.text())?.split('\n')).toEqual([
      'group,category,2026-01,2026-01 hours,2026-02,2026-02 hours,total,total hours',
      ',Gross pay,5200.00,,5000.00,,10200.00,',
      'Earnings,Regular pay,5000.00,160,5000.00,160,10000.00,320',
      'Earnings,Overtime,200.00,4,,,200.00,4',
      'Taxes,Federal income tax,1000.00,,960.00,,1960.00,',
      'Retirement,Traditional 401(k)/403(b),300.00,,280.00,,580.00,',
      'Health & benefits,Medical › Anthem PPO,100.00,,100.00,,200.00,',
      'Employer-paid,401(k) match,100.00,,100.00,,200.00,',
      ',Net pay,3800.00,,3660.00,,7460.00,',
    ]);
  });

  it('switches to years, and filters by person', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('region', { name: 'By category' });
    await user.click(screen.getByRole('button', { name: 'By year' }));
    await waitFor(() => expect(screen.getByRole('group', { name: 'Paychecks, Every year' })).toHaveTextContent('$70,200.00'));
    expect(screen.queryByRole('combobox', { name: 'Year' })).toBeNull();

    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    await user.click(await screen.findByRole('option', { name: 'Robin' }));
    await waitFor(() =>
      expect(api.calls('GET /paychecks/summary').some((req) => req.query.get('period') === 'year' && req.query.get('person') === robin.uuid)).toBe(true),
    );
  });

  it('says so when there are no paychecks in the range', async () => {
    show('/reports/paychecks?year=2024', { 'GET /paychecks/summary': (req: ApiRequest) => (req.query.get('from') ? report({ period: 'month', periods: [], rows: [] }) : years) });
    expect(await screen.findByRole('heading', { name: 'No paychecks in this range' })).toBeInTheDocument();
    expect(api.calls('GET /paychecks/summary').some((req) => req.query.get('from') === '2024-01-01')).toBe(true);
  });
});
