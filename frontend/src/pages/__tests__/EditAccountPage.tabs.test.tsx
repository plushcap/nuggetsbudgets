import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { account, uuidFor, type AccountWire } from '../../test/fixtures';
import '../../test/datePicker';
import EditAccountPage from '../EditAccountPage';

/**
 * Edit account in tabs by the account's group (`?tab=`): Details and Bank connection for every
 * account, Investments and Taxes & retirement for an investment account. Each saves on its own; a
 * tab with unsaved changes shows a dot, and leaving it asks Stay, Discard or Save and switch.
 */

const auth = vi.hoisted(() => ({ orgRole: 'admin' as string | null, isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
const params = vi.hoisted(() => ({ uuid: '' }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useParams: () => params,
}));
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() }, default: { success: vi.fn(), error: vi.fn() } }));

Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const STAMP = '2026-10-01T12:00:00.000Z';
const OWNER = uuidFor(41, 1);
const FUND = uuidFor(7, 3);
const OTHER_FUND = uuidFor(7, 4);
const household = {
  people: [{ id: 1, uuid: OWNER, name: 'Morgan', birth_date: '1980-05-15', relationship: 'self', user_id: null, sex: null, sort_order: 0, in_high_school: false, former_spouse: null, created_at: STAMP, updated_at: STAMP }],
};
// A brokerage account (taxable, by its kind), a Roth IRA, and a checking account.
const brokerage = account({ id: 7, name: 'Index brokerage', account_type: 'investment', account_group: 'investments', subtype: 'Stocks', owner_person_id: 1, use_look_through: true });
const rothIra = account({ id: 9, name: 'Roth savings', account_type: 'investment', account_group: 'investments', subtype: 'Roth IRA', owner_person_id: 1 });
const checking = account({ id: 8, name: 'Checking', notes: 'main account' });

const ROW_LEAVES_OUT = ['institution_balance', 'institution_uuid', 'institution_name', 'institution_notes', 'institution_image', 'calculated_balance', 'balance_unavailable'];
const rowOf = (a: AccountWire) => ({
  ...Object.fromEntries(Object.entries(a).filter(([key]) => !ROW_LEAVES_OUT.includes(key))),
  nuggets_balance: '0.00',
  tenant_id: 1,
  subtype: a.subtype ?? null,
  custom_sort: null,
  link: null,
  last_sync_date: null,
  simplefin_connection_id: null,
  import_auto_review: false,
  import_currency: null,
  import_default_assigned_to: null,
  import_extra: null,
});

const holding = (uuid: string, ticker: string) => ({
  security_uuid: uuid,
  ticker,
  name: `${ticker} fund`,
  shares: '10',
  market_value: '100.00',
  cost_basis: '90.00',
  unrealized_gain: '10.00',
  share_percent: 50,
  breakdown: { stock: 100, bond: 0, cash: 0 },
  class_label: 'Domestic Stock',
  price_date: '2026-10-01',
  snapshot_date: '2026-09-30',
  gaps: [],
  method_override: null,
});
const allocationOf = (subject: AccountWire) => ({
  account_uuid: subject.uuid,
  source: 'look_through',
  allocation: { stock: '200.00', bond: '0.00', cash: '0.00', unknown: '0.00' },
  percent: { stock: 100, bond: 0, cash: 0, unknown: 0 },
  plan_percent: { stock: 100, bond: 0, cash: 0 },
  as_of: '2026-09-30',
  prices_as_of: '2026-10-01',
  use_look_through: true,
  has_holdings: true,
  method: 'fifo',
  method_set: false,
  holdings: [holding(FUND, 'FNDX'), holding(OTHER_FUND, 'VTI')],
  totals: { holdings_value: '200.00', cost_basis: '180.00', unrealized_gain: '20.00', securities: 2 },
  reconciliation: { holdings_value: '200.00', balance: '200.00', cash_beside_holdings: '0.00', holdings_exceed_balance: false, excess: '0.00' },
});

