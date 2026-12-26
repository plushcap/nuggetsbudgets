import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  projectRetirement,
  simulateRetirement,
  type ProjectionYear,
  type RetirementModel,
  type RetirementModelAnswer,
  type RetirementPlan,
  type RetirementPlanSettings,
  type RetirementSimulation,
  type RetirementWays,
} from '@nuggets/shared';
import { mockApi, type ApiRoute } from '../../../test/apiServer';
import { pickDate } from '../../../test/datePicker';
import { uuidFor } from '../../../test/fixtures';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { AnsweringWorker } from '../../../test/retirementWorkers';
import { pinTimeZone } from '../../../test/timeZone';
import { createRetirementWorkForm } from '../../../types/forms';
import RetirementWork, { workSettings } from '../RetirementWork';
import StockGrantsAnswer from '../StockGrantsAnswer';
import { firstRetiredYear } from '../overviewFigures';
import { settingsPatch } from '../planChanges';
import type { RetirementTabProps } from '../types';
import { settledAnswer } from '../useRetirementProjection';

/**
 * The Job & stock tab: which unvested shares the plan counts, at what price, a fall and a layoff,
 * what it saves, and the plan's chance with and without the shares. Two people, two employers' stocks.
 */

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const TODAY = '2026-11-17';
const STAMP = '2026-10-01T12:00:00.000Z';
const PLAN = uuidFor(40, 1);
const [ROBIN, SAM] = [uuidFor(41, 1), uuidFor(41, 2)];
const [ACME, GLBX] = [uuidFor(7, 1), uuidFor(7, 2)];
const plan: RetirementPlan = { uuid: PLAN, name: 'Our plan', parent_plan_uuid: null, settings: {}, notes: null, created_at: STAMP, updated_at: STAMP };

const person = (uuid: string, name: string): RetirementModel['people'][number] => ({
  uuid,
  name,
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
});

const settingsWith = (over: Partial<RetirementPlanSettings['stock_grants']> = {}, layoff: Partial<RetirementPlanSettings['layoff']> = {}): RetirementPlanSettings => ({
  ...DEFAULT_RETIREMENT_SETTINGS,
  stock_grants: { ...DEFAULT_RETIREMENT_SETTINGS.stock_grants, ...over },
  layoff: { ...DEFAULT_RETIREMENT_SETTINGS.layoff, ...layoff },
});

const stockOf = (uuid: string, ticker: string, cents: number) => ({
  uuid,
  ticker,
  name: `${ticker} stock`,
  price: { latest_cents: cents, latest_date: '2026-11-16', median_cents: cents - 500, average_cents: cents - 300, closes: 250, since: '2025-11-17' },
});
const STOCKS = {
  securities: [stockOf(ACME, 'ACME', 12_000), stockOf(GLBX, 'GLBX', 5_000)],
  vests: [
    { person_uuid: ROBIN, security_uuid: ACME, vest_date: '2027-05-15', shares: 300 },
    { person_uuid: SAM, security_uuid: GLBX, vest_date: '2028-01-10', shares: 200 },
  ],
};

const answerOf = (settings = settingsWith(), stock_grants: RetirementModel['stock_grants'] | null = STOCKS): RetirementModelAnswer => ({
  plan: { uuid: PLAN, name: 'Our plan', is_scenario: false, base_plan_uuid: PLAN },
  model: {
    start_date: TODAY,
    settings,
    people: [person(ROBIN, 'Robin'), person(SAM, 'Sam')],
    accounts: [],
    spending: [],
    cash_flows: [],
    ...(stock_grants ? { stock_grants } : {}),
  },
  people: [],
  accounts: [],
  spending: [],
  income_items: [],
  paycheck_hints: [],
  cash_flows: [],
  removed_cash_flows: [],
  warnings: [],
  liabilities: [],
  spending_basis: {
    window_start: '2025-11-01',
    window_end: '2026-10-31',
    unreviewed: { count: 0, cents: 0 },
    archived: { count: 0, monthly_cents: 0, names: [] },
    loan_transfers: { count: 0, monthly_cents: 0 },
  },
  money: { currency: 'USD', us: true },
});

let api: ReturnType<typeof mockApi>;
function show(answer = answerOf(), routes: Record<string, ApiRoute> = {}) {
  api = mockApi(routes);
  const choosePlan = vi.fn();
  const props: RetirementTabProps = {
    answer,
    plan,
    base: plan,
    scenarios: [],
    isScenario: false,
    projection: projectRetirement(answer.model),
    today: TODAY,
    openTab: () => {},
    run: settledAnswer<RetirementSimulation>(simulateRetirement(answer.model, { paths: 100, seed: 1 })),
    ways: settledAnswer<RetirementWays>(null),
    choosePlan,
    tabHref: (tab) => `/retirement?tab=${tab}`,
  };
  renderWithProviders(
    <Theme>
      <RetirementWork {...props} />
    </Theme>,
  );
  return { choosePlan };
}
const choose = async (user: UserEvent, name: string, option: string) => {
  await user.click(screen.getByRole('combobox', { name }));
  await user.click(await screen.findByRole('option', { name: option }));
};

