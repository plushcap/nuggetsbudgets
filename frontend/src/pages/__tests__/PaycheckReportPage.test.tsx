import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { category, categoryAt, defaultTree, employer, groupOf, person, refOf, report, totalsFrom, withCategories } from '../../test/paycheckFixtures';
import PaycheckReportPage from '../PaycheckReportPage';

/**
 * Reports → Paychecks: GET /paychecks/summary by month for a year (or by year), filtered by
 * person and employer: the band by effect on pay, the chart's parts of gross pay (take-home and
 * each group that comes off it), and a table of the ledger's categories under their groups by
 * period, as printed, with their hours.
 */

const bar = vi.hoisted(() => ({
  props: null as null | { data: Record<string, unknown>[]; keys: string[]; indexBy: string; axisBottom: { tickValues: string[]; format: (key: string) => string } },
}));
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
const base = defaultTree();
const anthem = category(1, groupOf(base, 'Health & benefits'), 'Anthem PPO', { counts_as: 'health_premium', tax_treatment: 'pre_tax' });
const categories = withCategories(base, anthem);
const [earningsGroup, taxesGroup, retirementGroup, healthGroup, , employerGroup] = categories.groups;
const totals = (earnings: string, taxes: string, retirement: string, health: string) =>
  totalsFrom([
    [earningsGroup, earnings],
    [taxesGroup, taxes],
    [retirementGroup, retirement],
    [healthGroup, health],
    [employerGroup, '100.00'],
  ]);
const at = (path: string) => refOf(categoryAt(path, categories));

const byMonth = report({
  period: 'month',
  periods: [
    { period: '2026-01', paycheck_count: 2, gross_pay: '5200.00', net_pay: '3800.00', ...totals('5200.00', '-1000.00', '-300.00', '-100.00') },
    { period: '2026-02', paycheck_count: 2, gross_pay: '5000.00', net_pay: '3660.00', ...totals('5000.00', '-960.00', '-280.00', '-100.00') },
  ],
  // As the API orders them: by period, then the tree's order.
  rows: [
    { period: '2026-01', category: at('Earnings › Regular pay'), amount: '5000.00', hours: '160.00' },
    { period: '2026-01', category: at('Earnings › Overtime'), amount: '200.00', hours: '4.00' },
    { period: '2026-01', category: at('Taxes › Federal income tax'), amount: '-1000.00', hours: null },
    { period: '2026-01', category: at('Retirement › Traditional 401(k)/403(b)'), amount: '-300.00', hours: null },
    { period: '2026-01', category: refOf(anthem), amount: '-100.00', hours: null },
    { period: '2026-01', category: at('Employer-paid › 401(k) match'), amount: '100.00', hours: null },
    { period: '2026-02', category: at('Earnings › Regular pay'), amount: '5000.00', hours: '160.00' },
    { period: '2026-02', category: at('Taxes › Federal income tax'), amount: '-960.00', hours: null },
    { period: '2026-02', category: at('Retirement › Traditional 401(k)/403(b)'), amount: '-280.00', hours: null },
    { period: '2026-02', category: refOf(anthem), amount: '-100.00', hours: null },
    { period: '2026-02', category: at('Employer-paid › 401(k) match'), amount: '100.00', hours: null },
  ],
});
const years = report({
  period: 'year',
  periods: [
    { period: '2025', paycheck_count: 26, gross_pay: '60000.00', net_pay: '44000.00', ...totals('60000.00', '-11000.00', '-3600.00', '-1400.00') },
    { period: '2026', paycheck_count: 4, gross_pay: '10200.00', net_pay: '7460.00', ...totals('10200.00', '-1960.00', '-580.00', '-200.00') },
  ],
  rows: [],
});