function serve(subject: AccountWire, extra: Record<string, ApiRoute> = {}) {
  params.uuid = subject.uuid;
  return mockApi({
    'GET /accounts/:uuid': subject,
    'GET /accounts': { accounts: [subject] },
    'GET /institutions': [],
    'GET /tenants/current/users': [],
    'GET /household-people': household,
    'GET /import/accounts': { success: true, errors: [], connections: [], accounts: [] },
    'GET /investments/cost-basis-method': {
      account_uuid: subject.uuid,
      method: 'fifo',
      method_set: false,
      drip_enabled: false,
      securities: [{ security_uuid: FUND, ticker: 'FNDX', name: 'FNDX fund', method: 'specific_id', drip_enabled: false }],
    },
    'GET /accounts/:uuid/allocation': allocationOf(subject),
    'POST /investments/cost-basis-method': { uuid: uuidFor(50, 1) },
    'DELETE /investments/cost-basis-method': { deleted: true },
    'PUT /accounts/:uuid': rowOf(subject),
    'PUT /accounts/:uuid/retirement': rowOf(subject),
    'GET /settings/general': [],
    ...extra,
  });
}

const Probe = () => <output data-testid="address">{`${useLocation().pathname}${useLocation().search}`}</output>;
const address = () => screen.getByTestId('address').textContent;
const renderPage = (route: string) =>
  renderWithProviders(
    <Theme>
      <EditAccountPage />
      <Probe />
    </Theme>,
    { route },
  );
const edit = (a: AccountWire, tab?: string) => `/accounts/edit/${a.uuid}${tab ? `?tab=${tab}` : ''}`;
const sentForm = (body: unknown) => Object.fromEntries((body as FormData).entries());

/** A tab's label (Radix draws it twice, once for its bold width). */
const labelOf = (trigger: HTMLElement) => (trigger.querySelector('.rt-BaseTabListTriggerInner') ?? trigger).textContent;
const tabs = () => screen.queryAllByRole('tab');
const findTab = (name: string) =>
  waitFor(() => {
    const found = tabs().find((trigger) => labelOf(trigger)?.startsWith(name));
    if (!found) throw new Error(`no tab ${name}: ${tabs().map(labelOf).join(', ')}`);
    return found;
  });

afterEach(() => vi.unstubAllGlobals());

