import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { DEFAULT_RETIREMENT_SETTINGS, DISCLOSURE_TEXT, type RetirementModelAnswer, type RetirementPlan } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { account, uuidFor } from '../../test/fixtures';
import '../../test/datePicker';
import RetirementPage from '../RetirementPage';

/**
 * Planning → Retirement, through the API's edge: the page asks for the plans, the plan's model
 * and the household, runs the engine itself and writes each change with the route the server
 * has. The model here is small: one person working, a mixed 401(k), two budget items.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('../../hooks/useHouseholdToday', () => ({ useHouseholdToday: () => ({ today: '2026-11-16', known: true }) }));

const STAMP = '2026-10-01T12:00:00.000Z';
const BASE_UUID = uuidFor(40, 1);
const SCENARIO_UUID = uuidFor(40, 2);
const SAM = uuidFor(41, 1);
const AVA = uuidFor(41, 2);
const K401 = uuidFor(1, 7);
const GROCERIES = uuidFor(42, 1);
const TRAVEL = uuidFor(42, 2);

const plan = (overrides: Partial<RetirementPlan>): RetirementPlan => ({
  id: 1,
  uuid: BASE_UUID,
  name: 'Our plan',
  parent_plan_uuid: null,
  settings: { ...DEFAULT_RETIREMENT_SETTINGS },
  notes: null,
  created_at: STAMP,
  updated_at: STAMP,
  ...overrides,
});

const basePlan = plan({});
const scenario = plan({ id: 2, uuid: SCENARIO_UUID, name: 'Retire early', parent_plan_uuid: BASE_UUID, settings: {} });

const household = {
  people: [
    { id: 1, uuid: SAM, name: 'Sam', birth_date: '1980-05-15', relationship: 'self', user_id: null, sex: null, sort_order: 0, created_at: STAMP, updated_at: STAMP },
    { id: 2, uuid: AVA, name: 'Ava', birth_date: '2015-03-02', relationship: 'child', user_id: null, sex: null, sort_order: 1, created_at: STAMP, updated_at: STAMP },
  ],
};

/** The model the server builds for a plan; `scenarioRows` marks Sam's row and the travel fate as the scenario's. */
function modelAnswer({ planUuid = BASE_UUID, scenarioRows = false, splitAsOf = '2026-01-10' } = {}): RetirementModelAnswer {
  return {
    plan: { uuid: planUuid, name: planUuid === BASE_UUID ? 'Our plan' : 'Retire early', is_scenario: planUuid !== BASE_UUID, base_plan_uuid: BASE_UUID },
    model: {
      start_date: '2026-11-16',
      settings: DEFAULT_RETIREMENT_SETTINGS,
      people: [
        {
          uuid: SAM,
          name: 'Sam',
          birth_date: '1980-05-15',
          relationship: 'self',
          in_plan: true,
          retirement_age_months: 65 * 12,
          annual_salary_cents: 12_000_000,
          salary_growth_percent: 0.5,
          ss_benefit_at_fra_cents: 300_000,
          ss_claim_age_months: 67 * 12,
          planning_age_years: 95,
        },
        {
          uuid: AVA,
          name: 'Ava',
          birth_date: '2015-03-02',
          relationship: 'child',
          in_plan: false,
          retirement_age_months: null,
          annual_salary_cents: 0,
          salary_growth_percent: 0,
          ss_benefit_at_fra_cents: null,
          ss_claim_age_months: null,
          planning_age_years: 95,
        },
      ],
      accounts: [
        {
          uuid: K401,
          name: 'Work 401(k)',
          balance_cents: 45_000_000,
          tax_treatment: 'mixed',
          owner_person_uuid: SAM,
          included: true,
          annual_contribution_cents: 2_000_000,
          annual_employer_contribution_cents: 600_000,
          allocation: { stock: 0.8, bond: 0.2, cash: 0 },
          fee_percent: 0.05,
          expected_return_percent: null,
          tax_split: { traditional: 0.7, roth: 0.3 },
          tax_split_as_of: splitAsOf,
          contribution_split: null,
          employer_contribution_treatment: 'traditional',
        },
      ],
      spending: [
        { budget_item_uuid: GROCERIES, name: 'Groceries', monthly_cents: 90_000, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false },
        { budget_item_uuid: TRAVEL, name: 'Travel', monthly_cents: 40_000, essential: false, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false },
      ],
      cash_flows: [],
    },
    people: [
      { person_uuid: SAM, person_id: 1, source: scenarioRows ? 'scenario' : 'base', overridden_fields: scenarioRows ? ['retirement_age_months', 'planning_age_years'] : [] },
      { person_uuid: AVA, person_id: 2, source: 'default', overridden_fields: [] },
    ],
    accounts: [
      {
        account_uuid: K401,
        account_id: 7,
        name: 'Work 401(k)',
        account_type: 'investment',
        subtype: '401k',
        source: 'default',
        in_model: true,
        balance_cents: 45_000_000,
        balance_unavailable: false,
        tax_treatment: 'mixed',
        suggested_tax_treatment: 'traditional',
        owner_person_uuid: SAM,
        allocation_source: 'holdings',
        holdings_value_cents: 45_000_000,
        settings: null,
      },
    ],
    spending: [
      { budget_item_uuid: GROCERIES, budget_item_id: 1, name: 'Groceries', category_name: 'Food', priority: 'high', source: 'default', actual_monthly_cents: 90_000, actual_source: 'history', history_months: 12, planned_monthly_cents: 85_000, row: null },
      { budget_item_uuid: TRAVEL, budget_item_id: 2, name: 'Travel', category_name: 'Fun', priority: 'low', source: scenarioRows ? 'scenario' : 'default', actual_monthly_cents: 40_000, actual_source: 'history', history_months: 12, planned_monthly_cents: 50_000, row: null },
    ],
    income_items: [{ budget_item_uuid: uuidFor(42, 9), name: 'Paycheck', actual_monthly_cents: 650_000, history_months: 12, planned_monthly_cents: 650_000 }],
    cash_flows: [],
    removed_cash_flows: [],
    warnings: [],
  };
}