beforeEach(() => {
  vi.clearAllMocks();
  AnsweringWorker.requests.length = 0;
  vi.stubGlobal('Worker', AnsweringWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('Job & stock', () => {
  pinTimeZone('UTC', `${TODAY}T12:00:00Z`);

  it('leaves unvested shares out by default, with the chance with them beside it', async () => {
    show();
    expect(await screen.findByText('Shares still to vest aren’t counted')).toBeInTheDocument();
    expect(await screen.findByText(/^The plan holds in \d+% of markets without them, and in \d+% with all of them \(about \$/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Count' })).toHaveTextContent('None: only what has vested');
    // Nothing counted: no last days to ask for.
    expect(screen.queryByText('Robin’s last day at the job')).not.toBeInTheDocument();
  });

  it('counts them until a day, each stock at its own price and fall, and saves them', async () => {
    const user = userEvent.setup();
    show(answerOf(), { 'PUT /retirement/plans/:uuid': plan });
    await choose(user, 'Count', 'Those vesting by a date');
    await choose(user, 'Price a share at', 'My own');
    await user.type(await screen.findByLabelText('GLBX price'), '41.5');
    await user.type(screen.getByLabelText('ACME falls by'), '25');
    await user.click(screen.getByRole('button', { name: 'Save to this plan' }));
    expect(await screen.findByText('Choose the last day to count')).toBeInTheDocument();
    await pickDate(screen.getByRole('button', { name: /^Count vests until/ }), '2027-12-31', user);
    await user.click(screen.getByRole('button', { name: 'Save to this plan' }));
    await waitFor(() => expect(api.requests).toHaveLength(1));
    expect(api.requests[0]?.body).toMatchObject({
      settings: { stock_grants: { count: 'until', count_until: '2027-12-31', last_days: {}, price: 'own', own_prices: { [GLBX]: '41.5' }, after_vest: 'sell', price_drops: { [ACME]: 25 } } },
    });
  });

  it('tries a layoff in a scenario of its own, and asks for the day it needs', async () => {
    const user = userEvent.setup();
    const tried: RetirementPlan = { ...plan, uuid: uuidFor(40, 2), parent_plan_uuid: PLAN, name: 'Laid off Dec 2027' };
    const { choosePlan } = show(answerOf(), { 'POST /retirement/plans': { status: 201, body: tried }, 'PUT /retirement/plans/:uuid': tried });
    await user.click(await screen.findByRole('switch', { name: 'Plan for a layoff' }));
    await user.click(screen.getByRole('button', { name: 'Try in a scenario' }));
    expect(await screen.findByText('Choose the last day of work')).toBeInTheDocument();
    await pickDate(screen.getByRole('button', { name: /^Last day of work/ }), '2027-12-31', user);
    await choose(user, 'The next job pays', 'No next job');
    expect(screen.queryByLabelText('Months without pay')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try in a scenario' }));
    await waitFor(() => expect(choosePlan).toHaveBeenCalledWith(tried.uuid));
    expect(api.calls('POST /retirement/plans')[0]?.body).toMatchObject({ name: 'Laid off Dec 2027' });
    // Only what the scenario changes.
    expect(api.calls('PUT /retirement/plans/:uuid')[0]?.body).toMatchObject({ settings: { layoff: { enabled: true, person_uuid: ROBIN, last_day: '2027-12-31', next_salary: '0.00' } } });
    expect(Object.keys((api.calls('PUT /retirement/plans/:uuid')[0]?.body as { settings: object }).settings)).toEqual(['layoff']);
  });

  it('without grants keeps the layoff, and says where to record them', async () => {
    show(answerOf(settingsWith(), null));
    expect(await screen.findByText('No stock grants recorded')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Count' })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Plan for a layoff' })).toBeEnabled();
  });
});

describe('a fall in a stock nobody was granted', () => {
  const withHeld = (cents: number, drops: Record<string, number> = {}) => {
    const answer = answerOf(settingsWith({ price_drops: drops }), null);
    answer.model.accounts = [
      {
        uuid: uuidFor(9, 1),
        name: 'IRA',
        balance_cents: 100_000_00,
        tax_treatment: 'roth',
        owner_person_uuid: ROBIN,
        included: true,
        annual_contribution_cents: 0,
        annual_employer_contribution_cents: 0,
        allocation: { stock: 0.6, bond: 0.4, cash: 0 },
        fee_percent: 0,
        expected_return_percent: null,
        tax_split: null,
      } as RetirementModel['accounts'][number],
    ];
    answer.model.single_stocks = [{ uuid: ACME, ticker: 'ACME', name: 'Acme', volatility_percent: null, holdings: [{ account_uuid: uuidFor(9, 1), value_cents: cents }] }];
    return answer;
  };

  it('is offered for one that is a large part of the savings', async () => {
    show(withHeld(20_000_00));
    expect(await screen.findByText('What if a stock falls?')).toBeInTheDocument();
    expect(screen.getByLabelText(/ACME/)).toBeEnabled();
  });

  it('isn’t for a small one, unless the plan has a fall for it already', async () => {
    show(withHeld(1_000_00));
    expect(await screen.findByText('No stock grants recorded')).toBeInTheDocument();
    expect(screen.queryByText('What if a stock falls?')).not.toBeInTheDocument();
  });

  it('is shown once set, however small the holding', async () => {
    show(withHeld(1_000_00, { [ACME]: 30 }));
    expect(await screen.findByLabelText(/ACME/)).toHaveValue('30');
  });
});

describe('the with and without answer', () => {
  it('turns round once the plan counts the shares', async () => {
    const model = answerOf(settingsWith({ count: 'all' })).model;
    renderWithProviders(
      <Theme>
        <StockGrantsAnswer model={model} run={settledAnswer<RetirementSimulation>(simulateRetirement(model, { paths: 100, seed: 1 }))} settingsHref="/retirement?tab=work" />
      </Theme>,
    );
    expect(await screen.findByText('Shares still to vest are counted')).toBeInTheDocument();
    expect(await screen.findByText(/without them\. They are only yours once they vest\.$/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Job & stock/ })).toHaveAttribute('href', '/retirement?tab=work');
    // The other answer ran without any.
    expect(AnsweringWorker.requests.slice(-1)[0]?.model.settings.stock_grants.count).toBe('none');
  });

  it('is nothing for a household with none to vest', () => {
    const { container } = renderWithProviders(
      <Theme>
        <StockGrantsAnswer model={answerOf(settingsWith(), null).model} run={settledAnswer<RetirementSimulation>(null)} />
      </Theme>,
    );
    expect(container.querySelector('.radix-themes')?.textContent).toBe('');
  });
});

describe('firstRetiredYear', () => {
  it('isn’t a year between two jobs', () => {
    const year = (n: number, salary: number, drawn: number) => ({ year: n, income: { salary_cents: salary }, withdrawals_total_cents: drawn }) as unknown as ProjectionYear;
    expect(firstRetiredYear([year(2027, 100, 0), year(2028, 0, 50), year(2029, 80, 0), year(2030, 0, 90)])?.year).toBe(2030);
    expect(firstRetiredYear([year(2027, 100, 10)])).toBeUndefined();
  });
});

describe('workSettings', () => {
  const form = (settings: RetirementPlanSettings) => createRetirementWorkForm(settings, [ROBIN], [ACME], [ACME], [ROBIN]);

  it('gives the plan back unchanged from its own form', () => {
    const settings = settingsWith(
      { count: 'all', last_days: { [ROBIN]: '2028-01-31' }, own_prices: { [ACME]: '90' }, price_drops: { [ACME]: 20 } },
      { enabled: true, person_uuid: ROBIN, last_day: '2027-12-31', severance: '5000.00', months_without_pay: 4, next_salary: '80000.00' },
    );
    expect(workSettings(form(settings), settings)).toEqual(settings);
    expect(settingsPatch(settings, workSettings(form(settings), settings))).toEqual({});
  });

  it('keeps what the plan has for people and stocks it doesn’t show, and drops what is emptied', () => {
    const settings = settingsWith({ last_days: { [ROBIN]: '2028-01-31', [SAM]: '2029-01-31' }, price_drops: { [ACME]: 20, [GLBX]: 10 } });
    const next = workSettings({ ...form(settings), last_days: { [ROBIN]: '' }, price_drops: { [ACME]: '0' } }, settings);
    expect(next.stock_grants.last_days).toEqual({ [SAM]: '2029-01-31' });
    expect(next.stock_grants.price_drops).toEqual({ [GLBX]: 10 });
  });

  it('keeps a layoff’s figures when it is switched off', () => {
    const settings = settingsWith({}, { enabled: true, person_uuid: ROBIN, last_day: '2027-12-31', severance: '5000.00', months_without_pay: 4, next_salary: null });
    expect(workSettings({ ...form(settings), laid_off: false }, settings).layoff).toEqual({ ...settings.layoff, enabled: false });
  });
});
