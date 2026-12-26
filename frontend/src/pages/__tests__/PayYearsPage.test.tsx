import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { person } from '../../test/paycheckFixtures';
import { payYearListItem } from '../../test/payYearFixtures';
import PayYearsPage from '../PayYearsPage';

/**
 * Pay years: a table of GET /pay-years, newest year first, each with its pay and where it comes
 * from, the paystubs' gross beside it, its counts, its issues and whether it is closed; the person
 * filter in the address; the Paychecks area's tabs; and a chart of each year's pay by person.
 */

type BarProps = {
  data: Record<string, unknown>[];
  keys: string[];
  colors: (bar: { id: string }) => string;
  fill: { id: string; match: (bar: { data: { indexValue: string } }) => boolean }[];
};
const bar = vi.hoisted(() => ({ props: null as null | BarProps }));
vi.mock('@nivo/bar', () => ({
  ResponsiveBar: (props: BarProps) => {
    bar.props = props;
    return null;
  },
}));

Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const kit = person(2, 'Kit');

const thisYear = payYearListItem({ person: robin, tax_year: 2026, year_ended: false, pay: 61000.5, pay_source: 'stubs', stub_gross_pay: 61000.5, w2_count: 0, paycheck_count: 21 });
const closed = payYearListItem({
  person: robin,
  tax_year: 2025,
  status: 'closed',
  closed_at: '2026-02-01T15:00:00.000Z',
  pay: 90000,
  pay_source: 'mixed',
  stub_gross_pay: 88000,
  w2_count: 1,
  paycheck_count: 24,
  employer_count: 2,
  issue_count: 2,
});
const kits = payYearListItem({ person: kit, tax_year: 2025, pay: 43000, pay_source: 'w2_box_5', stub_gross_pay: null, w2_count: 1, paycheck_count: 0 });

let api: ReturnType<typeof mockApi>;
const show = (route = '/paychecks/pay-years', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin, kit] },
    'GET /pay-years': { pay_years: [thisYear, closed, kits] },
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <PayYearsPage />
    </Theme>,
    { route },
  );
};

const lastList = () => {
  const calls = api.calls('GET /pay-years');
  return calls[calls.length - 1];
};