const k401 = (splitAsOf: string | null) =>
  account({
    id: 7,
    name: 'Work 401(k)',
    account_type: 'investment',
    account_group: 'investments',
    calculated_balance: '450000.00',
    tax_treatment: 'mixed',
    owner_person_id: 1,
    tax_split: { traditional: 70, roth: 30 },
    tax_split_as_of: splitAsOf,
    subtype: '401k',
  });

/** The account's PUT answer: the row as the route writes it. */
const ROW_LEAVES_OUT = ['institution_balance', 'institution_uuid', 'institution_name', 'institution_notes', 'institution_image', 'calculated_balance', 'balance_unavailable'];
const accountRow = (splitAsOf: string | null) => {
  const row = Object.fromEntries(Object.entries(k401(splitAsOf)).filter(([key]) => !ROW_LEAVES_OUT.includes(key)));
  return {
    ...row,
    nuggets_balance: '0.00',
    tenant_id: 1,
    subtype: '401k',
    custom_sort: null,
    link: null,
    last_sync_date: null,
    simplefin_connection_id: null,
    import_auto_review: false,
    import_currency: null,
    import_default_assigned_to: null,
    import_extra: null,
  };
};

const ok = { deleted: true };

function serve(extra: Record<string, ApiRoute> = {}, { plans = { base: basePlan, scenarios: [scenario] }, splitAsOf = '2026-01-10' } = {}) {
  return mockApi({
    'GET /retirement/plans': plans,
    'GET /household-people': household,
    'GET /retirement/plans/:uuid/model': (req: ApiRequest) => modelAnswer({ planUuid: req.params.uuid, scenarioRows: req.params.uuid === SCENARIO_UUID, splitAsOf }),
    'GET /retirement/plans/:uuid/cash-flows': { cash_flows: [] },
    'GET /accounts': { accounts: [k401(splitAsOf)] },
    'GET /accounts/:uuid': k401(splitAsOf),
    ...extra,
  });
}

