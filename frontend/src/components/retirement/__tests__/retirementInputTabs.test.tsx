import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import {
  claimAgeGrid,
  claimingSummary,
  optimizeClaiming,
  DEFAULT_MEDICARE_MONTHLY_CENTS,
  DEFAULT_RETIREMENT_SETTINGS,
  RETIREMENT_HEALTHCARE_SOURCES,
  RETIREMENT_RETURN_SETS,
  defaultPre65MonthlyCents,
  projectRetirement,
  splitFractions,
  taxSplitProblem,
  type RetirementModelAnswer,
  type TaxSplit,
  type RetirementModelPerson,
  type RetirementPaycheckHint,
  type RetirementPaycheckJob,
  type RetirementPlan,
} from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../../test/apiServer';
import { uuidFor } from '../../../test/fixtures';
import { AnsweringWorker, claimCellName, TEST_CLAIMING_WORK_BUDGET, TEST_SIMULATION_PATHS } from '../../../test/retirementWorkers';
import '../../../test/datePicker';
import { ledgerMoney } from '../../LedgerMoneyFormat';
import RetirementPeople from '../RetirementPeople';
import RetirementSocialSecurity from '../RetirementSocialSecurity';
import RetirementHealthcare from '../RetirementHealthcare';
import RetirementSpending, { fateText, loanEndUnset } from '../RetirementSpending';
import RetirementAccounts, { deferralAmounts, settingsBody, splitOfDeferrals } from '../RetirementAccounts';
import RetirementAssumptions from '../RetirementAssumptions';
import RetirementCashFlows from '../RetirementCashFlows';
import { createDefaultRetirementAccountForm } from '../../../types/forms';
import type { RetirementTabProps } from '../types';
import { settledAnswer } from '../useRetirementProjection';
import type { RetirementSimulation, RetirementWays } from '@nuggets/shared';

/**
 * The input tabs, each rendered on its own with a model answer the way the server sends it: the
 * healthcare and Social Security in payment on People, the spending basis, loans and one-offs on
 * Spending, contributions by percent and the employer match on Accounts, Social Security's
 * switch on Assumptions, and what the paychecks say on People, Accounts, Healthcare and Spending.
 * Each checks what the tab shows and what it sends.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const STAMP = '2026-10-01T12:00:00.000Z';
const TODAY = '2026-11-17';
const PLAN = uuidFor(40, 1);
const SAM = uuidFor(41, 1);
const K401 = uuidFor(1, 7);
const MORTGAGE = uuidFor(1, 8);
const CAR_LOAN = uuidFor(1, 9);
const GROCERIES = uuidFor(42, 1);
const MORTGAGE_PAYMENT = uuidFor(42, 2);
const CAR_PAYMENT = uuidFor(42, 3);

const plan: RetirementPlan = { uuid: PLAN, name: 'Our plan', parent_plan_uuid: null, settings: {}, notes: null, created_at: STAMP, updated_at: STAMP };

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

const spendingMeta = (over: Partial<RetirementModelAnswer['spending'][number]>): RetirementModelAnswer['spending'][number] => ({
  budget_item_uuid: GROCERIES,
  name: 'Groceries',
  category_uuid: uuidFor(36, 1),
  category_name: 'Food',
  parent_category_uuid: null,
  parent_category_name: null,
  priority: 'high',
  source: 'default',
  actual_monthly_cents: 90_000,
  actual_source: 'history',
  history_months: 12,
  planned_monthly_cents: 85_000,
  row: null,
  one_offs: [],
  actual_with_one_offs_monthly_cents: 90_000,
  short_history: false,
  loan_account_uuid: null,
  loan_payoff_date: null, loan_change_percent: null,
  ...over,
});

function answerOf(over: Partial<RetirementModelAnswer> = {}, people: RetirementModelPerson[] = [person({})]): RetirementModelAnswer {
  return {
    plan: { uuid: PLAN, name: 'Our plan', is_scenario: false, base_plan_uuid: PLAN },
    model: {
      start_date: TODAY,
      settings: DEFAULT_RETIREMENT_SETTINGS,
      people,
      accounts: [
        {
          uuid: K401,
          name: 'Work 401(k)',
          balance_cents: 45_000_000,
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
          contribution_percent: 10,
          employer_match: { percent: 50, up_to_percent: 6 },
        },
      ],
      spending: [
        { budget_item_uuid: GROCERIES, name: 'Groceries', monthly_cents: 90_000, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false },
        { budget_item_uuid: MORTGAGE_PAYMENT, name: 'Mortgage payment', monthly_cents: 210_000, essential: true, fate: 'ends', change_percent: null, milestone: { kind: 'date', date: '2031-03-01' }, inflation_class: 'none', follows_curve: false },
        { budget_item_uuid: CAR_PAYMENT, name: 'Car payment', monthly_cents: 45_000, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false },
      ],
      cash_flows: [],
    },
    people: people.map((p, at) => ({ person_uuid: p.uuid, person_id: at + 1, source: 'base' as const, overridden_fields: [] })),
    accounts: [
      {
        account_uuid: K401,
        name: 'Work 401(k)',
        account_type: 'investment',
        subtype: '401k',
        source: 'base',
        in_model: true,
        left_out_for_limit: false,
        balance_cents: 45_000_000,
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
        settings: {
          uuid: uuidFor(43, 1),
          account_uuid: K401,
          included: true,
          annual_contribution: '0.00',
          annual_employer_contribution: '0.00',
          annual_after_tax_contribution: '0.00',
          after_tax_to_roth: true,
          contribution_split: null,
          employer_contribution_treatment: 'traditional',
          expected_return_percent: null,
          contribution_percent: '10.00',
          employer_match_percent: '50.00',
          employer_match_limit_percent: '6.00',
          contributions_as_of: '2026-10-01',
          overridden_fields: [],
          created_at: STAMP,
          updated_at: STAMP,
        },
      },
    ],
    spending: [
      spendingMeta({ one_offs: [{ month: '2026-03', cents: 240_000 }], actual_with_one_offs_monthly_cents: 105_000, short_history: false }),
      spendingMeta({ budget_item_uuid: MORTGAGE_PAYMENT, name: 'Mortgage payment', category_uuid: uuidFor(36, 2), category_name: 'Housing', actual_monthly_cents: 210_000, loan_account_uuid: MORTGAGE, loan_payoff_date: '2031-03-01' }),
      spendingMeta({ budget_item_uuid: CAR_PAYMENT, name: 'Car payment', category_uuid: uuidFor(36, 3), category_name: 'Transport', actual_monthly_cents: 45_000, history_months: 5, short_history: true, loan_account_uuid: CAR_LOAN }),
    ],
    income_items: [],
    paycheck_hints: [],
    cash_flows: [],
    removed_cash_flows: [],
    warnings: [{ code: 'LOAN_END_UNSET', account_uuid: null, message: 'Car payment pays a loan but goes on for the whole plan, its end unknown.' }],
    liabilities: [
      { account_uuid: MORTGAGE, name: 'Mortgage', account_type: 'mortgage', owed_cents: 18_000_000, monthly_payment_cents: 210_000, payoff_date: '2031-03-01', budget_item_uuids: [MORTGAGE_PAYMENT] },
      { account_uuid: CAR_LOAN, name: 'Car loan', account_type: 'loan', owed_cents: 1_200_000, monthly_payment_cents: 45_000, payoff_date: null, budget_item_uuids: [CAR_PAYMENT] },
    ],
    spending_basis: {
      window_start: '2025-11-01',
      window_end: '2026-10-31',
      unreviewed: { count: 7, cents: 31_250 },
      archived: { count: 1, monthly_cents: 4_000, names: ['Old gym'] },
      loan_transfers: { count: 12, monthly_cents: 30_000 },
    },
    money: { currency: 'USD', us: true },
    ...over,
  };
}

const propsOf = (answer: RetirementModelAnswer): RetirementTabProps => ({
  answer,
  plan,
  base: plan,
  scenarios: [],
  isScenario: false,
  projection: projectRetirement(answer.model),
  today: TODAY,
  openTab: () => {},
  run: settledAnswer<RetirementSimulation>(null),
  ways: settledAnswer<RetirementWays>(null),
  choosePlan: () => {},
  tabHref: (tab) => `/retirement?tab=${tab}`,
});

const money = (cents: number) => ledgerMoney(cents / 100);

function serve(extra: Record<string, ApiRoute> = {}) {
  return mockApi({
    'GET /household-people': { people: [] },
    'GET /household-people/:uuid/social-security-statement': { statement: null },
    'GET /accounts': { accounts: [] },
    ...extra,
  });
}

const fail = { status: 500, body: { error: 'x', code: 'INTERNAL_ERROR', requestId: 'r' } };

beforeEach(() => {
  vi.clearAllMocks();
  AnsweringWorker.requests.length = 0;
  // Social Security's grid, its claiming suggestions and Try it's tried plan run in workers: answered
  // here, small and once for each model (without a Worker, at the plan's 1,000 paths, seconds a click).
  vi.stubGlobal('Worker', AnsweringWorker);
});
afterEach(() => vi.unstubAllGlobals());

/** React's console error for an element where HTML can't hold it (a <p> in a <p>, say). */
const nestingErrors = (spy: ReturnType<typeof vi.spyOn>): string[] =>
  spy.mock.calls.map((call: unknown[]) => call.map(String).join(' ')).filter((text: string) => /cannot be a descendant of|cannot contain a nested|validateDOMNesting/.test(text));

