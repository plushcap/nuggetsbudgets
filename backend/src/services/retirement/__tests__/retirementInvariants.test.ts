import { describe, expect, it } from 'vitest';
import {
  claimFactor,
  earliestRetirement,
  fullRetirementAgeMonths,
  maxSustainableSpending,
  monthlyBenefitCents,
  projectRetirement,
  spousalFactor,
  survivorFactor,
  type ModelAccountTreatment,
  type RetirementModel,
  type RetirementModelAccount,
  type RetirementModelCashFlow,
  type RetirementModelPerson,
  type RetirementModelSpendingItem,
} from '@nuggets/shared';
import { account, cashFlow, model, person, spendingItem } from './retirementFixtures.js';

/**
 * Property tests over made-up households from a seeded generator: the engine's money is conserved
 * each year to the cent, more savings never make a plan worse, and a later claim never pays less.
 */

/** mulberry32: a small seeded generator, so a failing model can be made again from its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Gen {
  next: () => number;
  int: (lo: number, hi: number) => number;
  pick: <T>(items: readonly T[]) => T;
  chance: (p: number) => boolean;
}
const gen = (seed: number): Gen => {
  const next = rng(seed);
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1));
  return { next, int, pick: (items) => items[int(0, items.length - 1)] as (typeof items)[number], chance: (p) => next() < p };
};

const TREATMENTS: readonly ModelAccountTreatment[] = ['cash', 'taxable', 'traditional', 'roth', 'hsa', '529', 'pension', 'mixed'];
const INFLATION = 2.4;

interface Options {
  /** Every real return 0 (accounts at the inflation rate, the cash return too), so growth is exactly 0. */
  zeroReturns: boolean;
  /** Employer money only (no member contributions), else member money only: see the identity below. */
  employerOnly: boolean;
}

