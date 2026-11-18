import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import toast from 'react-hot-toast';
import { Theme } from '@radix-ui/themes';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  DISCLOSURE_TEXT,
  RETIREMENT_RETURN_RISK,
  RETIREMENT_RETURN_SETS,
  benefitAtFraCents,
  planBenefitAtFraCents,
  projectRetirement,
  SCOPE_TEXT,
  retirementConfidence,
  simulateRetirement,
  type ProjectionYear,
  type RetirementModel,
  type RetirementModelAnswer,
  type RetirementPlan,
  type SocialSecurityStatementAnswer,
  type SsEarningsRecord,
} from '@nuggets/shared';
import { solveRetirement, type RetirementWorkerRequest } from '../../components/retirement/useRetirementProjection';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { account, uuidFor } from '../../test/fixtures';
import '../../test/datePicker';
import RetirementPage from '../RetirementPage';
import { useLocation } from 'react-router-dom';

/**
 * Planning → Retirement, through the API's edge: the page asks for the plans, the plan's model
 * and the household, runs the engine itself and writes each change with the route the server
 * has. The model here is small: one person working, a mixed 401(k), two budget items.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('../../hooks/useHouseholdToday', () => ({ useHouseholdToday: () => ({ today: '2026-11-16', known: true }) }));
/** The caller's role on the ledger: an admin, unless a test says a member. */
const auth = vi.hoisted(() => ({ tenantRole: 'admin' as 'admin' | 'member', orgRole: null as 'admin' | 'member' | null }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ tenantRole: auth.tenantRole, orgRole: auth.orgRole, isDeploymentAdmin: false }) }));

const STAMP = '2026-10-01T12:00:00.000Z';
const BASE_UUID = uuidFor(40, 1);
const SCENARIO_UUID = uuidFor(40, 2);
const SAM = uuidFor(41, 1);
const AVA = uuidFor(41, 2);
const K401 = uuidFor(1, 7);
const GROCERIES = uuidFor(42, 1);
const TRAVEL = uuidFor(42, 2);