describe('the tabs’ markup', () => {
  it.each([
    ['People', RetirementPeople],
    ['Healthcare', RetirementHealthcare],
    ['Spending', RetirementSpending],
    ['Accounts', RetirementAccounts],
    ['Assumptions', RetirementAssumptions],
  ] as const)('%s nests no paragraph in a paragraph', async (_name, Tab) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      serve({});
      renderWithProviders(
        <Theme>
          <Tab {...propsOf(answerOf())} />
        </Theme>,
      );
      await screen.findAllByRole('heading');
      await waitFor(() => expect(document.body.textContent?.length ?? 0).toBeGreaterThan(0));
      expect(nestingErrors(spy)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('Income & events nests no block in its removed-flows notice', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      serve({});
      renderWithProviders(
        <Theme>
          <RetirementCashFlows {...propsOf(answerOf({ removed_cash_flows: [{ base_cash_flow_uuid: uuidFor(90, 1), exclusion_uuid: uuidFor(90, 2) }] }))} isScenario />
        </Theme>,
      );
      expect(await screen.findByText('Removed in this scenario')).toBeInTheDocument();
      expect(nestingErrors(spy)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('People: Social Security in payment', () => {
  it('says Social Security is off when the plan pays none, on its tab and on the person’s card', async () => {
    serve();
    const base = answerOf();
    const off = propsOf({ ...base, model: { ...base.model, settings: { ...DEFAULT_RETIREMENT_SETTINGS, social_security_enabled: false } } });
    const { unmount } = renderWithProviders(
      <Theme>
        <RetirementSocialSecurity {...off} />
      </Theme>,
    );
    expect(await screen.findByText('Social Security is off in this plan')).toBeInTheDocument();
    unmount();
    renderWithProviders(
      <Theme>
        <RetirementPeople {...off} />
      </Theme>,
    );
    expect(await screen.findByText('Off in this plan')).toBeInTheDocument();
  });

  it('pays a benefit already being received as typed, in place of the claim', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    // On the Social Security tab: the person's card's Choices.
    renderWithProviders(
      <Theme>
        <RetirementSocialSecurity {...propsOf(answerOf())} />
      </Theme>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s Social Security choices' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sam’s Social Security in Our plan' });
    expect(within(dialog).getByRole('combobox', { name: 'Claims at' })).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Already receiving'), '2400');
    // The claim age and the benefit at full retirement age aren't used then.
    expect(within(dialog).queryByRole('combobox', { name: 'Claims at' })).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Social Security at full age')).toBeDisabled();
    expect(within(dialog).getByText(/Paid as typed from the plan’s start, in place of the rest/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toMatchObject({ ss_benefit_in_payment: '2400.00' });
  });

  it('shows the benefit in payment on the card, in place of the benefit at full retirement age', async () => {
    serve();
    renderWithProviders(
      <Theme>
        <RetirementPeople {...propsOf(answerOf({}, [person({ ss_benefit_in_payment_cents: 240_000, retirement_age_months: null, annual_salary_cents: 0 })]))} />
      </Theme>,
    );
    const value = await screen.findByText((_, el) => el?.textContent === `Receiving · ${money(240_000)} / month`);
    expect(value).toBeInTheDocument();
    expect(screen.queryByText(/^Claims at/)).not.toBeInTheDocument();
  });

});

describe('Healthcare: each person’s cover, from the projection', () => {
  const MIA = uuidFor(41, 2);
  const HSA = uuidFor(1, 10);
  const mia = (over: Partial<RetirementModelPerson> = {}): RetirementModelPerson =>
    person({ uuid: MIA, name: 'Mia', birth_date: '2010-03-01', relationship: 'child', retirement_age_months: null, annual_salary_cents: 0, ss_benefit_at_fra_cents: null, ...over });
  const render = (answer: RetirementModelAnswer, isScenario = false) =>
    renderWithProviders(
      <Theme>
        <RetirementHealthcare {...propsOf(answer)} isScenario={isScenario} />
      </Theme>,
    );

  it('shows each adult’s cover with its defaults, and saves the person’s own figures', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    render(answerOf());
    const adults = await screen.findByRole('region', { name: 'Adults' });
    // Sam is 56 today: the Marketplace benchmark at 56, then Medicare's national figures. Retiring
    // at 62 (May 2032) to 65 (May 2035): three years before Medicare.
    expect(within(adults).getByText(money(defaultPre65MonthlyCents(56)))).toBeInTheDocument();
    expect(within(adults).getByText(money(DEFAULT_MEDICARE_MONTHLY_CENTS))).toBeInTheDocument();
    expect(within(adults).getByText('3 years')).toBeInTheDocument();

    await userEvent.click(within(adults).getByRole('button', { name: 'Edit Sam’s healthcare' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sam’s healthcare in Our plan' });
    expect(within(dialog).getByLabelText('Marketplace premium before 65')).toHaveValue('');
    expect(within(dialog).getByText(/Empty: the benchmark silver premium for their age/)).toBeInTheDocument();
    const first = RETIREMENT_HEALTHCARE_SOURCES[0];
    expect(within(dialog).getByRole('link', { name: first.label })).toHaveAttribute('href', first.url);
    await userEvent.type(within(dialog).getByLabelText('Medicare from 65'), '500');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toMatchObject({
      healthcare_included: true,
      healthcare_pre65_monthly: null,
      healthcare_medicare_monthly: '500.00',
    });
    // Only the healthcare fields: the ages and Social Security stay as they are.
    expect(Object.keys(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body as object).sort()).toEqual([
      'healthcare_cover_until_age',
      'healthcare_included',
      'healthcare_medicare_monthly',
      'healthcare_pre65_monthly',
    ]);
  });

  it('saves healthcare when a stored retirement age has passed, as that part sends no ages', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    // Sam is 56 and the plan still says 55: the People part would refuse it; Healthcare doesn't send it.
    render(answerOf({}, [person({ retirement_age_months: 55 * 12 })]));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s healthcare' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Medicare from 65'), '500');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).not.toHaveProperty('retirement_age_months');
  });

  it('says a dependent past the age the plan covers is not covered, with no premium', async () => {
    serve();
    render(answerOf({}, [person({}), mia({ name: 'Pat', relationship: 'dependent', birth_date: '1949-01-01' })]));
    const children = await screen.findByRole('region', { name: 'Children and dependents' });
    const row = within(children).getByText('Pat').closest('tr') as HTMLElement;
    expect(within(row).getByText('Past the age')).toBeInTheDocument();
    expect(within(row).queryByText(/National, at/)).not.toBeInTheDocument();
  });

  it('leaves a person’s healthcare out of the plan with the switch', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    render(answerOf());
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s healthcare' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('switch', { name: /The plan buys their healthcare after work/ }));
    expect(within(dialog).queryByLabelText('Medicare from 65')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toMatchObject({ healthcare_included: false });
  });

  it('keeps a stored premium of a person left out when their People choices are saved', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    renderWithProviders(
      <Theme>
        <RetirementPeople {...propsOf(answerOf({}, [person({ healthcare: null })]))} />
      </Theme>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    const dialog = await screen.findByRole('region', { name: /^Sam in / });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    const body = server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body as object;
    for (const field of ['healthcare_included', 'healthcare_pre65_monthly', 'healthcare_medicare_monthly', 'ss_benefit_at_fra', 'ss_claim_age_months']) expect(body).not.toHaveProperty(field);
  });

  it('says a person the plan buys no healthcare for is covered another way', async () => {
    serve();
    render(answerOf({}, [person({ healthcare: null })]));
    const adults = await screen.findByRole('region', { name: 'Adults' });
    expect(within(adults).getByText('Covered another way')).toBeInTheDocument();
  });

  it('sends only the healthcare field changed in a scenario', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    render(answerOf(), true);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s healthcare' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Marketplace premium before 65'), '900');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this scenario' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toEqual({ healthcare_pre65_monthly: '900.00' });
  });

  it('shows a child’s cover from when the last adult retires to 26, with what the plan adds', async () => {
    serve();
    const answer = answerOf({}, [person({}), mia()]);
    render(answer);
    const children = await screen.findByRole('region', { name: 'Children and dependents' });
    const row = within(children).getByText('Mia').closest('tr') as HTMLElement;
    // Mia is 16 today: the national premium at 16. Sam retires May 2032; Mia turns 26 in March
    // 2036: 46 months, 3 years 10 months. The cost is the projection's own.
    expect(within(row).getByText(money(defaultPre65MonthlyCents(16)))).toBeInTheDocument();
    expect(within(row).getByText('26 if blank')).toBeInTheDocument();
    expect(within(row).getByText('3 years 10 months')).toBeInTheDocument();
    const added = projectRetirement(answer.model).years.flatMap((y) => y.healthcare_by_person).filter((p) => p.person_uuid === MIA);
    expect(added.reduce((sum, p) => sum + p.pre65_months, 0)).toBe(46);
    const cents = added.reduce((sum, p) => sum + p.pre65_cents, 0);
    expect(within(row).getByText(ledgerMoney(cents / 100, { wholeUnits: true }))).toBeInTheDocument();
  });

  it('saves a child’s cover-until age', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    render(answerOf({}, [person({}), mia()]));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Mia’s healthcare' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mia’s healthcare in Our plan' });
    expect(within(dialog).queryByLabelText('Medicare from 65')).not.toBeInTheDocument();
    expect(within(dialog).getByText('26 if blank, the ACA’s limit')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Covered until'), '25');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toMatchObject({ healthcare_cover_until_age: 25, healthcare_included: true });
  });

  it('refuses a cover-until age past 30', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    render(answerOf({}, [person({}), mia()]));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Mia’s healthcare' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Covered until'), '31');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    expect(await within(dialog).findByText('Covered until: a whole number from 0 to 30')).toBeInTheDocument();
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(0);
  });

  it('lists a child not in the plan, and adds them', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    render(answerOf({}, [person({}), mia({ in_plan: false, healthcare: null })]));
    const children = await screen.findByRole('region', { name: 'Children and dependents' });
    expect(within(children).getByText('Not in the plan')).toBeInTheDocument();
    await userEvent.click(within(children).getByRole('button', { name: 'Add Mia to the plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toEqual({ in_plan: true });
  });

  it('says the double count with its fix, links an HSA, and says what isn’t modelled', async () => {
    serve();
    const base = answerOf({ warnings: [{ code: 'HEALTHCARE_DOUBLE_COUNTED', account_uuid: null, message: 'Health insurance goes on after retirement too.' }] });
    const hsa = { ...base.model.accounts[0]!, uuid: HSA, name: 'Family HSA', tax_treatment: 'hsa' as const };
    render({ ...base, model: { ...base.model, accounts: [...base.model.accounts, hsa] } });
    expect(await screen.findByText('Healthcare may be counted twice')).toBeInTheDocument();
    expect(screen.getByText('Health insurance goes on after retirement too.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'End it on Spending →' })).toHaveAttribute('href', '/retirement?tab=spending');
    expect(screen.getByRole('link', { name: 'Family HSA' })).toHaveAttribute('href', `/accounts/${HSA}`);
    expect(screen.getByText(/Not modelled: the ACA premium tax credit/)).toHaveTextContent(/out-of-pocket costs.*IRMAA/);
  });

  it('puts the projection’s figures in the band, with the info icons’ numbers', async () => {
    serve();
    const answer = answerOf({}, [person({}), mia()]);
    render(answer);
    const band = await screen.findByRole('group', { name: 'Healthcare at a glance' });
    const projection = projectRetirement(answer.model);
    const pre65 = projection.years.flatMap((y) => y.healthcare_by_person).reduce((sum, p) => sum + p.pre65_cents, 0);
    expect(within(band).getByText(ledgerMoney(pre65 / 100, { wholeUnits: true }))).toBeInTheDocument();
    expect(within(band).getByText('3 years')).toBeInTheDocument();
    await userEvent.click(within(band).getByRole('button', { name: 'About all paid before Medicare' }));
    const tip = await screen.findByRole('dialog', { name: 'About all paid before Medicare' });
    expect(within(tip).getByText('Mia, 3 years 10 months')).toBeInTheDocument();
    expect(within(tip).getByText('Sam, 3 years')).toBeInTheDocument();
  });
});

describe('Spending: the basis, loans and one-offs', () => {
  it('says what the actual figures rest on and leave out', async () => {
    serve();
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf())} />
      </Theme>,
    );
    const note = (await screen.findByText('Spending basis')).closest('[role="status"], section, div') as HTMLElement;
    const text = note.parentElement?.textContent ?? '';
    expect(text).toContain('The actual figures average the 12 months from Nov 1, 2025 to Oct 31, 2026');
    expect(text).toContain(`7 transactions not yet reviewed (${money(31_250)})`);
    expect(text).toContain(`archived item (Old gym), ${money(4_000)} a month`);
    expect(text).toContain(`12 loan payments booked as transfers, ${money(30_000)} a month`);
    expect(text).toContain('Savings moves and transfer items aren’t spending');
  });

  it('lists the loans with what is owed, the payment and the payoff', async () => {
    serve();
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf())} />
      </Theme>,
    );
    const loans = await screen.findByRole('region', { name: 'Loans' });
    const mortgage = within(loans).getByRole('row', { name: /Mortgage/ });
    expect(mortgage).toHaveTextContent(money(18_000_000));
    expect(mortgage).toHaveTextContent(money(210_000));
    expect(mortgage).toHaveTextContent('Mar 2031');
    expect(within(loans).getByRole('row', { name: /Car loan/ })).toHaveTextContent('Not falling: set an end date');
  });

  it('marks the items: one-offs left out, a short history, a loan’s payoff, and a loan with no end', async () => {
    serve();
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf())} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Budget items in retirement' });
    expect(within(table).getByRole('row', { name: /Groceries/ })).toHaveTextContent('1 one-off month left out');
    const mortgage = within(table).getByRole('row', { name: /Mortgage payment/ });
    expect(mortgage).toHaveTextContent('Pays Mortgage: paid off Mar 2031');
    expect(mortgage).toHaveTextContent('Ends when Mortgage is paid off (Mar 2031)');
    const car = within(table).getByRole('row', { name: /Car payment/ });
    expect(car).toHaveTextContent('Short history: 5 months');
    expect(car).toHaveTextContent('Continues: Car loan’s end is unknown');
    // The prompt opens the item's fate.
    await userEvent.click(within(car).getByRole('button', { name: 'Set an end date for Car payment' }));
    expect(await screen.findByRole('dialog', { name: 'Car payment in retirement' })).toBeInTheDocument();
  });

  it('lists an item’s one-off months and counts them with the switch', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/spending/:budgetItemUuid': fail });
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf())} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Budget items in retirement' });
    await userEvent.click(within(table).getByRole('button', { name: 'Edit Groceries' }));
    const dialog = await screen.findByRole('dialog');
    const list = within(dialog).getByRole('list', { name: 'One-offs left out' });
    expect(list).toHaveTextContent(`Mar 2026: ${money(240_000)}`);
    expect(within(dialog).getByText(/With them it would be/)).toHaveTextContent(`${money(105_000)} a month`);
    await userEvent.click(within(dialog).getByRole('switch', { name: /Count the one-off months/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')[0]?.body).toMatchObject({ include_one_offs: true, milestone_account_uuid: null });
  });

  it('opens a loan’s item at its default, ending when the loan is paid off, and saves another loan', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/spending/:budgetItemUuid': fail });
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf())} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Budget items in retirement' });
    await userEvent.click(within(table).getByRole('button', { name: 'Edit Mortgage payment' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('combobox', { name: 'In retirement it' })).toHaveTextContent('Ends');
    expect(within(dialog).getByRole('combobox', { name: 'When' })).toHaveTextContent('When a loan is paid off');
    expect(within(dialog).getByRole('combobox', { name: 'Which loan' })).toHaveTextContent('Mortgage');
    expect(within(dialog).getByText(/Mortgage: paid off Mar 2031, at the pace/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Which loan' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Car loan' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')[0]?.body).toMatchObject({
      fate: 'ends',
      milestone_kind: 'loan_payoff',
      milestone_account_uuid: CAR_LOAN,
      milestone_person_id: null,
      milestone_age_years: null,
      milestone_date: null,
    });
  });

  it('refuses a milestone date it couldn’t read, and sends nothing', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/spending/:budgetItemUuid': fail });
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf())} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Budget items in retirement' });
    await userEvent.click(within(table).getByRole('button', { name: 'Edit Mortgage payment' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'When' }));
    await userEvent.click(await screen.findByRole('option', { name: 'On a date' }));
    const date = within(dialog).getByRole('textbox', { name: /^Date/ });
    await userEvent.type(date, '13/45/2030');
    await userEvent.tab();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Correct the date')).toBeInTheDocument();
    expect(server.calls('PUT /retirement/plans/:uuid/spending/:budgetItemUuid')).toHaveLength(0);
  });

  it('says a custom amount is in today’s dollars', async () => {
    serve();
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf())} />
      </Theme>,
    );
    await userEvent.click(within(await screen.findByRole('region', { name: 'Budget items in retirement' })).getByRole('button', { name: 'Edit Groceries' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Amount' }));
    await userEvent.click(await screen.findByRole('option', { name: /Custom/ }));
    expect(within(dialog).getByLabelText('Custom amount')).toBeInTheDocument();
  });

  it('reads a loan’s fate from the row or the default', () => {
    const liabilities = answerOf().liabilities;
    const mortgage = { row: null, loan_account_uuid: MORTGAGE };
    const car = { row: null, loan_account_uuid: CAR_LOAN };
    expect(loanEndUnset(mortgage, liabilities)).toBe(false);
    expect(loanEndUnset(car, liabilities)).toBe(true);
    // A row of its own that ends on a date isn't waiting on the loan.
    const dated = {
      row: {
        uuid: uuidFor(44, 1),
        budget_item_uuid: CAR_PAYMENT,
        fate: 'ends' as const,
        amount_basis: 'actual' as const,
        custom_monthly_amount: null,
        change_percent: null,
        milestone_kind: 'date' as const,
        milestone_person_id: null,
        milestone_age_years: null,
        milestone_date: '2029-01-01',
        milestone_account_uuid: null,
        inflation_class: 'general' as const,
        follows_curve: false,
        include_one_offs: false,
        overridden_fields: [],
        created_at: STAMP,
        updated_at: STAMP,
      },
      loan_account_uuid: CAR_LOAN,
    };
    expect(loanEndUnset(dated, liabilities)).toBe(false);
    expect(fateText(undefined, [], { row: null, loan_account_uuid: null }, liabilities)).toBe('Continues');
  });
});

