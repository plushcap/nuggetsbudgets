import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  projectRetirement,
  type RetirementModel,
  type RetirementModelAnswer,
  type RetirementModelPerson,
  type RetirementSimulation,
  type RetirementWays,
} from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { OverviewBand, PlanGapSection, ThingsToCheck, waysOf } from '../OverviewParts';
import { keyYears, moneyLasts, planHolds, shiftText, shortHeading, thingsToCheck, warningFix } from '../overviewFigures';
import { settingsPatch, storedSettings } from '../planChanges';
import { ownSwingText } from '../RetirementSimulation';

const person = (over: Partial<RetirementModelPerson>): RetirementModelPerson => ({
  uuid: 'a',
  name: 'Morgan',
  birth_date: '1970-03-15',
  relationship: 'self',
  in_plan: true,
  retirement_age_months: 62 * 12,
  annual_salary_cents: 5_000_000,
  salary_growth_percent: 0,
  ss_benefit_at_fra_cents: 200_000,
  ss_claim_age_months: null,
  planning_age_years: 95,
  death_age_years: null,
  ...over,
});

const model = (people: RetirementModelPerson[], over: Partial<RetirementModel> = {}): RetirementModel => ({
  start_date: '2027-01-01',
  people,
  accounts: [],
  spending: [],
  cash_flows: [],
  settings: DEFAULT_RETIREMENT_SETTINGS,
  ...over,
});

const couple = model([person({}), person({ uuid: 'b', name: 'Sasha', birth_date: '1972-06-01', relationship: 'spouse', retirement_age_months: 60 * 12 })]);

const run = (over: Partial<RetirementSimulation> = {}, depletion: Partial<RetirementSimulation['depletion']> = {}): RetirementSimulation => ({
  paths: 1000,
  seed: 1,
  target_success_percent: 85,
  success_rate: 0.87,
  shortfall_chance: 0.13,
  bands: [],
  ending_balance: { p10_cents: 0, p25_cents: 0, p50_cents: 0, p75_cents: 0, p90_cents: 0 },
  depletion: { person_uuid: 'a', depleted_share: 0.1, median_year: null, p10_year: 2061, median_person_uuid: null, p10_person_uuid: 'a', median_age: null, p10_age: 91, ...depletion },
  shortfall: { median_total_cents: null, median_first_year: null, median_first_person_uuid: null, median_first_age: null, before_age_chance: 0.02, early_age: 85 },
  own_swing_stocks: [],
  confidence_spending: null,
  returns: { real_geometric_percent: { stock: 5, bond: 1.5, cash: 0.5 }, risk: { volatility_percent: { stock: 17, bond: 6, cash: 1 }, correlation: { stock_bond: 0, stock_cash: 0, bond_cash: 0 } } },
  ...over,
});

const ways = (over: Partial<RetirementWays> = {}): RetirementWays => ({
  basis: 'simulation',
  paths: 300,
  seed: 1,
  target_success_percent: 85,
  planned: { rate: 0.71, holds: false },
  earliest: { shift_months: 36, people: [{ person_uuid: 'a', age_months: 65 * 12 }, { person_uuid: 'b', age_months: 63 * 12 }], rate: 0.86, holds: true },
  save_more: { annual_cents: 1_420_000, until_year: 2035, rate: 0.85, holds: true },
  spend_less: { monthly_cents: 115_000, from_monthly_cents: 820_000, year: 2036, rate: 0.85, holds: true },
  mix: { annual_cents: 600_000, monthly_cents: 50_000, rate: 0.85, holds: true },
  claim_at_70: { person_uuids: ['a', 'b'], rate: 0.76, holds: false },
  shortfall: {
    first_retirement: { person_uuid: 'b', year: 2032, age_years: 60 },
    gap: { from_year: 2032, to_year: 2036, years: 5, claim: { person_uuid: 'a', year: 2037, age_years: 67 } },
    drawn: { years: 5, drawn_cents: 9_600_000, spending_cents: 9_840_000, taxes_cents: 1_160_000, income_cents: 1_440_000, other_cents: 40_000 },
    needed: { year: 2032, projected_cents: 174_000_000, needed_cents: 212_000_000, short_cents: 38_000_000 },
  },
  ...over,
});

const band = (props: Partial<React.ComponentProps<typeof OverviewBand>> = {}) =>
  renderWithProviders(
    <Theme>
      <OverviewBand model={couple} run={run()} ways={ways({ earliest: { shift_months: -48, people: [{ person_uuid: 'a', age_months: 58 * 12 }, { person_uuid: 'b', age_months: 56 * 12 }], rate: 0.86, holds: true } })} failures={{}} label="Plan" gapId="gap" {...props} />
    </Theme>,
  );

