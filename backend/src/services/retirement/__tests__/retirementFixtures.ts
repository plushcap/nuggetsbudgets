import {
  DEFAULT_RETIREMENT_SETTINGS,
  mergeRetirementSettings,
  type RetirementModel,
  type RetirementModelAccount,
  type RetirementModelCashFlow,
  type RetirementModelPerson,
  type RetirementModelSpendingItem,
  type RetirementPlanSettingsPatch,
} from '@nuggets/shared';

/** Made-up households for the engine's tests. Returns of `expected_return_percent: 2.4` are a real 0 at the default inflation. */

export const REAL_ZERO = 2.4;

export const person = (over: Partial<RetirementModelPerson> = {}): RetirementModelPerson => ({
  uuid: 'person-a',
  name: 'Alex',
  birth_date: '1967-03-15',
  relationship: 'self',
  in_plan: true,
  retirement_age_months: null,
  annual_salary_cents: 0,
  salary_growth_percent: 0,
  ss_benefit_at_fra_cents: null,
  ss_claim_age_months: null,
  planning_age_years: 95,
  death_age_years: null,
  ...over,
});

export const account = (over: Partial<RetirementModelAccount> = {}): RetirementModelAccount => ({
  uuid: 'account-a',
  name: 'Brokerage',
  balance_cents: 0,
  tax_treatment: 'cash',
  owner_person_uuid: null,
  included: true,
  annual_contribution_cents: 0,
  annual_employer_contribution_cents: 0,
  allocation: { stock: 0, bond: 0, cash: 1 },
  fee_percent: 0,
  expected_return_percent: REAL_ZERO,
  tax_split: null,
  tax_split_as_of: null,
  contribution_split: null,
  employer_contribution_treatment: 'traditional',
  gains_fraction: null,
  ...over,
});

export const spendingItem = (over: Partial<RetirementModelSpendingItem> = {}): RetirementModelSpendingItem => ({
  budget_item_uuid: 'item-a',
  name: 'Groceries',
  monthly_cents: 100_000,
  essential: true,
  fate: 'continues',
  change_percent: null,
  milestone: null,
  inflation_class: 'general',
  follows_curve: false,
  ...over,
});

export const cashFlow = (over: Partial<RetirementModelCashFlow> = {}): RetirementModelCashFlow => ({
  uuid: 'flow-a',
  name: 'Car',
  direction: 'expense',
  kind: 'expense',
  amount_cents: 0,
  frequency: 'annual',
  every_n_years: null,
  start: { kind: 'now' },
  end: { kind: 'never' },
  inflation_class: 'general',
  cola_percent: null,
  essential: true,
  owner_person_uuid: null,
  taxable: true,
  survivor_percent: null,
  ...over,
});

export const model = (over: Partial<Omit<RetirementModel, 'settings'>> & { settings?: RetirementPlanSettingsPatch } = {}): RetirementModel => {
  const { settings, ...rest } = over;
  return {
    start_date: '2027-01-01',
    people: [person()],
    accounts: [],
    spending: [],
    cash_flows: [],
    ...rest,
    // No Social Security cut unless a test asks: it would move every figure from 2033. The flat tax
    // mode unless a test asks for the federal one (federalModel): the hand-computed figures of the
    // engine's tests are the flat rates', which must stay as they were.
    settings: mergeRetirementSettings(DEFAULT_RETIREMENT_SETTINGS, { ss_cut: { enabled: false }, tax_mode: 'flat' }, settings ?? {}),
  };
};

/** A model in the federal tax mode (the default for a real plan). */
export const federalModel = (over: Parameters<typeof model>[0] = {}): RetirementModel => model({ ...over, settings: { tax_mode: 'federal', ...(over.settings ?? {}) } });