describe('Spending: by category › subcategory, essential and optional', () => {
  const FOOD = uuidFor(36, 10);
  const GROCERIES_CATEGORY = uuidFor(36, 11);
  const HOUSING = uuidFor(36, 12);
  const DINING = uuidFor(42, 4);

  /**
   * Groceries in Food › Groceries (essential, goes on), Dining in Food itself (optional, halved at
   * retirement), the mortgage in Housing (essential, paid off in 2031, before Sam retires in May
   * 2032) and the car payment in no category (optional, goes on).
   */
  const grouped = (): RetirementModelAnswer => {
    const base = answerOf();
    return {
      ...base,
      model: {
        ...base.model,
        spending: [
          { budget_item_uuid: GROCERIES, name: 'Groceries', monthly_cents: 90_000, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false },
          { budget_item_uuid: DINING, name: 'Dining out', monthly_cents: 30_000, essential: false, fate: 'changes', change_percent: -50, milestone: null, inflation_class: 'general', follows_curve: false },
          { budget_item_uuid: MORTGAGE_PAYMENT, name: 'Mortgage payment', monthly_cents: 210_000, essential: true, fate: 'ends', change_percent: null, milestone: { kind: 'date', date: '2031-03-01' }, inflation_class: 'none', follows_curve: false },
          { budget_item_uuid: CAR_PAYMENT, name: 'Car payment', monthly_cents: 45_000, essential: false, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false },
        ],
      },
      // In the server's order, which the tab doesn't rely on: Uncategorized first here.
      spending: [
        spendingMeta({ budget_item_uuid: CAR_PAYMENT, name: 'Car payment', category_uuid: null, category_name: null, actual_monthly_cents: 45_000 }),
        spendingMeta({ budget_item_uuid: MORTGAGE_PAYMENT, name: 'Mortgage payment', category_uuid: HOUSING, category_name: 'Housing', actual_monthly_cents: 210_000 }),
        spendingMeta({ budget_item_uuid: GROCERIES, name: 'Groceries', category_uuid: GROCERIES_CATEGORY, category_name: 'Groceries', parent_category_uuid: FOOD, parent_category_name: 'Food' }),
        spendingMeta({ budget_item_uuid: DINING, name: 'Dining out', category_uuid: FOOD, category_name: 'Food', actual_monthly_cents: 30_000 }),
      ],
      liabilities: [],
    };
  };

  /** The table's row whose heading cell starts with `start`. */
  const rowOf = (table: HTMLElement, start: string): HTMLElement => {
    const head = within(table).getAllByRole('rowheader').find((cell) => (cell.textContent ?? '').startsWith(start));
    if (!head) throw new Error(`no row starts with ${start}`);
    return head.closest('tr') as HTMLElement;
  };

  const renderGrouped = async () => {
    serve();
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(grouped())} />
      </Theme>,
    );
    return screen.findByRole('region', { name: 'Budget items in retirement' });
  };

  it('groups the items by category, then subcategory, Uncategorized last, with subtotals today and at retirement', async () => {
    const table = await renderGrouped();
    const heads = within(table).getAllByRole('rowheader').map((cell) => cell.textContent ?? '');
    const at = (start: string) => heads.findIndex((text) => text.startsWith(start));
    // Food (Dining in it directly, then Food › Groceries and its item), Housing, Uncategorized, the total.
    expect([at('Food 2 items'), at('Dining out'), at('Food › Groceries'), at('Groceries'), at('Housing'), at('Mortgage payment'), at('Uncategorized'), at('Car payment'), at('All items')]).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);

    const food = rowOf(table, 'Food 2 items');
    // Today 900 + 300; at retirement 900 + 150 (Dining halved).
    expect(food).toHaveTextContent(money(120_000));
    expect(food).toHaveTextContent(money(105_000));
    expect(food).toHaveTextContent(`Essential ${money(90_000)} → ${money(90_000)}`);
    expect(food).toHaveTextContent(`Optional ${money(30_000)} → ${money(15_000)}`);
    expect(rowOf(table, 'Food › Groceries')).toHaveTextContent(`Essential ${money(90_000)} → ${money(90_000)}`);
    // The mortgage is paid off before the household retires: nothing then.
    const housing = rowOf(table, 'Housing 1 item');
    expect(housing).toHaveTextContent(`Essential ${money(210_000)} → ${money(0)}`);
    expect(rowOf(table, 'Mortgage payment')).toHaveTextContent('Not spent then');
    expect(rowOf(table, 'Dining out')).toHaveTextContent('Less than today');
    expect(rowOf(table, 'Uncategorized 1 item')).toHaveTextContent(`Optional ${money(45_000)} → ${money(45_000)}`);

    const total = rowOf(table, 'All items');
    expect(total).toHaveTextContent(money(375_000));
    expect(total).toHaveTextContent(money(150_000));
    expect(total).toHaveTextContent(`Essential ${money(300_000)} → ${money(90_000)}`);
    expect(total).toHaveTextContent(`Optional ${money(75_000)} → ${money(60_000)}`);
  });

  it('marks each item essential or optional', async () => {
    const table = await renderGrouped();
    expect(within(rowOf(table, 'Groceries')).getByText('Essential')).toBeInTheDocument();
    expect(within(rowOf(table, 'Car payment')).getByText('Optional')).toBeInTheDocument();
  });

  it('selects a category’s items, or a subcategory’s, for the bulk fate', async () => {
    const table = await renderGrouped();
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item in Food' }));
    expect(within(table).getByText('2 selected')).toBeInTheDocument();
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item in Food' }));
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Select every item in Food › Groceries' }));
    expect(within(table).getByText('1 selected')).toBeInTheDocument();
    await userEvent.click(within(table).getByRole('button', { name: 'Set fate…' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Groceries');
  });

  it('leaves out the At retirement column when no one in the plan works', async () => {
    serve();
    const answer = grouped();
    const idle = { ...answer, model: { ...answer.model, people: answer.model.people.map((p) => ({ ...p, retirement_age_months: null })) } };
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(idle)} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Budget items in retirement' });
    expect(within(table).queryByRole('columnheader', { name: 'At retirement' })).toBeNull();
    expect(rowOf(table, 'Food 2 items')).toHaveTextContent(`Optional ${money(30_000)}`);
  });
});

