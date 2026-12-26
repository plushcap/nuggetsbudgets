import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { pickDate } from '../../test/datePicker';
import { UPLOADS_TO_TOP, security, uuidFor } from '../../test/fixtures';
import { ACME_STOCK, GLBX_STOCK, acme, globex, grant, grantDetail, grantList, price, robin, sam, vest, vestDetail } from '../../test/stockGrantFixtures';
import { pinTimeZone } from '../../test/timeZone';
import AddStockGrantPage from '../AddStockGrantPage';
import EditStockGrantPage from '../EditStockGrantPage';
import StockGrantPage from '../StockGrantPage';
import StockGrantsPage from '../StockGrantsPage';
import StockVestPage from '../StockVestPage';

/**
 * The Stock grants pages: what is still to vest and never called the household's; each grant and
 * vest; adding and editing one with its schedule; what happened at a vest; the last day at a job.
 * Any person, employer and stock: two of each are used throughout.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const past = vest(1, '2026-05-15', '10', { status: 'vested', value: null });
const next = vest(2, '2026-12-15', '20', { value: '2400.00', value_after_withholding: '1837.20' });
const last = vest(3, '2027-05-15', '30', { value: '3600.00', value_after_withholding: '2755.80' });
const robins = grant(1, [past, next, last], { shares: '70', grant_number: 'G-1', notes: 'Joining grant' });
const sams = grant(2, [vest(4, '2027-01-10', '8', { value: '400.00', value_after_withholding: '306.20' })], {
  person: { uuid: String(sam.uuid), name: 'Sam' },
  employer: { uuid: globex.uuid, name: 'Globex' },
  security: GLBX_STOCK,
  grant_date: '2025-01-10',
});

let api: ReturnType<typeof mockApi>;
const show = (route: string, routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin, sam] },
    'GET /employers': { employers: [acme, globex] },
    'GET /investments/securities': [security({ id: 1, ticker: 'ACME', name: ACME_STOCK.name }), security({ id: 2, ticker: 'GLBX', name: GLBX_STOCK.name })],
    'GET /documents/folders': { folders: [], unfiled: 0, total: 0 },
    'GET /stock-grants/:uuid/attachments': { attachments: [], upload_folder: UPLOADS_TO_TOP },
    'GET /stock-vests/:uuid/attachments': { attachments: [], upload_folder: UPLOADS_TO_TOP },
    'GET /stock-grants': grantList([robins, sams], [price(), price(GLBX_STOCK, { latest: '50.00' })]),
    'GET /stock-grants/:uuid': grantDetail(robins),
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/paychecks/stock-grants" element={<StockGrantsPage />} />
        <Route path="/paychecks/stock-grants/new" element={<AddStockGrantPage />} />
        <Route path="/paychecks/stock-grants/:uuid" element={<StockGrantPage />} />
        <Route path="/paychecks/stock-grants/:uuid/edit" element={<EditStockGrantPage />} />
        <Route path="/paychecks/stock-vests/:uuid" element={<StockVestPage />} />
      </Routes>
    </Theme>,
    { route },
  );
};
const choose = async (user: UserEvent, combobox: HTMLElement, option: string) => {
  await user.click(combobox);
  await user.click(await screen.findByRole('option', { name: option }));
};
const vestRow = (n: number) => within(screen.getByRole('group', { name: `Vest ${n}` }));

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Stock grants', () => {
  it('leads with what is still to vest, says it isn’t theirs yet, and lists each grant and vest', async () => {
    show('/paychecks/stock-grants');
    const band = within(await screen.findByRole('group', { name: 'Stock still to vest' }));
    // 2,400 + 3,600 + 400, of both people's stocks.
    expect(band.getByText('$6,400.00')).toBeInTheDocument();
    expect(band.getByText('$4,899.20')).toBeInTheDocument();
    expect(band.getByText('Dec 15, 2026')).toBeInTheDocument();
    expect(band.getByText('20 ACME in 28 days')).toBeInTheDocument();
    expect(screen.getByText(/none of it is in your net worth/)).toBeInTheDocument();
    expect(screen.getByText('10 without a vest date')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'ACME grant of May 15, 2025' })[0]).toHaveAttribute('href', `/paychecks/stock-grants/${robins.uuid}`);
    expect(screen.getByRole('link', { name: 'GLBX grant of Jan 10, 2025' })).toBeInTheDocument();
    // Two people have grants, so a vest says whose it is; a past one without a price asks for it.
    expect(screen.getByText('Sam · GLBX grant of Jan 10, 2025')).toBeInTheDocument();
    expect(screen.getByText('Add the price')).toBeInTheDocument();
  });

  it('has no total while a stock has no price, and offers to fetch a year of them', async () => {
    const user = userEvent.setup();
    const unpriced = grant(3, [vest(5, '2027-03-01', '5')]);
    show('/paychecks/stock-grants', { 'GET /stock-grants': grantList([unpriced], []), 'POST /stock-grants/prices': { securities: 1, closes: 251, failed: 0 } });
    expect(await screen.findByText('A stock has no price yet')).toBeInTheDocument();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Get a year of prices' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('251 days of prices added'));
  });

  it('starts empty, with a way to add one', async () => {
    show('/paychecks/stock-grants', { 'GET /stock-grants': grantList([], []) });
    expect(await screen.findByText('No stock grants yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Last day at a job' })).not.toBeInTheDocument();
  });

  it('says so when they don’t load', async () => {
    show('/paychecks/stock-grants', { 'GET /stock-grants': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    expect(await screen.findByText("Stock grants didn't load")).toBeInTheDocument();
  });

  it('records the last day at one job, not at the other person’s', async () => {
    const user = userEvent.setup();
    show('/paychecks/stock-grants', { 'POST /stock-grants/last-day': { forfeited: 1 } });
    await user.click(await screen.findByRole('button', { name: 'Last day at a job' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Choose the job.')).toBeInTheDocument();
    await choose(user, dialog.getByRole('combobox', { name: /^Job/ }), 'Sam at Globex');
    // Nothing recorded for it: an empty day clears.
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST /stock-grants/last-day')[0]?.body).toEqual({ person_uuid: String(sam.uuid), employer_uuid: globex.uuid, last_day: null }));
    expect(toast.success).toHaveBeenCalledWith('Last day cleared');
  });
});

describe('One stock grant', () => {
  it('shows its vests, facts, price and notes, and deletes after a confirmation', async () => {
    const user = userEvent.setup();
    show(`/paychecks/stock-grants/${robins.uuid}`, { 'DELETE /stock-grants/:uuid': { deleted: true, uuid: robins.uuid } });
    expect(await screen.findByRole('heading', { level: 1, name: 'ACME grant of May 15, 2025' })).toBeInTheDocument();
    expect(screen.getByText('Joining grant')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Dec 15, 2026' })).toHaveAttribute('href', `/paychecks/stock-vests/${next.uuid}`);
    expect(screen.getByText('Middle of the past year (median)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/shares already in Investments stay there/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.calls('DELETE /stock-grants/:uuid')).toHaveLength(1));
    expect(await screen.findByRole('heading', { level: 1, name: 'Stock grants' })).toBeInTheDocument();
  });

  it('says so when there is no such grant', async () => {
    show(`/paychecks/stock-grants/${uuidFor(120, 9)}`, { 'GET /stock-grants/:uuid': apiError(404, 'Stock grant not found', 'STOCK_GRANT_NOT_FOUND') });
    expect(await screen.findByRole('link', { name: /stock grants/i })).toBeInTheDocument();
  });
});

describe('Adding and editing a stock grant', () => {
  pinTimeZone('UTC', '2026-11-17T12:00:00Z');

  it('adds any person’s grant of any stock, with its schedule', async () => {
    const user = userEvent.setup();
    show('/paychecks/stock-grants/new', { 'POST /stock-grants': { status: 201, body: grantDetail(sams, null) } });
    // It starts from the newest grant's person, employer and stock.
    expect(await screen.findByRole('combobox', { name: /^Stock/ })).toHaveTextContent('ACME · Acme Corp stock');
    await user.click(screen.getByRole('button', { name: 'Add stock grant' }));
    expect(await screen.findByText('Pick the day it was granted.')).toBeInTheDocument();
    expect(api.calls('POST /stock-grants')).toHaveLength(0);

    await choose(user, screen.getByRole('combobox', { name: /^Whose it is/ }), 'Sam');
    await choose(user, screen.getByRole('combobox', { name: /^Employer/ }), 'Globex');
    await choose(user, screen.getByRole('combobox', { name: /^Stock/ }), 'GLBX · Globex stock');
    await pickDate(screen.getByRole('button', { name: /^Granted on/ }), '2025-01-10', user);
    await user.type(screen.getByLabelText(/^Shares granted/), '30');
    await user.click(screen.getByRole('button', { name: 'Add a vest' }));
    await user.type(vestRow(1).getByLabelText(/^Shares/), '20');
    // The next one is offered six months on, with as many shares: too many here.
    await user.click(screen.getByRole('button', { name: 'Add a vest' }));
    expect(screen.getByText('10 shares too many')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add stock grant' }));
    expect(await screen.findByText('The vests below add up to more shares than this.')).toBeInTheDocument();
    await user.clear(vestRow(2).getByLabelText(/^Shares/));
    await user.type(vestRow(2).getByLabelText(/^Shares/), '10');
    expect(screen.getByText('Every share is scheduled')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add stock grant' }));
    await waitFor(() =>
      expect(api.calls('POST /stock-grants')[0]?.body).toEqual({
        person_uuid: String(sam.uuid),
        employer_uuid: globex.uuid,
        security_uuid: GLBX_STOCK.uuid,
        grant_date: '2025-01-10',
        grant_number: null,
        shares: '30',
        notes: null,
        vests: [
          { vest_date: '2026-01-10', shares: '20' },
          { vest_date: '2026-07-10', shares: '10' },
        ],
      }),
    );
  });

  it('edits one in place: its vests keep their uuid, and a number that is taken says so', async () => {
    const user = userEvent.setup();
    show(`/paychecks/stock-grants/${robins.uuid}/edit`, { 'PUT /stock-grants/:uuid': apiError(409, 'Robin has a grant G-2 from Acme Corp already.', 'GRANT_NUMBER_TAKEN') });
    const number = await screen.findByLabelText(/^Grant number/);
    await user.clear(number);
    await user.type(number, 'G-2');
    await user.click(screen.getByRole('button', { name: 'Remove vest 3' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Robin has a grant G-2 from Acme Corp already.')).toBeInTheDocument();
    expect(api.calls('PUT /stock-grants/:uuid')[0]?.body).toMatchObject({ grant_number: 'G-2', vests: [{ uuid: past.uuid }, { uuid: next.uuid }] });
  });
});

describe('One vest', () => {
  it('an upcoming one says when it becomes theirs, and takes no facts', async () => {
    show(`/paychecks/stock-vests/${next.uuid}`, { 'GET /stock-vests/:uuid': vestDetail(robins, next) });
    expect(await screen.findByText(/become yours on Dec 15, 2026 if Robin still works at Acme Corp/)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'What happened' })).not.toBeInTheDocument();
  });

  it('a forfeited one says the job ended first', async () => {
    const gone = vest(6, '2027-05-15', '30', { status: 'forfeited', forfeited_on: '2027-01-31' });
    show(`/paychecks/stock-vests/${gone.uuid}`, { 'GET /stock-vests/:uuid': vestDetail(robins, gone) });
    expect(await screen.findByText('Last day Jan 31, 2027')).toBeInTheDocument();
  });

  it('a vested one records its price, the shares withheld, its paystub and where the shares arrived', async () => {
    const user = userEvent.setup();
    const paystub = uuidFor(100, 1);
    const event = uuidFor(9, 1);
    const nearby = {
      nearby_paychecks: [{ uuid: paystub, pay_date: '2026-05-21', gross_pay: '3100.00', net_pay: '900.00' }],
      nearby_holding_events: [{ uuid: event, event_date: '2026-05-18', event_type: 'buy', shares: '6', account: { uuid: uuidFor(1, 3), name: 'Brokerage' } }],
    };
    const recorded = vest(1, '2026-05-15', '10', { status: 'vested', price_per_share: '101.2345', shares_withheld: '4', value: '1012.35', value_after_withholding: '607.41', paycheck: { uuid: paystub, pay_date: '2026-05-21' } });
    show(`/paychecks/stock-vests/${past.uuid}`, { 'GET /stock-vests/:uuid': vestDetail(robins, past, nearby), 'PATCH /stock-vests/:uuid': vestDetail(robins, recorded, nearby) });
    const withheld = await screen.findByLabelText(/^Shares withheld for tax/);
    await user.type(withheld, '11');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Only 10 shares vested.')).toBeInTheDocument();
    await user.clear(withheld);
    await user.type(withheld, '4');
    await user.type(screen.getByLabelText(/^Price per share/), '101.2345');
    await choose(user, screen.getByRole('combobox', { name: /^Paystub/ }), 'May 21, 2026 · $3,100.00 gross');
    await choose(user, screen.getByRole('combobox', { name: /^Shares received/ }), 'May 18, 2026 · 6 shares in Brokerage');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PATCH /stock-vests/:uuid')[0]?.body).toEqual({ price_per_share: 101.2345, shares_withheld: '4', paycheck_uuid: paystub, holding_event_uuid: event }));
    expect(toast.success).toHaveBeenCalledWith('Vest saved');
  });
});
