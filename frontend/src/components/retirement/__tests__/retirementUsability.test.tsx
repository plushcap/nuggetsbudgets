import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  RETIREMENT_AMOUNT_MAX_TEXT,
  RETIREMENT_FIELD_LABELS,
  projectRetirement,
  scenarioFieldsOfEveryKind,
  type HouseholdPerson,
  type RetirementModelAnswer,
  type RetirementModelPerson,
  type RetirementPlan,
} from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../../test/apiServer';
import { uuidFor } from '../../../test/fixtures';
import '../../../test/datePicker';
import RetirementPeople from '../RetirementPeople';
import RetirementSpending from '../RetirementSpending';
import RetirementAssumptions from '../RetirementAssumptions';
import ScenarioPicker from '../ScenarioPicker';
import PageHeader from '../../PageHeader';
import ScenarioChange from '../ScenarioChange';
import HouseholdPeopleCard from '../../householdPeople/HouseholdPeopleCard';
import { amountValue } from '../formParts';
import { retirementErrorText } from '../retirementErrors';
import { fieldLabel } from '../retirementFieldLabel';
import type { RetirementTabProps } from '../types';
import { settledAnswer } from '../useRetirementProjection';
import type { RetirementSimulation, RetirementWays } from '@nuggets/shared';

/**
 * The retirement pages' usability: a long scenario name on a phone, the focus back on the control
 * that opened each dialog, taking someone out of the plan, "use base" one field at a time, the
 * forms checking what the server checks, the wording, the Assumptions draft and the scenario menu.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../hooks/useHouseholdToday', () => ({ useHouseholdToday: () => ({ today: '2026-11-17', known: true }) }));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ tenantRole: 'admin', orgRole: null, isDeploymentAdmin: false }) }));

const STAMP = '2026-10-01T12:00:00.000Z';
const TODAY = '2026-11-17';
const PLAN = uuidFor(40, 1);
const SCENARIO = uuidFor(40, 2);
const SAM = uuidFor(41, 1);
const ALEX = uuidFor(41, 2);
const GROCERIES = uuidFor(42, 1);

const basePlan: RetirementPlan = { uuid: PLAN, name: 'Our plan', parent_plan_uuid: null, settings: {}, notes: null, created_at: STAMP, updated_at: STAMP };
const scenarioPlan: RetirementPlan = { ...basePlan, uuid: SCENARIO, name: 'Retire early', parent_plan_uuid: PLAN };

const person = (over: Partial<RetirementModelPerson>): RetirementModelPerson => ({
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
  ...over,
});

type PersonMeta = RetirementModelAnswer['people'][number];

function answerOf({ people = [person({})], meta, spendingRow = null, spendingSource = 'default' }: { people?: RetirementModelPerson[]; meta?: PersonMeta[]; spendingRow?: RetirementModelAnswer['spending'][number]['row']; spendingSource?: RetirementModelAnswer['spending'][number]['source'] } = {}): RetirementModelAnswer {
  return {
    plan: { uuid: PLAN, name: 'Our plan', is_scenario: false, base_plan_uuid: PLAN },
    model: {
      start_date: TODAY,
      settings: DEFAULT_RETIREMENT_SETTINGS,
      people,
      accounts: [],
      spending: [{ budget_item_uuid: GROCERIES, name: 'Groceries', monthly_cents: 90_000, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false }],
      cash_flows: [],
    },
    people: meta ?? people.map((p, at) => ({ person_uuid: p.uuid, person_id: at + 1, source: 'base' as const, overridden_fields: [] })),
    accounts: [],
    spending: [
      {
        budget_item_uuid: GROCERIES,
        name: 'Groceries',
        category_uuid: null,
        category_name: 'Food',
        parent_category_uuid: null,
        parent_category_name: null,
        priority: 'high',
        source: spendingSource,
        actual_monthly_cents: 90_000,
        actual_source: 'history',
        history_months: 12,
        planned_monthly_cents: 85_000,
        row: spendingRow,
        one_offs: [],
        actual_with_one_offs_monthly_cents: 90_000,
        short_history: false,
        loan_account_uuid: null,
        loan_payoff_date: null, loan_change_percent: null,
      },
    ],
    income_items: [],
    paycheck_hints: [],
    cash_flows: [],
    removed_cash_flows: [],
    warnings: [],
    liabilities: [],
    spending_basis: { window_start: '2025-11-01', window_end: '2026-10-31', unreviewed: { count: 0, cents: 0 }, archived: { count: 0, monthly_cents: 0, names: [] }, loan_transfers: { count: 0, monthly_cents: 0 } },
    money: { currency: 'USD', us: true },
  };
}

const propsOf = (answer: RetirementModelAnswer, isScenario = false): RetirementTabProps => ({
  answer,
  plan: isScenario ? scenarioPlan : basePlan,
  base: basePlan,
  scenarios: isScenario ? [scenarioPlan] : [],
  isScenario,
  projection: projectRetirement(answer.model),
  today: TODAY,
  openTab: () => {},
  run: settledAnswer<RetirementSimulation>(null),
  ways: settledAnswer<RetirementWays>(null),
  choosePlan: () => {},
  tabHref: (tab) => `/retirement?tab=${tab}`,
});

const householdPerson = (over: Partial<HouseholdPerson>): HouseholdPerson => ({
  id: 1,
  uuid: SAM,
  name: 'Sam',
  birth_date: '1970-05-15',
  relationship: 'self',
  user_id: null,
  sex: null,
  sort_order: 0,
  in_high_school: false,
  former_spouse: null,
  created_at: STAMP,
  updated_at: STAMP,
  ...over,
});

const ok = { deleted: true };

function serve(extra: Record<string, ApiRoute> = {}) {
  return mockApi({
    'GET /household-people': { people: [] },
    'GET /household-people/:uuid/social-security-statement': { statement: null },
    'GET /accounts': { accounts: [] },
    ...extra,
  });
}

const PUT_PERSON = 'PUT /retirement/plans/:uuid/people/:personUuid';
const DELETE_PERSON = 'DELETE /retirement/plans/:uuid/people/:personUuid';
const personRow = (req: ApiRequest) => ({
  uuid: uuidFor(43, 1),
  person_uuid: req.params.personUuid,
  in_plan: true,
  retirement_age_months: 62 * 12,
  annual_salary: '120000.00',
  salary_growth_percent: '0.000',
  ss_benefit_at_fra: '3000.00',
  ss_claim_age_months: 67 * 12,
  planning_age_years: 95,
  death_age_years: null,
  ss_benefit_in_payment: null,
  healthcare_included: true,
  healthcare_pre65_monthly: null,
  healthcare_medicare_monthly: null,
  salary_as_of: null,
  ss_benefit_as_of: null,
  ss_survivor_claim_age_months: null,
  healthcare_cover_until_age: null,
  overridden_fields: [],
  created_at: STAMP,
  updated_at: STAMP,
  ...(req.body as object),
});

const renderTab = (ui: React.ReactElement) => renderWithProviders(<Theme>{ui}</Theme>);

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('a long scenario name on a phone', () => {
  it('truncates the plan picker, with the whole name in its title, and lets the header’s actions shrink', async () => {
    const long = 'Retire early and move to the coast and travel every winter for ten years';
    renderTab(<ScenarioPicker base={basePlan} scenarios={[{ ...scenarioPlan, name: long }]} current={{ ...scenarioPlan, name: long }} onChoose={() => {}} />);
    const trigger = screen.getByRole('combobox', { name: 'Plan shown' });
    expect(trigger).toHaveAttribute('title', long);
    expect(trigger.className).toMatch(/min-w-0/);
    expect(trigger.className).toMatch(/max-w-\[/);
    expect(trigger.className).toMatch(/shrink/);
    // Every flex parent up to the picker lets it shrink.
    const picker = trigger.closest<HTMLElement>('[data-scenario-picker]');
    expect(picker?.style.getPropertyValue('--min-width')).toBe('0px');
    expect(picker?.style.getPropertyValue('--max-width')).toBe('100%');
  });

  it('may shrink below its content in the page header: every box from the picker up to the header’s row', () => {
    const long = 'x'.repeat(100);
    renderTab(
      <PageHeader title="Retirement" actions={<ScenarioPicker base={basePlan} scenarios={[{ ...scenarioPlan, name: long }]} current={{ ...scenarioPlan, name: long }} onChoose={() => {}} />} />,
    );
    const row = screen.getByRole('heading', { level: 1 }).closest<HTMLElement>('[data-page-header-row]');
    expect(row).not.toBeNull();
    let box = screen.getByRole('combobox', { name: 'Plan shown' }).closest<HTMLElement>('[data-scenario-picker]');
    const boxes: HTMLElement[] = [];
    while (box && box !== row) {
      boxes.push(box);
      box = box.parentElement;
    }
    expect(box).toBe(row);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const each of boxes) {
      expect(each.style.getPropertyValue('--min-width'), each.outerHTML.slice(0, 80)).toMatch(/^0(px)?$/);
      expect(each.style.getPropertyValue('--max-width'), each.outerHTML.slice(0, 80)).toBe('100%');
    }
  });
});

describe('the focus back on the control that opened a dialog', () => {
  it('a person’s plan, edited in a card on the page as a dialog would be', async () => {
    serve();
    const user = userEvent.setup();
    renderTab(<RetirementPeople {...propsOf(answerOf())} />);
    const edit = await screen.findByRole('button', { name: 'Edit Sam’s plan' });
    await user.click(edit);
    const form = await screen.findByRole('region', { name: /^Sam in / });
    // The focus moves into the form, Escape closes it, and the focus goes back to Edit.
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Sam in / })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Sam’s plan' })).toHaveFocus());
  });

  it('another person’s Edit opens their own form in place of the open one, the focus in it and back on their Edit after', async () => {
    serve();
    const user = userEvent.setup();
    const lee = person({ uuid: uuidFor(41, 9), name: 'Lee', relationship: 'spouse' });
    renderTab(<RetirementPeople {...propsOf(answerOf({ people: [person({}), lee] }))} />);
    await user.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    const sam = await screen.findByRole('region', { name: /^Sam in / });
    await user.clear(within(sam).getByLabelText('Retires at'));
    const editLee = screen.getByRole('button', { name: 'Edit Lee’s plan' });
    await user.click(editLee);
    const form = await screen.findByRole('region', { name: /^Lee in / });
    expect(screen.queryByRole('region', { name: /^Sam in / })).toBeNull();
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(editLee).toHaveFocus());
  });

  it('a name dialog opened from the scenario menu, and its delete confirmation', async () => {
    serve();
    const user = userEvent.setup();
    renderTab(<ScenarioPicker base={basePlan} scenarios={[scenarioPlan]} current={scenarioPlan} onChoose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Scenario' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Scenario' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Scenario' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete scenario' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Scenario' })).toHaveFocus());
  });

  it('the New scenario dialog', async () => {
    serve();
    const user = userEvent.setup();
    renderTab(<ScenarioPicker base={basePlan} scenarios={[]} current={basePlan} onChoose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'New scenario' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'New scenario' })).toHaveFocus());
  });

  it('a spending item’s fate, and the bulk fate', async () => {
    serve();
    const user = userEvent.setup();
    renderTab(<RetirementSpending {...propsOf(answerOf())} />);
    await user.click(await screen.findByRole('button', { name: 'Edit Groceries' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Groceries' })).toHaveFocus());

    await user.click(screen.getByRole('checkbox', { name: 'Select Groceries' }));
    await user.click(screen.getByRole('button', { name: 'Set fate…' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Set fate…' })).toHaveFocus());
  });

  it('a household person', async () => {
    serve();
    const user = userEvent.setup();
    renderTab(<HouseholdPeopleCard people={[householdPerson({})]} />);
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add person' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Edit Sam' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Sam' })).toHaveFocus());
  });
});

describe('taking someone out of the plan', () => {
  it('asks first, saying what goes, and keeps their figures when asked', async () => {
    const server = serve({ [PUT_PERSON]: personRow, [DELETE_PERSON]: ok });
    const user = userEvent.setup();
    renderTab(<RetirementPeople {...propsOf(answerOf())} />);
    const takeOut = await screen.findByRole('button', { name: 'Take Sam out of the plan' });
    await user.click(takeOut);
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText(/salary/)).toBeInTheDocument();
    expect(within(ask).getByText(/Social Security benefit/)).toBeInTheDocument();
    expect(within(ask).getByText(/ages/)).toBeInTheDocument();
    expect(within(ask).getByText(/healthcare/)).toBeInTheDocument();
    // Cancel sends nothing, and the focus comes back.
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Take Sam out of the plan' })).toHaveFocus());
    expect(server.calls(PUT_PERSON)).toHaveLength(0);
    expect(server.calls(DELETE_PERSON)).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Take Sam out of the plan' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Keep their figures' }));
    await waitFor(() => expect(server.calls(PUT_PERSON)).toHaveLength(1));
    expect(server.calls(PUT_PERSON)[0]?.body).toEqual({ in_plan: false });
    expect(server.calls(DELETE_PERSON)).toHaveLength(0);
  });

  it('deletes their figures when asked', async () => {
    const server = serve({ [PUT_PERSON]: personRow, [DELETE_PERSON]: ok });
    const user = userEvent.setup();
    renderTab(<RetirementPeople {...propsOf(answerOf())} />);
    await user.click(await screen.findByRole('button', { name: 'Take Sam out of the plan' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete their figures' }));
    await waitFor(() => expect(server.calls(DELETE_PERSON)).toHaveLength(1));
    expect(server.calls(DELETE_PERSON)[0]?.params).toEqual({ uuid: PLAN, personUuid: SAM });
    expect(server.calls(PUT_PERSON)).toHaveLength(0);
  });

  it('in a scenario, takes them out of this scenario only', async () => {
    const server = serve({ [PUT_PERSON]: personRow });
    const user = userEvent.setup();
    renderTab(<RetirementPeople {...propsOf(answerOf(), true)} />);
    await user.click(await screen.findByRole('button', { name: 'Take Sam out of this scenario' }));
    await waitFor(() => expect(server.calls(PUT_PERSON)).toHaveLength(1));
    expect(server.calls(PUT_PERSON)[0]?.params).toEqual({ uuid: SCENARIO, personUuid: SAM });
    expect(server.calls(PUT_PERSON)[0]?.body).toEqual({ in_plan: false });
  });

  it('lists one out of the plan with their figures kept, and puts them back as they were', async () => {
    const server = serve({ [PUT_PERSON]: personRow });
    const user = userEvent.setup();
    const alex = person({ uuid: ALEX, name: 'Alex', relationship: 'spouse', in_plan: false, birth_date: '1972-02-01' });
    const kid = person({ uuid: uuidFor(41, 3), name: 'Robin', relationship: 'child', in_plan: false, birth_date: '2015-02-01', retirement_age_months: null, annual_salary_cents: 0 });
    renderTab(
      <RetirementPeople
        {...propsOf(
          answerOf({
            people: [person({}), alex, kid],
            meta: [
              { person_uuid: SAM, person_id: 1, source: 'base', overridden_fields: [] },
              { person_uuid: ALEX, person_id: 2, source: 'base', overridden_fields: [] },
              { person_uuid: kid.uuid, person_id: 3, source: 'default', overridden_fields: [] },
            ],
          }),
        )}
      />,
    );
    expect(await screen.findByText(/Alex’s figures are kept/)).toBeInTheDocument();
    expect(screen.queryByText(/Robin’s figures are kept/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add Alex to the plan' }));
    await waitFor(() => expect(server.calls(PUT_PERSON)).toHaveLength(1));
    expect(server.calls(PUT_PERSON)[0]?.body).toEqual({ in_plan: true });
    await user.click(screen.getByRole('button', { name: 'Add Robin to the plan' }));
    await waitFor(() => expect(server.calls(PUT_PERSON)).toHaveLength(2));
    expect(server.calls(PUT_PERSON)[1]?.body).toEqual({});
  });

  it('in a scenario, offers the base back for one it took out', async () => {
    const server = serve({ 'DELETE /retirement/plans/:uuid/people/:personUuid': ok });
    const user = userEvent.setup();
    renderTab(
      <RetirementPeople
        {...propsOf(answerOf({ people: [person({ in_plan: false })], meta: [{ person_uuid: SAM, person_id: 1, source: 'scenario', overridden_fields: ['in_plan'] }] }), true)}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'Use base value for In the plan of Sam' }));
    await waitFor(() => expect(server.calls(DELETE_PERSON)).toHaveLength(1));
    expect(server.calls(DELETE_PERSON)[0]?.query.get('fields')).toBe('in_plan');
  });
});

describe('use base one field at a time', () => {
  it('names each field a scenario changes, never by its raw name, with a button for each', async () => {
    const onUseBaseField = vi.fn();
    render(
      <Theme>
        <ScenarioChange source="scenario" isScenario what="Sam" kind="people" fields={['retirement_age_months', 'death_age_years']} onUseBase={() => {}} onUseBaseField={onUseBaseField} />
      </Theme>,
    );
    expect(screen.getByText('Retirement age')).toBeInTheDocument();
    expect(screen.getByText('Dies at age')).toBeInTheDocument();
    expect(screen.queryByText(/death age years/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use base value for Dies at age of Sam' }));
    expect(onUseBaseField).toHaveBeenCalledWith('death_age_years');
    expect(screen.getByRole('button', { name: 'Use base for Sam' })).toBeInTheDocument();
  });

  it('has a label for every field of every kind', () => {
    for (const field of scenarioFieldsOfEveryKind()) {
      expect(RETIREMENT_FIELD_LABELS[field], field).toBeDefined();
      expect(fieldLabel(field), field).not.toMatch(/_/);
    }
  });

  it('puts one field of a person back to the base’s', async () => {
    const server = serve({ [DELETE_PERSON]: ok });
    const user = userEvent.setup();
    renderTab(
      <RetirementPeople {...propsOf(answerOf({ meta: [{ person_uuid: SAM, person_id: 1, source: 'scenario', overridden_fields: ['retirement_age_months', 'planning_age_years'] }] }), true)} />,
    );
    await user.click(await screen.findByRole('button', { name: 'Use base value for Retirement age of Sam' }));
    await waitFor(() => expect(server.calls(DELETE_PERSON)).toHaveLength(1));
    expect(server.calls(DELETE_PERSON)[0]?.params).toEqual({ uuid: SCENARIO, personUuid: SAM });
    expect(server.calls(DELETE_PERSON)[0]?.query.get('fields')).toBe('retirement_age_months');
  });

  it('puts one field of a spending item back to the base’s', async () => {
    const server = serve({ 'DELETE /retirement/plans/:uuid/spending/:itemUuid': ok });
    const user = userEvent.setup();
    const row = {
      uuid: uuidFor(44, 1),
      budget_item_uuid: GROCERIES,
      fate: 'continues',
      change_percent: null,
      milestone_kind: null,
      milestone_person_id: null,
      milestone_age_years: null,
      milestone_date: null,
      milestone_account_uuid: null,
      amount_basis: 'actual',
      custom_monthly_amount: null,
      inflation_class: 'healthcare',
      follows_curve: false,
      include_one_offs: false,
      overridden_fields: ['inflation_class', 'follows_curve'],
      created_at: STAMP,
      updated_at: STAMP,
    } as unknown as RetirementModelAnswer['spending'][number]['row'];
    renderTab(<RetirementSpending {...propsOf(answerOf({ spendingRow: row, spendingSource: 'scenario' }), true)} />);
    await user.click(await screen.findByRole('button', { name: 'Use base value for Grows with of Groceries' }));
    await waitFor(() => expect(server.calls('DELETE /retirement/plans/:uuid/spending/:itemUuid')).toHaveLength(1));
    expect(server.calls('DELETE /retirement/plans/:uuid/spending/:itemUuid')[0]?.query.get('fields')).toBe('inflation_class');
  });
});

describe('the person forms check what the server checks', () => {
  const openSam = async (user: ReturnType<typeof userEvent.setup>, people = [person({})]) => {
    renderTab(<RetirementPeople {...propsOf(answerOf({ people }))} />);
    await user.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    // People edits a person in a card on the page, above the cards: a region named by its title.
    return screen.findByRole('region', { name: /^Sam in / });
  };

  it('refuses a retirement age below their age today, on that field, and focuses it', async () => {
    const server = serve({ [PUT_PERSON]: personRow });
    const user = userEvent.setup();
    const dialog = await openSam(user);
    const age = within(dialog).getByLabelText('Retires at');
    await user.clear(age);
    await user.type(age, '10');
    await user.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    expect(await within(dialog).findByText(/Retirement age can’t be below their age today \(56 and 6 months\)/)).toBeInTheDocument();
    expect(age).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(age).toHaveFocus());
    expect(server.calls(PUT_PERSON)).toHaveLength(0);
  });

  it('refuses a retirement age above the plan-to age, a plan-to age at their age, and raises over 10%', async () => {
    const server = serve({ [PUT_PERSON]: personRow });
    const user = userEvent.setup();
    const dialog = await openSam(user);
    const age = within(dialog).getByLabelText('Retires at');
    await user.clear(age);
    await user.type(age, '99');
    await user.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    expect(await within(dialog).findByText(/Retirement age must be at most the Plan to age \(95\)/)).toBeInTheDocument();

    await user.clear(age);
    await user.type(age, '60');
    const planTo = within(dialog).getByLabelText('Plan to age');
    await user.clear(planTo);
    await user.type(planTo, '55');
    await user.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    expect(await within(dialog).findByText(/Plan to age must be above their age today/)).toBeInTheDocument();
    expect(planTo).toHaveAttribute('aria-invalid', 'true');

    await user.clear(planTo);
    await user.type(planTo, '95');
    const raises = within(dialog).getByLabelText('Raises above inflation');
    await user.clear(raises);
    await user.type(raises, '50');
    await user.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    expect(await within(dialog).findByText(/Raises above inflation: a number from -50 to 10/)).toBeInTheDocument();
    expect(server.calls(PUT_PERSON)).toHaveLength(0);
  });

  it.each([
    ['an impossible date', '13/45/2026'],
    ['a date after today, its latest', '12/1/2027'],
    ['a year before 1000', '0099-12-31'],
  ])('never saves the date a DateField held when %s is typed over it', async (_which, typed) => {
    const server = serve({ [PUT_PERSON]: personRow });
    const user = userEvent.setup();
    const dialog = await openSam(user);
    const asOf = within(dialog).getByRole('textbox', { name: 'Salary as of' });
    await user.type(asOf, '3/1/2026');
    await user.tab();
    await user.clear(asOf);
    await user.type(asOf, typed);
    await user.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    expect(asOf).toHaveAttribute('aria-invalid', 'true');
    expect(await within(dialog).findByText('Correct the date')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.calls(PUT_PERSON)).toHaveLength(0);
  });

  it('shows a server refusal on the field it names, in the page’s words', async () => {
    const server = serve({
      [PUT_PERSON]: { status: 400, body: { error: 'Validation failed', code: 'VALIDATION_ERROR', message: 'annual_salary must be at most 9,999,999,999.99', details: [{ field: 'annual_salary', message: 'annual_salary must be at most 9,999,999,999.99' }], requestId: 'r' } },
    });
    const user = userEvent.setup();
    const dialog = await openSam(user);
    await user.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls(PUT_PERSON)).toHaveLength(1));
    expect(await within(dialog).findByText('Salary must be at most 9,999,999,999.99')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Salary')).toHaveAttribute('aria-invalid', 'true');
  });

  it('hides the salary of someone not working, and switching work on starts at 67, or the age it had', async () => {
    serve();
    const user = userEvent.setup();
    const dialog = await openSam(user, [person({ retirement_age_months: null, annual_salary_cents: 0 })]);
    // The card says not working, with no salary rows.
    expect(screen.queryByText('Salary')).not.toBeInTheDocument();
    expect(screen.queryByText('Raises above inflation')).not.toBeInTheDocument();
    const working = within(dialog).getByRole('switch', { name: /Still working/ });
    await user.click(working);
    const age = within(dialog).getByLabelText('Retires at');
    expect(age).toHaveValue('67');
    await user.clear(age);
    await user.type(age, '60');
    await user.click(working);
    expect(within(dialog).queryByLabelText('Retires at')).not.toBeInTheDocument();
    await user.click(working);
    expect(within(dialog).getByLabelText('Retires at')).toHaveValue('60');
  });

  it('offers no second Self', async () => {
    serve();
    const user = userEvent.setup();
    renderTab(<HouseholdPeopleCard people={[householdPerson({})]} />);
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: 'Relationship' }));
    expect(await screen.findByRole('option', { name: 'Spouse' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Self' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
  });

  it('refuses a Self younger than 16, as a birth date error', async () => {
    const server = serve({ 'POST /household-people': { status: 201, body: householdPerson({}) } });
    const user = userEvent.setup();
    renderTab(<HouseholdPeopleCard people={[]} />);
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Sam');
    const birth = within(dialog).getByRole('textbox', { name: 'Birth date' });
    await user.type(birth, '01/15/2020');
    await user.tab();
    await user.click(within(dialog).getByRole('button', { name: 'Add person' }));
    expect(await within(dialog).findByText(/must be at least 16 years old/)).toBeInTheDocument();
    expect(server.calls('POST /household-people')).toHaveLength(0);
  });

  it('shows a second Self refused by the server on the relationship', async () => {
    const server = serve({ 'POST /household-people': { status: 409, body: { error: 'The household already has someone as Self. Choose another Relationship, or change theirs first.', code: 'SELF_EXISTS', field: 'relationship', requestId: 'r' } } });
    const user = userEvent.setup();
    renderTab(<HouseholdPeopleCard people={[]} />);
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Sam');
    await user.type(within(dialog).getByRole('textbox', { name: 'Birth date' }), '01/15/1980');
    await user.tab();
    await user.click(within(dialog).getByRole('button', { name: 'Add person' }));
    await waitFor(() => expect(server.calls('POST /household-people')).toHaveLength(1));
    expect(await within(dialog).findByText(/already has someone as Self/)).toBeInTheDocument();
    expect(within(dialog).getByRole('combobox', { name: 'Relationship' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('says the server’s reason when the person has W-2s', async () => {
    const reason = '2 W-2s are this person’s. Delete them first.';
    const person = householdPerson({});
    const server = serve({ 'DELETE /household-people/:uuid': { status: 409, body: { error: reason, code: 'PERSON_HAS_W2S', message: reason, w2_count: 2, requestId: 'r' } } });
    const user = userEvent.setup();
    renderTab(<HouseholdPeopleCard people={[person]} />);
    await user.click(screen.getByRole('button', { name: `Delete ${person.name}` }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(server.calls('DELETE /household-people/:uuid')).toHaveLength(1));
    const toast = (await import('react-hot-toast')).default;
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(reason));
  });
});

describe('Household people: a child', () => {
  it('adds a child with their birth date, as a child', async () => {
    const server = serve({ 'POST /household-people': { status: 201, body: householdPerson({ name: 'Mia', relationship: 'child', birth_date: '2010-03-01' }) } });
    const user = userEvent.setup();
    renderTab(<HouseholdPeopleCard people={[householdPerson({})]} />);
    await user.click(screen.getByRole('button', { name: 'Add person' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Mia');
    await user.type(within(dialog).getByRole('textbox', { name: 'Birth date' }), '03/01/2010');
    await user.tab();
    await user.click(within(dialog).getByRole('combobox', { name: 'Relationship' }));
    await user.click(await screen.findByRole('option', { name: 'Child' }));
    // A child's own question: high school at 18 (a child's Social Security benefit).
    expect(within(dialog).getByRole('switch', { name: /Still in high school at 18/ })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Add person' }));
    await waitFor(() => expect(server.calls('POST /household-people')).toHaveLength(1));
    expect(server.calls('POST /household-people')[0]?.body).toMatchObject({ name: 'Mia', birth_date: '2010-03-01', relationship: 'child' });
  });
});

describe('messages and wording', () => {
  it('says the most an amount may be, and that it can’t be below zero', () => {
    const schema = amountValue('Salary', { optional: true });
    const big = schema.safeParse(20_000_000_000);
    expect(big.success).toBe(false);
    expect(big.error?.issues[0]?.message).toBe(`Salary must be at most ${RETIREMENT_AMOUNT_MAX_TEXT}`);
    const negative = schema.safeParse(-5);
    expect(negative.error?.issues[0]?.message).toBe('Salary must be zero or more');
    expect(schema.safeParse(9_999_999_999.99).success).toBe(true);
  });

  it('names a server refusal’s field as the page does', () => {
    const err = Object.assign(new Error('Raises above inflation must be from -50% to 10% a year (salary_growth_percent)'), {
      status: 400,
      response: { data: { message: 'Raises above inflation must be from -50% to 10% a year (salary_growth_percent)', details: [{ field: 'salary_growth_percent', message: 'x' }] } },
    });
    expect(retirementErrorText(err, 'Couldn’t save it')).toEqual({ field: 'salary_growth_percent', message: 'Raises above inflation must be from -50% to 10% a year' });
    const named = Object.assign(new Error('ss_claim_age_months must be from 744 (62) to 840 (70)'), { status: 400, response: { data: { field: 'ss_claim_age_months' } } });
    expect(retirementErrorText(named, 'x')).toEqual({ field: 'ss_claim_age_months', message: 'Claims Social Security at must be from 744 (62) to 840 (70)' });
    expect(retirementErrorText(new Error('boom'), 'Couldn’t save it')).toEqual({ field: null, message: 'Couldn’t save it' });
  });

  it('says “Income & events”, not cash flows, on the Spending tab', async () => {
    serve();
    renderTab(<RetirementSpending {...propsOf(answerOf())} />);
    await userEvent.click(await screen.findByRole('button', { name: 'About spending in retirement' }));
    expect(await screen.findByText(/the expenses on Income & events/)).toBeInTheDocument();
    expect(screen.getByText('Fates, the curve, income & events')).toBeInTheDocument();
    expect(screen.getByText('The plan’s healthcare (Healthcare tab)')).toBeInTheDocument();
    expect(screen.queryByText(/cash flows/)).not.toBeInTheDocument();
  });
});

describe('unsaved Assumptions', () => {
  it('keeps the edits when the tab goes away and comes back, and discards them when asked', async () => {
    serve();
    const user = userEvent.setup();
    const first = renderTab(<RetirementAssumptions {...propsOf(answerOf())} />);
    const inflation = await screen.findByLabelText('General inflation');
    const before = (inflation as HTMLInputElement).value;
    await user.clear(inflation);
    await user.type(inflation, '4.5');
    expect(await screen.findByText(/Unsaved changes kept/)).toBeInTheDocument();
    first.unmount();

    const again = renderTab(<RetirementAssumptions {...propsOf(answerOf())} />);
    expect(await screen.findByLabelText('General inflation')).toHaveValue('4.5');
    expect(screen.getByText(/Unsaved changes kept/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByLabelText('General inflation')).toHaveValue(before);
    expect(screen.queryByText(/Unsaved changes kept/)).not.toBeInTheDocument();
    again.unmount();

    renderTab(<RetirementAssumptions {...propsOf(answerOf())} />);
    expect(await screen.findByLabelText('General inflation')).toHaveValue(before);
  });

  it('keeps each plan’s draft apart', async () => {
    serve();
    const user = userEvent.setup();
    const view = renderTab(<RetirementAssumptions {...propsOf(answerOf())} />);
    const inflation = await screen.findByLabelText('General inflation');
    const before = (inflation as HTMLInputElement).value;
    await user.clear(inflation);
    await user.type(inflation, '4.5');
    view.rerender(
      <Theme>
        <RetirementAssumptions {...propsOf(answerOf(), true)} />
      </Theme>,
    );
    await waitFor(() => expect(screen.getByLabelText('General inflation')).toHaveValue(before));
    view.rerender(
      <Theme>
        <RetirementAssumptions {...propsOf(answerOf())} />
      </Theme>,
    );
    await waitFor(() => expect(screen.getByLabelText('General inflation')).toHaveValue('4.5'));
  });
});

describe('the scenario menu', () => {
  it('duplicates a scenario as a new one of the base, and shows it', async () => {
    const copy = { ...scenarioPlan, uuid: uuidFor(40, 3), name: 'Retire early (copy)' };
    const server = serve({ 'POST /retirement/plans': { status: 201, body: copy } });
    const onChoose = vi.fn();
    const user = userEvent.setup();
    renderTab(<ScenarioPicker base={basePlan} scenarios={[scenarioPlan]} current={scenarioPlan} onChoose={onChoose} />);
    await user.click(screen.getByRole('button', { name: 'Scenario' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate scenario' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Retire early (copy)');
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans')[0]?.body).toEqual({ name: 'Retire early (copy)', parent_plan_uuid: PLAN, copy_from_plan_uuid: SCENARIO });
    await waitFor(() => expect(onChoose).toHaveBeenCalledWith(copy.uuid));
  });

  it('offers no duplicate of the base plan', async () => {
    serve();
    const user = userEvent.setup();
    renderTab(<ScenarioPicker base={basePlan} scenarios={[]} current={basePlan} onChoose={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Plan' }));
    expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Duplicate scenario' })).not.toBeInTheDocument();
  });

  it('shows the base before deleting a scenario', async () => {
    const order: string[] = [];
    serve({
      'DELETE /retirement/scenarios/:uuid': () => {
        order.push('delete');
        return ok;
      },
    });
    const user = userEvent.setup();
    renderTab(<ScenarioPicker base={basePlan} scenarios={[scenarioPlan]} current={scenarioPlan} onChoose={(uuid) => order.push(`choose ${uuid}`)} />);
    await user.click(screen.getByRole('button', { name: 'Scenario' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete scenario' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete scenario' }));
    await waitFor(() => expect(order).toEqual([`choose ${PLAN}`, 'delete']));
  });
});
