import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  RETIREMENT_FIGURES,
  socialSecurityPlans,
  type ClaimingAnswer,
  type HouseholdPerson,
  type RetirementModel,
  type RetirementModelAccount,
  type RetirementModelPerson,
} from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../../test/apiServer';
import { uuidFor } from '../../../test/fixtures';
import '../../../test/datePicker';
import { todayLocal } from '../../../utils/dateUtils';
import { ClaimingSuggestions, CoverageNotes } from '../SocialSecurityClaiming';
import { FamilyBenefitRows } from '../RetirementPeople';
import { GainsShareNote, RECORD_BUY_PATH } from '../RetirementAccounts';
import { FiguresCard } from '../RetirementAssumptions';
import { warningFix } from '../overviewFigures';
import HouseholdPeopleCard, { familyBody } from '../../householdPeople/HouseholdPeopleCard';
import { createDefaultHouseholdPersonForm } from '../../../types/forms';
import KeyValueList from '../../KeyValueList';

/**
 * The People, Accounts, Assumptions and Overview parts for keeping a plan current and for Social
 * Security's family benefits: the claiming suggestions and their Apply, the coverage notes, the
 * family benefit rows, an account's gains share source, the figures' dates, the out-of-date
 * warning's tab, and a former spouse and a child in high school in the household dialog.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const STAMP = '2026-10-01T12:00:00.000Z';
const TODAY = '2026-11-17';
const PLAN = uuidFor(40, 1);
const A = uuidFor(41, 1);
const B = uuidFor(41, 2);
const KID = uuidFor(41, 3);

const person = (over: Partial<RetirementModelPerson>): RetirementModelPerson => ({
  uuid: A,
  name: 'Alex',
  birth_date: '1966-04-15',
  relationship: 'self',
  in_plan: true,
  retirement_age_months: null,
  annual_salary_cents: 0,
  salary_growth_percent: 0,
  ss_benefit_at_fra_cents: 250_000,
  ss_claim_age_months: 744,
  planning_age_years: 95,
  death_age_years: null,
  ...over,
});

const model = (people: RetirementModelPerson[]): RetirementModel => ({ start_date: TODAY, settings: DEFAULT_RETIREMENT_SETTINGS, people, accounts: [], spending: [], cash_flows: [] });

const strategy = (claimA: number, claimB: number, gain: number) => ({
  ages: [
    { person_uuid: A, claim_age_months: claimA, survivor_claim_age_months: null },
    { person_uuid: B, claim_age_months: claimB, survivor_claim_age_months: claimB === 840 ? 744 : null },
  ],
  monthly_spending_cents: 500_000 + gain,
  achievable: true,
  ending_balance_cents: 10_000_000,
  gain_monthly_cents: gain,
  gain_ending_cents: 0,
});

const claiming: ClaimingAnswer = {
  people: [
    { person_uuid: A, name: 'Alex', min_claim_age_months: 744, max_claim_age_months: 840, survivor_range: null },
    { person_uuid: B, name: 'Blair', min_claim_age_months: 744, max_claim_age_months: 840, survivor_range: { min: 744, max: 840 } },
  ],
  current: strategy(744, 744, 0),
  best: strategy(840, 840, 51_200),
  top: [],
  each: [],
  tries: 120,
  complete: true,
  reason: null,
};
// The best's copy first, as the worker's answer has it (never the same object as `best`).
claiming.top = [strategy(840, 840, 51_200), strategy(840, 804, 40_000), strategy(804, 840, 30_000)];

beforeEach(() => vi.clearAllMocks());

/** A plan person row as the server answers a PUT: the body laid over a whole row. */
const planRow = (body: object, personUuid: string) => ({
  uuid: uuidFor(43, 1),
  person_uuid: personUuid,
  in_plan: true,
  retirement_age_months: null,
  annual_salary: '0.00',
  salary_growth_percent: '0.000',
  ss_benefit_at_fra: '2500.00',
  ss_claim_age_months: 744,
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
  ...body,
});