/** A random household. */
function randomModel(seed: number, options: Options): RetirementModel {
  const g = gen(seed);
  const couple = g.chance(0.5);
  const startYear = g.pick([2026, 2027]);
  const startMonth = g.int(1, 12);
  const start = `${startYear}-${String(startMonth).padStart(2, '0')}-01`;
  const randomPerson = (uuid: string, relationship: RetirementModelPerson['relationship']): RetirementModelPerson => {
    const birthYear = g.int(1946, 1992);
    const working = g.chance(0.6);
    const claim = g.chance(0.7) ? g.int(62 * 12, 70 * 12) : null;
    return person({
      uuid,
      name: uuid,
      relationship,
      birth_date: `${birthYear}-${String(g.int(1, 12)).padStart(2, '0')}-${String(g.int(1, 28)).padStart(2, '0')}`,
      retirement_age_months: working ? g.int(50 * 12, 72 * 12) : g.chance(0.5) ? g.int(55 * 12, 67 * 12) : null,
      annual_salary_cents: working ? g.int(20_000, 250_000) * 100 : 0,
      salary_growth_percent: g.pick([0, 0, 1, 2]),
      ss_benefit_at_fra_cents: g.chance(0.8) ? g.int(800, 4_200) * 100 : null,
      ss_claim_age_months: claim,
      planning_age_years: g.int(85, 100),
      death_age_years: g.chance(0.3) ? g.int(70, 95) : null,
      healthcare: g.chance(0.3) ? { pre65_monthly_cents: null, medicare_monthly_cents: null } : null,
    });
  };
  const people = [randomPerson('p1', 'self')];
  if (couple) people.push(randomPerson('p2', g.pick(['spouse', 'spouse', 'partner'] as const)));
  if (g.chance(0.15)) people.push(person({ uuid: 'kid', name: 'Kid', relationship: 'child', birth_date: `${g.int(2010, 2024)}-05-05`, planning_age_years: 90 }));

  const accounts: RetirementModelAccount[] = [];
  const accountCount = g.int(1, 5);
  for (let i = 0; i < accountCount; i += 1) {
    const treatment = g.pick(TREATMENTS);
    const owner = g.chance(0.7) ? g.pick(people.filter((p) => p.relationship !== 'child')).uuid : null;
    const nominal = options.zeroReturns ? INFLATION : INFLATION + g.int(0, 60) / 10;
    const member = !options.employerOnly && g.chance(0.4) ? g.int(0, 25_000) * 100 : 0;
    const employer = options.employerOnly && g.chance(0.5) ? g.int(0, 12_000) * 100 : 0;
    accounts.push(
      account({
        uuid: `acct-${i}`,
        name: `Account ${i}`,
        tax_treatment: treatment,
        balance_cents: g.int(0, 800_000) * 100 + g.int(0, 99),
        owner_person_uuid: owner,
        included: g.chance(0.9),
        annual_contribution_cents: member,
        annual_employer_contribution_cents: employer,
        expected_return_percent: nominal,
        tax_split: treatment === 'mixed' ? g.pick([{ traditional: 0.6, roth: 0.4 }, { traditional: 0.5, roth: 0.3, taxable: 0.2 }]) : null,
        employer_contribution_treatment: g.pick(['traditional', 'roth'] as const),
        gains_fraction: treatment === 'taxable' && g.chance(0.5) ? g.int(0, 100) / 100 : null,
      }),
    );
  }

  const spending: RetirementModelSpendingItem[] = [];
  const spendingCount = g.int(1, 4);
  for (let i = 0; i < spendingCount; i += 1) {
    const fate = g.pick(['continues', 'continues', 'changes', 'ends', 'starts'] as const);
    spending.push(
      spendingItem({
        budget_item_uuid: `item-${i}`,
        name: `Item ${i}`,
        monthly_cents: g.int(200, 8_000) * 100,
        essential: g.chance(0.6),
        fate,
        change_percent: fate === 'changes' ? g.int(-50, 30) : null,
        inflation_class: g.pick(['general', 'general', 'healthcare', 'education', 'none'] as const),
        follows_curve: g.chance(0.5),
      }),
    );
  }

  const cashFlows: RetirementModelCashFlow[] = [];
  const flowCount = g.int(0, 3);
  for (let i = 0; i < flowCount; i += 1) {
    const income = g.chance(0.5);
    const frequency = g.pick(['once', 'monthly', 'annual'] as const);
    const kind = income ? g.pick(['pension', 'annuity', 'rental', 'part_time', 'windfall', 'other'] as const) : 'expense';
    const amount = frequency === 'monthly' ? g.int(100, 3_000) : g.int(1_000, 60_000);
    const startsLater = g.chance(0.4);
    cashFlows.push(
      cashFlow({
        uuid: `flow-${i}`,
        name: `Flow ${i}`,
        direction: income ? 'income' : 'expense',
        kind,
        amount_cents: amount * 100,
        frequency,
        every_n_years: frequency !== 'monthly' && g.chance(0.3) ? g.int(2, 8) : null,
        start: startsLater ? { kind: 'date', date: `${startYear + g.int(0, 15)}-${String(g.int(1, 12)).padStart(2, '0')}-01` } : { kind: 'now' },
        end: g.chance(0.5) ? { kind: 'never' } : { kind: 'date', date: `${startYear + g.int(1, 30)}-06-01` },
        cola_percent: g.chance(0.3) ? g.int(0, 3) : null,
        essential: g.chance(0.5),
        owner_person_uuid: g.chance(0.5) ? 'p1' : null,
        taxable: g.chance(0.7),
        survivor_percent: g.chance(0.5) ? g.pick([0, 50, 100]) : null,
      }),
    );
  }

  return model({
    start_date: start,
    people,
    accounts,
    spending,
    cash_flows: cashFlows,
    settings: {
      tax_mode: g.chance(0.6) ? 'federal' : 'flat',
      withdrawal_order: g.chance(0.7) ? 'conventional' : 'proportional',
      state_tax_percent: g.pick([0, 0, 4.5]),
      spending_curve: g.pick(['flat', 'smile', 'phases'] as const),
      // The implicit savings bucket grows at the cash return: at inflation when returns are 0.
      return_set: 'custom',
      custom_returns: options.zeroReturns ? { stock_percent: INFLATION, bond_percent: INFLATION, cash_percent: INFLATION } : { stock_percent: 6, bond_percent: 4.5, cash_percent: 3 },
      ss_cut: { enabled: g.chance(0.3) },
    },
  });
}