describe('ownSwingText', () => {
  const stock = { uuid: 's', ticker: 'ACME', name: 'Acme Corp', volatility_percent: 32.4, holdings: [{ account_uuid: 'x', value_cents: 60_000_00 }] };
  const accounts = [{ uuid: 'x', name: 'Brokerage', included: true, balance_cents: 100_000_00, allocation: { stock: 1, bond: 0, cash: 0 } }] as RetirementModel['accounts'];

  it('names a stock that is a large part of the savings, and where its volatility comes from', () => {
    expect(ownSwingText({ ...couple, accounts, single_stocks: [stock] })).toBe('ACME is 60% of the plan’s savings, so it also swings by itself: its volatility is 32.4% a year by its own prices.');
    expect(ownSwingText({ ...couple, accounts, single_stocks: [{ ...stock, volatility_percent: null }] })).toMatch(/taken as 35% a year, without enough prices to measure it\.$/);
  });

  it('says nothing without one, or with the setting off', () => {
    expect(ownSwingText(couple)).toBeNull();
    const off = { ...couple.settings, simulation: { ...couple.settings.simulation, single_stock_swings: false } };
    expect(ownSwingText({ ...couple, accounts, single_stocks: [stock], settings: off })).toBeNull();
  });
});

describe('The Overview band: four answers', () => {
  it('names the planned ages, the earliest that holds, how long the money lasts and the share that holds', () => {
    band();
    const group = screen.getByRole('group', { name: 'Plan' });
    expect(group).toHaveTextContent('Morgan 62 · Sasha 60');
    expect(group).toHaveTextContent('Holds, with years to spare');
    expect(group).toHaveTextContent('Morgan 58 · Sasha 56');
    expect(group).toHaveTextContent('4 years sooner each');
    expect(group).toHaveTextContent('Past 95');
    expect(group).toHaveTextContent('87%');
    expect(group).toHaveTextContent('of markets · target 85%');
    expect(within(group).queryByText('DOESN’T HOLD')).toBeNull();
  });

  it('marks the planned tile amber with DOESN’T HOLD and a link to why, when the plan is short of its target', () => {
    band({ run: run({ success_rate: 0.71 }), ways: ways() });
    const group = screen.getByRole('group', { name: 'Plan' });
    expect(within(group).getByText('DOESN’T HOLD')).toBeInTheDocument();
    expect(within(group).getByRole('link', { name: 'See why below ↓' })).toHaveAttribute('href', '#gap');
    // The figure stays white; its label and the line under it turn amber.
    expect(within(group).getAllByText('Planned retirement')[0]?.closest('.caps-label')).toHaveClass('text-[var(--amber-11)]');
    expect(within(group).getByText('Morgan 62 · Sasha 60')).not.toHaveClass('text-[var(--amber-11)]');
    expect(group).toHaveTextContent('3 years later each');
  });

  it('opens Plan holds’ numbers, from the simulation: the markets, those held, those not, and the share', async () => {
    band();
    await userEvent.click(screen.getByRole('button', { name: 'About plan holds' }));
    const tip = screen.getByRole('dialog', { name: 'About plan holds' });
    expect([...tip.querySelectorAll('dt')].map((n) => n.textContent)).toEqual(['Markets simulated', 'Held every year', 'Short in a year, or below the target', 'Plan holds']);
    expect([...tip.querySelectorAll('dd')].map((n) => n.textContent)).toEqual(['1,000', '870', '130', '87%']);
  });

  it('says it is working while the answers are worked out', () => {
    band({ run: null, ways: null });
    const group = screen.getByRole('group', { name: 'Plan' });
    expect(group).toHaveTextContent('Working it out…');
    expect(group).toHaveTextContent('Running the markets…');
  });
});

describe('The figures behind the band', () => {
  it('counts the paths held as the target counts them', () => {
    expect(planHolds(run({ success_rate: 0.85 }))).toMatchObject({ held: 850, holds: true });
    expect(planHolds(run({ success_rate: 0.849 }))).toMatchObject({ held: 849, holds: false });
  });

  it('says how long the money lasts in the middle market, by whose age', () => {
    expect(moneyLasts(couple, run()).value).toBe('Past 95');
    expect(moneyLasts(couple, run({}, { median_year: 2061, median_age: 91, median_person_uuid: 'a' }))).toMatchObject({ value: 'To age 91', note: 'Morgan, in a typical market' });
  });

  it('says a move of the ages in years or months', () => {
    expect(shiftText(-48, 2)).toBe('4 years sooner each');
    expect(shiftText(36, 1)).toBe('3 years later');
    expect(shiftText(-5, 2)).toBe('5 months sooner each');
    expect(shiftText(26, 2)).toBe('2 years and 2 months later each');
    expect(shiftText(13, 1)).toBe('1 year and 1 month later');
  });

  it('heads the gap section with the ages and the share short', () => {
    expect(shortHeading(couple, planHolds(run({ success_rate: 0.71 })))).toBe('Retiring at 62 and 60 runs short in 29% of markets');
  });

  it('picks five key years: the start, the last of work, the first retired, Social Security’s first', () => {
    const m = model([person({})]);
    const years = projectRetirement(m).years;
    const key = keyYears(m, years);
    expect(key).toHaveLength(5);
    expect(key).toContain(2027);
    expect(key).toContain(2031);
    expect(key).toContain(2032);
  });
});