let api: ReturnType<typeof mockApi>;
const show = (route = '/reports/paychecks', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin] },
    'GET /employers': { employers: [acme] },
    'GET /paycheck-categories': categories,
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

  it('shows this year by month: the ledger’s categories under their groups, as printed, with their hours, gross and net', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Paychecks' })).toBeInTheDocument();
    await screen.findByRole('region', { name: 'By category' });
    const monthly = api.calls('GET /paychecks/summary').find((req) => req.query.get('period') === 'month');
    expect(Object.fromEntries(monthly?.query ?? [])).toEqual({ period: 'month', from: '2026-01-01', to: '2026-12-31' });

    // Gross pay, what came off it (taxes 1,960, retirement 580, health 200), take-home, and what was paid on top.
    const band = within(screen.getByRole('group', { name: 'Paychecks, 2026' }));
    expect(band.getByText('$10,200.00')).toBeInTheDocument();
    expect(band.getByText('$2,740.00')).toBeInTheDocument();
    expect(band.getByText('$7,460.00')).toBeInTheDocument();
    expect(band.getByText('$200.00')).toBeInTheDocument();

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
      ['Anthem PPO', '$100.00', '$100.00', '$200.00'],
      ['Employer-paid (not in gross or net pay)'],
      ['401(k) match', '$100.00', '$100.00', '$200.00'],
      ['Net pay', '$3,800.00', '$3,660.00', '$7,460.00'],
    ]);
    // The chart: each month's take-home and each group that came off its gross pay (none from Other deductions).
    // Each group's series keyed by its uuid, take-home by a key no group can have.
    expect(bar.props?.keys).toEqual(['take_home', taxesGroup.uuid, retirementGroup.uuid, healthGroup.uuid]);
    // Each bar keyed by its period, labelled by its month (`Jan`) along the bottom.
    expect(bar.props?.data[0]).toEqual({ bar: '2026-01', take_home: 3800, [taxesGroup.uuid]: 1000, [retirementGroup.uuid]: 300, [healthGroup.uuid]: 100 });
    expect(bar.props?.axisBottom.tickValues.map((key) => bar.props?.axisBottom.format(key))).toEqual(['Jan', 'Feb']);
  });

  it('exports the table as it shows it: gross pay, each category under its group, net pay', async () => {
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
      'Health & benefits,Anthem PPO,100.00,,100.00,,200.00,',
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

  it('lists the rows in the tree’s order, and a group of the ledger’s own by its name and effect', async () => {
    // A group the ledger added, paid on top, and moved to the top of its tree.
    const perks = { ...groupOf(base, 'Employer-paid'), uuid: categories.groups[0]?.uuid.replace(/.$/, 'f') ?? '', name: 'Perks', categories: [] };
    const gym = category(9, perks, 'Gym', { position: 0 });
    const reordered = { groups: [{ ...perks, categories: [gym] }, ...categories.groups] };
    const perksReport = report({
      period: 'month',
      periods: [{ period: '2026-01', paycheck_count: 1, gross_pay: '5000.00', net_pay: '5000.00', ...totalsFrom([[earningsGroup, '5000.00'], [perks, '40.00']]) }],
      rows: [
        { period: '2026-01', category: at('Earnings › Regular pay'), amount: '5000.00', hours: null },
        { period: '2026-01', category: refOf(gym), amount: '40.00', hours: null },
      ],
    });
    show('/reports/paychecks', { 'GET /paycheck-categories': reordered, 'GET /paychecks/summary': (req: ApiRequest) => (req.query.get('period') === 'year' ? years : perksReport) });
    await screen.findByRole('region', { name: 'By category' });
    expect(rowsOf('By category')).toEqual([
      ['Gross pay', '$5,000.00', '$5,000.00'],
      ['Perks (not in gross or net pay)'],
      ['Gym', '$40.00', '$40.00'],
      ['Earnings'],
      ['Regular pay', '$5,000.00', '$5,000.00'],
      ['Net pay', '$5,000.00', '$5,000.00'],
    ]);
    // Nothing came off pay: the chart has take-home only.
    expect(bar.props?.keys).toEqual(['take_home']);
  });

  it('keeps a group called “Take-home” or “period” a part of its own, named by its name', async () => {
    const user = userEvent.setup();
    const takeHome = { ...taxesGroup, name: 'Take-home' };
    const named = { ...retirementGroup, name: 'period' };
    const odd = report({
      period: 'month',
      periods: [
        { period: '2026-01', paycheck_count: 1, gross_pay: '5000.00', net_pay: '3700.00', ...totalsFrom([[earningsGroup, '5000.00'], [takeHome, '-1000.00'], [named, '-300.00']]) },
      ],
      rows: [
        { period: '2026-01', category: at('Earnings › Regular pay'), amount: '5000.00', hours: null },
        { period: '2026-01', category: { ...at('Taxes › Federal income tax'), group: { uuid: takeHome.uuid, name: takeHome.name, effect: takeHome.effect } }, amount: '-1000.00', hours: null },
        { period: '2026-01', category: { ...at('Retirement › Traditional 401(k)/403(b)'), group: { uuid: named.uuid, name: named.name, effect: named.effect } }, amount: '-300.00', hours: null },
      ],
    });
    show('/reports/paychecks', { 'GET /paychecks/summary': (req: ApiRequest) => (req.query.get('period') === 'year' ? years : odd) });
    await screen.findByRole('region', { name: 'By category' });
    // Net pay and the x axis keep their own keys; each group is a series of its own.
    expect(bar.props?.indexBy).toBe('bar');
    expect(bar.props?.keys).toEqual(['take_home', takeHome.uuid, named.uuid]);
    expect(bar.props?.data[0]).toEqual({ bar: '2026-01', take_home: 3700, [takeHome.uuid]: 1000, [named.uuid]: 300 });
    // The figure's table names them as the ledger does.
    await user.click(screen.getByRole('button', { name: 'Show data' }));
    const figure = screen.getByRole('table', { name: 'Where gross pay went' });
    expect(within(figure).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Period', 'Take-home', 'Take-home', 'period']);
    expect(within(figure).getAllByRole('row')[1]?.textContent).toBe('January 2026$3,700.00$1,000.00$300.00');
  });
});