/**
 * The engine's year, as money in and out of the household's accounts. Within a year:
 * - member contributions are paid from the year's income into the accounts (a transfer: they leave
 *   the year's cash and arrive in the balances), employer contributions arrive from outside;
 * - withdrawals (required distributions too) move money from the accounts to the year's cash;
 * - the cash left after spending, member contributions and taxes is saved into an account (a
 *   surplus; also the few cents a gross-up overshoots by); what is missing after every account is
 *   drawn is the shortfall, which no account pays;
 * - a debt (a balance below 0) is paid off from the year's cash or put back as it was;
 * - growth last, on the year-end balances.
 * So, with C_e the employer contributions and G the growth:
 *   end = start + income + C_e − spending − taxes + shortfall + G.
 * The engine reports contributions as one figure (member plus employer, `contributions_cents`) and
 * no growth, so the models put money in from one side only: member money only (C_e = 0) or
 * employer money only (C_e = contributions_cents); and with every real return 0, G = 0 exactly.
 */
const residual = (start: number, row: ReturnType<typeof projectRetirement>['years'][number], employerOnly: boolean): number =>
  row.total_balance_cents - (start + row.income.total_cents + (employerOnly ? row.contributions_cents : 0) - row.spending.total_cents - row.taxes_cents + row.shortfall_cents);

const openingBalance = (m: RetirementModel): number => m.accounts.filter((a) => a.included).reduce((sum, a) => sum + a.balance_cents, 0);

describe('money is conserved each year', () => {
  const SEEDS = Array.from({ length: 200 }, (_, i) => 1_000 + i);

  it('to the cent, with every real return 0: end = start + income + employer money − spending − taxes + shortfall', () => {
    const failures: string[] = [];
    // What the sample exercised, so a generator that stops making some case is noticed.
    const seen = { years: 0, withdrawals: 0, shortfalls: 0, surpluses: 0, contributions: 0, employer: 0, federalTax: 0, rmd: 0, debts: 0, partYears: 0 };
    for (const seed of SEEDS) {
      const employerOnly = seed % 2 === 0;
      let m = randomModel(seed, { zeroReturns: true, employerOnly });
      // Every fifth household starts with an overdrawn cash account (a debt, paid first).
      if (seed % 5 === 0) {
        m = { ...m, accounts: [...m.accounts, account({ uuid: 'overdrawn', name: 'Overdrawn', tax_treatment: 'cash', balance_cents: -12_345_67, expected_return_percent: INFLATION })] };
        seen.debts += 1;
      }
      let start = openingBalance(m);
      for (const row of projectRetirement(m).years) {
        const off = residual(start, row, employerOnly);
        if (off !== 0 && failures.length < 10) failures.push(`seed ${seed} year ${row.year}: off by ${off} cents`);
        start = row.total_balance_cents;
        seen.years += 1;
        if (row.withdrawals_total_cents > 0) seen.withdrawals += 1;
        if (row.shortfall_cents > 0) seen.shortfalls += 1;
        if (row.surplus_cents > 0) seen.surpluses += 1;
        if (row.contributions_cents > 0) seen[employerOnly ? 'employer' : 'contributions'] += 1;
        if (row.tax.mode === 'federal' && row.tax.total_cents > 0) seen.federalTax += 1;
        if (row.tax.rmd_cents > 0) seen.rmd += 1;
        if (row.months < 12) seen.partYears += 1;
      }
    }
    expect(failures).toEqual([]);
    for (const [what, count] of Object.entries(seen)) expect(count, what).toBeGreaterThan(20);
  });

  it('with returns: what is left is growth, at least 0 and at most the best account’s return on the year’s balance', () => {
    const failures: string[] = [];
    for (const seed of SEEDS) {
      const employerOnly = seed % 2 === 1;
      const m = randomModel(seed, { zeroReturns: false, employerOnly });
      // The best real rate any bucket can grow at: an account's, or the implicit savings bucket's (cash).
      const nominals = [...m.accounts.map((a) => (a.expected_return_percent ?? 0) - a.fee_percent), m.settings.custom_returns.cash_percent];
      const best = (1 + Math.max(...nominals) / 100) / (1 + m.settings.inflation_percent / 100) - 1;
      const buckets = m.accounts.length * 3 + 1;
      let start = openingBalance(m);
      for (const row of projectRetirement(m).years) {
        const growth = residual(start, row, employerOnly);
        const before = row.total_balance_cents - growth;
        const most = Math.max(0, before) * ((1 + best) ** (row.months / 12) - 1) + buckets;
        if ((growth < -buckets || growth > most) && failures.length < 10) failures.push(`seed ${seed} year ${row.year}: growth ${growth} on ${before}, at most ${Math.round(most)}`);
        start = row.total_balance_cents;
      }
    }
    expect(failures).toEqual([]);
  });

  it('withdrawals and the year’s cash: no spending goes both unpaid and covered', () => {
    for (const seed of SEEDS.slice(0, 50)) {
      const m = randomModel(seed, { zeroReturns: false, employerOnly: false });
      for (const row of projectRetirement(m).years) {
        expect(row.shortfall_cents).toBeGreaterThanOrEqual(0);
        expect(row.surplus_cents).toBeGreaterThanOrEqual(0);
        // A year is short or saves, never both.
        expect(row.shortfall_cents > 0 && row.surplus_cents > 0).toBe(false);
        expect(row.withdrawals_total_cents).toBe(Object.values(row.withdrawals).reduce((sum, cents) => sum + cents, 0));
        expect(row.income.total_cents).toBe(row.income.salary_cents + row.income.social_security_cents + row.income.pension_annuity_cents + row.income.other_cents);
        expect(row.spending.total_cents).toBe(row.spending.essential_cents + row.spending.optional_cents);
      }
    }
  });
});