describe('The “doesn’t hold” section', () => {
  const gap = (onTry = vi.fn(), onUseEarliest = vi.fn()) =>
    renderWithProviders(
      <Theme>
        <PlanGapSection id="gap" model={couple} run={run({ success_rate: 0.71 })} holds={planHolds(run({ success_rate: 0.71 }))} ways={ways()} busy={false} onTry={onTry} onTryScenario={() => {}} onUseEarliest={onUseEarliest} />
      </Theme>,
    );

  it('says where it runs short: the gap years, what is drawn then, the savings against what is needed, the shortfall', () => {
    gap();
    expect(screen.getByText('2032–2036 (5 years)')).toBeInTheDocument();
    expect(screen.getByText('$96,000 / year')).toBeInTheDocument();
    expect(screen.getByText('$1,740,000 of $2,120,000 needed')).toBeInTheDocument();
    expect(screen.getByText('$380,000 at retirement')).toBeInTheDocument();
  });

  it('lists each way with its result, and Try it tries that way', async () => {
    const onTry = vi.fn();
    gap(onTry);
    expect(screen.getByText('Retire at 65 and 63')).toBeInTheDocument();
    expect(screen.getByText('Save $14,200 more a year until 2035')).toBeInTheDocument();
    expect(screen.getByText('Spend $1,150 less a month in retirement')).toBeInTheDocument();
    expect(screen.getByText('From $8,200 to $7,050 a month in 2036')).toBeInTheDocument();
    expect(screen.getByText('Save $6,000 more and spend $500 less')).toBeInTheDocument();
    expect(screen.getByText('Claim Social Security at 70')).toBeInTheDocument();
    expect(screen.getByText('76% hold')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try it: Retire at 65 and 63' }));
    expect(onTry).toHaveBeenCalledWith(expect.objectContaining({ key: 'earliest', change: { people: [{ personUuid: 'a', data: { retirement_age_months: 780 } }, { personUuid: 'b', data: { retirement_age_months: 756 } }] } }));
  });

  it('offers the earliest ages in the plan itself', async () => {
    const onUse = vi.fn();
    gap(vi.fn(), onUse);
    await userEvent.click(screen.getByRole('button', { name: 'Use 65 and 63 instead' }));
    expect(onUse).toHaveBeenCalledTimes(1);
  });

  it('opens the drawn figure’s numbers, adding up to it', async () => {
    gap();
    await userEvent.click(screen.getByRole('button', { name: 'About drawn from savings' }));
    const tip = screen.getByRole('dialog', { name: 'About drawn from savings' });
    expect([...tip.querySelectorAll('dd')].map((n) => n.textContent)).toEqual(['$98,400.00', '+$11,600.00', '−$14,400.00', '+$400.00', '$96,000.00']);
  });

  it('makes each way a change a scenario can take: an untaxed income for saving and spending', () => {
    const list = waysOf(couple, ways());
    const save = list.find((w) => w.key === 'save');
    expect(save?.change.flows?.[0]).toMatchObject({ direction: 'income', taxable: false, amount: '14200.00', frequency: 'annual', start_kind: 'now', end_kind: 'retirement' });
    const claim = list.find((w) => w.key === 'claim70');
    expect(claim?.change.people).toEqual([
      { personUuid: 'a', data: { ss_claim_age_months: 840 } },
      { personUuid: 'b', data: { ss_claim_age_months: 840 } },
    ]);
  });
});

describe('Things to check', () => {
  const answer = (over: Partial<RetirementModelAnswer> = {}, m: RetirementModel = couple): RetirementModelAnswer =>
    ({
      plan: { uuid: 'p', name: 'Plan', is_scenario: false, base_plan_uuid: 'p' },
      model: m,
      people: [],
      accounts: [],
      spending: [],
      income_items: [],
      paycheck_hints: [],
      cash_flows: [],
      removed_cash_flows: [],
      warnings: [],
      liabilities: [],
      spending_basis: { window_start: '2025-11-01', window_end: '2026-10-31', unreviewed: { count: 0, cents: 0 }, archived: { count: 0, monthly_cents: 0, names: [] }, loan_transfers: { count: 0, monthly_cents: 0 } },
      money: { currency: 'USD', us: true },
      ...over,
    }) as RetirementModelAnswer;

  it('takes the setup guide’s job: no account, no spending', () => {
    const items = thingsToCheck(answer(), '2027-01-01');
    expect(items.map((i) => i.key)).toEqual(expect.arrayContaining(['no-accounts', 'no-spending']));
    expect(items.find((i) => i.key === 'no-accounts')?.fix).toEqual({ tab: 'accounts' });
  });

  it('asks for a new statement over a year old, on Social Security', () => {
    const m = model([person({ ss_earnings: { statement_date: '2025-06-12', earnings: [{ year: 2024, cents: 5_000_000 }], fra_estimate_cents: 200_000, unposted_years: [] } })]);
    const item = thingsToCheck(answer({}, m), '2026-11-18').find((i) => i.key === 'statement-a');
    expect(item).toMatchObject({ label: 'Morgan’s Social Security statement is 17 months old', fix: { tab: 'social-security' }, where: 'Social Security' });
  });

  it('says an old statement once, on Social Security, though the model warns of it too', () => {
    const m = model([person({ ss_earnings: { statement_date: '2025-06-12', earnings: [{ year: 2024, cents: 5_000_000 }], fra_estimate_cents: 200_000, unposted_years: [] } })]);
    const warning = { code: 'INPUT_STALE' as const, account_uuid: null, person_uuid: 'a', message: 'old' };
    const items = thingsToCheck(answer({ warnings: [warning] }, m), '2026-11-18');
    expect(items.filter((i) => i.label.includes('statement'))).toHaveLength(1);
    expect(items.some((i) => i.detail === 'old')).toBe(false);
  });

  it('sends an old salary to People, and a typed benefit to Social Security', () => {
    const m = model([person({ salary_as_of: '2025-01-01', ss_benefit_as_of: '2025-02-01' })]);
    const items = thingsToCheck(answer({}, m), '2026-11-18');
    expect(items.find((i) => i.key === 'salary-a')?.fix).toEqual({ tab: 'people' });
    expect(items.find((i) => i.key === 'benefit-a')?.fix).toEqual({ tab: 'social-security' });
  });

  it('sends an account’s own facts to the account, a plan figure to its tab', () => {
    expect(warningFix({ code: 'ASSET_MIX_MISSING', message: 'm', account_uuid: 'acc' } as never)).toEqual({ account: 'acc', on: 'investments' });
    expect(warningFix({ code: 'CONTRIBUTION_CAPPED', message: 'm', account_uuid: 'acc' } as never)).toEqual({ tab: 'accounts' });
    expect(warningFix({ code: 'SS_BENEFIT_MISSING', message: 'm' } as never)).toEqual({ tab: 'social-security' });
    expect(warningFix({ code: 'BALANCE_UNAVAILABLE', message: 'm', account_uuid: 'acc' } as never)).toEqual({ accountPage: 'acc' });
  });

  it('says a missing state tax, in gray, on Assumptions', () => {
    const settings = { ...DEFAULT_RETIREMENT_SETTINGS, tax_mode: 'federal' as const, state_tax_percent: 0 };
    const item = thingsToCheck(answer({}, { ...couple, settings }), '2027-01-01').find((i) => i.key === 'state-tax');
    expect(item).toMatchObject({ tone: 'gray', fix: { tab: 'assumptions' } });
  });

  it('lists each row as a link to its fix', () => {
    renderWithProviders(
      <Theme>
        <ThingsToCheck
          items={[
            { key: 'x', label: 'A mix is assumed', detail: 'd', tone: 'amber', fix: { account: 'acc-1', on: 'investments' }, where: 'Account' },
            { key: 'y', label: 'No state tax rate set', detail: 'd', tone: 'gray', fix: { tab: 'assumptions' }, where: 'Assumptions' },
          ]}
          tabHref={(tab) => `/retirement?tab=${tab}`}
        />
      </Theme>,
    );
    expect(screen.getByRole('link', { name: /A mix is assumed/ })).toHaveAttribute('href', '/accounts/edit/acc-1?tab=investments');
    expect(screen.getByRole('link', { name: /No state tax rate set/ })).toHaveAttribute('href', '/retirement?tab=assumptions');
  });
});

describe('Saving a change worked out on the page', () => {
  it('stores a scenario’s settings as only what differs from the base', () => {
    const next = { ...DEFAULT_RETIREMENT_SETTINGS, ss_cut: { ...DEFAULT_RETIREMENT_SETTINGS.ss_cut, percent: 30 } };
    expect(settingsPatch(DEFAULT_RETIREMENT_SETTINGS, next)).toEqual({ ss_cut: { percent: 30 } });
    const base = { uuid: 'p', name: 'Plan', parent_plan_uuid: null, settings: {}, notes: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
    expect(storedSettings(next, base, true)).toEqual({ ss_cut: { percent: 30 } });
    expect(storedSettings(next, base, false)).toEqual(next);
  });
});
