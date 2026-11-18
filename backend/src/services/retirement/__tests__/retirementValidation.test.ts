import { describe, it, expect } from 'vitest';
import {
  RETIREMENT_FIELD_LABELS,
  SCENARIO_AS_OF_FOLLOWS,
  SCENARIO_FIELD_GROUPS,
  adultAgeProblem,
  ageInMonths,
  cashFlowAmountProblem,
  overriddenFieldsWithout,
  planPersonAgeProblem,
  retirementAccountFieldsQuery,
  retirementAmountProblem,
  retirementCashFlowsBulkBodySchema,
  retirementFieldLabel,
  retirementPersonFieldsQuery,
  retirementPlanPersonBodySchema,
  retirementResettableFields,
  retirementSpendingFieldsQuery,
  scenarioFieldsOfEveryKind,
  type ScenarioRowKind,
} from '@nuggets/shared';
import { planAccountInclusion, type InclusionAccount } from '../accountReading.js';

describe('the planner’s shared checks and labels', () => {
  it('has a label for every field a scenario can override, of every kind', () => {
    const missing = scenarioFieldsOfEveryKind().filter((field) => RETIREMENT_FIELD_LABELS[field] === undefined);
    expect(missing).toEqual([]);
    for (const kind of Object.keys(SCENARIO_FIELD_GROUPS) as ScenarioRowKind[]) {
      for (const field of retirementResettableFields(kind)) expect(RETIREMENT_FIELD_LABELS[field], field).toBeDefined();
    }
    expect(retirementFieldLabel('death_age_years')).toBe('Dies at age');
    expect(retirementFieldLabel('settings.phases.no_go_age')).toBe('No go age');
  });

  it('works out an age in whole months from calendar days', () => {
    expect(ageInMonths('1980-04-10', '2026-04-09')).toBe(551);
    expect(ageInMonths('1980-04-10', '2026-04-10')).toBe(552);
  });

  it('checks a plan person’s ages against their age today and each other', () => {
    const today = '2026-11-17';
    const person = { birth_date: '1980-04-10', retirement_age_months: 65 * 12, planning_age_years: 95 };
    expect(planPersonAgeProblem(person, today)).toBeNull();
    expect(planPersonAgeProblem({ ...person, retirement_age_months: 120 }, today)?.field).toBe('retirement_age_months');
    expect(planPersonAgeProblem({ ...person, retirement_age_months: null }, today)).toBeNull();
    expect(planPersonAgeProblem({ ...person, retirement_age_months: 100 * 12 }, today)?.field).toBe('retirement_age_months');
    expect(planPersonAgeProblem({ ...person, planning_age_years: 46 }, today)?.field).toBe('planning_age_years');
    // Only what was sent: a stored retirement age below today's isn't refused for a new plan-to age.
    expect(planPersonAgeProblem({ ...person, retirement_age_months: 120 }, today, ['planning_age_years'])).toBeNull();
    expect(planPersonAgeProblem({ ...person, retirement_age_months: 100 * 12 }, today, ['planning_age_years'])?.field).toBe('planning_age_years');
  });

  it('keeps a self, spouse or partner at least 16', () => {
    expect(adultAgeProblem('2026-01-01', 'self', '2026-11-17')?.field).toBe('birth_date');
    expect(adultAgeProblem('2010-11-17', 'partner', '2026-11-17')).toBeNull();
    expect(adultAgeProblem('2010-11-18', 'spouse', '2026-11-17')).not.toBeNull();
    expect(adultAgeProblem('2026-01-01', 'child', '2026-11-17')).toBeNull();
  });

  it('refuses a pension or annuity of nothing, and says the most an amount may be', () => {
    expect(cashFlowAmountProblem({ kind: 'pension', amount: '0.00' })?.field).toBe('amount');
    expect(cashFlowAmountProblem({ kind: 'annuity', amount: 0 })).not.toBeNull();
    expect(cashFlowAmountProblem({ kind: 'windfall', amount: 0 })).toBeNull();
    expect(retirementAmountProblem('Salary', 10_000_000_000)).toBe('Salary must be at most 9,999,999,999.99');
    expect(retirementAmountProblem('Salary', -1)).toBe('Salary must be zero or more');
    expect(retirementPlanPersonBodySchema.safeParse({ salary_growth_percent: 10.001 }).success).toBe(false);
    expect(retirementPlanPersonBodySchema.safeParse({ salary_growth_percent: 10 }).success).toBe(true);
  });

  it('takes a field’s whole group back to the base, and reads ?fields', () => {
    expect(overriddenFieldsWithout('accounts', ['included', 'annual_contribution', 'contribution_percent'], ['annual_contribution'])).toEqual(['included']);
    expect(overriddenFieldsWithout('spending', ['fate', 'change_percent', 'milestone_kind', 'milestone_person_id', 'milestone_age_years', 'milestone_date', 'milestone_account_id', 'inflation_class'], ['milestone_date'])).toEqual(['inflation_class']);
    expect(retirementAccountFieldsQuery.parse({ fields: 'included, contribution_percent' })).toEqual({ fields: ['included', 'contribution_percent'] });
    expect(retirementAccountFieldsQuery.parse({})).toEqual({ fields: undefined });
    expect(retirementAccountFieldsQuery.safeParse({ fields: 'included,stock_percent' }).success).toBe(false);
    expect(retirementAccountFieldsQuery.safeParse({ fields: ',' }).success).toBe(false);
    // Only an absent parameter is the whole row: an empty one names no field, and is refused.
    expect(retirementAccountFieldsQuery.safeParse({ fields: '' }).success).toBe(false);
    expect(retirementPersonFieldsQuery.safeParse({ fields: '' }).success).toBe(false);
    expect(retirementSpendingFieldsQuery.parse({ fields: 'milestone_account_uuid' })).toEqual({ fields: ['milestone_account_id'] });
  });

  it('takes an as-of date back with the figures it dates, once none of them stays overridden', () => {
    expect(overriddenFieldsWithout('people', ['annual_salary', 'salary_as_of', 'retirement_age_months'], ['annual_salary'])).toEqual(['retirement_age_months']);
    // The benefit's date dates both its figures: it stays while one of them does.
    expect(overriddenFieldsWithout('people', ['ss_benefit_at_fra', 'ss_benefit_in_payment', 'ss_benefit_as_of'], ['ss_benefit_at_fra'])).toEqual(['ss_benefit_in_payment', 'ss_benefit_as_of']);
    expect(overriddenFieldsWithout('people', ['ss_benefit_at_fra', 'ss_benefit_in_payment', 'ss_benefit_as_of'], ['ss_benefit_at_fra', 'ss_benefit_in_payment'])).toEqual([]);
    // A date overridden without its figures, and a reset of something else, leaves it.
    expect(overriddenFieldsWithout('people', ['salary_as_of', 'planning_age_years'], ['planning_age_years'])).toEqual(['salary_as_of']);
    expect(overriddenFieldsWithout('accounts', ['annual_contribution', 'contribution_percent', 'employer_match_percent', 'employer_match_limit_percent', 'contributions_as_of'], ['annual_contribution'])).toEqual([
      'employer_match_percent',
      'employer_match_limit_percent',
      'contributions_as_of',
    ]);
    expect(overriddenFieldsWithout('accounts', ['included', 'annual_employer_contribution', 'contributions_as_of'], ['annual_employer_contribution'])).toEqual(['included']);
    expect(SCENARIO_AS_OF_FOLLOWS.people.salary_as_of).toEqual(['annual_salary']);
  });

  it('reads a bulk cash-flow body', () => {
    const uuid = '0193a2b4-0000-7000-8000-000000000001';
    expect(retirementCashFlowsBulkBodySchema.safeParse({ action: 'delete', flow_uuids: [uuid] }).success).toBe(true);
    expect(retirementCashFlowsBulkBodySchema.safeParse({ action: 'update', flow_uuids: [uuid], changes: {} }).success).toBe(false);
    expect(retirementCashFlowsBulkBodySchema.safeParse({ action: 'update', flow_uuids: [uuid], changes: { amount: 5 } }).success).toBe(false);
    expect(retirementCashFlowsBulkBodySchema.safeParse({ action: 'delete', flow_uuids: [uuid, uuid] }).success).toBe(false);
  });

  it('ranks the plan’s choices first, and never a row that only repeats the default', () => {
    const acct = (id: number, extra: Partial<InclusionAccount> = {}): InclusionAccount => ({
      id,
      account_type: 'investment',
      subtype: null,
      type: 'Asset',
      tax_treatment: 'taxable',
      tax_split: null,
      close_account: false,
      hide_account: false,
      ...extra,
    });
    const accounts = Array.from({ length: 41 }, (_, i) => acct(i + 1));
    const balances = new Map(accounts.map((a) => [a.id, a.id * 10]));
    // Account 1 has the smallest balance: left out.
    let inclusion = planAccountInclusion(accounts, balances, [], null);
    expect(inclusion.included.size).toBe(41);
    expect(inclusion.kept.has(1)).toBe(false);
    // A row that repeats the default (included, not chosen) is no choice.
    inclusion = planAccountInclusion(accounts, balances, [{ account_id: 1, included: true, included_chosen: false, overridden_fields: [] }], null);
    expect(inclusion.kept.has(1)).toBe(false);
    // A scenario's own choice is.
    inclusion = planAccountInclusion(accounts, balances, [], [{ account_id: 1, included: true, included_chosen: false, overridden_fields: ['included'] }]);
    expect(inclusion.kept.has(1)).toBe(true);
    // A row not chosen follows the default: hidden, it is left out.
    const hidden = accounts.map((a) => (a.id === 41 ? { ...a, hide_account: true } : a));
    inclusion = planAccountInclusion(hidden, balances, [{ account_id: 41, included: true, included_chosen: false, overridden_fields: [] }], null);
    expect(inclusion.included.has(41)).toBe(false);
    expect(inclusion.kept.has(1)).toBe(true);
  });
});