describe('more savings never make a plan worse', () => {
  /** The same household with `extra` more in its first included account of `treatment` (one added when it has none). */
  const richer = (m: RetirementModel, extra: number, treatment: ModelAccountTreatment): RetirementModel => {
    const at = m.accounts.findIndex((a) => a.included && a.tax_treatment === treatment);
    const accounts =
      at >= 0
        ? m.accounts.map((a, i) => (i === at ? { ...a, balance_cents: a.balance_cents + extra } : a))
        : [...m.accounts, account({ uuid: 'extra', name: 'Extra', tax_treatment: treatment, balance_cents: extra, expected_return_percent: m.accounts[0]?.expected_return_percent ?? INFLATION })];
    return { ...m, accounts };
  };

  it('success and the ending balance, over 200 households and three kinds of account', () => {
    const failures: string[] = [];
    let failing = 0;
    for (let seed = 5_000; seed < 5_200; seed += 1) {
      const m = randomModel(seed, { zeroReturns: false, employerOnly: seed % 2 === 0 });
      const base = projectRetirement(m).summary;
      if (!base.success) failing += 1;
      for (const treatment of ['cash', 'roth', 'taxable'] as const) {
        const more = projectRetirement(richer(m, 100_000 * 100, treatment)).summary;
        if (base.success && !more.success) failures.push(`seed ${seed} ${treatment}: succeeds, fails with more`);
        if (more.total_shortfall_cents > base.total_shortfall_cents) failures.push(`seed ${seed} ${treatment}: shortfall ${base.total_shortfall_cents} → ${more.total_shortfall_cents}`);
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // Both kinds of plan in the sample: some short of money, some not.
    expect(failing).toBeGreaterThan(20);
    expect(failing).toBeLessThan(180);
  });

  it('the sustainable spending and the earliest retirement, over 30 households', () => {
    const failures: string[] = [];
    let spendingCompared = 0;
    let agesCompared = 0;
    for (let seed = 7_000; seed < 7_030; seed += 1) {
      const m = randomModel(seed, { zeroReturns: false, employerOnly: false });
      const more = richer(m, 200_000 * 100, 'taxable');
      const a = maxSustainableSpending(m);
      const b = maxSustainableSpending(more);
      if (a.achievable && !b.achievable) failures.push(`seed ${seed}: spending achievable, not with more`);
      // The search stops within a dollar of the peak year's spending: compare the monthly figures
      // within a few dollars, when both scale the same spending.
      if (a.scope === b.scope && a.achievable && b.achievable && !a.capped) spendingCompared += 1;
      if (a.scope === b.scope && a.achievable && b.achievable && !a.capped && b.monthly_spending_cents < a.monthly_spending_cents - 500)
        failures.push(`seed ${seed}: sustainable ${a.monthly_spending_cents} → ${b.monthly_spending_cents} a month with more`);
      const early = earliestRetirement(m);
      const earlyMore = earliestRetirement(more);
      for (const answer of early) {
        const other = earlyMore.find((e) => e.person_uuid === answer.person_uuid);
        if (answer.age_months !== null) agesCompared += 1;
        if (answer.age_months !== null && (other?.age_months ?? Number.POSITIVE_INFINITY) > answer.age_months)
          failures.push(`seed ${seed} ${answer.person_uuid}: earliest ${answer.age_months} → ${other?.age_months ?? 'none'} with more`);
      }
    }
    expect(failures).toEqual([]);
    // The sample compared enough answers (29 and 18 when written).
    expect(spendingCompared).toBeGreaterThanOrEqual(20);
    expect(agesCompared).toBeGreaterThanOrEqual(10);
  });
});

describe('a later claim never pays less', () => {
  it('monthlyBenefitCents, claimFactor and spousalFactor rise with the claim age for every birth date', () => {
    const g = gen(42);
    for (let i = 0; i < 300; i += 1) {
      const birth = `${g.int(1943, 2000)}-${String(g.int(1, 12)).padStart(2, '0')}-${String(g.int(1, 28)).padStart(2, '0')}`;
      const pia = g.int(100, 5_000) * 100 + g.int(0, 9) * 10;
      let lastBenefit = -1;
      let lastFactor = 0;
      let lastSpousal = 0;
      for (let age = 62 * 12; age <= 70 * 12; age += 1) {
        const benefit = monthlyBenefitCents(pia, birth, age);
        expect(benefit).toBeGreaterThanOrEqual(lastBenefit);
        expect(claimFactor(birth, age)).toBeGreaterThan(lastFactor);
        expect(spousalFactor(birth, age)).toBeGreaterThanOrEqual(lastSpousal);
        lastBenefit = benefit;
        lastFactor = claimFactor(birth, age);
        lastSpousal = spousalFactor(birth, age);
      }
      // Exactly the PIA (to the dollar) at full retirement age, and no spousal credit after it.
      expect(monthlyBenefitCents(pia, birth, fullRetirementAgeMonths(birth))).toBe(Math.floor(pia / 100) * 100);
      expect(spousalFactor(birth, 70 * 12)).toBe(1);
      for (let age = 60 * 12; age < 70 * 12; age += 1) expect(survivorFactor(birth, age + 1)).toBeGreaterThanOrEqual(survivorFactor(birth, age));
    }
  });

  it('in the engine: a later claim pays at least as much a month once paid', () => {
    const g = gen(7);
    for (let i = 0; i < 40; i += 1) {
      const birth = `${g.int(1960, 1985)}-${String(g.int(1, 12)).padStart(2, '0')}-${String(g.int(1, 28)).padStart(2, '0')}`;
      const pia = g.int(1_000, 4_000) * 100;
      const early = g.int(62 * 12, 69 * 12);
      const late = g.int(early + 1, 70 * 12);
      const monthly = (claim: number): number => {
        const m = model({ start_date: '2026-01-01', people: [person({ birth_date: birth, ss_benefit_at_fra_cents: pia, ss_claim_age_months: claim, planning_age_years: 95 })] });
        // The last year: both claims are long paid, a whole year of benefits.
        const years = projectRetirement(m).years;
        return (years[years.length - 1]?.income.social_security_cents ?? 0) / 12;
      };
      expect(monthly(late)).toBeGreaterThanOrEqual(monthly(early));
    }
  });
});