describe('Accounts: contributions by percent and the employer match', () => {
  it('shows a percent contribution and a match, and switches to an amount, clearing the percent', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts/:accountUuid': fail });
    renderWithProviders(
      <Theme>
        <RetirementAccounts {...propsOf(answerOf())} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Accounts in Our plan' });
    const row = within(table).getByRole('row', { name: /Work 401\(k\)/ });
    expect(row).toHaveTextContent('10% of salary');
    expect(row).toHaveTextContent('Match 50% up to 6%');
    await userEvent.click(within(row).getByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Your deferrals')).toHaveValue('10');
    expect(within(dialog).getByText(/salary, within the IRS limits/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Employer match')).toHaveValue('50');
    expect(within(dialog).getByLabelText('Match up to')).toHaveValue('6');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'You add' }));
    await userEvent.click(await screen.findByRole('option', { name: 'An amount a year' }));
    await userEvent.type(within(dialog).getByLabelText('Pre-tax deferrals'), '23000');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')[0]?.body).toMatchObject({
      annual_contribution: '23000.00',
      contribution_percent: null,
      employer_match_percent: '50',
      employer_match_limit_percent: '6',
    });
  });

  it('refuses a match with only one of its two figures', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts/:accountUuid': fail });
    renderWithProviders(
      <Theme>
        <RetirementAccounts {...propsOf(answerOf())} />
      </Theme>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.clear(within(dialog).getByLabelText('Match up to'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    expect(await within(dialog).findByText(/Give both: the match’s percent and the salary percent/)).toBeInTheDocument();
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(0);
  });

  it('sends a percent with no amount, and an amount with no percent', () => {
    const form = createDefaultRetirementAccountForm();
    expect(settingsBody({ ...form, contribution_kind: 'percent', contribution_percent: '8', annual_contribution: 5000 }, false, false)).toMatchObject({
      annual_contribution: '0.00',
      contribution_percent: '8',
      employer_match_percent: null,
      employer_match_limit_percent: null,
    });
    expect(settingsBody({ ...form, contribution_kind: 'amount', contribution_percent: '8', annual_contribution: 5000 }, false, false)).toMatchObject({
      annual_contribution: '5000.00',
      contribution_percent: null,
    });
  });

  it('reads a mixed account’s deferrals as pre-tax and Roth amounts, and sends them as an amount and its split', () => {
    // A split with after-tax money in it: the two amounts take all of it; with neither part, all of it is pre-tax.
    expect(deferralAmounts(1_000_000, { traditional: 0.8, roth: 0.1, taxable: 0.1 })).toEqual({ pretax: 888_889, roth: 111_111 });
    expect(deferralAmounts(2_000_000, { taxable: 1 })).toEqual({ pretax: 2_000_000, roth: 0 });
    // Amounts as a split (6 decimals, a contribution split's rule) and back, to the cent.
    for (const [pretax, roth] of [
      [2_350_000, 900_000],
      [2_212_001, 1_037_999],
      [1, 2_999_999],
    ] as const) {
      const split = splitOfDeferrals(pretax, roth)!;
      expect(taxSplitProblem(split, 'contribution')).toBeNull();
      expect(deferralAmounts(pretax + roth, splitFractions(split))).toEqual({ pretax, roth });
    }
    expect(splitOfDeferrals(2_350_000, 900_000)).toEqual({ traditional: 72.307692, roth: 27.692308 });
    expect(splitOfDeferrals(3_250_000, 0)).toEqual({ traditional: 100 });
    expect(splitOfDeferrals(0, 0)).toBeNull();
    const form = { ...createDefaultRetirementAccountForm(), pretax_contribution: 22_120.01, roth_contribution: 10_379.99, annual_after_tax_contribution: 40_300 };
    expect(settingsBody(form, true, true)).toMatchObject({
      annual_contribution: '32500.00',
      contribution_split: { traditional: 68.061569, roth: 31.938431 },
      annual_after_tax_contribution: '40300.00',
      after_tax_to_roth: true,
    });
    // An IRA takes no after-tax money: none is sent.
    expect(settingsBody(form, false, false)).not.toHaveProperty('annual_after_tax_contribution');
  });

  /** The account's dialog for a mixed 401(k) of $20,000 a year, split as `split` (its row's own; null: like the balance). */
  const mixedDialog = async (split: TaxSplit | null, isScenario = false) => {
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts/:accountUuid': fail });
    const base = answerOf();
    const answer: RetirementModelAnswer = {
      ...base,
      model: { ...base.model, accounts: base.model.accounts.map((a) => ({ ...a, tax_treatment: 'mixed' as const, tax_split: { traditional: 0.8, roth: 0.1, taxable: 0.1 }, contribution_percent: null })) },
      accounts: base.accounts.map((meta) => ({
        ...meta,
        tax_treatment: 'mixed' as const,
        settings: meta.settings && { ...meta.settings, annual_contribution: '20000.00', contribution_percent: null, contribution_split: split },
      })),
    };
    renderWithProviders(
      <Theme>
        <RetirementAccounts {...propsOf(answer)} isScenario={isScenario} />
      </Theme>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    const sent = async () => {
      await userEvent.click(within(dialog).getByRole('button', { name: isScenario ? 'Save for this scenario' : 'Save for this plan' }));
      await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(1));
      return server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')[0]?.body;
    };
    return { dialog, sent };
  };

  it.each([
    ['like the balance', null],
    ['of neither pre-tax nor Roth', { taxable: 100 }],
  ])('keeps a mixed account’s deferrals and split %s when they are left as they were', async (_what, split) => {
    const { dialog, sent } = await mixedDialog(split);
    // With neither part, all of it shows as pre-tax: the two amounts are the deferrals.
    if (split) expect((within(dialog).getByLabelText('Pre-tax deferrals') as HTMLInputElement).value).toMatch(/^\$?20,000(\.00)?$/);
    const expected = within(dialog).getByLabelText(/Expected return/);
    await userEvent.clear(expected);
    await userEvent.type(expected, '6');
    expect(await sent()).toMatchObject({ annual_contribution: '20000.00', contribution_split: split, expected_return_percent: '6' });
  });

  it('sends a scenario’s changed deferrals with their split, even in the same proportion', async () => {
    const { dialog, sent } = await mixedDialog(null, true);
    // Like the balance: 8/9 pre-tax and 1/9 Roth of $20,000, doubled.
    for (const [label, amount] of [
      ['Pre-tax deferrals', '35555.56'],
      ['Roth deferrals', '4444.44'],
    ] as const) {
      const field = within(dialog).getByLabelText(label);
      await userEvent.clear(field);
      await userEvent.type(field, amount);
    }
    expect(await sent()).toEqual({ annual_contribution: '40000.00', contribution_split: { traditional: 88.8889, roth: 11.1111 } });
  });

  it('shows a mixed 401(k)’s deferrals as pre-tax and Roth amounts, and fills them from a year of paychecks', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts/:accountUuid': fail });
    const base = answerOf({
      paycheck_hints: [
        {
          person_uuid: SAM,
          last_pay_date: '2026-11-13',
          jobs: [],
          earnings: { window_start: '2025-11-18', window_end: '2026-11-17', annual_cents: null, regular_annual_cents: 0, irregular_cents: 0, unavailable: 'not_paid_recently' },
          deferrals: null,
          premiums: null,
          contributions_by_year: [{ year: 2026, through: '2026-11-13', pretax_cents: 2_212_001, roth_cents: 1_037_999, after_tax_cents: 4_030_000 }],
        },
      ],
    });
    const answer: RetirementModelAnswer = {
      ...base,
      model: { ...base.model, accounts: base.model.accounts.map((a) => ({ ...a, tax_treatment: 'mixed' as const, tax_split: { traditional: 0.9221, roth: 0.0779 }, contribution_percent: null })) },
      accounts: base.accounts.map((meta) => ({
        ...meta,
        tax_treatment: 'mixed' as const,
        settings: meta.settings && { ...meta.settings, annual_contribution: '70000.00', contribution_percent: null },
      })),
    };
    renderWithProviders(
      <Theme>
        <RetirementAccounts {...propsOf(answer)} />
      </Theme>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    // $70,000 split like the balance: 92.21% pre-tax, 7.79% Roth.
    expect((within(dialog).getByLabelText('Pre-tax deferrals') as HTMLInputElement).value).toMatch(/^\$?64,547(\.00)?$/);
    expect((within(dialog).getByLabelText('Roth deferrals') as HTMLInputElement).value).toMatch(/^\$?5,453(\.00)?$/);
    expect(within(dialog).queryByText('Your contributions are split like the balance')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use 2026’s paychecks' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')[0]?.body).toMatchObject({
      annual_contribution: '32500.00',
      contribution_split: { traditional: 68.061569, roth: 31.938431 },
      annual_after_tax_contribution: '40300.00',
    });
  });
});