/** The table's rows after the header, each as its cells' text. */
const rows = () =>
  within(screen.getByRole('region', { name: 'Pay years' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Pay years', () => {
  pinTimeZone('UTC', '2026-11-30T12:00:00Z');

  it('charts each year’s pay by person, oldest first, the year not over hatched, each person in their own colour', async () => {
    const user = userEvent.setup();
    show('/paychecks/pay-years', { 'GET /pay-years': (req: ApiRequest) => ({ pay_years: req.query.get('person') === kit.uuid ? [kits] : [thisYear, closed, kits] }) });
    const chart = await screen.findByRole('region', { name: 'Pay by year' });
    expect(chart).toHaveTextContent('$133,000.00 in 2025, $61,000.50 in 2026 so far; the most, $133,000.00, in 2025.');
    expect(bar.props?.keys).toEqual([robin.uuid, kit.uuid]);
    expect(bar.props?.data).toEqual([
      { year: '2025', [robin.uuid]: 90000, [kit.uuid]: 43000 },
      { year: '2026', [robin.uuid]: 61000.5, [kit.uuid]: 0 },
    ]);
    // 2026 isn't over: its bars take the hatching.
    expect(bar.props?.fill.map((fill) => [fill.match({ data: { indexValue: '2026' } }), fill.match({ data: { indexValue: '2025' } })])).toEqual([[true, false]]);
    const kitsColour = bar.props?.colors({ id: kit.uuid });
    expect(kitsColour).not.toBe(bar.props?.colors({ id: robin.uuid }));
    await user.click(within(chart).getByRole('button', { name: 'Show data' }));
    expect(within(chart).getAllByRole('row').map((row) => row.textContent)).toEqual([
      'YearRobinKitHousehold',
      '2025$90,000.00$43,000.00$133,000.00',
      '2026 (so far)$61,000.50—$61,000.50',
    ]);

    // Kit's alone: Kit keeps their colour.
    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    await user.click(await screen.findByRole('option', { name: 'Kit' }));
    await waitFor(() => expect(bar.props?.keys).toEqual([kit.uuid]));
    expect(bar.props?.colors({ id: kit.uuid })).toBe(kitsColour);
  });

  it('lists each person’s years, newest first, with the pay and its source, the stubs’ gross, the counts, the issues and the status', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Pay years' })).toBeInTheDocument();
    await screen.findByRole('link', { name: '2026, Robin, open' });
    // Everyone's, unless the address names a person.
    expect(Object.fromEntries(api.calls('GET /pay-years')[0]?.query ?? [])).toEqual({});

    expect(rows()).toEqual([
      ['2026Robin', 'Robin', '$61,000.50from paystubs', '$61,000.50', '0', '21', 'None', 'OpenYear not over'],
      ['2025Robin', 'Robin', '$90,000.00W-2s and paystubs', '$88,000.00', '1', '24', '2 issues', 'ClosedFeb 1, 2026'],
      ['2025Kit', 'Kit', '$43,000.00from W-2s (box 5)', 'No paystubs', '1', '0', 'None', 'OpenCan be closed'],
    ]);
    expect(screen.getByRole('link', { name: '2025, Robin, closed' })).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2025`);
    expect(screen.getByRole('link', { name: '2025, Kit, open' })).toHaveAttribute('href', `/paychecks/pay-years/${kit.uuid}/2025`);

    // The Pay & Taxes area's tabs, Pay years current.
    const tabs = within(screen.getByRole('navigation', { name: 'Pay and taxes' }));
    expect(tabs.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/paychecks', '/paychecks/stock-grants', '/paychecks/w2s', '/paychecks/pay-years', '/paychecks/tax-filings']);
    expect(tabs.getAllByRole('link')[3]).toHaveAttribute('aria-current', 'page');
  });

  it('says on a closed year’s row when its saved figures couldn’t be read, so it shows today’s', async () => {
    show('/paychecks/pay-years', { 'GET /pay-years': { pay_years: [{ ...closed, statement_unreadable: true }, kits] } });
    const link = await screen.findByRole('link', { name: '2025, Robin, closed; saved figures unreadable: today’s shown' });
    expect(link).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2025`);
    expect(rows()[0]?.[7]).toBe('ClosedFeb 1, 2026Saved figures unreadable: today’s shown');
    expect(screen.getByText('Saved figures unreadable: today’s shown')).toHaveAttribute('data-accent-color', 'amber');
    // A year whose saved figures read says nothing of it.
    expect(rows()[1]?.[7]).toBe('OpenCan be closed');
  });

  it('filters by person through the address, and clears it', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('link', { name: '2026, Robin, open' });
    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    await user.click(await screen.findByRole('option', { name: 'Kit' }));
    await waitFor(() => expect(lastList()?.query.get('person')).toBe(kit.uuid));

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(lastList()?.query.get('person')).toBeNull());
  });

  it('reads the person from the address', async () => {
    show(`/paychecks/pay-years?person=${kit.uuid}`, { 'GET /pay-years': { pay_years: [kits] } });
    await screen.findByRole('link', { name: '2025, Kit, open' });
    expect(api.calls('GET /pay-years')[0]?.query.get('person')).toBe(kit.uuid);
    expect(screen.getByRole('combobox', { name: 'Person' })).toHaveTextContent('Kit');
  });

  it('ignores a person in the address that isn’t a uuid', async () => {
    show('/paychecks/pay-years?person=../admin');
    await screen.findByRole('link', { name: '2026, Robin, open' });
    expect(api.calls('GET /pay-years')[0]?.query.get('person')).toBeNull();
  });

  it('says when there are none yet, and when none are the person’s', async () => {
    show('/paychecks/pay-years', { 'GET /pay-years': { pay_years: [] } });
    expect(await screen.findByText('No pay years yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add paycheck' })).toHaveAttribute('href', '/paychecks/new');
    expect(screen.getByRole('link', { name: 'Add W-2' })).toHaveAttribute('href', '/paychecks/w2s/new');
  });

  it('says so when a person has none, with a way back to everyone’s', async () => {
    const user = userEvent.setup();
    show(`/paychecks/pay-years?person=${kit.uuid}`, { 'GET /pay-years': (req: ApiRequest) => ({ pay_years: req.query.get('person') ? [] : [thisYear] }) });
    expect(await screen.findByText('No pay years for this person')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    expect(await screen.findByRole('link', { name: '2026, Robin, open' })).toBeInTheDocument();
  });

  it('says when the list didn’t load, and tries again', async () => {
    const user = userEvent.setup();
    let failing = true;
    show('/paychecks/pay-years', { 'GET /pay-years': () => (failing ? apiError(500, 'Internal server error', 'INTERNAL_ERROR') : { pay_years: [thisYear] }) });
    expect(await screen.findByRole('heading', { name: "Pay years didn't load" })).toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('link', { name: '2026, Robin, open' })).toBeInTheDocument();
  });
});