const plan = (overrides: Partial<RetirementPlan>): RetirementPlan => ({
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
const scenario = plan({ uuid: SCENARIO_UUID, name: 'Retire early', parent_plan_uuid: BASE_UUID, settings: {} });

const household = {
  people: [
    { id: 1, uuid: SAM, name: 'Sam', birth_date: '1980-05-15', relationship: 'self', user_id: null, sex: null, sort_order: 0, in_high_school: false, former_spouse: null, created_at: STAMP, updated_at: STAMP },
    { id: 2, uuid: AVA, name: 'Ava', birth_date: '2015-03-02', relationship: 'child', user_id: null, sex: null, sort_order: 1, in_high_school: false, former_spouse: null, created_at: STAMP, updated_at: STAMP },
  ],
};

/** The model the server builds for a plan; `scenarioRows` marks Sam's row and the travel fate as the scenario's. */
type AccountMetaOver = Partial<RetirementModelAnswer['accounts'][number]>;
type ModelPerson = RetirementModelAnswer['model']['people'][number];

/** A spending row's figures with no one-off months, no short history and no loan. */
const NO_EXTRAS = (cents: number) => ({ one_offs: [], actual_with_one_offs_monthly_cents: cents, short_history: false, loan_account_uuid: null, loan_payoff_date: null });

function modelAnswer({
  planUuid = BASE_UUID,
  scenarioRows = false,
  splitAsOf = '2026-01-10',
  accountMeta = {} as AccountMetaOver,
  warnings = [] as RetirementModelAnswer['warnings'],
  samOver = {} as Partial<ModelPerson>,
  extraPeople = [] as ModelPerson[],
} = {}): RetirementModelAnswer {
  const answer = modelAnswerOf({ planUuid, scenarioRows, splitAsOf, accountMeta, warnings });
  answer.model.people = [...answer.model.people.map((p) => (p.uuid === SAM ? { ...p, ...samOver } : p)), ...extraPeople];
  answer.people = [...answer.people, ...extraPeople.map((p, at) => ({ person_uuid: p.uuid, person_id: 3 + at, source: 'base' as const, overridden_fields: [] }))];
  return answer;
}

function modelAnswerOf({ planUuid, scenarioRows, splitAsOf, accountMeta, warnings }: { planUuid: string; scenarioRows: boolean; splitAsOf: string; accountMeta: AccountMetaOver; warnings: RetirementModelAnswer['warnings'] }): RetirementModelAnswer {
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
          death_age_years: null,
          healthcare: { pre65_monthly_cents: null, medicare_monthly_cents: null },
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
          death_age_years: null,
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
          gains_fraction: null,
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
        name: 'Work 401(k)',
        account_type: 'investment',
        subtype: '401k',
        source: 'default',
        in_model: true,
        left_out_for_limit: false,
        balance_cents: 45_000_000,
        balance_unavailable: false,
        tax_treatment: 'mixed',
        suggested_tax_treatment: 'traditional',
        owner_person_uuid: SAM,
        allocation_source: 'look_through',
        allocation_as_of: '2026-08-01',
        prices_as_of: '2026-09-01',
        holdings_value_cents: 45_000_000,
        has_holdings: true,
        asset_mix: null,
        asset_mix_as_of: null,
        use_look_through: true,
        look_through_unavailable: false,
        settings: null,
        ...accountMeta,
      },
    ],
    spending: [
      { budget_item_uuid: GROCERIES, name: 'Groceries', category_name: 'Food', priority: 'high', source: 'default', actual_monthly_cents: 90_000, actual_source: 'history', history_months: 12, planned_monthly_cents: 85_000, row: null, ...NO_EXTRAS(90_000) },
      { budget_item_uuid: TRAVEL, name: 'Travel', category_name: 'Fun', priority: 'low', source: scenarioRows ? 'scenario' : 'default', actual_monthly_cents: 40_000, actual_source: 'history', history_months: 12, planned_monthly_cents: 50_000, row: null, ...NO_EXTRAS(40_000) },
    ],
    income_items: [{ budget_item_uuid: uuidFor(42, 9), name: 'Paycheck', actual_monthly_cents: 650_000, history_months: 12, planned_monthly_cents: 650_000 }],
    cash_flows: [],
    removed_cash_flows: [],
    warnings,
    liabilities: [],
    spending_basis: { window_start: '2025-11-01', window_end: '2026-10-31', unreviewed: { count: 0, cents: 0 }, archived: { count: 0, monthly_cents: 0, names: [] }, loan_transfers: { count: 0, monthly_cents: 0 } },
    money: { currency: 'USD', us: true },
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

function serve(
  extra: Record<string, ApiRoute> = {},
  { plans = { base: basePlan, scenarios: [scenario] }, splitAsOf = '2026-01-10', accountMeta = {} as AccountMetaOver, warnings = [] as RetirementModelAnswer['warnings'] } = {},
) {
  return mockApi({
    'GET /retirement/plans': plans,
    'GET /household-people': household,
    'GET /retirement/plans/:uuid/model': (req: ApiRequest) => modelAnswer({ planUuid: req.params.uuid, scenarioRows: req.params.uuid === SCENARIO_UUID, splitAsOf, accountMeta, warnings }),
    'GET /retirement/plans/:uuid/cash-flows': { cash_flows: [] },
    'GET /accounts': { accounts: [k401(splitAsOf)] },
    'GET /accounts/:uuid': k401(splitAsOf),
    'GET /household-people/:uuid/social-security-statement': { statement: null },
    ...extra,
  });
}

const renderPage = (route = '/retirement') => renderWithProviders(<Theme><RetirementPage /></Theme>, { route });

/**
 * The page's workers, answered at once on the test's thread: the solvers as they are, the market
 * simulation and the confidence solve with 100 paths (the plan's 1,000 would take seconds a render
 * here). The models the simulation was asked for are kept, so a test can see what was run.
 */
const simulated: RetirementModel[] = [];
class AnsweringWorker extends EventTarget {
  postMessage({ id, kind, model }: RetirementWorkerRequest) {
    if (kind === 'simulate') simulated.push(model);
    const answer = kind === 'solve' ? solveRetirement(model) : kind === 'confidence' ? retirementConfidence(model, { paths: 100 }) : simulateRetirement(model, { paths: 100 });
    this.dispatchEvent(new MessageEvent('message', { data: { id, answer } }));
  }
  terminate() {}
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.tenantRole = 'admin';
  auth.orgRole = null;
  simulated.length = 0;
  vi.stubGlobal('Worker', AnsweringWorker);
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
    // The headline is the earliest at the plan's confidence, the steady-returns date under it.
    expect(await within(band).findByText('Sam retires · 85% confidence')).toBeInTheDocument();
    expect(within(band).getByText(/^At steady returns: [A-Z][a-z]{2} \d{4}$/)).toBeInTheDocument();
    // The last survivor's age, named; the share of market paths that last.
    expect(within(band).getByText('Lasts to Sam’s 95')).toBeInTheDocument();
    expect(within(band).getByText(/^(\d+%|under 1%|over 99%) of market paths$/)).toBeInTheDocument();
    expect(within(band).getByText('Spending supported at 85% confidence')).toBeInTheDocument();
    expect(within(band).getByText('Spending supported at steady returns')).toBeInTheDocument();
    expect(within(band).getByText('Ending balance')).toBeInTheDocument();
    // The earliest retirement is a month and an age.
    expect(within(band).getByText(/^at \d+/)).toBeInTheDocument();
    // Whole dollars: no cents in the cards.
    expect(band.textContent).not.toMatch(/\$[\d,]+\.\d\d/);
    const table = screen.getByRole('region', { name: 'Year by year' });
    // From this year (2026, the months left) to the year Sam is 95.
    expect(within(table).getByRole('rowheader', { name: /2026/ })).toHaveTextContent('2 months');
    expect(within(table).getByRole('rowheader', { name: '2075' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Sam' })).toBeInTheDocument();
    expect(table.textContent).not.toMatch(/\$[\d,]+\.\d\d/);
    expect(within(table).getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    // The page's footer: the scope and the legend, once each.
    expect(screen.getAllByText(DISCLOSURE_TEXT)).toHaveLength(1);
    expect(screen.getAllByText(SCOPE_TEXT)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'See the assumptions' })).toBeInTheDocument();
    // The answer's assumptions in force: the default Social Security cut and no state tax.
    expect(screen.getByText('Social Security reduced 22% from 2033')).toBeInTheDocument();
    expect(screen.getByText('Federal tax only — no state tax set')).toBeInTheDocument();
    expect(screen.getByText('In today’s dollars, after inflation.')).toBeInTheDocument();
  });

  it('shows the market simulation: the spending at the confidence first, the chances, the bands, the method and the seed', async () => {
    serve();
    renderPage();
    const band = await screen.findByRole('group', { name: 'Market ups and downs' });
    expect(within(band).getByText('Spending supported at 85% confidence')).toBeInTheDocument();
    expect(await within(band).findByText(/a month in \d{4}, today’s dollars, holding in 85% of markets/)).toBeInTheDocument();
    expect(within(band).getByText('Plan as it is holds')).toBeInTheDocument();
    expect(within(band).getByText('Chance of a cut')).toBeInTheDocument();
    expect(within(band).getByText('Money runs out')).toBeInTheDocument();
    const run = simulateRetirement(simulated[0] as RetirementModel, { paths: 100 });
    expect(within(band).getByText(`${Math.round(run.success_rate * 100)}%`, { exact: false })).toBeInTheDocument();
    // The fan chart and its table of the bands, a row a year.
    expect(screen.getByText('Savings across markets')).toBeInTheDocument();
    // The method, the risk assumptions, the seed and the legend, with Run again.
    expect(screen.getByText(/A Monte Carlo simulation/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`stock ${RETIREMENT_RETURN_RISK.volatility_percent.stock}%`))).toBeInTheDocument();
    expect(screen.getByText(/1,000 paths, seed 20261116\. Run again draws new markets/)).toBeInTheDocument();
    // "Results vary" is said once, in the method.
    expect(screen.getAllByText(/results vary/i)).toHaveLength(1);
    expect(screen.getAllByText(DISCLOSURE_TEXT)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
    // How large and how late a shortfall is, and the chance of one before 85.
    expect(within(band).getByText('Short before 85')).toBeInTheDocument();
    expect(within(band).getByText('How short')).toBeInTheDocument();
    expect(screen.getByText(/Differences under about 2 points are noise at 1,000 paths/)).toBeInTheDocument();
  });

  it('runs again from a scenario by saving a new seed in the base plan, which the scenario shares', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...basePlan, settings: (req.body as { settings: object }).settings }) });
    renderPage(`/retirement?plan=${SCENARIO_UUID}`);
    expect(await screen.findByText(/Run again sets the seed of the base plan, Our plan, which its scenarios share/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    const [put] = server.calls('PUT /retirement/plans/:uuid');
    expect(put?.params.uuid).toBe(BASE_UUID);
    const body = put?.body as { settings: typeof DEFAULT_RETIREMENT_SETTINGS };
    // The base's whole document, only the seed changed.
    expect({ ...body.settings, simulation: { ...body.settings.simulation, seed: 0 } }).toEqual({ ...DEFAULT_RETIREMENT_SETTINGS, simulation: { ...DEFAULT_RETIREMENT_SETTINGS.simulation, seed: 0 } });
    expect(body.settings.simulation.seed).not.toBe(DEFAULT_RETIREMENT_SETTINGS.simulation.seed);
    expect(Number.isInteger(body.settings.simulation.seed)).toBe(true);
  });

  it('runs again from a scenario with a seed of its own by clearing it, so it takes the base’s new one', async () => {
    const own = { ...scenario, settings: { inflation_percent: 3, simulation: { seed: 42, paths: 500 } } };
    const server = serve(
      { 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...(req.params.uuid === BASE_UUID ? basePlan : own), settings: (req.body as { settings: object }).settings }) },
      { plans: { base: basePlan, scenarios: [own] } },
    );
    renderPage(`/retirement?plan=${SCENARIO_UUID}`);
    expect(await screen.findByText(/This scenario’s own seed is cleared/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(2));
    const [first, second] = server.calls('PUT /retirement/plans/:uuid');
    expect(first?.params.uuid).toBe(BASE_UUID);
    expect(second?.params.uuid).toBe(SCENARIO_UUID);
    expect(second?.body).toEqual({ settings: { inflation_percent: 3, simulation: { paths: 500 } }, if_updated_at: STAMP });
  });

  it('deletes a scenario with the scenario route, as any member', async () => {
    auth.tenantRole = 'member';
    const server = serve({ 'DELETE /retirement/scenarios/:uuid': ok });
    renderPage(`/retirement?plan=${SCENARIO_UUID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Scenario' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete scenario' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete scenario' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/scenarios/:uuid')).toHaveLength(1));
    expect(server.calls('DELETE /retirement/scenarios/:uuid')[0]?.params.uuid).toBe(SCENARIO_UUID);
  });

  it('offers deleting the base plan only to a ledger admin, naming what goes', async () => {
    auth.tenantRole = 'member';
    serve({});
    const first = renderPage('/retirement');
    await userEvent.click(await screen.findByRole('button', { name: 'Plan' }));
    expect(await screen.findByRole('menuitem', { name: 'Deleting the plan takes a ledger admin' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menuitem', { name: 'Delete plan' })).not.toBeInTheDocument();
    first.unmount();

    // The organization's admin may, a member of the ledger or not.
    auth.orgRole = 'admin';
    const orgAdmin = renderPage('/retirement');
    await userEvent.click(await screen.findByRole('button', { name: 'Plan' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete plan' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    orgAdmin.unmount();
    auth.orgRole = null;

    auth.tenantRole = 'admin';
    const server = serve({ 'DELETE /retirement/plans/:uuid': ok });
    renderPage('/retirement');
    await userEvent.click(await screen.findByRole('button', { name: 'Plan' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete plan' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/Its scenario goes with it: “Retire early”/)).toBeInTheDocument();
    expect(within(confirm).getByText(/can’t be undone/)).toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete plan' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/plans/:uuid')).toHaveLength(1));
    expect(server.calls('DELETE /retirement/plans/:uuid')[0]?.params.uuid).toBe(BASE_UUID);
  });

  it('runs again on the base by saving a new seed in its settings', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...basePlan, settings: (req.body as { settings: object }).settings }) });
    renderPage('/retirement');
    expect(await screen.findByText(/Run again sets this plan’s seed, which its scenarios share unless they set their own/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid')[0]?.params.uuid).toBe(BASE_UUID);
  });

  it('shows the market risk with its sources and saves the simulation settings on the Assumptions tab', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...scenario, settings: (req.body as { settings: object }).settings }) });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=assumptions`);
    const paths = await screen.findByLabelText('Paths');
    expect(screen.getByText(/Correlation: stock and bonds 0\.1/)).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Market risk sources' })).getByRole('link', { name: /Vanguard Capital Markets Model forecasts/ })).toHaveAttribute('href', expect.stringContaining('vanguard'));
    await userEvent.clear(paths);
    await userEvent.type(paths, '50');
    await userEvent.click(screen.getByRole('button', { name: 'Save assumptions' }));
    expect(await screen.findByText('Paths: a whole number from 100 to 5000')).toBeInTheDocument();
    await userEvent.clear(paths);
    await userEvent.type(paths, '2500');
    const confidence = screen.getByLabelText('Confidence');
    await userEvent.clear(confidence);
    await userEvent.type(confidence, '90');
    await userEvent.click(screen.getByRole('button', { name: 'Save assumptions' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid')[0]?.body).toEqual({ settings: { simulation: { paths: 2500, target_success_percent: 90 } } , if_updated_at: STAMP });
  });

  it('shows the federal brackets with their sources, and saves a scenario’s state rate and gains share', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...scenario, settings: (req.body as { settings: object }).settings }) });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=assumptions`);
    const state = await screen.findByLabelText('State income tax');
    const brackets2027 = screen.getByLabelText('2027 federal brackets');
    expect(within(brackets2027).getByRole('row', { name: /^24%/ })).toHaveTextContent('$218,250');
    expect(within(brackets2027).getByRole('row', { name: /^24%/ })).toHaveTextContent('$109,125');
    expect(screen.getByLabelText('2026 federal brackets')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'IRS Rev. Proc. 2026-35 (tax year 2027)' })).toHaveAttribute('href', expect.stringContaining('irs.gov'));
    expect(screen.getAllByText(/Not modelled: Medicare’s IRMAA surcharges/).length).toBeGreaterThan(0);
    // The flat rates are only for the flat mode.
    expect(screen.queryByLabelText('Traditional withdrawals')).not.toBeInTheDocument();
    await userEvent.clear(state);
    await userEvent.type(state, '4.5');
    const gains = screen.getByLabelText('Gains in taxable withdrawals');
    await userEvent.clear(gains);
    await userEvent.type(gains, '40');
    await userEvent.click(screen.getByRole('button', { name: 'Save assumptions' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid')[0]?.body).toEqual({ settings: { state_tax_percent: 4.5, taxable_gains_share_percent: 40 } , if_updated_at: STAMP });
  });

  it('switches a scenario to the flat rates, which then show', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...scenario, settings: (req.body as { settings: object }).settings }) });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=assumptions`);
    await userEvent.click(await screen.findByRole('combobox', { name: 'Taxes' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Flat effective rates' }));
    expect(await screen.findByLabelText('Traditional withdrawals')).toBeInTheDocument();
    expect(screen.queryByLabelText('State income tax')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save assumptions' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid')[0]?.body).toEqual({ settings: { tax_mode: 'flat' } , if_updated_at: STAMP });
  });

  it('shows the taxes by year: the parts, the required distributions and the bracket', async () => {
    serve();
    renderPage();
    await screen.findByRole('region', { name: 'Year by year' });
    await userEvent.click(screen.getByRole('radio', { name: 'Taxes by year' }));
    const table = await screen.findByRole('region', { name: 'Taxes by year' });
    const projection = projectRetirement(modelAnswer().model);
    const working = projection.years[1] as ProjectionYear;
    expect(working.tax.mode).toBe('federal');
    const row = within(table).getByRole('row', { name: new RegExp(`^${working.year}`) });
    expect(row).toHaveTextContent('Single');
    expect(row).toHaveTextContent(`${working.tax.marginal_rate_percent}%`);
    expect(within(table).getByRole('columnheader', { name: 'Required dist.' })).toBeInTheDocument();
    expect(screen.getByText(/the federal tax brackets with required distributions/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Year by year' }));
    expect(await screen.findByRole('region', { name: 'Year by year' })).toBeInTheDocument();
  });

  it('shows a model warning as a notice', async () => {
    mockApi({
      'GET /retirement/plans': { base: basePlan, scenarios: [] },
      'GET /retirement/plans/:uuid/model': { ...modelAnswer(), warnings: [{ code: 'BALANCE_UNAVAILABLE', account_uuid: K401, message: 'The balance of Work 401(k) couldn’t be computed, so the plan leaves it out.' }] },
    });
    renderPage();
    expect(await screen.findByText(/couldn’t be computed, so the plan leaves it out/)).toBeInTheDocument();
  });

  it('lists what was assumed for you, closed until asked, each with the tab that changes it', async () => {
    serve();
    renderPage();
    const toggle = await screen.findByRole('button', { name: /^Assumed for you \(\d+\)$/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Assumed for you' })).toBeNull();
    await userEvent.click(toggle);
    const list = screen.getByRole('list', { name: 'Assumed for you' });
    const planningAge = within(list).getByText('Sam lives to 95.').closest('li') as HTMLElement;
    expect(within(list).getByText(/Social Security is cut 22% from 2033/)).toBeInTheDocument();
    await userEvent.click(within(planningAge).getByRole('button', { name: 'Change on People' }));
    expect(await screen.findByRole('tab', { name: /^People/, selected: true })).toBeInTheDocument();
  });

  it('names the return set by its label, and the taxes’ early-withdrawal column', async () => {
    serve();
    renderPage();
    await screen.findByRole('region', { name: 'Year by year' });
    expect(screen.getByText(new RegExp(`Returns: ${RETIREMENT_RETURN_SETS[DEFAULT_RETIREMENT_SETTINGS.return_set as keyof typeof RETIREMENT_RETURN_SETS].label.replace(/[()]/g, '.')}`))).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Taxes by year' }));
    const table = await screen.findByRole('region', { name: 'Taxes by year' });
    expect(within(table).getByRole('columnheader', { name: 'Early withdrawal' })).toBeInTheDocument();
  });

  it('sends each new warning to the tab that fixes it', async () => {
    mockApi({
      'GET /retirement/plans': { base: basePlan, scenarios: [] },
      'GET /retirement/plans/:uuid/model': {
        ...modelAnswer(),
        warnings: [
          { code: 'SS_BENEFIT_MISSING', account_uuid: null, person_uuid: SAM, message: 'Sam has no Social Security benefit.' },
          { code: 'LOAN_END_UNSET', account_uuid: null, message: 'Car loan continues for the whole plan.' },
        ],
      },
    });
    renderPage();
    // After the answers, folded into one "things to check" that names them; opened, each has its tab.
    const toggle = await screen.findByRole('button', { name: /^2 things to check/ });
    const band = screen.getByRole('group', { name: 'Our plan at a glance' });
    expect(band.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('No Social Security entered · A loan payment never ends')).toBeInTheDocument();
    await userEvent.click(toggle);
    const ss = (await screen.findByText('No Social Security entered', { selector: 'span' })).closest('[role="note"]') as HTMLElement;
    expect(within(ss).getByRole('button', { name: 'Go to People' })).toBeInTheDocument();
    const loan = screen.getByText('A loan payment never ends').closest('[role="note"]') as HTMLElement;
    await userEvent.click(within(loan).getByRole('button', { name: 'Go to Spending' }));
    expect(await screen.findByRole('tab', { name: /^Spending/, selected: true })).toBeInTheDocument();
  });

  it('says the plan’s rules are US federal when the ledger’s currency isn’t US dollars, and leaves out a cut that is off', async () => {
    const answer = modelAnswer();
    mockApi({
      'GET /retirement/plans': { base: basePlan, scenarios: [] },
      'GET /retirement/plans/:uuid/model': {
        ...answer,
        model: { ...answer.model, settings: { ...DEFAULT_RETIREMENT_SETTINGS, ss_cut: { ...DEFAULT_RETIREMENT_SETTINGS.ss_cut, enabled: false }, state_tax_percent: 4 } },
        money: { currency: 'EUR', us: false },
      },
    });
    renderPage();
    const notice = (await screen.findByText('The plan’s rules are US federal')).closest('[role="note"]') as HTMLElement;
    expect(notice).toHaveTextContent('EUR');
    expect(within(notice).getByRole('button', { name: 'Go to Assumptions' })).toBeInTheDocument();
    expect(screen.queryByText(/Social Security reduced/)).toBeNull();
    expect(screen.queryByText('Federal tax only — no state tax set')).toBeNull();
  });

  it('saves a person’s plan figures, and shows what the claim age pays', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => ({ uuid: uuidFor(43, 1), person_uuid: SAM, retirement_age_months: 62 * 12, annual_salary: '120000.00', salary_growth_percent: '0.500', ss_benefit_at_fra: '3000.00', ss_claim_age_months: 70 * 12, planning_age_years: 95, death_age_years: null, ss_benefit_in_payment: null, healthcare_included: true, healthcare_pre65_monthly: null, healthcare_medicare_monthly: null, salary_as_of: null, ss_benefit_as_of: null, ss_survivor_claim_age_months: null, overridden_fields: [], created_at: STAMP, updated_at: STAMP, ...(req.body as object) }) });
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
      death_age_years: null,
      ss_benefit_in_payment: null,
      healthcare_included: true,
      healthcare_pre65_monthly: null,
      healthcare_medicare_monthly: null,
      ss_survivor_claim_age_months: null,
    });
  });

  it('marks a scenario’s own rows and puts the base back with “Use base”', async () => {
    const server = serve({ 'DELETE /retirement/plans/:uuid/people/:personUuid': ok });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=people`);
    expect(await screen.findByText('Changed in this scenario')).toBeInTheDocument();
    // What it changed: the rest follows the base plan.
    expect(within(screen.getByRole('list', { name: 'Changed for Sam' })).getAllByRole('listitem').map((item) => item.firstChild?.textContent)).toEqual(['Retirement age', 'Plan to age']);
    await userEvent.click(screen.getByRole('button', { name: 'Use base for Sam' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('DELETE /retirement/plans/:uuid/people/:personUuid')[0]?.params).toEqual({ uuid: SCENARIO_UUID, personUuid: SAM });
  });

  it('saves only the fields changed in a scenario', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => ({ uuid: uuidFor(43, 1), person_uuid: SAM, retirement_age_months: 62 * 12, annual_salary: '120000.00', salary_growth_percent: '0.500', ss_benefit_at_fra: '3000.00', ss_claim_age_months: 67 * 12, planning_age_years: 95, death_age_years: null, ss_benefit_in_payment: null, healthcare_included: true, healthcare_pre65_monthly: null, healthcare_medicare_monthly: null, salary_as_of: null, ss_benefit_as_of: null, ss_survivor_claim_age_months: null, overridden_fields: ['retirement_age_months'], created_at: STAMP, updated_at: STAMP, ...(req.body as object) }) });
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
      milestone_account_uuid: null,
      inflation_class: 'general',
      follows_curve: false,
      include_one_offs: false,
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

  // The account's facts are one form, shown here and on the edit account page's tab, which the dialog links to.
  it('links the account dialog to the account’s own Taxes & retirement tab', async () => {
    serve();
    renderPage('/retirement?tab=accounts');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('link', { name: 'Edit account' })).toHaveAttribute('href', `/accounts/edit/${K401}?tab=taxes`);
    // The facts' fields and the plan's choices, in one dialog.
    expect(within(dialog).getByRole('combobox', { name: 'How withdrawals are taxed' })).toBeInTheDocument();
    expect(within(dialog).getByRole('switch', { name: 'Included in the plan' })).toBeInTheDocument();
  });

  it('says why a flow can’t be saved when its end is before its start, not that a value is missing', async () => {
    const server = serve({ 'POST /retirement/plans/:uuid/cash-flows': { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } } });
    renderPage('/retirement?tab=events');
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'College for Ava' }));
    const dialog = await screen.findByRole('dialog');
    // The template starts at 18 and ends at 22: an end at 17 is before the start.
    const endAge = within(dialog).getAllByLabelText('Age')[1] as HTMLElement;
    await userEvent.clear(endAge);
    await userEvent.type(endAge, '17');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/can't end before it starts: the end age is below the start age/)).toBeInTheDocument();
    expect(within(dialog).queryByText('Give the age.')).toBeNull();
    expect(server.calls('POST /retirement/plans/:uuid/cash-flows')).toHaveLength(0);
  });

  it('selects a category’s items and a row, and applies one fate to them in one request', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/spending': { saved: 2 } });
    renderPage('/retirement?tab=spending');
    const table = await screen.findByRole('region', { name: 'Budget expense items' });
    // No selection, no bar.
    expect(within(table).queryByRole('group', { name: 'Selected items' })).toBeNull();
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item in Food' }));
    expect(within(table).getByRole('checkbox', { name: 'Select Groceries' })).toBeChecked();
    expect(within(table).getByRole('checkbox', { name: 'Select Travel' })).not.toBeChecked();
    // Part of the table: the header's box says so.
    expect(within(table).getByRole('checkbox', { name: 'Select every item' })).toHaveAttribute('data-state', 'indeterminate');
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select Travel' }));
    const bar = within(table).getByRole('group', { name: 'Selected items' });
    expect(bar).toHaveTextContent('2 selected');

    await userEvent.click(within(bar).getByRole('button', { name: 'Set fate…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Set the fate of 2 items')).toBeInTheDocument();
    // Applying nothing is refused, and nothing is sent.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    expect(await within(dialog).findByText('Choose at least one thing to change.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'In retirement it' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Ends' }));
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Grows with' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Healthcare (faster)' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/spending')).toHaveLength(1));
    const call = server.calls('PUT /retirement/plans/:uuid/spending')[0];
    expect(call?.params).toEqual({ uuid: BASE_UUID });
    // Only the fields set: the fate with its whole milestone, and the inflation; not the basis or the curve.
    expect(call?.body).toEqual({
      budget_item_uuids: [GROCERIES, TRAVEL],
      fate: 'ends',
      milestone_kind: 'retirement',
      milestone_person_id: null,
      milestone_age_years: null,
      milestone_date: null,
      inflation_class: 'healthcare',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The selection is cleared once it is saved.
    expect(within(table).queryByRole('group', { name: 'Selected items' })).toBeNull();
  });

  it('says which item a bulk change was refused for, and asks for a change’s percent first', async () => {
    const server = serve({
      'PUT /retirement/plans/:uuid/spending': {
        status: 400,
        body: { error: 'x', code: 'VALIDATION_ERROR', message: 'custom_monthly_amount is only for the custom basis.', field: 'custom_monthly_amount', budget_item_uuid: TRAVEL, requestId: 'r' },
      },
    });
    const toast = (await import('react-hot-toast')).default;
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=spending`);
    const table = await screen.findByRole('region', { name: 'Budget expense items' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item' }));
    await userEvent.click(within(within(table).getByRole('group', { name: 'Selected items' })).getByRole('button', { name: 'Set fate…' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'In retirement it' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Changes' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    expect(await within(dialog).findByText('Give the change, in percent (−30 for 30% less).')).toBeInTheDocument();
    expect(server.calls('PUT /retirement/plans/:uuid/spending')).toHaveLength(0);
    await userEvent.type(within(dialog).getByLabelText('Changes by'), '-10');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2 items' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/spending')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/spending')[0]?.params).toEqual({ uuid: SCENARIO_UUID });
    expect(server.calls('PUT /retirement/plans/:uuid/spending')[0]?.body).toMatchObject({ budget_item_uuids: [GROCERIES, TRAVEL], fate: 'changes', change_percent: '-10' });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Travel: .*Nothing was saved\.$/)));
    // The dialog stays open, the selection kept.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('puts the base’s fate back for a scenario’s selected items in one request', async () => {
    const server = serve({ 'POST /retirement/plans/:uuid/spending/reset': { reset: 1, unchanged: 0 } });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=spending`);
    const table = await screen.findByRole('region', { name: 'Budget expense items' });
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item' }));
    // Only Travel is the scenario's own: Groceries follows the base already.
    await userEvent.click(within(within(table).getByRole('group', { name: 'Selected items' })).getByRole('button', { name: 'Use base' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('Use the base plan’s fate for 1 item?');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Use base' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans/:uuid/spending/reset')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans/:uuid/spending/reset')[0]?.body).toEqual({ budget_item_uuids: [TRAVEL] });
  });

  it('stores nothing when a scenario’s dialog is saved unchanged', async () => {
    const server = serve({
      'PUT /retirement/plans/:uuid/people/:personUuid': { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } },
      'PUT /retirement/plans/:uuid/spending/:budgetItemUuid': { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } },
    });
    const { unmount } = renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=people`);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(0);
    unmount();

    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=spending`);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Groceries' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')).toHaveLength(0);
  });

  it('shows a scenario’s change the base moved under as left out, and saves a change of another field', async () => {
    const BASE_FLOW = uuidFor(44, 1);
    const CHANGE = uuidFor(44, 2);
    const flowRow = (over: object) => ({
      id: 10, uuid: BASE_FLOW, name: 'Pension', direction: 'income', kind: 'pension', amount: '1000.00', frequency: 'monthly', every_n_years: null,
      start_kind: 'person_age', start_person_id: 1, start_age_years: 75, start_date: null, end_kind: 'never', end_person_id: null, end_age_years: null, end_date: null,
      inflation_class: 'general', cola_percent: null, essential: true, owner_person_id: 1, taxable: true, overrides_cash_flow_id: null, overrides_cash_flow_uuid: null,
      survivor_percent: null, excluded: false, overridden_fields: [], created_at: STAMP, updated_at: STAMP, ...over,
    });
    const change = flowRow({ id: 11, uuid: CHANGE, end_kind: 'person_age', end_person_id: 1, end_age_years: 70, overrides_cash_flow_id: 10, overrides_cash_flow_uuid: BASE_FLOW, overridden_fields: ['end_kind', 'end_person_id', 'end_age_years', 'end_date'] });
    const problem = 'A flow can\'t end before it starts: the end age is below the start age.';
    const leftOutFlow = {
      uuid: CHANGE, name: 'Pension', direction: 'income', kind: 'pension', amount_cents: 100_000, frequency: 'monthly', every_n_years: null,
      start: { kind: 'person_age', person_uuid: SAM, age_years: 75 }, end: { kind: 'person_age', person_uuid: SAM, age_years: 70 },
      inflation_class: 'general', cola_percent: null, essential: true, owner_person_uuid: SAM, taxable: true, survivor_percent: null,
    } as const;
    const server = serve({
      'GET /retirement/plans/:uuid/model': (req: ApiRequest) => {
        const answer = modelAnswer({ planUuid: req.params.uuid });
        return req.params.uuid === SCENARIO_UUID
          ? {
              ...answer,
              cash_flows: [{ uuid: CHANGE, source: 'scenario', overrides_cash_flow_uuid: BASE_FLOW, overridden_fields: change.overridden_fields, left_out: { flow: leftOutFlow, problem } }],
              warnings: [{ code: 'CASH_FLOW_INVALID', account_uuid: null, cash_flow_uuid: CHANGE, message: 'Pension is left out of the projection.' }],
            }
          : answer;
      },
      'GET /retirement/plans/:uuid/cash-flows': (req: ApiRequest) => ({ cash_flows: [req.params.uuid === SCENARIO_UUID ? change : flowRow({})] }),
      'PUT /retirement/plans/:uuid/cash-flows/:flowUuid': (req: ApiRequest) => ({ ...change, ...(req.body as object) }),
    });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=events`);
    const row = await screen.findByRole('row', { name: /Pension/ });
    expect(row).toHaveTextContent('Left out of the projection');
    expect(row).toHaveTextContent(problem);

    // Unchanged: nothing is sent.
    await userEvent.click(within(row).getByRole('button', { name: 'Edit Pension' }));
    let dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.calls('PUT /retirement/plans/:uuid/cash-flows/:flowUuid')).toHaveLength(0);

    // A new amount doesn't touch the start or the end: it is sent, though the flow still ends before it starts.
    await userEvent.click(within(row).getByRole('button', { name: 'Edit Pension' }));
    dialog = await screen.findByRole('dialog');
    const amount = within(dialog).getByLabelText('Amount, in today’s dollars');
    await userEvent.clear(amount);
    await userEvent.type(amount, '1200');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/cash-flows/:flowUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/cash-flows/:flowUuid')[0]?.body).toEqual({ amount: '1200.00' });
  });

  it('says how old the holdings’ data is when the look-through is on, and turns it off for the account’s mix', async () => {
    const server = serve(
      { 'PUT /accounts/:uuid/retirement': accountRow('2026-01-10') },
      { accountMeta: { asset_mix: { stock: 50, bond: 40, cash: 10 }, asset_mix_as_of: '2026-10-31' } },
    );
    renderPage('/retirement?tab=accounts');
    const row = await screen.findByRole('row', { name: /Work 401\(k\)/ });
    expect(row).toHaveTextContent('from holdings, prices as of Sep 1, 2026');
    expect(row).toHaveTextContent('Over a month old: turn off the look-through to use the account’s mix.');
    await userEvent.click(within(row).getByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/same in every plan and scenario/)).toBeInTheDocument();
    const lookThrough = within(dialog).getByRole('checkbox', { name: 'Use the look-through data' });
    expect(lookThrough).toBeChecked();
    expect(lookThrough).toBeEnabled();
    expect(within(dialog).getByText(/from holdings, prices as of Sep 1, 2026/)).toBeInTheDocument();
    await userEvent.click(lookThrough);
    expect(lookThrough).not.toBeChecked();

    // The mix's own fields (the split editor has a Cash part too), with the running total.
    const stock = dialog.querySelector('#retirement-account-mix-stock') as HTMLElement;
    const bond = dialog.querySelector('#retirement-account-mix-bond') as HTMLElement;
    await userEvent.clear(stock);
    await userEvent.type(stock, '60');
    expect(within(dialog).getByText('Total 110% of 100%: 10% too much')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Stock, bonds and cash add up to 100.')).toBeInTheDocument();
    expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(0);
    await userEvent.clear(bond);
    await userEvent.type(bond, '30');
    expect(within(dialog).getAllByText('Total 100%').length).toBeGreaterThan(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid/retirement')).toHaveLength(1));
    // An account fact through the narrow route, and only the mix's: no plan row, no tax facts.
    expect(server.calls('PUT /accounts/:uuid/retirement')[0]?.body).toEqual({
      asset_mix: { stock: 60, bond: 30, cash: 10 },
      asset_mix_as_of: '2026-10-31',
      use_look_through: false,
    });
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(0);
  });

  it('asks for the mix of an account the plan assumes one for, and offers no look-through without holdings', async () => {
    serve(
      {},
      {
        splitAsOf: '2026-10-01',
        accountMeta: { allocation_source: 'default', allocation_as_of: null, prices_as_of: null, holdings_value_cents: 0, has_holdings: false, use_look_through: false },
        warnings: [{ code: 'ASSET_MIX_MISSING', account_uuid: K401, message: 'Work 401(k) has no mix of its own, so the plan assumes 60% stock and 40% bonds. Set its mix from a statement.' }],
      },
    );
    renderPage('/retirement?tab=accounts');
    expect(await screen.findByText('Set the mix of Work 401(k) from a statement')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Work 401\(k\)/ })).toHaveTextContent('assumed');
    await userEvent.click(screen.getByRole('button', { name: 'Set the mix of Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    const lookThrough = within(dialog).getByRole('checkbox', { name: 'Use the look-through data' });
    expect(lookThrough).not.toBeChecked();
    expect(lookThrough).toBeDisabled();
    expect(within(dialog).getByText(/no priced holdings to look through/)).toBeInTheDocument();
    expect(within(dialog).getByText('No mix given')).toBeInTheDocument();
    // A mix needs its statement's date.
    for (const [part, value] of [['stock', '70'], ['bond', '25'], ['cash', '5']] as const) {
      await userEvent.type(dialog.querySelector(`#retirement-account-mix-${part}`) as HTMLElement, value);
    }
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Give the statement’s date, so the plan can ask for a newer one.')).toBeInTheDocument();
  });

  it('asks once for every account without a mix, and once for every old one, with a button for each', async () => {
    const missingMeta = { allocation_source: 'default', allocation_as_of: null, prices_as_of: null, holdings_value_cents: 0, has_holdings: false, use_look_through: false } as const;
    const others = [
      { uuid: uuidFor(44, 1), name: 'Brokerage', over: missingMeta },
      { uuid: uuidFor(44, 2), name: 'Roth IRA', over: missingMeta },
      { uuid: uuidFor(44, 3), name: 'HSA', over: { allocation_source: 'account', allocation_as_of: '2026-01-31', use_look_through: false, asset_mix: { stock: 90, bond: 10, cash: 0 }, asset_mix_as_of: '2026-01-31' } },
      { uuid: uuidFor(44, 4), name: 'IRA', over: { allocation_source: 'account', allocation_as_of: null, use_look_through: false, asset_mix: { stock: 90, bond: 10, cash: 0 }, asset_mix_as_of: null } },
    ] as const;
    serve(
      {
        'GET /retirement/plans/:uuid/model': (req: ApiRequest) => {
          const answer = modelAnswer({ planUuid: req.params.uuid, splitAsOf: '2026-10-01', accountMeta: missingMeta });
          const [k401Meta] = answer.accounts;
          const [k401Model] = answer.model.accounts;
          return {
            ...answer,
            model: { ...answer.model, accounts: [...answer.model.accounts, ...others.map((o) => ({ ...k401Model, uuid: o.uuid, name: o.name, tax_treatment: 'taxable' }))] },
            accounts: [...answer.accounts, ...others.map((o, i) => ({ ...k401Meta, ...o.over, account_uuid: o.uuid, account_id: 20 + i, name: o.name, tax_treatment: 'taxable' }))],
            warnings: [K401, others[0].uuid, others[1].uuid].map((uuid) => ({ code: 'ASSET_MIX_MISSING', account_uuid: uuid, message: 'No mix.' })),
          };
        },
      },
      { splitAsOf: '2026-10-01' },
    );
    renderPage('/retirement?tab=accounts');
    expect(await screen.findByText('Set the mix of Work 401(k), Brokerage and Roth IRA from a statement')).toBeInTheDocument();
    expect(screen.getByText('Update the mix of HSA and IRA')).toBeInTheDocument();
    expect(screen.getByText(/HSA: a statement of Jan 31, 2026 \(\d+ months old\); IRA: no statement date/)).toBeInTheDocument();
    // One notice each, not one per account.
    expect(screen.queryAllByText(/^Set the mix of /)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Set the mix of Brokerage' })).toHaveTextContent('Brokerage');
    expect(screen.getByRole('button', { name: 'Update the mix of IRA' })).toBeInTheDocument();
    // A mix with no date says so, not "over six months".
    const ira = screen.getByRole('row', { name: /^IRA/ });
    expect(ira).toHaveTextContent('No statement date: read it off a recent statement.');
    expect(ira).not.toHaveTextContent('Over six months');
    await userEvent.click(screen.getByRole('button', { name: 'Set the mix of Roth IRA' }));
    expect(await screen.findByRole('dialog', { name: 'Roth IRA' })).toBeInTheDocument();
  });

  it('says which accounts the plan left out past its limit of accounts, and sends the warning to Accounts', async () => {
    const OVER = uuidFor(45, 1);
    serve({
      'GET /retirement/plans/:uuid/model': (req: ApiRequest) => {
        const answer = modelAnswer({ planUuid: req.params.uuid });
        const [k401Meta] = answer.accounts;
        const [k401Model] = answer.model.accounts;
        return {
          ...answer,
          model: { ...answer.model, accounts: [...answer.model.accounts, { ...k401Model, uuid: OVER, name: 'Old savings', tax_treatment: 'cash', included: false }] },
          accounts: [...answer.accounts, { ...k401Meta, account_uuid: OVER, name: 'Old savings', tax_treatment: 'cash', left_out_for_limit: true, settings: null }],
          warnings: [{ code: 'PLAN_ACCOUNT_LIMIT', account_uuid: null, message: 'This plan includes 41 accounts, more than the 40 a plan may, so it leaves out 1: Old savings.' }],
        };
      },
    });
    const view = renderPage('/retirement');
    expect(await screen.findByText(/leaves out 1: Old savings/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to Accounts' })).toBeInTheDocument();
    view.unmount();
    renderPage('/retirement?tab=accounts');
    const row = await screen.findByRole('row', { name: /^Old savings/ });
    expect(row).toHaveTextContent('Left out (limit of 40)');
  });

  it('shows a left-out account as the plan chose it, and leaves it out on purpose', async () => {
    const OVER = uuidFor(45, 2);
    const server = serve({
      'GET /retirement/plans/:uuid/model': (req: ApiRequest) => {
        const answer = modelAnswer({ planUuid: req.params.uuid });
        const [k401Meta] = answer.accounts;
        const [k401Model] = answer.model.accounts;
        return {
          ...answer,
          model: { ...answer.model, accounts: [...answer.model.accounts, { ...k401Model, uuid: OVER, name: 'Old savings', tax_treatment: 'cash', included: false }] },
          accounts: [...answer.accounts, { ...k401Meta, account_uuid: OVER, name: 'Old savings', tax_treatment: 'cash', left_out_for_limit: true, settings: null }],
        };
      },
      'PUT /retirement/plans/:uuid/accounts/:accountUuid': (req: ApiRequest) => ({
        uuid: uuidFor(45, 3), account_uuid: OVER, included: false, annual_contribution: '0.00', annual_employer_contribution: '0.00', contribution_split: null,
        employer_contribution_treatment: 'traditional', expected_return_percent: null, contribution_percent: null, employer_match_percent: null, employer_match_limit_percent: null, contributions_as_of: null, overridden_fields: [], created_at: STAMP, updated_at: STAMP, ...(req.body as object),
      }),
    });
    renderPage('/retirement?tab=accounts');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Old savings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Old savings' });
    // Included by default, as the plan chose it, and the limit's reason beside it.
    expect(within(dialog).getByRole('switch', { name: /Included in the plan/ })).toBeChecked();
    expect(within(dialog).getByText(/Included, but left out by the limit/)).toBeInTheDocument();
    // Saving with nothing changed sends nothing and says nothing.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(0);
    expect(toast.success).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Old savings' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Old savings' })).getByRole('button', { name: 'Leave out of the plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')[0]?.body).toEqual({ included: false });
  });

  it('asks for a newer mix when its statement is over six months old, and for nothing when it is recent', async () => {
    const mix = (asOf: string): AccountMetaOver => ({ allocation_source: 'account', allocation_as_of: asOf, use_look_through: false, asset_mix: { stock: 80, bond: 20, cash: 0 }, asset_mix_as_of: asOf });
    serve({}, { splitAsOf: '2026-10-01', accountMeta: mix('2026-03-31') });
    const { unmount } = renderPage('/retirement?tab=accounts');
    expect(await screen.findByText('Update the mix of Work 401(k)')).toBeInTheDocument();
    expect(screen.getByText(/statement of Mar 31, 2026 \(8 months old\)/)).toBeInTheDocument();
    const row = screen.getByRole('row', { name: /Work 401\(k\)/ });
    expect(row).toHaveTextContent('from a statement of Mar 31, 2026');
    expect(row).toHaveTextContent('Over six months: update it from a recent statement.');
    unmount();

    serve({}, { splitAsOf: '2026-10-01', accountMeta: mix('2026-10-31') });
    renderPage('/retirement?tab=accounts');
    const recent = await screen.findByRole('row', { name: /Work 401\(k\)/ });
    expect(recent).toHaveTextContent('from a statement of Oct 31, 2026');
    expect(screen.queryByText(/Update the mix/)).toBeNull();
    expect(recent).not.toHaveTextContent('Over six months');
  });

  describe('spouses and survivors', () => {
    const LEE = uuidFor(41, 3);
    const lee = (over: Partial<ModelPerson> = {}): ModelPerson => ({
      uuid: LEE,
      name: 'Lee',
      birth_date: '1982-08-20',
      relationship: 'spouse',
      in_plan: true,
      retirement_age_months: null,
      annual_salary_cents: 0,
      salary_growth_percent: 0,
      ss_benefit_at_fra_cents: 100_000,
      ss_claim_age_months: 67 * 12,
      planning_age_years: 95,
      death_age_years: null,
      ...over,
    });
    const withLee = (over: Partial<ModelPerson> = {}, samOver: Partial<ModelPerson> = {}) =>
      serve({ 'GET /retirement/plans/:uuid/model': (req: ApiRequest) => modelAnswer({ planUuid: req.params.uuid, extraPeople: [lee(over)], samOver }) });

    it('shows each spouse’s spousal top-up and survivor benefit', async () => {
      withLee();
      renderPage('/retirement?tab=people');
      // Lee: own $1,000; half of Sam's $3,000 less it, a $500 top-up from Lee's claim at 67 (2049).
      const leeCard = await screen.findByRole('region', { name: 'Lee' });
      const spousal = within(leeCard).getByText('Spousal top-up').closest('div')!.parentElement!;
      expect(spousal).toHaveTextContent('+$500.00 a month');
      expect(spousal).toHaveTextContent('From 67 (2049), while both live');
      // Sam dies at the end of 2075 (95), Lee in 2077: Lee takes Sam's $3,000.
      const survivor = within(leeCard).getByText('Survivor benefit').closest('div')!.parentElement!;
      expect(survivor).toHaveTextContent('$3,000.00 a month');
      expect(survivor).toHaveTextContent('After Sam’s death (the end of 2075)');
      const samCard = screen.getByRole('region', { name: 'Sam' });
      expect(within(samCard).getByText(/Their own benefit is at least half of Lee’s/)).toBeInTheDocument();
      expect(within(samCard).getByText(/In this plan they don’t outlive Lee/)).toBeInTheDocument();
    });

    it('says why there is no spousal top-up when a death comes before both claims', async () => {
      // Sam dies at 60 (2040), before claiming at 67; Lee's own $1,000 is under half of Sam's $3,000.
      withLee({}, { death_age_years: 60 });
      renderPage('/retirement?tab=people');
      const leeCard = await screen.findByRole('region', { name: 'Lee' });
      expect(within(leeCard).getByText(/one of them dies before both have claimed/)).toBeInTheDocument();
      // Sam died unclaimed before full retirement age: Lee gets Sam's whole $3,000 from Lee's claim.
      expect(within(leeCard).getByText(/After Sam’s death \(the end of 2040\)/)).toBeInTheDocument();
    });

    it('says a partner gets neither benefit', async () => {
      withLee({ relationship: 'partner' });
      renderPage('/retirement?tab=people');
      const leeCard = await screen.findByRole('region', { name: 'Lee' });
      expect(within(leeCard).getByText(/Social Security pays them only to a spouse: Lee is a partner/)).toBeInTheDocument();
      expect(within(leeCard).queryByText('Spousal top-up')).toBeNull();
    });

    it('saves a scenario’s death age, and marks the death on the overview', async () => {
      const server = serve({
        'GET /retirement/plans/:uuid/model': (req: ApiRequest) =>
          modelAnswer({ planUuid: req.params.uuid, scenarioRows: req.params.uuid === SCENARIO_UUID, extraPeople: [lee()], samOver: req.params.uuid === SCENARIO_UUID ? { death_age_years: 70 } : {} }),
        'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => ({ uuid: uuidFor(43, 1), person_uuid: SAM, retirement_age_months: 65 * 12, annual_salary: '120000.00', salary_growth_percent: '0.500', ss_benefit_at_fra: '3000.00', ss_claim_age_months: 67 * 12, planning_age_years: 95, death_age_years: null, ss_benefit_in_payment: null, healthcare_included: true, healthcare_pre65_monthly: null, healthcare_medicare_monthly: null, salary_as_of: null, ss_benefit_as_of: null, ss_survivor_claim_age_months: null, overridden_fields: [], created_at: STAMP, updated_at: STAMP, ...(req.body as object) }),
      });
      renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=people`);
      const samCard = await screen.findByRole('region', { name: 'Sam' });
      expect(within(samCard).getByText('70, at the end of 2050')).toBeInTheDocument();
      // Lee outlives Sam: Sam's $3,000 from Lee's claim.
      expect(within(screen.getByRole('region', { name: 'Lee' })).getByText(/After Sam’s death \(the end of 2050\)/)).toBeInTheDocument();
      await userEvent.click(within(samCard).getByRole('button', { name: 'Edit Sam’s plan' }));
      const dialog = await screen.findByRole('dialog');
      const death = within(dialog).getByLabelText('Dies at age');
      expect(death).toHaveValue('70');
      await userEvent.clear(death);
      await userEvent.type(death, '72');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
      expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toEqual({ death_age_years: 72 });
    });
  });

  it('says a couple’s pension with no survivor share stops at a death, beside the flow and on the overview', async () => {
    const FLOW = uuidFor(45, 1);
    const pension = {
      uuid: FLOW, name: 'Pension', direction: 'income', kind: 'pension', amount_cents: 100_000, frequency: 'monthly', every_n_years: null,
      start: { kind: 'now' }, end: { kind: 'never' }, inflation_class: 'general', cola_percent: null, essential: true, owner_person_uuid: SAM, taxable: true, survivor_percent: null,
    } as const;
    const message = 'Pension stops at Sam’s death: it has no survivor percent, so the plan treats it as a single-life pension.';
    serve({
      'GET /retirement/plans/:uuid/model': () => {
        const answer = modelAnswer();
        return {
          ...answer,
          model: { ...answer.model, cash_flows: [pension] },
          cash_flows: [{ uuid: FLOW, source: 'base', overrides_cash_flow_uuid: null, overridden_fields: [] }],
          warnings: [{ code: 'PENSION_SURVIVOR_UNSET', account_uuid: null, cash_flow_uuid: FLOW, person_uuid: SAM, message }],
        };
      },
    });
    renderPage('/retirement?tab=events');
    const row = await screen.findByRole('row', { name: /Pension/ });
    expect(row).toHaveTextContent('Stops at a death');
    expect(row).toHaveTextContent(message);
    await userEvent.click(screen.getByRole('tab', { name: /^Overview/ }));
    expect(await screen.findByText('A pension stops at a death')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to Income & events' })).toBeInTheDocument();
  });

  it('shows a death age already passed on the overview, with the way to People', async () => {
    mockApi({
      'GET /retirement/plans': { base: basePlan, scenarios: [] },
      'GET /retirement/plans/:uuid/model': { ...modelAnswer(), warnings: [{ code: 'DEATH_AGE_PASSED', account_uuid: null, person_uuid: SAM, message: 'Sam’s death age, 40, isn’t past their age today.' }] },
    });
    renderPage();
    expect(await screen.findByText('A death age has passed')).toBeInTheDocument();
    expect(screen.getByText(/Sam’s death age, 40/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to People' })).toBeInTheDocument();
  });

  it('saves a pension’s survivor share', async () => {
    const server = serve({ 'POST /retirement/plans/:uuid/cash-flows': { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } } });
    renderPage('/retirement?tab=events');
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pension' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Amount, in today’s dollars'), '1500');
    await userEvent.type(within(dialog).getByLabelText('Paid on after the owner’s death'), '50');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans/:uuid/cash-flows')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans/:uuid/cash-flows')[0]?.body).toMatchObject({ kind: 'pension', owner_person_id: 1, survivor_percent: '50' });
  });

  it('saves a scenario’s survivor spending share as only that change', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': (req: ApiRequest) => ({ ...scenario, settings: (req.body as { settings: object }).settings }) });
    renderPage(`/retirement?plan=${SCENARIO_UUID}&tab=assumptions`);
    const share = await screen.findByLabelText('After a death, spending is');
    expect(share).toHaveValue('75');
    await userEvent.clear(share);
    await userEvent.type(share, '60');
    await userEvent.click(screen.getByRole('button', { name: 'Save assumptions' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid')[0]?.body).toEqual({ settings: { survivor_spending_percent: 60 } , if_updated_at: STAMP });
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
    expect(put?.body).toEqual({ settings: { inflation_percent: 3 }, if_updated_at: STAMP });
    expect(within(screen.getByRole('list', { name: 'Return sets' })).getByRole('link', { name: /Vanguard VCMM/ })).toHaveAttribute('href', expect.stringContaining('vanguard.com'));
  });
});

describe('RetirementPage: a Social Security statement', () => {
  // A made-up record for Sam (born 1980): $60,000 a year from 2002 to 2025.
  const record: SsEarningsRecord = {
    statement_date: '2026-03-02',
    earnings: Array.from({ length: 24 }, (_, i) => ({ year: 2002 + i, cents: 6_000_000 })),
    fra_estimate_cents: 260_000,
  };
  const statement: SocialSecurityStatementAnswer = {
    uuid: uuidFor(44, 1),
    person_uuid: SAM,
    statement_date: '2026-03-02',
    age_days: 259,
    stale: false,
    birth_date: '1980-05-15',
    birth_date_matches: true,
    full_retirement_age_months: 804,
    full_retirement_estimate: '2600.00',
    estimates: { by_age: [], early: null, delayed: null, disability: null, death_benefit: null, survivors: { child: null, family: null, retired_spouse: null, spouse_with_child: null } },
    earnings: record.earnings.map((e) => ({ year: e.year, fica: '60000.00', medicare: '60000.00' })),
    computed: { credits: 96, insured: true, statement_assumption_benefit: '2600.00', difference_percent: 0, differs: false },
    created_at: STAMP,
    updated_at: STAMP,
  };
  const withStatement = (extra: Record<string, ApiRoute> = {}) =>
    serve({
      'GET /retirement/plans/:uuid/model': (req: ApiRequest) => modelAnswer({ planUuid: req.params.uuid, samOver: { ss_earnings: record, retirement_age_months: 55 * 12 } }),
      'GET /household-people/:uuid/social-security-statement': { statement },
      ...extra,
    });

  it('offers to add one, with where to download it, and uploads the file', async () => {
    const server = serve({ 'POST /household-people/:uuid/social-security-statement': { status: 201, body: { statement } } });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    expect(await within(samCard).findByText(/Download Statement Data as an XML file/)).toBeInTheDocument();
    expect(within(samCard).getByRole('link', { name: 'ssa.gov/myaccount' })).toHaveAttribute('href', 'https://www.ssa.gov/myaccount/');
    const input = samCard.querySelector('input[type="file"]') as HTMLInputElement;
    expect(within(samCard).getByRole('button', { name: 'Add your Social Security statement' })).toBeInTheDocument();
    await userEvent.upload(input, new File(['<osss:OnlineSocialSecurityStatementData/>'], 'Statement.xml', { type: 'text/xml' }));
    await waitFor(() => expect(server.calls('POST /household-people/:uuid/social-security-statement')).toHaveLength(1));
    const [post] = server.calls('POST /household-people/:uuid/social-security-statement');
    expect(post?.params.uuid).toBe(SAM);
    expect((post?.body as FormData).get('file')).toBeInstanceOf(File);
  });

  it('shows what the statement says and the benefit this plan uses at its retirement age', async () => {
    withStatement();
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    const planned = benefitAtFraCents({ ...modelAnswer().model.people[0]!, ss_earnings: record, retirement_age_months: 55 * 12 }, '2026-11-16') ?? 0;
    const dollars = `$${(planned / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    expect(await within(samCard).findByText('SSA’s estimate at full retirement age')).toBeInTheDocument();
    expect(within(samCard).getByText('Our calculation of the statement')).toBeInTheDocument();
    expect(within(samCard).getByText(/If Sam stops work at 55:/)).toHaveTextContent(`${dollars} a month at full retirement age, instead of $2,600.00 on the statement`);
    // The benefit row says it is the statement's, not the $3,000 typed.
    expect(within(samCard).getByText(/From the statement’s earnings at this retirement age, in place of the/)).toHaveTextContent('$3,000.00');
    // Past 40, the count alone: 96 posted (24 years) and 40 from the plan's salary to 55 (2026 to May 2035).
    const credits = within(samCard).getByText('Credits').closest('div')!.parentElement!;
    expect(credits).toHaveTextContent('136');
    expect(credits).not.toHaveTextContent('of 40');
    expect(credits).toHaveTextContent('40 needed; 96 posted, the rest from the work in this plan.');
    await userEvent.click(within(samCard).getByRole('button', { name: 'Show earnings' }));
    const table = within(samCard).getByRole('table');
    expect(within(table).getByRole('rowheader', { name: '2025' })).toBeInTheDocument();
    // The plan's salary to 55 (May 2035): 2026 on, planned.
    expect(within(table).getByRole('rowheader', { name: '2030 Planned' })).toBeInTheDocument();
  });

  it('credits no more years to someone the plan pays no wages, as the projection does', async () => {
    // A retirement age (as plans were seeded) but no salary: the plan pays Sam no wages.
    serve({
      'GET /retirement/plans/:uuid/model': (req: ApiRequest) => modelAnswer({ planUuid: req.params.uuid, samOver: { ss_earnings: record, retirement_age_months: 55 * 12, annual_salary_cents: 0 } }),
      'GET /household-people/:uuid/social-security-statement': { statement },
    });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    const sam = { ...modelAnswer().model.people[0]!, ss_earnings: record, retirement_age_months: 55 * 12, annual_salary_cents: 0 };
    const planned = planBenefitAtFraCents({ people: [sam], start_date: '2026-11-16', cash_flows: [] }, sam) ?? 0;
    // The posted record alone: what the projection pays.
    expect(planned).toBe(benefitAtFraCents({ ...sam, retirement_age_months: null }, '2026-11-16'));
    const dollars = `$${(planned / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    expect(await within(samCard).findByText(/If Sam doesn’t work again:/)).toHaveTextContent(`${dollars} a month at full retirement age`);
    const credits = within(samCard).getByText('Credits').closest('div')!.parentElement!;
    expect(credits).toHaveTextContent('40 needed; 96 posted.');
    await userEvent.click(within(samCard).getByRole('button', { name: 'Show earnings' }));
    expect(within(within(samCard).getByRole('table')).queryByRole('rowheader', { name: '2030 Planned' })).not.toBeInTheDocument();
  });

  it('below 40 credits, says how many of the 40 needed', async () => {
    // Seven posted years, and Sam not working: 28 credits, all posted.
    const short = { ...record, earnings: record.earnings.slice(0, 7) };
    serve({
      'GET /retirement/plans/:uuid/model': (req: ApiRequest) => modelAnswer({ planUuid: req.params.uuid, samOver: { ss_earnings: short, retirement_age_months: null } }),
      'GET /household-people/:uuid/social-security-statement': { statement: { ...statement, earnings: statement.earnings.slice(0, 7), computed: { ...statement.computed, credits: 28, insured: false } } },
    });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    const credits = (await within(samCard).findByText('Credits')).closest('div')!.parentElement!;
    expect(credits).toHaveTextContent('28 of 40 needed');
    expect(credits).toHaveTextContent('28 posted.');
    expect(within(samCard).getByText('Fewer than 40 credits')).toBeInTheDocument();
  });

  it('takes the typed benefit out of the dialog while there is a statement', async () => {
    withStatement();
    renderPage('/retirement?tab=people');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Social Security at full retirement age, a month')).toBeDisabled();
    expect(within(dialog).getByText(/From Sam’s Social Security statement/)).toBeInTheDocument();
  });

  it('warns when the statement is old or our calculation differs', async () => {
    withStatement({
      'GET /household-people/:uuid/social-security-statement': {
        statement: { ...statement, stale: true, age_days: 500, statement_date: '2025-07-04', computed: { ...statement.computed, differs: true, difference_percent: 4.2, statement_assumption_benefit: '2709.00' } },
      },
    });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    expect(await within(samCard).findByText('Time for a new statement')).toBeInTheDocument();
    expect(within(samCard).getByText('Our calculation differs from SSA’s')).toBeInTheDocument();
  });

  it('says when a statement has no earnings to work from, and keeps the typed benefit', async () => {
    serve({ 'GET /household-people/:uuid/social-security-statement': { statement: { ...statement, earnings: [] } } });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    expect(await within(samCard).findByText('No earnings on this statement')).toBeInTheDocument();
    expect(within(samCard).getByRole('button', { name: 'Replace' })).toBeInTheDocument();
    expect(within(samCard).queryByText('Our calculation of the statement')).toBeNull();
  });

  it('with no typed benefit, the no-earnings notice doesn’t say the typed one is used', async () => {
    serve({
      'GET /retirement/plans/:uuid/model': (req: ApiRequest) => modelAnswer({ planUuid: req.params.uuid, samOver: { ss_benefit_at_fra_cents: null } }),
      'GET /household-people/:uuid/social-security-statement': { statement: { ...statement, earnings: [{ year: 2025, fica: null, medicare: null }] } },
    });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    const notice = await within(samCard).findByText('No earnings on this statement');
    expect(notice.closest('[role="note"]')).not.toHaveTextContent('uses the benefit typed');
    expect(notice.closest('[role="note"]')).toHaveTextContent('none is typed');
  });

  it('shows the statement’s figures as soon as it is uploaded, before the plan’s model has caught up', async () => {
    // The model still has no record for Sam (it hasn't refetched): the statement's own earnings are used.
    serve({ 'GET /household-people/:uuid/social-security-statement': { statement } });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    expect(await within(samCard).findByText('Our calculation of the statement')).toBeInTheDocument();
    expect(within(samCard).queryByText('No earnings on this statement')).toBeNull();
  });

  it('removes it after asking', async () => {
    const server = withStatement({ 'DELETE /household-people/:uuid/social-security-statement': ok });
    renderPage('/retirement?tab=people');
    const samCard = await screen.findByRole('region', { name: 'Sam' });
    await userEvent.click(await within(samCard).findByRole('button', { name: 'Remove Sam’s Social Security statement' }));
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(server.calls('DELETE /household-people/:uuid/social-security-statement')).toHaveLength(1));
    expect(server.calls('DELETE /household-people/:uuid/social-security-statement')[0]?.params.uuid).toBe(SAM);
  });
});

/** The address as the router has it, shown so a test can read what the page put there. */
function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}
const address = () => new URLSearchParams(screen.getByTestId('address').textContent ?? '');
const renderPageAt = (route: string) =>
  renderWithProviders(
    <Theme>
      <RetirementPage />
      <Address />
    </Theme>,
    { route },
  );
/** A figure in whole dollars, as a number ("$1,234,567" → 1234567). */
const dollarsIn = (text: string | null | undefined) => Number((text ?? '').replace(/[^\d]/g, ''));

describe('RetirementPage: the Overview’s views, failures, scenarios and first setup', () => {
  it('keeps the compare choice, the taxes view and the dollars in the address, beside the other parameters', async () => {
    serve();
    renderPageAt('/retirement?tab=overview');
    await screen.findByRole('group', { name: 'Our plan at a glance' });
    await userEvent.click(screen.getByRole('combobox', { name: 'Compare with' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Retire early' }));
    expect(await screen.findByText('Compared with Retire early')).toBeInTheDocument();
    expect(address().get('compare')).toBe(SCENARIO_UUID);
    expect(address().get('tab')).toBe('overview');
    await userEvent.click(screen.getByRole('radio', { name: 'Taxes by year' }));
    expect(address().get('years')).toBe('taxes');
    await userEvent.click(screen.getByRole('radio', { name: 'Future dollars' }));
    expect(address().get('dollars')).toBe('future');
    expect(address().get('compare')).toBe(SCENARIO_UUID);
    // Back to the defaults: left out of the address.
    await userEvent.click(screen.getByRole('radio', { name: 'Year by year' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Today’s dollars' }));
    expect(address().has('years')).toBe(false);
    expect(address().has('dollars')).toBe(false);
  });

  it('opens on the choices the address names', async () => {
    serve();
    renderPageAt(`/retirement?compare=${SCENARIO_UUID}&years=taxes&dollars=future`);
    expect(await screen.findByRole('region', { name: 'Taxes by year' })).toBeInTheDocument();
    expect(await screen.findByText('Compared with Retire early')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Future dollars' })).toBeChecked();
    expect(screen.getByText(/^These answers are in today’s dollars/)).toBeInTheDocument();
  });

  it('shows the table and the charts in future dollars, and keeps the answer cards in today’s', async () => {
    serve();
    renderPageAt('/retirement');
    const band = await screen.findByRole('group', { name: 'Our plan at a glance' });
    await within(band).findByText('Sam retires · 85% confidence');
    const cards = band.textContent;
    const balanceIn2075 = () => screen.getByRole('rowheader', { name: '2075' }).closest('tr')?.lastElementChild?.textContent;
    const today = dollarsIn(balanceIn2075());
    await userEvent.click(screen.getByRole('radio', { name: 'Future dollars' }));
    const table = screen.getByRole('region', { name: 'Year by year' });
    expect(within(table).getByText(/^In future dollars \(each year’s own, at [\d.]+% inflation a year\), at steady returns$/)).toBeInTheDocument();
    const inflation = 1 + DEFAULT_RETIREMENT_SETTINGS.inflation_percent / 100;
    // 2075 is 49 years after the plan's start (2026): its balance in that year's dollars, to the dollar.
    expect(Math.abs(dollarsIn(balanceIn2075()) - today * inflation ** 49)).toBeLessThan(today * inflation ** 49 * 0.001 + 2);
    expect(screen.getByText(/^In future dollars \(each year’s own, at [\d.]+% inflation a year\) · bars/)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Our plan at a glance' }).textContent).toBe(cards);
  });

  it('keeps the Year column in place as the tables scroll, and adds a treatment’s columns chosen', async () => {
    serve();
    renderPageAt('/retirement');
    const table = await screen.findByRole('region', { name: 'Year by year' });
    expect(within(table).getByRole('columnheader', { name: 'Year' }).className).toMatch(/\bsticky\b.*\bleft-0\b/);
    expect(within(table).getByRole('rowheader', { name: '2075' }).className).toMatch(/\bsticky\b.*\bleft-0\b.*bg-\[var\(--color-panel-solid\)\]/);
    await userEvent.click(within(table).getByRole('button', { name: /^Columns/ }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Balance: Traditional' }));
    await userEvent.keyboard('{Escape}');
    expect(within(table).getByRole('columnheader', { name: 'Balance: Traditional' })).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem('retirement.yearColumns') ?? '[]')).toEqual(['balance_traditional']);
    sessionStorage.removeItem('retirement.yearColumns');
    await userEvent.click(screen.getByRole('radio', { name: 'Taxes by year' }));
    const taxes = await screen.findByRole('region', { name: 'Taxes by year' });
    expect(within(taxes).getByRole('rowheader', { name: '2075' }).className).toMatch(/\bsticky\b.*\bleft-0\b/);
  });

  it('on a phone, shows each year and its balance, each opening to its other figures from the keyboard', async () => {
    const wide = window.matchMedia;
    window.matchMedia = (query: string) => ({ ...wide(query), matches: query.includes('max-width: 519px') });
    try {
      serve();
      renderPageAt('/retirement');
      const table = await screen.findByRole('region', { name: 'Year by year' });
      expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Year', 'Balance', 'Details']);
      const toggle = within(table).getByRole('button', { name: 'Show 2030’s figures' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      const details = document.getElementById(toggle.getAttribute('aria-controls') ?? '') as HTMLElement;
      expect(details).not.toBeVisible();
      toggle.focus();
      await userEvent.keyboard('{Enter}');
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(toggle).toHaveAccessibleName('Hide 2030’s figures');
      expect(details).toBeVisible();
      for (const label of ['Income', 'Spending', 'Taxes', 'Saved', 'Withdrawn']) expect(within(details).getByText(label)).toBeInTheDocument();
    } finally {
      window.matchMedia = wide;
    }
  });

  it('gives every chart a name, a summary and its data, and says “Income & events”, not cash flows', async () => {
    serve();
    renderPageAt(`/retirement?compare=${SCENARIO_UUID}`);
    await screen.findByRole('group', { name: 'Market ups and downs' });
    await screen.findByText('Compared with Retire early');
    await screen.findByRole('img', { name: 'Savings across markets' });
    const charts = screen.getAllByRole('img');
    expect(charts.map((c) => c.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining(['Total savings, compared', 'Savings across markets', 'Savings by tax treatment', 'Income and spending by year', expect.stringMatching(/^Where the money goes in \d{4}$/)]),
    );
    for (const chart of charts) {
      expect(chart.getAttribute('aria-label')).toBeTruthy();
      expect(document.getElementById(chart.getAttribute('aria-describedby') ?? '')?.textContent?.length ?? 0).toBeGreaterThan(10);
      expect(within(chart.closest('figure') as HTMLElement).getByRole('button', { name: /Show data/ })).toBeInTheDocument();
    }
    expect(document.body.textContent).not.toMatch(/cash flow/i);
  });

  it('says a failed worker failed, with Retry, never works it out on the page, and retries in a fresh worker', async () => {
    const answering = AnsweringWorker.prototype.postMessage;
    // Every worker fails: the page's workers (kept from the tests before) and any new one.
    AnsweringWorker.prototype.postMessage = function fail(this: AnsweringWorker) {
      this.dispatchEvent(new Event('error'));
    };
    let band: HTMLElement;
    try {
      serve();
      renderPageAt('/retirement');
      band = await screen.findByRole('group', { name: 'Our plan at a glance' });
      expect(await within(band).findByText('Couldn’t work this out')).toBeInTheDocument();
      expect(within(band).queryByText('Working it out…')).toBeNull();
      expect(await screen.findByText('Couldn’t run the market simulation')).toBeInTheDocument();
      // Nothing was simulated, here or anywhere.
      expect(simulated).toHaveLength(0);
    } finally {
      AnsweringWorker.prototype.postMessage = answering;
    }
    await userEvent.click(within(band).getByRole('button', { name: 'Retry the earliest retirement' }));
    expect(await within(band).findByText('Sam retires · 85% confidence')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Retry the market simulation' })[0] as HTMLElement);
    expect(await screen.findByRole('group', { name: 'Market ups and downs' })).toBeInTheDocument();
    expect(simulated).toHaveLength(1);
    await userEvent.click(within(band).getByRole('button', { name: 'Retry the spending supported' }));
    expect(within(band).queryByText('Couldn’t work this out')).toBeNull();
  });

  it('compares the base and every scenario in one table, opened on demand, reusing the shown plan’s answers', async () => {
    const server = serve();
    renderPageAt('/retirement');
    await within(await screen.findByRole('group', { name: 'Our plan at a glance' })).findByText('Sam retires · 85% confidence');
    expect(screen.queryByRole('region', { name: 'All scenarios compared' })).toBeNull();
    const before = server.calls('GET /retirement/plans/:uuid/model').length;
    const open = screen.getByRole('button', { name: 'Compare all scenarios' });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(open);
    const table = await screen.findByRole('region', { name: 'All scenarios compared' });
    const columns = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(columns).toEqual(['Plan', 'Earliest at 85%', 'At steady returns', 'Success rate', 'Spending a month at 85%', 'At steady returns', 'Ending balance', 'What it changes']);
    const scenarioRow = (await within(table).findByRole('rowheader', { name: /Retire early/ })).closest('tr') as HTMLElement;
    await waitFor(() => expect(within(scenarioRow).getByText(/^(\d+%|under 1%|over 99%)$/)).toBeInTheDocument());
    expect(scenarioRow).toHaveTextContent(/Sam: Retirement age/);
    expect(scenarioRow).toHaveTextContent(/Sam: [A-Z][a-z]{2} \d{4}/);
    const baseRow = within(table).getByRole('rowheader', { name: /Our plan/ }).closest('tr') as HTMLElement;
    expect(baseRow).toHaveTextContent('The base plan');
    expect(baseRow).toHaveTextContent('Shown');
    // Only the scenario's model was fetched for it: the plan shown already has its answers.
    expect(server.calls('GET /retirement/plans/:uuid/model').slice(before).map((c) => c.params.uuid)).not.toContain(BASE_UUID);
  });

  it('says on a scenario’s Overview what it changes', async () => {
    serve();
    renderPageAt(`/retirement?plan=${SCENARIO_UUID}`);
    const card = await screen.findByRole('region', { name: 'What this scenario changes' });
    expect(within(card).getByText('Sam')).toBeInTheDocument();
    expect(within(card).getByText('Retirement age, Plan to age')).toBeInTheDocument();
  });

  it('guides a first setup while the plan has no spending, each step to its tab, and can be put away', async () => {
    const answer = modelAnswer();
    serve({ 'GET /retirement/plans/:uuid/model': () => ({ ...answer, model: { ...answer.model, spending: [] }, spending: [] }) });
    const first = renderPageAt('/retirement');
    const guide = await screen.findByRole('region', { name: 'Set up the plan' });
    expect(within(guide).getByText('2 of 5 done')).toBeInTheDocument();
    expect(within(guide).getByRole('progressbar', { name: 'Plan setup' })).toHaveAttribute('aria-valuetext', '2 of 5 steps done');
    await userEvent.click(within(guide).getByRole('button', { name: 'None needed' }));
    expect(within(guide).getByText('3 of 5 done')).toBeInTheDocument();
    await userEvent.click(within(guide).getByRole('button', { name: 'Go to Spending' }));
    expect(address().get('tab')).toBe('spending');
    first.unmount();

    renderPageAt('/retirement');
    const again = await screen.findByRole('region', { name: 'Set up the plan' });
    expect(within(again).getByText('3 of 5 done')).toBeInTheDocument();
    await userEvent.click(within(again).getByRole('button', { name: 'Hide these steps' }));
    expect(screen.queryByRole('region', { name: 'Set up the plan' })).toBeNull();
    expect(JSON.parse(localStorage.getItem(`retirement.setupGuide.${BASE_UUID}`) ?? '{}')).toEqual({ noEvents: true, dismissed: true });
    localStorage.removeItem(`retirement.setupGuide.${BASE_UUID}`);
  });

  it('shows no setup guide for a plan that has its people, accounts and spending', async () => {
    serve();
    renderPageAt('/retirement');
    await screen.findByRole('group', { name: 'Our plan at a glance' });
    expect(screen.queryByRole('region', { name: 'Set up the plan' })).toBeNull();
  });

  it('explains its words in plain language, opened from beside the answer cards', async () => {
    serve();
    renderPageAt('/retirement');
    await screen.findByRole('group', { name: 'Our plan at a glance' });
    const [fromCards] = screen.getAllByRole('button', { name: 'What these mean' });
    await userEvent.click(fromCards as HTMLElement);
    for (const term of ['Confidence', 'Success rate', 'Steady returns', 'Today’s dollars', 'Full retirement age']) expect(screen.getByText(term, { selector: 'dt' })).toBeVisible();
    expect(screen.getByText(/at least 85 of every 100 market paths/)).toBeInTheDocument();
    // The focus moves to the glossary, so the keyboard is where the words are.
    expect(document.activeElement?.textContent).toMatch(/^What these mean/);
  });
});

describe('RetirementPage: the scenario picker and its menu', () => {
  it('shows the base before deleting a scenario, so the scenario’s model is never fetched again', async () => {
    let scenarios = [scenario];
    const server = serve({
      'GET /retirement/plans': () => ({ base: basePlan, scenarios }),
      'DELETE /retirement/scenarios/:uuid': () => {
        scenarios = [];
        return ok;
      },
    });
    renderPage(`/retirement?plan=${SCENARIO_UUID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Scenario' }));
    const scenarioModels = () => server.calls('GET /retirement/plans/:uuid/model').filter((req) => req.params.uuid === SCENARIO_UUID).length;
    const before = scenarioModels();
    expect(before).toBeGreaterThan(0);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete scenario' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete scenario' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/scenarios/:uuid')).toHaveLength(1));
    // The base is shown, and the deleted scenario's model wasn't asked for again (a 404).
    expect(await screen.findByRole('button', { name: 'Plan' })).toBeInTheDocument();
    await waitFor(() => expect(server.calls('GET /retirement/plans').length).toBeGreaterThan(1));
    expect(scenarioModels()).toBe(before);
    expect(server.unhandled).toEqual([]);
  });

  it('duplicates a scenario and shows the copy', async () => {
    const copy = plan({ uuid: uuidFor(40, 3), name: 'Retire early (copy)', parent_plan_uuid: BASE_UUID, settings: {} });
    let scenarios = [scenario];
    const server = serve({
      'GET /retirement/plans': () => ({ base: basePlan, scenarios }),
      'POST /retirement/plans': () => {
        scenarios = [scenario, copy];
        return { status: 201, body: copy };
      },
    });
    renderPage(`/retirement?plan=${SCENARIO_UUID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Scenario' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate scenario' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Retire early (copy)');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans')[0]?.body).toEqual({ name: 'Retire early (copy)', parent_plan_uuid: BASE_UUID, copy_from_plan_uuid: SCENARIO_UUID });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Plan shown' })).toHaveAttribute('title', 'Retire early (copy)'));
  });

  it('cuts a long scenario name short in the header, with the whole name in its title', async () => {
    const long = 'Retire early and move to the coast and travel every winter for ten years or more';
    serve({}, { plans: { base: basePlan, scenarios: [{ ...scenario, name: long }] } });
    renderPage(`/retirement?plan=${SCENARIO_UUID}`);
    const trigger = await screen.findByRole('combobox', { name: 'Plan shown' });
    expect(trigger).toHaveAttribute('title', long);
    expect(trigger.className).toMatch(/max-w-\[/);
    // The subtitle names it too, and breaks inside a long word rather than widen the page.
    expect(screen.getByText(new RegExp(`Scenario “${long}”`)).className).toMatch(/break-words/);
  });
});