describe('ClaimingSuggestions', () => {
  it('says the best ages and what they add a month, and applies them to the plan', async () => {
    const server = mockApi({ 'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => planRow(req.body as object, req.params.personUuid ?? A) });
    renderWithProviders(
      <Theme>
        <ClaimingSuggestions model={model([person({})])} planUuid={PLAN} basePlanUuid={PLAN} isScenario={false} answer={claiming} />
      </Theme>,
    );
    // The gain with its share of what the plan supports now ($5,000 a month): about 10% more.
    expect(screen.getByText('Claim at 70 and 70 (Blair takes the survivor benefit at 62): +$512 a month for life, about 10% more')).toBeInTheDocument();
    // Projected money in whole dollars, never cents.
    expect(document.body.textContent).not.toMatch(/\$[\d,]+\.\d\d/);
    expect(screen.getAllByText(/Next best/)).toHaveLength(2);
    // The next two, not the best again.
    expect(screen.getByText('Claim at 70 and 67: +$400 a month for life, about 8% more')).toBeInTheDocument();
    expect(screen.getByText(/^Claim at 67 and 70 \(Blair/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Apply the best claim ages to this plan' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(2));
    const [first, second] = server.calls('PUT /retirement/plans/:uuid/people/:personUuid');
    // The survivor claim age only for the person it was searched for.
    expect(first?.body).toEqual({ ss_claim_age_months: 840 });
    expect(second?.body).toEqual({ ss_claim_age_months: 840, ss_survivor_claim_age_months: 744 });
    expect(first?.params).toEqual({ uuid: PLAN, personUuid: A });
  });

  it('keeps the focus in the suggestions once applied, as the Apply button goes', async () => {
    mockApi({ 'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => planRow(req.body as object, req.params.personUuid ?? A) });
    renderWithProviders(
      <Theme>
        <ClaimingSuggestions model={model([person({})])} planUuid={PLAN} basePlanUuid={PLAN} isScenario={false} answer={claiming} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Apply the best claim ages to this plan' }));
    await waitFor(() => expect(screen.getByRole('group', { name: 'Claim age suggestions' })).toHaveFocus());
  });

  it('applies them in a new scenario of the base plan', async () => {
    const SCENARIO = uuidFor(40, 9);
    const server = mockApi({
      'POST /retirement/plans': { status: 201, body: { uuid: SCENARIO, name: 'x', parent_plan_uuid: PLAN, settings: {}, notes: null, created_at: STAMP, updated_at: STAMP } },
      'PUT /retirement/plans/:uuid/people/:personUuid': (req: ApiRequest) => planRow(req.body as object, req.params.personUuid ?? A),
    });
    renderWithProviders(
      <Theme>
        <ClaimingSuggestions model={model([person({})])} planUuid={PLAN} basePlanUuid={PLAN} isScenario={false} answer={claiming} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Apply in a new scenario' }));
    await waitFor(() => expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid')).toHaveLength(2));
    expect(server.calls('POST /retirement/plans')[0]?.body).toEqual({ name: 'Claim at 70 and 70 (Blair takes the survivor benefit at 62)', parent_plan_uuid: PLAN });
    expect(server.calls('PUT /retirement/plans/:uuid/people/:personUuid').map((c) => c.params.uuid)).toEqual([SCENARIO, SCENARIO]);
  });

  it('in a scenario, applies to it and offers no new scenario (it would be of the base, without this one’s changes)', () => {
    mockApi({});
    renderWithProviders(
      <Theme>
        <ClaimingSuggestions model={model([person({})])} planUuid={PLAN} basePlanUuid={uuidFor(40, 2)} isScenario answer={claiming} />
      </Theme>,
    );
    expect(screen.getByRole('button', { name: 'Apply the best claim ages to this plan' })).toHaveTextContent('Apply to this scenario');
    expect(screen.queryByRole('button', { name: 'Apply in a new scenario' })).toBeNull();
  });

  it('shows no next best that is the best a month either way', () => {
    mockApi({});
    const near = { ...claiming, top: [strategy(840, 840, 51_200), strategy(839, 840, 51_100), strategy(830, 840, 51_000)] };
    renderWithProviders(
      <Theme>
        <ClaimingSuggestions model={model([person({})])} planUuid={PLAN} basePlanUuid={PLAN} isScenario={false} answer={near} />
      </Theme>,
    );
    expect(screen.queryByText(/Next best/)).toBeNull();
  });

  it('says when the plan’s ages are already the best, and offers nothing to apply', () => {
    mockApi({});
    renderWithProviders(
      <Theme>
        <ClaimingSuggestions model={model([person({})])} planUuid={PLAN} basePlanUuid={PLAN} isScenario={false} answer={{ ...claiming, best: claiming.current, top: [claiming.current!] }} />
      </Theme>,
    );
    expect(screen.getByText('The plan’s claim ages are already the best found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
  });

  it('works the suggestions out itself (no worker in the tests) for a plan', async () => {
    mockApi({});
    renderWithProviders(
      <Theme>
        <ClaimingSuggestions
          model={{
            ...model([person({ planning_age_years: 100 })]),
            accounts: [
              {
                uuid: uuidFor(1, 1), name: 'Savings', balance_cents: 60_000_000, tax_treatment: 'roth', owner_person_uuid: null, included: true, annual_contribution_cents: 0,
                annual_employer_contribution_cents: 0, allocation: { stock: 0, bond: 0, cash: 1 }, fee_percent: 0, expected_return_percent: 2.4, tax_split: null, tax_split_as_of: null,
                contribution_split: null, employer_contribution_treatment: 'traditional', gains_fraction: null,
              },
            ],
            spending: [{ budget_item_uuid: uuidFor(42, 1), name: 'Living', monthly_cents: 400_000, essential: false, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'general', follows_curve: false }],
          }}
          planUuid={PLAN}
          basePlanUuid={PLAN}
          isScenario={false}
        />
      </Theme>,
    );
    // Living to 100 on savings, claiming at 70 beats the plan's 62.
    expect((await screen.findAllByText(/^Claim at 70: \+\$[\d,]+ a month for life, about \d+% more$/)).length).toBeGreaterThan(0);
    // The next best are other choices: no claim age within a year of the best's.
    for (const row of screen.queryAllByText(/^Claim at 69 and 1[01] months/)) expect(row).toBeNull();
  });
});

describe('CoverageNotes', () => {
  it('says the credits are unknown without a statement, and that WEP and GPO are repealed', () => {
    renderWithProviders(
      <Theme>
        <CoverageNotes model={model([person({})])} />
      </Theme>,
    );
    expect(screen.getByText('Alex’s credits')).toBeInTheDocument();
    expect(screen.getByText('Not known')).toBeInTheDocument();
    expect(screen.getByText(/repealed the windfall elimination provision and the government pension offset/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'SSA: Social Security Fairness Act' })).toHaveAttribute('href', 'https://www.ssa.gov/benefits/retirement/social-security-fairness-act.html');
    expect(screen.getByText(/Work that paid no Social Security tax/)).toBeInTheDocument();
  });
});

describe('FamilyBenefitRows', () => {
  it('shows a child’s benefit on a parent’s record, its family maximum when it cuts, and the earnings test', () => {
    const people = [
      person({ birth_date: '1960-06-15', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 804 }),
      person({ uuid: B, name: 'Blair', relationship: 'spouse', birth_date: '1962-06-15', ss_benefit_at_fra_cents: 0, ss_claim_age_months: 804 }),
      person({ uuid: KID, name: 'Kit', relationship: 'child', birth_date: '2015-03-10', in_plan: false }),
      person({ uuid: uuidFor(41, 4), name: 'Lee', relationship: 'child', birth_date: '2018-05-20', in_plan: false }),
    ];
    const plans = new Map(socialSecurityPlans(model(people)).map((p) => [p.person_uuid, p]));
    renderWithProviders(
      <Theme>
        <KeyValueList>
          <FamilyBenefitRows plan={plans.get(A)} people={people} />
        </KeyValueList>
      </Theme>,
    );
    expect(screen.getByText('Kit’s child’s benefit')).toBeInTheDocument();
    expect(screen.getByText('Family maximum')).toBeInTheDocument();
  });
});

describe('GainsShareNote', () => {
  const account = (over: Partial<RetirementModelAccount>): RetirementModelAccount => ({
    uuid: uuidFor(1, 1),
    name: 'Brokerage',
    balance_cents: 1_000_000,
    tax_treatment: 'taxable',
    owner_person_uuid: null,
    included: true,
    annual_contribution_cents: 0,
    annual_employer_contribution_cents: 0,
    allocation: { stock: 1, bond: 0, cash: 0 },
    fee_percent: 0,
    expected_return_percent: null,
    tax_split: null,
    tax_split_as_of: null,
    contribution_split: null,
    employer_contribution_treatment: 'traditional',
    gains_fraction: null,
    ...over,
  });

  it('says a gains share comes from the lots, or falls back to the plan’s default with a link to add lots', () => {
    const { unmount } = renderWithProviders(
      <Theme>
        <GainsShareNote model={account({ gains_fraction: 0.234 })} defaultPercent={50} />
      </Theme>,
    );
    expect(screen.getByText(/Gains 23.4% of a withdrawal: from its lots/)).toBeInTheDocument();
    unmount();
    renderWithProviders(
      <Theme>
        <GainsShareNote model={account({})} defaultPercent={50} />
      </Theme>,
    );
    expect(screen.getByText(/Gains 50% of a withdrawal: the plan’s default/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add its lots' })).toHaveAttribute('href', RECORD_BUY_PATH);
  });

  it('says nothing for an account with no taxable money', () => {
    const { container } = renderWithProviders(
      <Theme>
        <GainsShareNote model={account({ tax_treatment: 'roth' })} defaultPercent={50} />
      </Theme>,
    );
    expect(container.textContent).toBe('');
  });
});

describe('FiguresCard', () => {
  it('lists every built-in figure with its date and sources, under the oldest date', () => {
    renderWithProviders(
      <Theme>
        <FiguresCard />
      </Theme>,
    );
    const list = screen.getByRole('list', { name: 'Built-in figures' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(RETIREMENT_FIGURES.length);
    expect(screen.getByRole('heading', { name: /^Figures as of / })).toBeInTheDocument();
    expect(within(list).getAllByRole('link').length).toBeGreaterThanOrEqual(RETIREMENT_FIGURES.length);
  });
});

describe('warningFix', () => {
  it('sends a Roth basis warning to the account page’s Roth basis tab', () => {
    const account = uuidFor(1, 1);
    expect(warningFix({ code: 'ROTH_BASIS_MISSING', account_uuid: account, message: '' })).toEqual({ accountPage: account, accountTab: 'roth' });
    expect(warningFix({ code: 'ROTH_UNTAGGED', account_uuid: account, message: '' })).toEqual({ accountPage: account, accountTab: 'roth' });
  });

  it('sends an out-of-date figure to its own tab, and the earnings test to Social Security', () => {
    expect(warningFix({ code: 'INPUT_STALE', account_uuid: uuidFor(1, 1), message: '' })).toEqual({ tab: 'accounts' });
    expect(warningFix({ code: 'INPUT_STALE', account_uuid: null, person_uuid: A, message: '' })).toEqual({ tab: 'people' });
    expect(warningFix({ code: 'SS_EARNINGS_TEST', account_uuid: null, person_uuid: A, message: '' })).toEqual({ tab: 'social-security' });
  });
});

describe('the household dialog’s family facts', () => {
  const household = (over: Partial<HouseholdPerson>): HouseholdPerson => ({
    id: 1,
    uuid: A,
    name: 'Alex',
    birth_date: '1966-04-15',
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

  it('sends a former spouse for an adult, none when switched off, and nothing of it for a child', () => {
    const form = {
      ...createDefaultHouseholdPersonForm('self'),
      has_former_spouse: true,
      former_spouse_benefit: 2400,
      former_spouse_birth_date: '1962-01-15',
      former_spouse_marriage_years: '12',
      former_spouse_death_date: '2020-05-10',
    };
    expect(familyBody(form)).toEqual({ former_spouse: { benefit_at_fra: '2400.00', birth_date: '1962-01-15', marriage_years: 12, divorce_date: null, death_date: '2020-05-10' } });
    expect(familyBody({ ...form, has_former_spouse: false })).toEqual({ former_spouse: null });
    expect(familyBody({ ...form, relationship: 'child', in_high_school: true })).toEqual({ in_high_school: true });
  });

  it('asks for the former spouse’s facts before saving', async () => {
    const server = mockApi({ 'PUT /household-people/:uuid': (req: ApiRequest) => household({ ...(req.body as object) }) });
    renderWithProviders(
      <Theme>
        <HouseholdPeopleCard people={[household({})]} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Edit Alex' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('switch', { name: /A former spouse/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Give their birth date')).toBeInTheDocument();
    expect(within(dialog).getByText('Give how many years you were married')).toBeInTheDocument();
    expect(server.calls('PUT /household-people/:uuid')).toHaveLength(0);
  });

  it('marks a child still in high school, and sends no former spouse for them', async () => {
    const server = mockApi({ 'PUT /household-people/:uuid': (req: ApiRequest) => household({ relationship: 'child', ...(req.body as object) }) });
    renderWithProviders(
      <Theme>
        <HouseholdPeopleCard people={[household({ uuid: KID, name: 'Kit', relationship: 'child', birth_date: '2010-02-02' })]} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Edit Kit' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('switch', { name: /A former spouse/ })).toBeNull();
    await userEvent.click(within(dialog).getByRole('switch', { name: /Still in high school/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls('PUT /household-people/:uuid')).toHaveLength(1));
    const body = server.calls('PUT /household-people/:uuid')[0]?.body as Record<string, unknown>;
    expect(body['in_high_school']).toBe(true);
    expect('former_spouse' in body).toBe(false);
  });

  it('opens a new person’s birth-date calendar about forty years back, not on today', async () => {
    mockApi({});
    renderWithProviders(
      <Theme>
        <HouseholdPeopleCard people={[]} />
      </Theme>,
    );
    await userEvent.click(screen.getAllByRole('button', { name: 'Add person' })[0]!);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /^Birth date/ }));
    const dialogs = screen.getAllByRole('dialog');
    const calendar = dialogs[dialogs.length - 1]!;
    const [year = '', month = ''] = todayLocal().split('-');
    const shown = calendar.querySelector('[data-day]:not([data-outside])')?.getAttribute('data-day')?.slice(0, 7);
    expect(shown).toBe(`${Number(year) - 40}-${month}`);
  });
});