describe('Edit account tabs', () => {
  it('gives a cash account two tabs and its Budgeting group in Details, and an investment account four', async () => {
    serve(checking);
    const { unmount } = renderPage(edit(checking));
    expect(await findTab('Details')).toHaveAttribute('aria-selected', 'true');
    expect(tabs().map((t) => labelOf(t))).toEqual(['Details', 'Bank connection']);
    expect(await screen.findByRole('switch', { name: /Envelope account/ })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Zero balance at month-end/ })).toBeInTheDocument();
    // Hide or close is Details' red foot.
    expect(screen.getByRole('heading', { name: 'Hide or close' })).toBeInTheDocument();
    unmount();

    serve(brokerage);
    renderPage(edit(brokerage));
    await findTab('Details');
    await waitFor(() => expect(tabs().map((t) => labelOf(t))).toEqual(['Details', 'Bank connection', 'Investments', 'Taxes & retirement']));
    expect(screen.queryByRole('switch', { name: /Envelope account/ })).toBeNull();
    await userEvent.click(await findTab('Investments'));
    await waitFor(() => expect(address()).toContain('?tab=investments'));
  });

  it('gives a loan its default pay-from account, and any account a Budgeting switch that is on', async () => {
    const loan = account({ id: 11, name: 'Car loan', type: 'Liability', account_type: 'loan', account_group: 'loans' });
    serve(loan);
    const { unmount } = renderPage(edit(loan));
    expect(await screen.findByRole('combobox', { name: 'Default pay-from account' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /Envelope account/ })).toBeNull();
    unmount();

    const flagged = account({ id: 12, name: 'Flagged brokerage', account_type: 'investment', account_group: 'investments', require_zero_balance: true });
    serve(flagged);
    renderPage(edit(flagged));
    // On, so it can be turned off.
    expect(await screen.findByRole('switch', { name: /Zero balance at month-end/ })).toBeChecked();
  });

  it('marks a changed tab with a dot, and asks Stay, Discard or Save and switch on leaving it', async () => {
    const server = serve(checking);
    renderPage(edit(checking));
    const name = await screen.findByRole('textbox', { name: /^Name/ });
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed');
    expect((await findTab('Details')).textContent).toContain('(unsaved changes)');

    // Stay: the dialog closes and Details stays open.
    await userEvent.click(await findTab('Bank connection'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Save your changes to Details?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stay on Details' }));
    expect(await findTab('Details')).toHaveAttribute('aria-selected', 'true');
    expect(server.calls('PUT /accounts/:uuid')).toHaveLength(0);

    // Save and switch: saved, then the other tab.
    await userEvent.click(await findTab('Bank connection'));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save and switch' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid')).toHaveLength(1));
    expect(sentForm(server.calls('PUT /accounts/:uuid')[0]!.body)).toMatchObject({ name: 'Renamed' });
    await waitFor(() => expect(address()).toContain('?tab=bank'));
    expect((await findTab('Details')).textContent).not.toContain('unsaved');
  });

  it('discards a tab’s changes when asked, and asks again on leaving the page', async () => {
    const server = serve(checking);
    renderPage(edit(checking));
    const name = await screen.findByRole('textbox', { name: /^Name/ });
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed');
    await userEvent.click(screen.getByRole('button', { name: 'View account' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Save your changes to Details?' });
    expect(within(dialog).getByRole('button', { name: 'Save and leave' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(address()).toBe(`/accounts/${checking.uuid}`));
    expect(server.calls('PUT /accounts/:uuid')).toHaveLength(0);
  });

  it('chooses a taxable account’s default method from five cards, with DRIP, and saves them together', async () => {
    const server = serve(brokerage);
    renderPage(edit(brokerage, 'investments'));
    const methods = await screen.findByRole('radiogroup', { name: 'Default cost-basis method' });
    expect(within(methods).getAllByRole('radio')).toHaveLength(5);
    await userEvent.click(within(methods).getByRole('radio', { name: /Highest cost first \(HIFO\)/ }));
    await userEvent.click(screen.getByRole('switch', { name: /Reinvest dividends/ }));
    expect((await findTab('Investments')).textContent).toContain('(unsaved changes)');

    // Leaving with them asks, naming the change.
    await userEvent.click(await findTab('Details'));
    expect(await screen.findByText(/You changed the default cost-basis method to Highest cost first \(HIFO\)\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stay on Investments' }));

    await userEvent.click(screen.getByRole('button', { name: 'Save investments' }));
    await waitFor(() => expect(server.calls('POST /investments/cost-basis-method')).toHaveLength(1));
    expect(server.calls('POST /investments/cost-basis-method')[0]!.body).toEqual({ account_uuid: brokerage.uuid, security_uuid: null, method: 'hifo', drip_enabled: true });
    expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'See holdings and allocation →' })).toHaveAttribute('href', `/accounts/${brokerage.uuid}`);
  });

  it('puts every Investments field back on Cancel, and the dot goes', async () => {
    const server = serve(brokerage);
    renderPage(edit(brokerage, 'investments'));
    const methods = await screen.findByRole('radiogroup', { name: 'Default cost-basis method' });
    await userEvent.click(within(methods).getByRole('radio', { name: /Highest cost first/ }));
    const drip = screen.getByRole('switch', { name: /Reinvest dividends/ });
    await userEvent.click(drip);
    expect((await findTab('Investments')).textContent).toContain('(unsaved changes)');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: /Reinvest dividends/ })).not.toBeChecked());
    expect(within(methods).getByRole('radio', { name: /First in, first out/ })).toBeChecked();
    expect((await findTab('Investments')).textContent).not.toContain('unsaved');
    expect(server.calls('POST /investments/cost-basis-method')).toHaveLength(0);
  });

  it('keeps a DRIP account’s reinvestment for a security given its own method', async () => {
    const server = serve(brokerage, {
      'GET /investments/cost-basis-method': { account_uuid: brokerage.uuid, method: 'fifo', method_set: true, drip_enabled: true, securities: [] },
    });
    renderPage(edit(brokerage, 'investments'));
    await userEvent.click(await screen.findByRole('button', { name: 'Add override' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Security' }));
    await userEvent.click(await screen.findByRole('option', { name: /FNDX/ }));
    await userEvent.click(within(dialog).getByRole('radio', { name: /Last in, first out/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(server.calls('POST /investments/cost-basis-method')).toHaveLength(1));
    expect(server.calls('POST /investments/cost-basis-method')[0]!.body).toMatchObject({ security_uuid: FUND, method: 'lifo', drip_enabled: true });
  });

  it('puts the Taxes & retirement fields back on Cancel', async () => {
    serve(rothIra);
    renderPage(edit(rothIra, 'taxes'));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Owner' }));
    await userEvent.click(await screen.findByRole('option', { name: 'No one' }));
    expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('No one');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('Morgan'));
  });

  it('says a Roth account’s sales aren’t taxed instead of offering a method', async () => {
    serve(rothIra);
    renderPage(edit(rothIra, 'investments'));
    expect(await screen.findByText(/No cost-basis method to choose: in a Roth account a sale isn’t taxed/)).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Default cost-basis method' })).toBeNull();
    expect(screen.getByRole('switch', { name: /Reinvest dividends/ })).toBeInTheDocument();
  });

  it('types the allocation from a statement, checked, and saves it as the account’s facts', async () => {
    const server = serve(brokerage);
    renderPage(edit(brokerage, 'investments'));
    await userEvent.click(await screen.findByRole('radio', { name: 'Typed from a statement' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Stock' }), '70');
    await userEvent.type(screen.getByRole('textbox', { name: 'Bonds' }), '20');
    await userEvent.click(screen.getByRole('button', { name: 'Save investments' }));
    // Not 100 yet: refused beside the mix.
    expect(await screen.findByRole('alert')).toHaveTextContent(/100/);
    expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(0);
    await userEvent.type(screen.getByRole('textbox', { name: 'Cash' }), '10');
    await userEvent.type(screen.getByRole('textbox', { name: 'Statement date' }), '2026-09-30');
    await userEvent.click(screen.getByRole('button', { name: 'Save investments' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(1));
    expect(server.calls('PUT /accounts/:uuid/retirement')[0]!.body).toEqual({ use_look_through: false, asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2026-09-30' });
  });

  it('lists the per-security overrides, removes one, and adds one through the override dialog', async () => {
    const server = serve(brokerage);
    renderPage(edit(brokerage, 'investments'));
    expect(await screen.findByText('Specific lots (the account sells by First in, first out (FIFO))')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(server.calls('DELETE /investments/cost-basis-method')).toHaveLength(1));
    expect(Object.fromEntries(server.calls('DELETE /investments/cost-basis-method')[0]!.query)).toEqual({ account: brokerage.uuid, security: FUND });

    await userEvent.click(screen.getByRole('button', { name: 'Add override' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Security' }));
    await userEvent.click(await screen.findByRole('option', { name: /VTI/ }));
    await userEvent.click(within(dialog).getByRole('radio', { name: /Last in, first out/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(server.calls('POST /investments/cost-basis-method')).toHaveLength(1));
    expect(server.calls('POST /investments/cost-basis-method')[0]!.body).toEqual({ account_uuid: brokerage.uuid, security_uuid: OTHER_FUND, method: 'lifo', drip_enabled: false });
  });

  it('saves how withdrawals are taxed, with the kind’s suggestion as the hint, and links to the Roth basis and Retirement', async () => {
    const server = serve(rothIra);
    renderPage(edit(rothIra, 'taxes'));
    const taxedAs = await screen.findByRole('combobox', { name: 'Taxed as' });
    expect(screen.getByText('Suggested from the kind (Roth IRA): Roth.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('Morgan');
    expect(screen.getByRole('link', { name: /Roth basis/ })).toHaveAttribute('href', `/accounts/${rothIra.uuid}?tab=roth`);
    expect(screen.getByRole('link', { name: /Retirement → Accounts/ })).toHaveAttribute('href', '/retirement?tab=accounts');

    await userEvent.click(taxedAs);
    await userEvent.click(await screen.findByRole('option', { name: 'Traditional (pre-tax)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save taxes' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(1));
    expect(server.calls('PUT /accounts/:uuid/retirement')[0]!.body).toEqual({ tax_treatment: 'traditional', owner_person_id: 1, tax_split: null, tax_split_as_of: null });
  });

  it('saves the taxes whatever the allocation fields hold: a stored mix with no date is the Investments tab’s', async () => {
    const undated = account({ id: 10, name: 'Undated IRA', account_type: 'investment', account_group: 'investments', subtype: 'IRA', owner_person_id: 1, asset_mix: { stock: 60, bond: 40, cash: 0 } });
    const server = serve(undated);
    renderPage(edit(undated, 'taxes'));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Taxed as' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Roth' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save taxes' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(1));
    expect(server.calls('PUT /accounts/:uuid/retirement')[0]!.body).toEqual({ tax_treatment: 'roth', owner_person_id: 1, tax_split: null, tax_split_as_of: null });
  });

  it('asks a mixed account for its tax split before saving', async () => {
    const server = serve(rothIra);
    renderPage(edit(rothIra, 'taxes'));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Taxed as' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Mixed (several sources)' }));
    expect(await screen.findByRole('heading', { name: 'Tax split' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save taxes' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(0);
  });

  it('asks for the investment data only once its tabs are opened', async () => {
    const server = serve(brokerage);
    renderPage(edit(brokerage));
    await screen.findByRole('textbox', { name: /^Name/ });
    expect(server.calls('GET /investments/cost-basis-method')).toHaveLength(0);
    expect(server.calls('GET /household-people')).toHaveLength(0);
  });
});
