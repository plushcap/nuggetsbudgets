import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { tag, transaction, uuidFor } from '../../test/fixtures';
import { usePageChrome } from '../../components/shell/pageChrome';
import { CHART_RANGE_OPTIONS } from '../../utils/chartRanges';
import ViewTagPage, { chartBucketStarts, sharesOfWhole } from '../ViewTagPage';

// jsdom lacks the pointer-capture APIs Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

// The chart needs a laid-out DOM; the figures and tables around it are what is checked.
vi.mock('@nivo/bar', () => ({ ResponsiveBar: () => null }));

const root = tag({ id: 1, name: 'Trips', is_report_root: true, child_count: 1 });
const holiday = tag({ id: 2, name: 'Holiday', parent_id: 1, level: 1, parent_name: 'Trips', parent_uuid: root.uuid, hierarchy_path: 'Trips > Holiday', child_count: 3 });
const child = (id: number, name: string) =>
  tag({ id, name, parent_id: 2, level: 2, parent_name: 'Holiday', parent_uuid: holiday.uuid, hierarchy_path: `Trips > Holiday > ${name}` });
const ferry = child(11, 'Ferry');
const hotel = child(12, 'Hotel');
const snacks = child(13, 'Snacks');

const slice = (of: ReturnType<typeof tag>, net: number, count = 1) => ({
  id: of.id, uuid: of.uuid, name: of.name, color: of.color, icon: of.icon, is_parent: false, value: Math.abs(net), net, count,
});

/**
 * The page's routes; `breakdown` answers by the range asked for, and the tag has
 * `transactionTotal` transactions: every page asked for answers one row and that total.
 */
const api = (breakdown: (req: ApiRequest) => unknown[] = () => [], transactionTotal = 0) =>
  mockApi({
    'GET /tags': [root, holiday, ferry, hotel, snacks],
    'GET /tags/:uuid': holiday,
    'GET /tags/:uuid/summary': {
      tag_id: 2, tag_name: 'Holiday', tag_uuid: holiday.uuid, hierarchy_path: 'Trips > Holiday',
      transaction_count: 3, total_amount: '-0.16', income_amount: '0.00', expense_amount: '0.16',
    },
    'GET /tags/:uuid/breakdown': (req: ApiRequest) => ({ breakdown: breakdown(req) }),
    'GET /tags/:uuid/timeseries': { bucket: 'month', series: [] },
    'GET /tags/:uuid/transactions': ({ query }: ApiRequest) => ({
      transactions: transactionTotal === 0 ? [] : [transaction({ id: 1, description: 'Ferry ticket', amount: '-40.00' })],
      total: transactionTotal,
      limit: Number(query.get('limit')),
      offset: Number(query.get('offset')),
    }),
    // The household's time zone (today), and the lists the transaction table's quick actions read.
    'GET /settings/general': [],
    'GET /budgets/periods': [],
    'GET /budgets/items': [],
    'GET /tenants/current/users': [],
    'POST /tags': (req: ApiRequest) => ({
      status: 201,
      body: { id: 99, uuid: uuidFor(34, 99), name: (req.body as { name: string }).name, color: null, icon: null, parent_id: 2, level: 2, description: null, sort_order: 0, is_active: true, created_at: '2026-10-01T12:00:00.000Z', updated_at: null },
    }),
  });

/** What the page asks the shell's breadcrumb to show. */
const Trail = () => <output data-testid="trail">{(usePageChrome().trail?.parents ?? []).map((crumb) => `${crumb.label}=${crumb.to}`).join(' / ')}</output>;

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Trail />
      <Routes>
        <Route path="/tags/:tagUuid" element={<ViewTagPage />} />
        <Route path="/tags" element={<p>The tags page</p>} />
      </Routes>
    </Theme>,
    { route: `/tags/${holiday.uuid}` },
  );

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem('transaction-page-size');
});

