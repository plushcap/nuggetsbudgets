import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  projectRetirement,
  type RetirementCashFlow,
  type RetirementModelAccount,
  type RetirementModelAccountMeta,
  type RetirementModelAnswer,
  type RetirementModelCashFlow,
  type RetirementModelPerson,
  type RetirementPlan,
} from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../../test/apiServer';
import { uuidFor } from '../../../test/fixtures';
import '../../../test/datePicker';
import { ledgerMoney } from '../../LedgerMoneyFormat';
import RetirementAccounts from '../RetirementAccounts';
import RetirementCashFlows from '../RetirementCashFlows';
import type { RetirementTabProps } from '../types';

/**
 * Accounts and Income & events: selecting rows and changing them in one request, the in-plan
 * total, the left-out account's dialog, focus back on the opener, the cash-flow form's field
 * errors and the tabs' wording.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const STAMP = '2026-10-01T12:00:00.000Z';
const TODAY = '2026-11-17';
const PLAN = uuidFor(50, 1);
const SCENARIO = uuidFor(50, 2);
const SAM = uuidFor(51, 1);
const K401 = uuidFor(52, 1);
const BROKERAGE = uuidFor(52, 2);
const OLD = uuidFor(52, 3);
const PENSION = uuidFor(53, 1);
const CAR = uuidFor(53, 2);
const PENSION_CHANGE = uuidFor(53, 3);

const plan: RetirementPlan = { uuid: PLAN, name: 'Our plan', parent_plan_uuid: null, settings: {}, notes: null, created_at: STAMP, updated_at: STAMP };
const scenario: RetirementPlan = { ...plan, uuid: SCENARIO, name: 'Retire early', parent_plan_uuid: PLAN };

const sam: RetirementModelPerson = {
  uuid: SAM,
  name: 'Sam',
  birth_date: '1970-05-15',
  relationship: 'self',
  in_plan: true,
  retirement_age_months: 62 * 12,
  annual_salary_cents: 12_000_000,
  salary_growth_percent: 0,
  ss_benefit_at_fra_cents: 300_000,
  ss_claim_age_months: 67 * 12,
  planning_age_years: 95,
  death_age_years: null,
  ss_benefit_in_payment_cents: null,
  healthcare: { pre65_monthly_cents: null, medicare_monthly_cents: null },
};

const modelAccount = (over: Partial<RetirementModelAccount>): RetirementModelAccount => ({
  uuid: K401,
  name: 'Work 401(k)',
  balance_cents: 45_000_055,
  tax_treatment: 'traditional',
  owner_person_uuid: SAM,
  included: true,
  annual_contribution_cents: 0,
  annual_employer_contribution_cents: 0,
  allocation: { stock: 0.8, bond: 0.2, cash: 0 },
  fee_percent: 0.05,
  expected_return_percent: null,
  tax_split: null,
  tax_split_as_of: null,
  contribution_split: null,
  employer_contribution_treatment: 'traditional',
  gains_fraction: null,
  contribution_percent: null,
  employer_match: null,
  ...over,
});

const accountMeta = (over: Partial<RetirementModelAccountMeta>): RetirementModelAccountMeta => ({
  account_uuid: K401,
  name: 'Work 401(k)',
  account_type: 'investment',
  subtype: '401k',
  source: 'base',
  in_model: true,
  left_out_for_limit: false,
  balance_cents: 45_000_055,
  balance_unavailable: false,
  tax_treatment: 'traditional',
  suggested_tax_treatment: 'traditional',
  owner_person_uuid: SAM,
  allocation_source: 'account',
  allocation_as_of: '2026-10-01',
  prices_as_of: null,
  holdings_value_cents: 0,
  has_holdings: false,
  asset_mix: { stock: 80, bond: 20, cash: 0 },
  asset_mix_as_of: '2026-10-01',
  use_look_through: false,
  look_through_unavailable: false,
  settings: null,
  ...over,
});

const settingsRow = (accountUuid: string, over: Partial<NonNullable<RetirementModelAccountMeta['settings']>> = {}): NonNullable<RetirementModelAccountMeta['settings']> => ({
  uuid: uuidFor(54, 1),
  account_uuid: accountUuid,
  included: true,
  annual_contribution: '0.00',
  annual_employer_contribution: '0.00',
  contribution_split: null,
  employer_contribution_treatment: 'traditional',
  expected_return_percent: null,
  contribution_percent: null,
  employer_match_percent: null,
  employer_match_limit_percent: null,
  contributions_as_of: null,
  overridden_fields: [],
  created_at: STAMP,
  updated_at: STAMP,
  ...over,
});

const pensionFlow: RetirementModelCashFlow = {
  uuid: PENSION,
  name: 'Pension',
  direction: 'income',
  kind: 'pension',
  amount_cents: 100_000,
  frequency: 'monthly',
  every_n_years: null,
  start: { kind: 'retirement', person_uuid: SAM },
  end: { kind: 'never' },
  inflation_class: 'general',
  cola_percent: null,
  essential: true,
  owner_person_uuid: SAM,
  taxable: true,
  survivor_percent: null,
};
const carFlow: RetirementModelCashFlow = {
  ...pensionFlow,
  uuid: CAR,
  name: 'Car',
  direction: 'expense',
  kind: 'expense',
  amount_cents: 3_500_000,
  frequency: 'once',
  every_n_years: 8,
  start: { kind: 'date', date: '2028-01-01' },
  owner_person_uuid: null,
};

const flowRow = (over: Partial<RetirementCashFlow>): RetirementCashFlow => ({
  id: 10,
  uuid: PENSION,
  name: 'Pension',
  direction: 'income',
  kind: 'pension',
  amount: 1000,
  frequency: 'monthly',
  every_n_years: null,
  start_kind: 'retirement',
  start_person_id: 1,
  start_age_years: null,
  start_date: null,
  end_kind: 'never',
  end_person_id: null,
  end_age_years: null,
  end_date: null,
  inflation_class: 'general',
  cola_percent: null,
  essential: true,
  owner_person_id: 1,
  taxable: true,
  survivor_percent: null,
  overrides_cash_flow_id: null,
  overrides_cash_flow_uuid: null,
  excluded: false,
  overridden_fields: [],
  created_at: STAMP,
  updated_at: STAMP,
  ...over,
});
const pensionRow = flowRow({});
const carRow = flowRow({ id: 12, uuid: CAR, name: 'Car', direction: 'expense', kind: 'expense', amount: 35000, frequency: 'once', every_n_years: 8, start_kind: 'date', start_person_id: null, start_date: '2028-01-01', owner_person_id: null });

function answerOf(over: Partial<RetirementModelAnswer> = {}, isScenario = false): RetirementModelAnswer {
  return {
    plan: { uuid: isScenario ? SCENARIO : PLAN, name: isScenario ? 'Retire early' : 'Our plan', is_scenario: isScenario, base_plan_uuid: PLAN },
    model: {
      start_date: TODAY,
      settings: DEFAULT_RETIREMENT_SETTINGS,
      people: [sam],
      accounts: [
        modelAccount({}),
        modelAccount({ uuid: BROKERAGE, name: 'Brokerage', balance_cents: 10_000_000, tax_treatment: 'taxable' }),
        modelAccount({ uuid: OLD, name: 'Old savings', balance_cents: 500_000, tax_treatment: 'cash', included: false }),
      ],
      spending: [],
      cash_flows: [pensionFlow, carFlow],
    },
    people: [{ person_uuid: SAM, person_id: 1, source: 'base', overridden_fields: [] }],
    accounts: [
      accountMeta({ settings: settingsRow(K401) }),
      accountMeta({ account_uuid: BROKERAGE, name: 'Brokerage', subtype: 'brokerage', balance_cents: 10_000_000, tax_treatment: 'taxable', suggested_tax_treatment: 'taxable' }),
      accountMeta({ account_uuid: OLD, name: 'Old savings', account_type: 'savings', subtype: null, balance_cents: 500_000, tax_treatment: 'cash', suggested_tax_treatment: 'cash', in_model: false, left_out_for_limit: true }),
    ],
    spending: [],
    income_items: [],
    cash_flows: [
      { uuid: PENSION, source: 'base', overrides_cash_flow_uuid: null, overridden_fields: [] },
      { uuid: CAR, source: 'base', overrides_cash_flow_uuid: null, overridden_fields: [] },
    ],
    removed_cash_flows: [],
    warnings: [],
    liabilities: [],
    money: { currency: 'USD', us: true },
    ...over,
  } as RetirementModelAnswer;
}

const propsOf = (answer: RetirementModelAnswer, isScenario = false): RetirementTabProps => ({
  answer,
  plan: isScenario ? scenario : plan,
  base: plan,
  scenarios: isScenario ? [scenario] : [],
  isScenario,
  projection: projectRetirement(answer.model),
  today: TODAY,
  openTab: () => {},
});

function serve(extra: Record<string, ApiRoute> = {}) {
  return mockApi({
    'GET /household-people': { people: [] },
    'GET /accounts': { accounts: [] },
    'GET /retirement/plans/:uuid/cash-flows': { cash_flows: [pensionRow, carRow] },
    ...extra,
  });
}

const renderTab = (Tab: typeof RetirementAccounts, answer: RetirementModelAnswer, isScenario = false) =>
  renderWithProviders(
    <Theme>
      <Tab {...propsOf(answer, isScenario)} />
    </Theme>,
  );

const choose = async (within_: HTMLElement, combobox: string, option: string) => {
  await userEvent.click(within(within_).getByRole('combobox', { name: combobox }));
  await userEvent.click(await screen.findByRole('option', { name: option }));
};

beforeEach(() => vi.clearAllMocks());

describe('Accounts: bulk settings', () => {
  it('selects accounts and sets their inclusion and contributions in one request', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts': { saved: 2 } });
    renderTab(RetirementAccounts, answerOf());
    const table = await screen.findByRole('region', { name: 'Accounts' });
    expect(within(table).queryByRole('group', { name: 'Selected accounts' })).toBeNull();
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Work 401(k)' }));
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Brokerage' }));
    expect(within(table).getByRole('checkbox', { name: 'Select every account' })).toHaveAttribute('data-state', 'indeterminate');
    const bar = within(table).getByRole('group', { name: 'Selected accounts' });
    expect(bar).toHaveTextContent('2 selected');
    await userEvent.click(within(bar).getByRole('button', { name: 'Change settings…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change 2 accounts' });
    expect(dialog).toHaveTextContent('Work 401(k) and Brokerage');
    // Nothing chosen: refused, nothing sent.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 accounts' }));
    expect(await within(dialog).findByText('Choose at least one thing to change.')).toBeInTheDocument();
    await choose(dialog, 'In the plan', 'Include');
    await choose(dialog, 'Your contributions', 'An amount a year');
    await userEvent.type(within(dialog).getByLabelText('Your contributions, a year, in today’s dollars'), '6000');
    await choose(dialog, 'Employer contributions', 'A fixed amount a year');
    await userEvent.type(within(dialog).getByLabelText('Employer contributions, a year, in today’s dollars'), '3000');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 accounts' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts')).toHaveLength(1));
    const call = server.calls('PUT /retirement/plans/:uuid/accounts')[0];
    expect(call?.params).toEqual({ uuid: PLAN });
    expect(call?.body).toEqual({
      account_uuids: [K401, BROKERAGE],
      settings: { included: true, annual_contribution: '6000.00', contribution_percent: null, annual_employer_contribution: '3000.00' },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('2 accounts saved');
    expect(within(table).queryByRole('group', { name: 'Selected accounts' })).toBeNull();
  });

  it('sends a percent of salary with no amount, and only what is set', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts': { saved: 3 } });
    renderTab(RetirementAccounts, answerOf(), true);
    const table = await screen.findByRole('region', { name: 'Accounts' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every account' }));
    await userEvent.click(within(within(table).getByRole('group', { name: 'Selected accounts' })).getByRole('button', { name: 'Change settings…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change 3 accounts' });
    expect(dialog).toHaveTextContent(/in this scenario/);
    await choose(dialog, 'Your contributions', 'A percent of salary');
    await userEvent.type(within(dialog).getByLabelText('Your contributions, of salary'), '101');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 3 accounts' }));
    expect(await within(dialog).findByText(/Your contributions: a number from 0 to 100/)).toBeInTheDocument();
    await userEvent.clear(within(dialog).getByLabelText('Your contributions, of salary'));
    await userEvent.type(within(dialog).getByLabelText('Your contributions, of salary'), '8');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 3 accounts' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/accounts')[0]?.params).toEqual({ uuid: SCENARIO });
    expect(server.calls('PUT /retirement/plans/:uuid/accounts')[0]?.body).toEqual({
      account_uuids: [K401, BROKERAGE, OLD],
      settings: { annual_contribution: '0.00', contribution_percent: '8' },
    });
  });

  it('says which account the limit refused and which it would push out, and saves nothing', async () => {
    serve({
      'PUT /retirement/plans/:uuid/accounts': {
        status: 409,
        body: {
          error: 'x',
          code: 'PLAN_ACCOUNT_LIMIT',
          message: 'This change would leave an account out of the plan “Our plan”, which includes at most 40 accounts.',
          account_uuid: OLD,
          pushed_account_uuids: [BROKERAGE],
          limit: 40,
          requestId: 'r',
        },
      },
    });
    renderTab(RetirementAccounts, answerOf());
    const table = await screen.findByRole('region', { name: 'Accounts' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Old savings' }));
    await userEvent.click(within(within(table).getByRole('group', { name: 'Selected accounts' })).getByRole('button', { name: 'Change settings…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change 1 account' });
    await choose(dialog, 'In the plan', 'Include');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 1 account' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    const said = vi.mocked(toast.error).mock.calls[0]?.[0] as string;
    expect(said).toMatch(/^Old savings: This change would leave/);
    expect(said).toMatch(/It would leave out Brokerage\./);
    expect(said).toMatch(/Nothing was saved\.$/);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('totals the accounts the plan includes, in whole units', async () => {
    serve();
    renderTab(RetirementAccounts, answerOf());
    const table = await screen.findByRole('region', { name: 'Accounts' });
    const total = within(table).getByText(/accounts in the plan/).closest('div') as HTMLElement;
    expect(total).toHaveTextContent('2 accounts in the plan');
    expect(total).toHaveTextContent(ledgerMoney('550000.55', { wholeUnits: true }));
  });
});

describe('Accounts: the dialog', () => {
  it('leaves a left-out account out with the other edits, in one save', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts/:accountUuid': (req: ApiRequest) => ({ ...settingsRow(OLD), ...(req.body as object) }) });
    renderTab(RetirementAccounts, answerOf());
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Old savings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Old savings' });
    await userEvent.type(within(dialog).getByLabelText('Expected return (optional)'), '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Leave out of the plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')[0]?.body).toMatchObject({ included: false, expected_return_percent: '5' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Old savings saved and left out of the plan');
  });

  it('says the limit left it out only while the switch is on', async () => {
    serve();
    renderTab(RetirementAccounts, answerOf());
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Old savings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Old savings' });
    const included = within(dialog).getByRole('switch', { name: /Included in the plan/ });
    expect(within(dialog).getByText(/Included, but left out by the limit/)).toBeInTheDocument();
    await userEvent.click(included);
    expect(within(dialog).queryByText(/left out by the limit/)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Leave out of the plan' })).toBeNull();
    await userEvent.click(included);
    expect(within(dialog).getByText(/Included, but left out by the limit/)).toBeInTheDocument();
  });

  it('puts the focus back on the Edit button, and on a notice’s button, when the dialog closes', async () => {
    serve();
    renderTab(
      RetirementAccounts,
      answerOf({ warnings: [{ code: 'ASSET_MIX_MISSING', account_uuid: BROKERAGE, message: 'Brokerage has no mix.' }] }),
    );
    const edit = await screen.findByRole('button', { name: 'Edit Work 401(k)' });
    await userEvent.click(edit);
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(edit).toHaveFocus());

    const setMix = screen.getByRole('button', { name: 'Set the mix of Brokerage' });
    await userEvent.click(setMix);
    await screen.findByRole('dialog', { name: 'Brokerage' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(setMix).toHaveFocus());
  });
});

describe('Income & events: bulk changes', () => {
  it('removes the selected items in one request after saying how many', async () => {
    const server = serve({ 'POST /retirement/plans/:uuid/cash-flows/bulk': { changed: 2 } });
    renderTab(RetirementCashFlows, answerOf());
    const table = await screen.findByRole('region', { name: 'Income & events' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item' }));
    const bar = within(table).getByRole('group', { name: 'Selected items' });
    expect(bar).toHaveTextContent('2 selected');
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove…' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('Remove 2 items?');
    expect(confirm).not.toHaveTextContent(/this scenario/);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans/:uuid/cash-flows/bulk')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans/:uuid/cash-flows/bulk')[0]?.body).toEqual({ action: 'delete', flow_uuids: [PENSION, CAR] });
    expect(toast.success).toHaveBeenCalledWith('2 items removed');
  });

  it('says a scenario’s removal of base items is of this scenario only', async () => {
    const server = serve({ 'POST /retirement/plans/:uuid/cash-flows/bulk': { changed: 1 } });
    renderTab(RetirementCashFlows, answerOf({}, true), true);
    const table = await screen.findByRole('region', { name: 'Income & events' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select Car' }));
    await userEvent.click(within(within(table).getByRole('group', { name: 'Selected items' })).getByRole('button', { name: 'Remove…' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('Remove 1 item?');
    expect(confirm).toHaveTextContent(/from this scenario only/);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans/:uuid/cash-flows/bulk')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans/:uuid/cash-flows/bulk')[0]?.params).toEqual({ uuid: SCENARIO });
  });

  it('changes the selected items’ start with its whole group, asking for what is missing first', async () => {
    const server = serve({ 'POST /retirement/plans/:uuid/cash-flows/bulk': { changed: 2 } });
    renderTab(RetirementCashFlows, answerOf());
    const table = await screen.findByRole('region', { name: 'Income & events' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item' }));
    await userEvent.click(within(within(table).getByRole('group', { name: 'Selected items' })).getByRole('button', { name: 'Change dates…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the dates of 2 items' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    expect(await within(dialog).findByText('Choose a start or an end to change.')).toBeInTheDocument();
    await choose(dialog, 'Starts', 'At an age');
    await choose(dialog, 'Whose age', 'Sam');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    expect(await within(dialog).findByText('Give the age.')).toBeInTheDocument();
    expect(server.calls('POST /retirement/plans/:uuid/cash-flows/bulk')).toHaveLength(0);
    await userEvent.type(within(dialog).getByLabelText('Age'), '65');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans/:uuid/cash-flows/bulk')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans/:uuid/cash-flows/bulk')[0]?.body).toEqual({
      action: 'update',
      flow_uuids: [PENSION, CAR],
      changes: { start_kind: 'person_age', start_person_id: 1, start_age_years: 65, start_date: null },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('2 items changed');
  });

  it('names the item a bulk change was refused for, the field by its label', async () => {
    serve({
      'POST /retirement/plans/:uuid/cash-flows/bulk': {
        status: 400,
        body: { error: 'x', code: 'VALIDATION_ERROR', message: 'A one-time flow has no end, unless it repeats every N years.', field: 'end_kind', cash_flow_uuid: CAR, requestId: 'r' },
      },
    });
    renderTab(RetirementCashFlows, answerOf());
    const table = await screen.findByRole('region', { name: 'Income & events' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item' }));
    await userEvent.click(within(within(table).getByRole('group', { name: 'Selected items' })).getByRole('button', { name: 'Change dates…' }));
    const dialog = await screen.findByRole('dialog');
    await choose(dialog, 'Ends', 'Never');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Car: A one-time .*Nothing was saved\.$/)));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('Income & events: the form and its words', () => {
  const openEdit = async (name: string) => {
    await userEvent.click(await screen.findByRole('button', { name: `Edit ${name}` }));
    return screen.findByRole('dialog');
  };

  it('refuses every 0 years and a pension of nothing on their fields', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/cash-flows/:flowUuid': (req: ApiRequest) => ({ ...carRow, ...(req.body as object) }) });
    renderTab(RetirementCashFlows, answerOf());
    let dialog = await openEdit('Car');
    const every = within(dialog).getByLabelText('Every');
    await userEvent.clear(every);
    await userEvent.type(every, '0');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Give the number of years, 1 to 100.')).toBeInTheDocument();
    expect(every).toHaveAttribute('aria-invalid', 'true');
    expect(toast.error).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openEdit('Pension');
    const amount = within(dialog).getByLabelText('Amount, in today’s dollars');
    await userEvent.clear(amount);
    await userEvent.type(amount, '0');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/A pension pays something/)).toBeInTheDocument();
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    expect(server.calls('PUT /retirement/plans/:uuid/cash-flows/:flowUuid')).toHaveLength(0);
  });

  it('says “income or event”, never cash flow', async () => {
    serve({ 'GET /retirement/plans/:uuid/cash-flows': { cash_flows: [] } });
    renderTab(RetirementCashFlows, answerOf({ cash_flows: [], model: { ...answerOf().model, cash_flows: [] } }));
    expect(await screen.findByText('No income or events yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('menuitem', { name: 'A blank income or event' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'A blank income or event' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an income or event' });
    expect(dialog).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/cash flow/i);
  });

  it('names a field the server refused by its label', async () => {
    serve({
      'PUT /retirement/plans/:uuid/cash-flows/:flowUuid': {
        status: 400,
        body: { error: 'x', code: 'VALIDATION_ERROR', message: 'start_age_years must be from 0 to 120', details: [{ field: 'start_age_years', message: 'start_age_years must be from 0 to 120' }], requestId: 'r' },
      },
    });
    renderTab(RetirementCashFlows, answerOf());
    const dialog = await openEdit('Pension');
    await userEvent.type(within(dialog).getByLabelText('Name'), ' plan');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Starts at age must be from 0 to 120'));
  });

  it('puts the focus back on the Edit button, and on Add after a menu’s dialog', async () => {
    serve();
    renderTab(RetirementCashFlows, answerOf());
    const edit = await screen.findByRole('button', { name: 'Edit Pension' });
    await userEvent.click(edit);
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(edit).toHaveFocus());

    const add = screen.getByRole('button', { name: 'Add' });
    await userEvent.click(add);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pension' }));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(add).toHaveFocus());
  });

  it('puts the focus back on the bar’s button when a bulk dialog closes', async () => {
    serve();
    renderTab(RetirementCashFlows, answerOf());
    const table = await screen.findByRole('region', { name: 'Income & events' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select Car' }));
    const change = within(within(table).getByRole('group', { name: 'Selected items' })).getByRole('button', { name: 'Change dates…' });
    await userEvent.click(change);
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(change).toHaveFocus());
  });
});

describe('a scenario’s change, one field at a time', () => {
  it('puts one field of an account back to the base plan’s, and says when it can’t', async () => {
    let answered = 0;
    const server = serve({
      'DELETE /retirement/plans/:uuid/accounts/:accountUuid': () => (answered++ === 0 ? { status: 204 } : { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } }),
    });
    const answer = answerOf({}, true);
    answer.accounts[0] = accountMeta({
      source: 'scenario',
      settings: settingsRow(K401, { expected_return_percent: '6.000', annual_contribution: '5000.00', overridden_fields: ['expected_return_percent', 'annual_contribution', 'contribution_percent'] }),
    });
    renderTab(RetirementAccounts, answer, true);
    const row = await screen.findByRole('row', { name: /Work 401\(k\)/ });
    await userEvent.click(within(row).getByRole('button', { name: 'Use base value for Expected return of Work 401(k)' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(1));
    const call = server.calls('DELETE /retirement/plans/:uuid/accounts/:accountUuid')[0];
    expect(call?.params).toEqual({ uuid: SCENARIO, accountUuid: K401 });
    expect(call?.query.get('fields')).toBe('expected_return_percent');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Work 401(k): Expected return back to the base plan’s'));

    await userEvent.click(within(row).getByRole('button', { name: /^Use base value for Contributions/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(server.calls('DELETE /retirement/plans/:uuid/accounts/:accountUuid')[1]?.query.get('fields')).toBe('annual_contribution');
  });

  it('puts one field of an income or event back to the base plan’s', async () => {
    const change = flowRow({
      id: 11,
      uuid: PENSION_CHANGE,
      end_kind: 'person_age',
      end_person_id: 1,
      end_age_years: 80,
      overrides_cash_flow_id: 10,
      overrides_cash_flow_uuid: PENSION,
      overridden_fields: ['end_kind', 'end_person_id', 'end_age_years', 'end_date'],
    });
    const server = serve({
      'GET /retirement/plans/:uuid/cash-flows': (req: ApiRequest) => ({ cash_flows: req.params.uuid === SCENARIO ? [change] : [pensionRow, carRow] }),
      'DELETE /retirement/plans/:uuid/cash-flows/:flowUuid': { status: 204 },
    });
    const base = answerOf({}, true);
    const answer = answerOf(
      {
        model: { ...base.model, cash_flows: [{ ...pensionFlow, uuid: PENSION_CHANGE, end: { kind: 'person_age', person_uuid: SAM, age_years: 80 } }, carFlow] },
        cash_flows: [
          { uuid: PENSION_CHANGE, source: 'scenario', overrides_cash_flow_uuid: PENSION, overridden_fields: change.overridden_fields },
          { uuid: CAR, source: 'base', overrides_cash_flow_uuid: null, overridden_fields: [] },
        ],
      },
      true,
    );
    renderTab(RetirementCashFlows, answer, true);
    const row = await screen.findByRole('row', { name: /Pension/ });
    await userEvent.click(within(row).getByRole('button', { name: 'Use base value for Ends of Pension' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/plans/:uuid/cash-flows/:flowUuid')).toHaveLength(1));
    const call = server.calls('DELETE /retirement/plans/:uuid/cash-flows/:flowUuid')[0];
    expect(call?.params).toEqual({ uuid: SCENARIO, flowUuid: PENSION_CHANGE });
    expect(call?.query.get('fields')).toBe('end_kind');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Pension: Ends back to the base plan’s'));
  });
});

describe('Accounts: focus after the bulk dialog', () => {
  it('puts the focus back on the bar’s button', async () => {
    serve();
    renderTab(RetirementAccounts, answerOf());
    const table = await screen.findByRole('region', { name: 'Accounts' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Brokerage' }));
    const change = within(within(table).getByRole('group', { name: 'Selected accounts' })).getByRole('button', { name: 'Change settings…' });
    await userEvent.click(change);
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(change).toHaveFocus());
  });
});