describe('Assumptions: Social Security’s switch and the return set’s source', () => {
  it('turns Social Security off, says the return set’s source, and leaves the trust-fund cut to the Social Security tab', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid': fail });
    renderWithProviders(
      <Theme>
        <RetirementAssumptions {...propsOf(answerOf())} />
      </Theme>,
    );
    const set = RETIREMENT_RETURN_SETS[DEFAULT_RETIREMENT_SETTINGS.return_set as keyof typeof RETIREMENT_RETURN_SETS];
    expect(screen.getAllByText((_, el) => el?.tagName !== 'LI' && (el?.textContent ?? '').startsWith(`${set.label}. ${set.source_note}`)).length).toBeGreaterThan(0);
    const toggle = screen.getByRole('switch', { name: /Pay Social Security/ });
    expect(screen.getByText(/A household outside the US system turns this off/)).toBeInTheDocument();
    // The trust-fund allowance is tried and saved on the Social Security tab now.
    expect(screen.queryByRole('switch', { name: /trust fund/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Social Security →' })).toHaveAttribute('href', '/retirement?tab=social-security');
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: 'Save assumptions' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    expect((server.calls('PUT /retirement/plans/:uuid')[0]?.body as { settings: { social_security_enabled: boolean } }).settings.social_security_enabled).toBe(false);
  });
});

describe('Social Security: Try it', () => {
  /** A plan person's row as the route answers it, with what was sent. */
  const personRow = (req: { params: Record<string, string>; body: unknown }) => ({
    uuid: uuidFor(43, 1),
    person_uuid: req.params['personUuid'],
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
  const renderSs = () =>
    renderWithProviders(
      <Theme>
        <RetirementSocialSecurity {...propsOf(answerOf())} />
      </Theme>,
    );

  it('marks the plan’s claim age, and saves nothing while choices are tried', async () => {
    const server = serve();
    renderSs();
    const choices = await screen.findByRole('radiogroup', { name: 'Sam claims at' });
    // The plan's 67 is chosen, with the gold dot's words for a screen reader.
    expect(within(choices).getByRole('radio', { name: /67 \(the plan’s\)/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Apply to this plan' })).toBeDisabled();
    await userEvent.click(within(choices).getByRole('radio', { name: /^70/ }));
    expect(within(choices).getByRole('radio', { name: /^70/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Apply to this plan' })).toBeEnabled();
    // The check at 70 against the plan's at 67: 124% of the full benefit.
    expect(screen.getByText('Sam’s check at 70')).toBeInTheDocument();
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(0);
    expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(0);
    // Back to the plan's choices undoes it.
    await userEvent.click(screen.getByRole('button', { name: 'Back to the plan’s choices' }));
    expect(within(choices).getByRole('radio', { name: /67 \(the plan’s\)/ })).toBeChecked();
  });

  it('applies the tried claim age and cut to the plan, each through its own route', async () => {
    const server = serve({
      'PUT /retirement/plans/:uuid/people/:personUuid': personRow,
      'PUT /retirement/plans/:uuid': () => plan,
    });
    renderSs();
    await userEvent.click(within(await screen.findByRole('radiogroup', { name: 'Sam claims at' })).getByRole('radio', { name: /^70/ }));
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Trust fund allowance' })).getByRole('radio', { name: /^No cut/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply to this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toEqual({ ss_claim_age_months: 840 });
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid')).toHaveLength(1));
    const sent = server.calls('PUT /retirement/plans/:uuid')[0]?.body as { settings: { ss_cut: { enabled: boolean } } };
    expect(sent.settings.ss_cut.enabled).toBe(false);
  });

  it('saves the tried choices as a new scenario of the base, named by what they change', async () => {
    const scenario = { ...plan, uuid: uuidFor(40, 2), name: 'Sam claims at 70', parent_plan_uuid: PLAN };
    const server = serve({
      'POST /retirement/plans': () => scenario,
      'PUT /retirement/plans/:uuid/people/:personUuid': personRow,
    });
    renderSs();
    await userEvent.click(within(await screen.findByRole('radiogroup', { name: 'Sam claims at' })).getByRole('radio', { name: /^70/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save as a scenario' }));
    await waitFor(() => expect(server.calls('POST /retirement/plans')).toHaveLength(1));
    expect(server.calls('POST /retirement/plans')[0]?.body).toEqual({ name: 'Sam claims at 70', parent_plan_uuid: PLAN });
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.path).toContain(scenario.uuid);
  });

  it('shows plan holds for each claim age from the grid’s worker, the plan’s and the best marked, and a cell tries its age', async () => {
    serve();
    renderSs();
    const grid = claimAgeGrid(answerOf().model, { paths: TEST_SIMULATION_PATHS });
    if (!grid?.best) throw new Error('The model has no claim-age grid with a best cell');
    const table = await screen.findByRole('region', { name: /^Plan holds, by claim ages/ });
    // One row a claim age (62, 64, 67, 70), with the grid's share of markets and its marks.
    const cells = within(table).getAllByRole('button', { name: /^Try / });
    expect(cells.map((cell) => cell.getAttribute('aria-label'))).toEqual(grid.ages[0].map((_, row) => claimCellName(grid, row, 0)));
    expect(within(table).getByRole('button', { name: /^Try Sam at 67: .* · plan/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(table).getByRole('button', { name: / · best$/ })).toBeInTheDocument();
    // A cell tries its age above, and nothing is saved.
    await userEvent.click(within(table).getByRole('button', { name: /^Try Sam at 62:/ }));
    expect(within(screen.getByRole('radiogroup', { name: 'Sam claims at' })).getByRole('radio', { name: /^62/ })).toBeChecked();
    expect(within(table).getByRole('button', { name: /^Try Sam at 62:/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Apply to this plan' })).toBeEnabled();
  });

  it('shows the claiming suggestions from the optimizer’s worker: the best claim age and the search', async () => {
    serve();
    renderSs();
    const claiming = optimizeClaiming(answerOf().model, { work_budget: TEST_CLAIMING_WORK_BUDGET });
    const { best, current } = claiming;
    if (!best || !current) throw new Error('The model has no claiming suggestion');
    const suggestions = await screen.findByRole('group', { name: 'Claim age suggestions' });
    expect(suggestions).toHaveTextContent(claimingSummary(best, claiming.people, current.monthly_spending_cents));
    // One person's search fits its budget whole.
    expect(claiming.complete).toBe(true);
    expect(suggestions).toHaveTextContent(`Worked out over ${claiming.tries} claim-age plans. It reads`);
  });
});

describe('Paycheck hints: what the paychecks say, beside the plan’s figures', () => {
  const job = (over: Partial<RetirementPaycheckJob> = {}): RetirementPaycheckJob => ({
    employer: { uuid: uuidFor(44, 1), name: 'Acme Corp' },
    last_pay_date: '2026-11-13',
    regular_paydays: 26,
    paychecks_a_year: 26,
    current: true,
    regular_per_payday_cents: 365_000,
    regular_annual_cents: 9_490_000,
    irregular_cents: 310_000,
    premiums_monthly_cents: 25_000,
    ...over,
  });
  const hintOf = (over: Partial<RetirementPaycheckHint> = {}): RetirementPaycheckHint => ({
    person_uuid: SAM,
    last_pay_date: '2026-11-13',
    jobs: [job()],
    earnings: { window_start: '2025-11-18', window_end: TODAY, annual_cents: 9_800_000, regular_annual_cents: 9_490_000, irregular_cents: 310_000, unavailable: null },
    deferrals: { year: 2026, total_cents: 1_200_000, roth_cents: 200_000, after_tax_cents: 0, limit_cents: 3_250_000, catch_up_cents: 800_000, limit_year: 2026, employer_match_cents: 300_000 },
    contributions_by_year: [],
    premiums: {
      monthly_cents: 25_000,
      by_category: [
        { uuid: uuidFor(45, 1), name: 'Medical', monthly_cents: 21_000 },
        { uuid: uuidFor(45, 2), name: 'Dental', monthly_cents: 3_000 },
        { uuid: uuidFor(45, 3), name: 'Vision', monthly_cents: 1_000 },
      ],
    },
    ...over,
  });
  const whole = (cents: number) => ledgerMoney(cents / 100, { wholeUnits: true });
  const noteOf = (title: string) => screen.getByText(title).closest('[role="note"]') as HTMLElement;
  const openPeople = async (hints: RetirementPaycheckHint[]) => {
    const view = renderWithProviders(
      <Theme>
        <RetirementPeople {...propsOf(answerOf({ paycheck_hints: hints }))} />
      </Theme>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Sam’s plan' }));
    return { view, form: await screen.findByRole('region', { name: /^Sam in / }) };
  };

  it('People: says beside the salary what the paychecks come to a year now, and how; Use this puts it in the salary, as of the last paycheck', async () => {
    const server = serve({ 'PUT /retirement/plans/:uuid/people/:personUuid': fail });
    const { form } = await openPeople([hintOf()]);
    const note = within(form).getByText(`From paychecks: ${whole(9_800_000)} a year`).closest('[role="note"]') as HTMLElement;
    expect(note).toHaveTextContent(`Pay now, a year: Acme Corp: ${money(365_000)} a payday, every two weeks; ${whole(310_000)} of bonuses and commissions in the last 12 months, once.`);
    expect(note).toHaveTextContent('Use this puts it in the salary, as of the last paycheck (Nov 13, 2026).');
    await userEvent.click(within(note).getByRole('button', { name: 'Use this' }));
    // In the form, and nothing more to use.
    expect(within(note).getByRole('button', { name: 'Use this' })).toBeDisabled();
    await userEvent.click(within(form).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')[0]?.body).toMatchObject({ annual_salary: '98000.00', salary_as_of: '2026-11-13' });
  });

  it('People: names the jobs left out of a year’s pay, and why', async () => {
    serve();
    const hint = hintOf({
      jobs: [
        job({ employer: { uuid: uuidFor(44, 2), name: 'Beta LLC' }, last_pay_date: '2026-11-13', regular_paydays: 1, paychecks_a_year: null, regular_per_payday_cents: 150_000, regular_annual_cents: null, irregular_cents: 0, premiums_monthly_cents: null }),
        job({ last_pay_date: '2026-11-06', regular_per_payday_cents: 250_000, regular_annual_cents: 6_500_000, irregular_cents: 0 }),
        job({ employer: { uuid: uuidFor(44, 3), name: 'Old Co' }, last_pay_date: '2026-03-06', current: false, regular_annual_cents: 5_200_000, irregular_cents: 0, premiums_monthly_cents: null }),
      ],
      earnings: { window_start: '2025-11-18', window_end: TODAY, annual_cents: 6_500_000, regular_annual_cents: 6_500_000, irregular_cents: 0, unavailable: null },
    });
    await openPeople([hint]);
    expect(noteOf(`From paychecks: ${whole(6_500_000)} a year`)).toHaveTextContent(
      `Pay now, a year: Beta LLC: one paycheck so far, not counted yet; Acme Corp: ${money(250_000)} a payday, every two weeks; Old Co: last paid Mar 6, 2026, not counted.`,
    );
  });

  it.each([
    ['one paycheck so far', 'one_paycheck' as const, 'One paycheck so far: how often it pays isn’t known yet.'],
    ['no recent paycheck', 'not_paid_recently' as const, 'No recent paycheck: the last was on Nov 13, 2026.'],
    ['only bonuses', 'no_regular_pay' as const, 'Only bonuses or commissions so far, with no regular pay to run on.'],
  ])('People: without a year of pay (%s), says why and offers nothing to use', async (_what, unavailable, text) => {
    serve();
    await openPeople([hintOf({ earnings: { window_start: '2025-11-18', window_end: TODAY, annual_cents: null, regular_annual_cents: 0, irregular_cents: 0, unavailable } })]);
    const note = noteOf('From paychecks: no year of pay yet');
    expect(note).toHaveTextContent(text);
    expect(within(note).queryByRole('button', { name: 'Use this' })).not.toBeInTheDocument();
  });

  it('Accounts: on a workplace plan of the person’s, this year’s deferrals against the limit and the match', async () => {
    serve();
    renderWithProviders(
      <Theme>
        <RetirementAccounts {...propsOf(answerOf({ paycheck_hints: [hintOf()] }))} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Accounts in Our plan' });
    const row = within(table).getByRole('row', { name: /Work 401\(k\)/ });
    expect(row).toHaveTextContent(`From paychecks, 2026: ${whole(1_200_000)} of ${whole(3_250_000)}`);
    expect(row).toHaveTextContent(`From paychecks, 2026: ${whole(300_000)} match`);
    await userEvent.click(within(row).getByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    const note = within(dialog).getByText('From Sam’s paychecks').closest('[role="note"]') as HTMLElement;
    expect(note).toHaveTextContent(
      `Deferrals in 2026 so far ${whole(1_200_000)} of ${whole(3_250_000)} (2026’s limit, with the ${whole(800_000)} catch-up), ${whole(200_000)} of it Roth; the employer’s match ${whole(300_000)}.`,
    );
  });

  it('Accounts: puts a year of paychecks in a 401(k)’s deferrals and after-tax money, converted to Roth', async () => {
    // The answer only records the request (a failed save keeps the dialog open).
    const server = serve({ 'PUT /retirement/plans/:uuid/accounts/:accountUuid': fail });
    const years = [
      { year: 2025, through: '2025-12-19', pretax_cents: 2_000_000, roth_cents: 350_000, after_tax_cents: 3_800_000 },
      { year: 2026, through: '2026-11-13', pretax_cents: 2_212_001, roth_cents: 1_037_999, after_tax_cents: 4_030_000 },
    ];
    const hint = hintOf({ deferrals: { ...hintOf().deferrals!, after_tax_cents: 4_030_000 }, contributions_by_year: years });
    renderWithProviders(
      <Theme>
        <RetirementAccounts {...propsOf(answerOf({ paycheck_hints: [hint] }))} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Accounts in Our plan' });
    const row = within(table).getByRole('row', { name: /Work 401\(k\)/ });
    expect(row).toHaveTextContent(`From paychecks, 2026: ${whole(1_200_000)} of ${whole(3_250_000)}, ${whole(4_030_000)} after tax`);
    await userEvent.click(within(row).getByRole('button', { name: 'Edit Work 401(k)' }));
    const dialog = await screen.findByRole('dialog');
    const note = within(dialog).getByText('From Sam’s paychecks').closest('[role="note"]') as HTMLElement;
    // This year's after-tax money once, in the year's line by source.
    expect(note).not.toHaveTextContent('which the deferral limit');
    expect(note).toHaveTextContent(`2025: pre-tax ${whole(2_000_000)}, Roth ${whole(350_000)}, after-tax ${whole(3_800_000)}`);
    expect(note).toHaveTextContent(`2026 to Nov 13, 2026: pre-tax ${whole(2_212_001)}, Roth ${whole(1_037_999)}, after-tax ${whole(4_030_000)}`);
    await userEvent.click(within(note).getByRole('button', { name: 'Use 2026’s paychecks' }));
    // A traditional 401(k): one deferrals figure, pre-tax and Roth together.
    expect((within(dialog).getByLabelText('Pre-tax deferrals') as HTMLInputElement).value).toMatch(/^\$?32,500(\.00)?$/);
    expect((within(dialog).getByLabelText('After-tax contributions') as HTMLInputElement).value).toMatch(/^\$?40,300(\.00)?$/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save for this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')).toHaveLength(1));
    expect(server.calls('PUT /retirement/plans/:uuid/accounts/:accountUuid')[0]?.body).toMatchObject({
      annual_contribution: '32500.00',
      contribution_percent: null,
      annual_after_tax_contribution: '40300.00',
      after_tax_to_roth: true,
    });
  });

  it.each([
    ['an IRA', 'Traditional IRA', hintOf()],
    ['a 457(b), under a limit of its own', '457(b)', hintOf()],
    ['a workplace plan of someone not paid this year', '401k', hintOf({ deferrals: null })],
  ])('Accounts: no hint on %s', async (_what, subtype, hint) => {
    serve();
    const base = answerOf({ paycheck_hints: [hint] });
    const answer = { ...base, accounts: base.accounts.map((meta) => ({ ...meta, subtype })) };
    renderWithProviders(
      <Theme>
        <RetirementAccounts {...propsOf(answer)} />
      </Theme>,
    );
    const table = await screen.findByRole('region', { name: 'Accounts in Our plan' });
    expect(within(table).queryByText(/From paychecks/)).not.toBeInTheDocument();
  });

  it('Healthcare: what each adult pays now in premiums a month, from their paychecks', async () => {
    serve();
    const { unmount } = renderWithProviders(
      <Theme>
        <RetirementHealthcare {...propsOf(answerOf({ paycheck_hints: [hintOf()] }))} />
      </Theme>,
    );
    const adults = await screen.findByRole('region', { name: 'Adults' });
    expect(within(adults).getByRole('columnheader', { name: 'Premiums now' })).toBeInTheDocument();
    expect(adults).toHaveTextContent(
      'Premiums now: what their current jobs take for the paycheck categories that count as a health premium, a payday’s (the middle of the last three that took any) at how often those paydays come.',
    );
    const row = within(adults).getByText('Sam').closest('tr') as HTMLElement;
    expect(within(row).getByText(money(25_000))).toBeInTheDocument();
    // Each premium category of the ledger's, by its own name.
    for (const [name, cents] of [['Medical', 21_000], ['Dental', 3_000], ['Vision', 1_000]] as const) expect(within(row).getByText(`${name} ${money(cents)}`)).toBeInTheDocument();
    expect(within(row).getByText('From paychecks, at their pay now')).toBeInTheDocument();
    unmount();

    // One premium category only: the figure says it all.
    const single = renderWithProviders(
      <Theme>
        <RetirementHealthcare {...propsOf(answerOf({ paycheck_hints: [hintOf({ premiums: { monthly_cents: 25_000, by_category: [{ uuid: uuidFor(45, 1), name: 'Kaiser HMO', monthly_cents: 25_000 }] } })] }))} />
      </Theme>,
    );
    const one = (within(await screen.findByRole('region', { name: 'Adults' })).getByText('Sam').closest('tr') as HTMLElement);
    expect(within(one).queryByText(/^Kaiser HMO/)).toBeNull();
    single.unmount();
    // No paychecks, or no premiums taken now: no column.
    for (const hints of [[], [hintOf({ premiums: null })]]) {
      const again = renderWithProviders(
        <Theme>
          <RetirementHealthcare {...propsOf(answerOf({ paycheck_hints: hints }))} />
        </Theme>,
      );
      const without = await screen.findByRole('region', { name: 'Adults' });
      expect(within(without).queryByRole('columnheader', { name: 'Premiums now' })).not.toBeInTheDocument();
      again.unmount();
    }
  });

  it('Spending: pay now from paychecks as the salary hint, with the budget’s take-home income beside it', async () => {
    serve();
    const income = [
      { budget_item_uuid: uuidFor(42, 9), name: 'Pay', actual_monthly_cents: 650_000, history_months: 12, planned_monthly_cents: 650_000 },
      { budget_item_uuid: uuidFor(42, 10), name: 'Side work', actual_monthly_cents: 40_000, history_months: 12, planned_monthly_cents: 40_000 },
    ];
    const twoJobs = hintOf({ jobs: [job(), job({ employer: { uuid: uuidFor(44, 2), name: 'Beta LLC' }, paychecks_a_year: 12, regular_annual_cents: 1_200_000 })] });
    const { unmount } = renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf({ paycheck_hints: [twoJobs], income_items: income }))} />
      </Theme>,
    );
    const note = noteOf('Pay from paychecks');
    expect(note).toHaveTextContent(`Sam ${whole(9_800_000)} a year (Acme Corp every two weeks and Beta LLC monthly, with ${whole(310_000)} of bonuses and commissions once)`);
    // Each income item still named: one earner's paychecks don't say the other's pay.
    expect(note).toHaveTextContent(`The budget’s income is take-home pay: Pay ${money(650_000)} a month; Side work ${money(40_000)} a month.`);
    expect(screen.queryByText('Income in the budget')).not.toBeInTheDocument();
    unmount();
    // Without a year of pay from paychecks: the budget's income, as before.
    renderWithProviders(
      <Theme>
        <RetirementSpending {...propsOf(answerOf({ income_items: income, paycheck_hints: [hintOf({ earnings: { window_start: '2025-11-18', window_end: TODAY, annual_cents: null, regular_annual_cents: 0, irregular_cents: 0, unavailable: 'one_paycheck' } })] }))} />
      </Theme>,
    );
    expect(noteOf('Income in the budget')).toHaveTextContent(`Pay ${money(650_000)} a month`);
    expect(screen.queryByText('Pay from paychecks')).not.toBeInTheDocument();
  });
});