describe('ViewTagPage', () => {
  // The shares were of a float total: 0.01 + 0.14 + 0.01 is 0.16000000000000003, so a share
  // of exactly 6.25% read 6.2% where its cents make it 6.3%. They are of whole cents, and add
  // up to 100: of the two 6.25% shares, the first takes the tenth left over.
  it("works out each sub-tag's share of a total added in whole cents, and the shares add up to 100", async () => {
    api(() => [slice(ferry, -0.01), slice(hotel, -0.14), slice(snacks, -0.01)]);
    renderPage();
    const table = within(await screen.findByRole('region', { name: 'Breakdown' }));
    await table.findByText('87.5%');
    const share = (name: string) => within(table.getByRole('rowheader', { name }).closest('tr') as HTMLElement).getAllByRole('cell')[1].textContent;
    expect(share('Ferry')).toBe('6.3%');
    expect(share('Hotel')).toBe('87.5%');
    expect(share('Snacks')).toBe('6.2%');
    const total = within(table.getByRole('rowheader', { name: 'Total' }).closest('tr') as HTMLElement);
    expect(total.getByText('100%')).toBeInTheDocument();
    expect(total.getByText('($0.16)')).toBeInTheDocument();
  });

  it('lists every child tag, each a link to its own page, with a dash for one without transactions', async () => {
    api(() => [slice(hotel, -120)]);
    renderPage();
    const table = within(await screen.findByRole('region', { name: 'Breakdown' }));
    expect(await table.findByRole('link', { name: 'Hotel' })).toHaveAttribute('href', `/tags/${hotel.uuid}`);
    expect(table.getByRole('link', { name: 'Ferry' })).toHaveAttribute('href', `/tags/${ferry.uuid}`);
    const ferryRow = within(table.getByRole('rowheader', { name: 'Ferry' }).closest('tr') as HTMLElement);
    expect(ferryRow.getAllByText('—')).toHaveLength(2);
    await waitFor(() => expect(within(table.getByRole('rowheader', { name: 'Hotel' }).closest('tr') as HTMLElement).getByText('100.0%')).toBeInTheDocument());
  });

  it('sums this calendar year and this calendar month in the band, and names the largest child tag', async () => {
    // A day well inside a month and a year, so the test doesn't depend on the day it runs: in
    // December this month also ends on 31 December, and it read as the year.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
    try {
      const server = api((req) => {
        const start = req.query.get('start_date') ?? '';
        const end = req.query.get('end_date');
        // The year is 1 January to 31 December; a month starts on the 1st (December's ends on the 31st too).
        if (start.endsWith('-01-01') && end?.endsWith('-12-31')) return [slice(ferry, -40, 2), slice(hotel, -300.5, 3)];
        if (end && start.endsWith('-01')) return [slice(hotel, -75.25, 1)];
        return [];
      });
      renderPage();
      expect(await screen.findByText('($340.50)')).toBeInTheDocument(); // this year
      expect(screen.getByText('Across 3 child tags')).toBeInTheDocument();
      expect(await screen.findByText('($75.25)')).toBeInTheDocument(); // this month
      expect(screen.getByText('1 transaction')).toBeInTheDocument();
      const band = within(screen.getByRole('group', { name: 'Holiday at a glance' }));
      expect(band.getByText('Largest')).toBeInTheDocument();
      expect(band.getByText('Hotel')).toBeInTheDocument();
      expect(band.getByText('($300.50)')).toBeInTheDocument();

      const ranges = server.calls('GET /tags/:uuid/breakdown').map((req) => `${req.query.get('start_date')}..${req.query.get('end_date')}`);
      expect(ranges).toContain('2026-01-01..2026-12-31');
      expect(ranges).toContain('2026-11-01..2026-11-30');
      expect(server.unhandled).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the breadcrumb the tag's parents, top-level first, and shows its facts and all-time totals", async () => {
    api();
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Holiday' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('trail')).toHaveTextContent(`Trips=/tags/${root.uuid}`));
    const about = within(screen.getByRole('region', { name: 'About this tag' }));
    expect(about.getByRole('link', { name: 'Trips' })).toHaveAttribute('href', `/tags/${root.uuid}`);
    expect(about.getByText('In Trips')).toBeInTheDocument();
    const allTime = within(screen.getByRole('region', { name: 'All time' }));
    expect(await allTime.findByText('3')).toBeInTheDocument();
    expect(allTime.getAllByText('($0.16)')).toHaveLength(2); // spent, and net
    expect(screen.getByRole('link', { name: 'Reports → Money flow' })).toHaveAttribute('href', `/reports/sankey/${root.uuid}`);
    expect(screen.getByText('No transactions carry this tag')).toBeInTheDocument();
  });

  it('opens the Tags page on this tag for Edit tag', async () => {
    api();
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit tag' }));
    expect(await screen.findByText('The tags page')).toBeInTheDocument();
  });

  it('adds a child tag under this tag', async () => {
    const server = api();
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Add child tag' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add child tag' }));
    await userEvent.type(dialog.getByRole('textbox', { name: /^Name/ }), 'Souvenirs');
    await userEvent.click(dialog.getByRole('button', { name: 'Add tag' }));
    await waitFor(() => expect(server.calls('POST /tags')).toHaveLength(1));
    expect(server.calls('POST /tags')[0].body).toMatchObject({ name: 'Souvenirs', parent_id: 2 });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
  it('asks for pages of the rows-per-page size, and of the size chosen in its footer, from the page holding the first row shown', async () => {
    const server = api(() => [], 300);
    const lastPage = () => {
      const calls = server.calls('GET /tags/:uuid/transactions');
      return Object.fromEntries(calls[calls.length - 1]?.query ?? []);
    };
    renderPage();
    await waitFor(() => expect(lastPage()).toEqual({ limit: '50', offset: '0' }));
    expect(await screen.findByText('Showing 1 to 50 of 300 transactions')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Page 3' }));
    await waitFor(() => expect(lastPage()).toEqual({ limit: '50', offset: '100' }));

    // Page 3 of 50 starts at row 101, which is on page 2 of 100.
    await user.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    await user.click(await screen.findByRole('option', { name: '100' }));
    await waitFor(() => expect(lastPage()).toEqual({ limit: '100', offset: '100' }));
    expect(await screen.findByText('Showing 101 to 200 of 300 transactions')).toBeInTheDocument();
    expect(localStorage.getItem('transaction-page-size')).toBe('100');
  });

  // The footer holds the picker: shown while a size could change what shows, even on one page.
  it('shows the footer for more rows than the smallest size, and not for fewer', async () => {
    api(() => [], 40);
    const { unmount } = renderPage();
    expect(await screen.findByRole('combobox', { name: 'Rows per page' })).toHaveTextContent('50');
    unmount();

    api(() => [], 25);
    renderPage();
    expect((await screen.findAllByText('Ferry ticket')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('combobox', { name: 'Rows per page' })).not.toBeInTheDocument();
  });
});

describe('sharesOfWhole', () => {
  it('gives tenths of a percent that add up to 1000', () => {
    expect(sharesOfWhole([1, 14, 1])).toEqual([63, 875, 62]);
    expect(sharesOfWhole([1, 1, 1])).toEqual([334, 333, 333]);
    expect(sharesOfWhole([581834, 86369, 120185, 368787, 52133]).reduce((sum, share) => sum + share, 0)).toBe(1000);
  });

  it('is all zero when there is nothing to share', () => {
    expect(sharesOfWhole([0, 0])).toEqual([0, 0]);
    expect(sharesOfWhole([])).toEqual([]);
  });
});

describe('chartBucketStarts', () => {
  const range = (key: string) => CHART_RANGE_OPTIONS.find((option) => option.key === key)!;

  it('draws whole months, ending with the one today is in', () => {
    const months = chartBucketStarts(range('12m'), '2026-11-14');
    expect(months).toHaveLength(12);
    expect(months[0]).toBe('2025-12-01');
    expect(months[11]).toBe('2026-11-01');
  });

  it('draws a day range up to today', () => {
    const days = chartBucketStarts(range('1m'), '2026-03-02');
    expect(days).toHaveLength(30);
    expect(days[0]).toBe('2026-02-01');
    expect(days[29]).toBe('2026-03-02');
  });

  it('starts weeks on Sunday, as the server buckets them', () => {
    const weeks = chartBucketStarts(range('3m'), '2026-11-14'); // a Saturday
    expect(weeks[0]).toBe('2026-08-09'); // the Sunday on or before August 14
    expect(weeks[weeks.length - 1]).toBe('2026-11-08');
  });
});