const renderPage = (route = '/retirement') => renderWithProviders(<Theme><RetirementPage /></Theme>, { route });

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RetirementPage', () => {
  it('offers to start a plan when there is none, and starts one', async () => {
    const server = serve({ 'POST /retirement/plans': { status: 201, body: basePlan } }, { plans: { base: null, scenarios: [] } as never });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Start a retirement plan' })).toBeInTheDocument();
    // The household is listed under it, so people can be added first.
    expect(await screen.findByRole('rowheader', { name: 'Sam' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start a plan' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans')[0]?.body).toEqual({ name: 'Our retirement plan' });
    // No plan is made by reading.
    expect(server.calls('GET /retirement/plans/:uuid/model')).toHaveLength(0);
  });

  it('asks for the household first when no adult is in it', async () => {
    mockApi({ 'GET /retirement/plans': { base: null, scenarios: [] }, 'GET /household-people': { people: [] } });
    renderPage();
    expect(await screen.findByText(/First add the household’s people/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start a plan' })).toBeDisabled();
  });

  it('shows the answers, the year-by-year table and the disclosure for the plan’s model', async () => {
    serve();
    renderPage();
    const band = await screen.findByRole('group', { name: 'Our plan at a glance' });
    expect(within(band).getByText('Earliest retirement: Sam')).toBeInTheDocument();
    expect(within(band).getByText('Lasts to age 95')).toBeInTheDocument();
    expect(within(band).getByText('Spending supported')).toBeInTheDocument();
    expect(within(band).getByText('Ending balance')).toBeInTheDocument();
    // The earliest retirement is a month and an age.
    expect(within(band).getByText(/^at \d+/)).toBeInTheDocument();
    const table = screen.getByRole('region', { name: 'Year by year' });
    // From this year (2026, the months left) to the year Sam is 95.
    expect(within(table).getByRole('rowheader', { name: /2026/ })).toHaveTextContent('2 months');
    expect(within(table).getByRole('rowheader', { name: '2075' })).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(screen.getByText(DISCLOSURE_TEXT)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'See the assumptions' })).toBeInTheDocument();
  });

  it('shows a model warning as a notice', async () => {
    mockApi({
      'GET /retirement/plans': { base: basePlan, scenarios: [] },
      'GET /retirement/plans/:uuid/model': { ...modelAnswer(), warnings: [{ code: 'BALANCE_UNAVAILABLE', account_uuid: K401, message: 'The balance of Work 401(k) couldn’t be computed, so the plan leaves it out.' }] },
    });
    renderPage();
    expect(await screen.findByText(/couldn’t be computed, so the plan leaves it out/)).toBeInTheDocument();
  });

  it('saves a person’s plan figures, and shows what the claim age pays', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => ({ id: 1, uuid: uuidFor(43, 1), plan_id: 1, person_id: 1, person_uuid: SAM, retirement_age_months: 62 * 12, annual_salary: '120000.00', salary_growth_percent: '0.500', ss_benefit_at_fra: '3000.00', ss_claim_age_months: 70 * 12, planning_age_years: 95, overridden_fields: [], created_at: STAMP, updated_at: STAMP, ...(req.body as object) }) });
    renderPage('/retirement?tab=people');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    const dialog = await screen.findByRole('dialog');
    const age = within(dialog).getByLabelText('Retires at age');
    await userEvent.clear(age);
    await userEvent.type(age, '62');
    // Claiming at 67 (Sam's full retirement age) pays the whole benefit.
    expect(within(dialog).getByText(/Claiming at 67 pays 100% of the full benefit/)).toHaveTextContent('$3,000.00 a month');
    expect(within(dialog).getByRole('link', { name: 'ssa.gov/myaccount' })).toHaveAttribute('href', 'https://www.ssa.gov/myaccount/');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    const [put] = server.calls('PUT /retirement/plans/:uuid/people/:personUuid');
    expect(put?.params).toEqual({ uuid: BASE_UUID, personUuid: SAM });
    expect(put?.body).toEqual({
      retirement_age_months: 62 * 12,
      annual_salary: '120000.00',
      salary_growth_percent: '0.5',
      ss_benefit_at_fra: '3000.00',
      ss_claim_age_months: 67 * 12,
      planning_age_years: 95,
    });
  });

  it('marks a scenario’s own rows and puts the base back with “Use base”', async () => {
    const server = serve({ 'DELETE /retirement/plans/:uuid/people/:personUuid': ok });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=people`);
    expect(await screen.findByText('Changed in this scenario')).toBeInTheDocument();
    // What it changed: the rest follows the base plan.
    expect(screen.getByText('retirement age, planning age')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use base for Sam' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('DELETE /retirement/plans/:uuid/people/:personUuid')[0]?.params).toEqual({ uuid: SCENARIO_UUID, personUuid: SAM });
  });

  it('saves only the fields changed in a scenario', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => ({ id: 1, uuid: uuidFor(43, 1), plan_id: 2, person_id: 1, person_uuid: SAM, retirement_age_months: 62 * 12, annual_salary: '120000.00', salary_growth_percent: '0.500', ss_benefit_at_fra: '3000.00', ss_claim_age_months: 67 * 12, planning_age_years: 95, overridden_fields: ['retirement_age_months'], created_at: STAMP, updated_at: STAMP, ...(req.body as object) }) });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    const dialog = await screen.findByRole('dialog');
    const age = within(dialog).getByLabelText('Retires at age');
    await userEvent.clear(age);
    await userEvent.type(age, '62');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toEqual({ retirement_age_months: 62 * 12 });
  });

  it('lists the expense items by category with their figures, and saves a fate', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/spending/:budgetItemUuid': { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } } });
    renderPage('/retirement?tab=spending');
    const table = await screen.findByRole('region', { name: 'Budget expense items' });
    expect(within(table).getByText('Food')).toBeInTheDocument();
    const groceries = within(table).getByRole('row', { name: /Groceries/ });
    expect(groceries).toHaveTextContent('Essential');
    expect(groceries).toHaveTextContent('$900.00');
    expect(groceries).toHaveTextContent('$850.00');
    expect(within(table).getByRole('row', { name: /Travel/ })).toHaveTextContent('Optional');
    expect(screen.getByText(/Paycheck/)).toHaveTextContent('$6,500.00 a month');
    await userEvent.click(within(table).getByRole('button', { name: 'Edit Travel' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'In retirement it' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Changes' }));
    await userEvent.type(within(dialog).getByLabelText('Changes by'), '20');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')[0]?.body).toEqual({
      fate: 'changes',
      amount_basis: 'actual',
      custom_monthly_amount: null,
      change_percent: '20',
      milestone_kind: 'retirement',
      milestone_person_id: null,
      milestone_age_years: null,
      milestone_date: null,
      inflation_class: 'general',
      follows_curve: false,
    });
  });

  it('adds a cash flow from a template', async () => {
    const server = serve({ 'POST /retirement/plans/:uuid/cash-flows': { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } } });
    renderPage('/retirement?tab=events');
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'College for Ava' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('College: Ava');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans/:uuid/cash-flows')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans/:uuid/cash-flows')[0]?.body).toMatchObject({
      name: 'College: Ava',
      direction: 'expense',
      amount: '25000.00',
      frequency: 'annual',
      start_kind: 'person_age',
      start_person_id: 2,
      start_age_years: 18,
      end_kind: 'person_age',
      end_person_id: 2,
      end_age_years: 22,
      inflation_class: 'education',
    });
  });

  it('asks for a newer split when a mixed account’s statement is over six months old', async () => {
    serve({}, { splitAsOf: '2026-01-10' });
    renderPage('/retirement?tab=accounts');
    expect(await screen.findByText('Update the split of Work 401(k)')).toBeInTheDocument();
    expect(screen.getByText(/statement of Jan 10, 2026 \(10 months old\)/)).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Work 401\(k\)/ })).toHaveTextContent('Traditional 70%, Roth 30%');
  });

  it('asks for nothing when the split is recent', async () => {
    serve({}, { splitAsOf: '2026-10-01' });
    renderPage('/retirement?tab=accounts');
    await screen.findByRole('row', { name: /Work 401\(k\)/ });
    expect(screen.queryByText(/Update the split/)).toBeNull();
  });

  it('refuses a split that doesn’t add up to 100, and saves one that does through the account’s retirement facts', async () => {
    const server = serve({ 'PUT /accounts/:uuid/retirement': accountRow('2026-11-01') });
    renderPage('/retirement?tab=accounts');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    const roth = within(dialog).getByLabelText('Roth');
    await userEvent.clear(roth);
    await userEvent.type(roth, '25');
    expect(within(dialog).getByText(/Total 95% of 100%: 5% left to assign/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The parts of a split add up to 100.');
    expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(0);

    await userEvent.type(within(dialog).getByLabelText('Taxable'), '5');
    expect(within(dialog).getByText('Total 100%')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(1));
    // Only the retirement facts: the narrow route changes nothing else on the account, so the page neither reads nor sends its form.
    expect(server.calls('PUT /accounts/:uuid/retirement')[0]?.body).toEqual({
      tax_treatment: 'mixed',
      owner_person_id: 1,
      tax_split: { traditional: 70, roth: 25, taxable: 5 },
      tax_split_as_of: '2026-01-10',
    });
    expect(server.calls('GET /accounts/:uuid')).toHaveLength(0);
  });

  it('saves a scenario’s assumptions as only what it changes', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...scenario, settings: (req.body as { settings: object }).settings }) });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=assumptions`);
    const inflation = await screen.findByLabelText('General inflation');
    await userEvent.clear(inflation);
    await userEvent.type(inflation, '3');
    await userEvent.click(screen.getByRole('button', { name: 'Save assumptions' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    const [put] = server.calls('PUT /retirement/plans/:uuid');
    expect(put?.params.uuid).toBe(SCENARIO_UUID);
    expect(put?.body).toEqual({ settings: { inflation_percent: 3 } });
    expect(screen.getByRole('link', { name: /Vanguard/ })).toHaveAttribute('href', expect.stringContaining('vanguard.com'));
  });
});
