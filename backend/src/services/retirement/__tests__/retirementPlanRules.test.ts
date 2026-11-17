import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  DISCLOSURE_TEXT,
  RETIREMENT_RETURN_SETS,
  defaultAccountIncluded,
  defaultSpendingFate,
  mergeScenario,
  overriddenFieldsAfter,
  overriddenGroupLeads,
  phasesProblem,
  splitFractions,
  taxSplitProblem,
  taxSplitSchema,
  retirementPlanSettingsPatchSchema,
  retirementPlanSettingsSchema,
  settingsReturns,
  suggestedTaxTreatment,
  cashFlowProblem,
  ACCOUNT_SUBTYPES,
} from '@nuggets/shared';

describe('taxSplitSchema', () => {
  it('takes parts of the bucket treatments summing to exactly 100, two or more above zero', () => {
    expect(taxSplitSchema.safeParse({ traditional: 55, roth: 35, taxable: 10 }).success).toBe(true);
    expect(taxSplitSchema.safeParse({ traditional: 33.33, roth: 33.33, taxable: 33.34, hsa: 0 }).success).toBe(true);
    for (const bad of [
      { traditional: 100 },
      { traditional: 100, roth: 0 },
      { traditional: 50, roth: 49.99 },
      { traditional: 50.005, roth: 49.995 },
      { traditional: 120, roth: -20 },
      { traditional: 50, mixed: 50 },
      { traditional: 50, none: 50 },
      { traditional: '50', roth: 50 },
    ]) {
      expect(taxSplitSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(taxSplitProblem({ traditional: 60, roth: 30 })).toMatch(/add up to 100/);
    expect(splitFractions({ traditional: 55, roth: 45, cash: 0 })).toEqual({ traditional: 0.55, roth: 0.45 });
  });

  it('is never suggested: an account is mixed only when the member says so', () => {
    expect(suggestedTaxTreatment({ account_type: 'investment', subtype: '401k' })).toBe('traditional');
  });
});

describe('retirementPlanSettingsSchema', () => {
  it('fills an empty document with the defaults', () => {
    expect(retirementPlanSettingsSchema.parse({})).toEqual(DEFAULT_RETIREMENT_SETTINGS);
    expect(DEFAULT_RETIREMENT_SETTINGS).toMatchObject({
      inflation_percent: 2.4,
      return_set: 'vanguard_2026_09',
      withdrawal_order: 'conventional',
      ss_cut: { enabled: true, from_year: 2033, percent: 22 },
      spending_curve: 'flat',
      target: { min_ending_balance: '0.00' },
    });
  });

  it('refuses slow-go at or after no-go, in a patch and on the merged document', () => {
    const patch = retirementPlanSettingsPatchSchema.safeParse({ phases: { slow_go_age: 85, no_go_age: 85 } });
    expect(patch.success).toBe(false);
    expect(patch.error?.issues[0]?.path).toEqual(['phases', 'slow_go_age']);
    // One age sent: the other is the default's (no-go 85).
    const whole = retirementPlanSettingsSchema.safeParse({ phases: { slow_go_age: 90 } });
    expect(whole.success).toBe(false);
    expect(whole.error?.issues[0]?.path).toEqual(['phases', 'slow_go_age']);
    expect(phasesProblem({ phases: { ...DEFAULT_RETIREMENT_SETTINGS.phases, slow_go_age: 86 } })).not.toBeNull();
    expect(retirementPlanSettingsSchema.parse({ phases: { slow_go_age: 70, no_go_age: 80 } }).phases).toMatchObject({ slow_go_age: 70, no_go_age: 80 });
  });

  it('keeps the defaults beside a nested key it is sent', () => {
    const settings = retirementPlanSettingsSchema.parse({ ss_cut: { percent: 30 }, effective_tax_percent: { salary: 25 } });
    expect(settings.ss_cut).toEqual({ enabled: true, from_year: 2033, percent: 30 });
    expect(settings.effective_tax_percent).toMatchObject({ salary: 25, traditional: 15 });
  });

  it.each([
    [{ inflation: 2 }, 'an unknown key'],
    [{ ss_cut: { pct: 2 } }, 'an unknown nested key'],
    [{ return_set: 'mine' }, 'an unknown return set'],
    [{ target: { min_ending_balance: '10.123' } }, 'an amount with 3 decimals'],
    [{ target: { min_ending_balance: 100 } }, 'an amount as a number'],
    [{ phases: { slow_go_age: 30 } }, 'an age below 50'],
    [{ effective_tax_percent: { roth: 101 } }, 'a rate over 100'],
  ])('refuses %j (%s)', (body, _why) => {
    expect(retirementPlanSettingsPatchSchema.safeParse(body).success).toBe(false);
  });
});

describe('return sets', () => {
  it('reads the chosen set, or the custom returns', () => {
    expect(settingsReturns(DEFAULT_RETIREMENT_SETTINGS)).toEqual({ stock_percent: 5.8, bond_percent: 4.3, cash_percent: 3.0 });
    expect(settingsReturns({ ...DEFAULT_RETIREMENT_SETTINGS, return_set: 'jpm_2027' })).toEqual({ stock_percent: 7.5, bond_percent: 4.6, cash_percent: 3.1 });
    const custom = { stock_percent: 6, bond_percent: 3, cash_percent: 1 };
    expect(settingsReturns({ ...DEFAULT_RETIREMENT_SETTINGS, return_set: 'custom', custom_returns: custom })).toEqual(custom);
  });

  it('dates and sources every set, and marks the approximate figures', () => {
    for (const set of Object.values(RETIREMENT_RETURN_SETS)) {
      expect(set.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(set.source_url).toMatch(/^https:\/\//);
      // Which figures are the source's and which approximate, in the label itself and the note.
      expect(set.label).toMatch(/approximate|our own/i);
      expect(set.source_note).toMatch(/approximate/i);
      expect(set.source_note).toMatch(/volatilities the simulation uses are Vanguard’s from March 2026/);
    }
    expect(RETIREMENT_RETURN_SETS.vanguard_2026_09.label).toBe('Vanguard VCMM stock figure, September 2026 (bond and cash approximate)');
    expect(RETIREMENT_RETURN_SETS.vanguard_2026_09.source_note).toMatch(/Approximate, not Vanguard’s published figures: the bond and cash returns/);
    expect(DISCLOSURE_TEXT).toMatch(/^These projections are hypothetical/);
  });
});

describe('suggestedTaxTreatment', () => {
  it.each([
    [{ account_type: 'investment', subtype: '401k' }, 'traditional'],
    [{ account_type: 'investment', subtype: 'IRA' }, 'traditional'],
    [{ account_type: 'investment', subtype: 'Roth IRA' }, 'roth'],
    [{ account_type: 'investment', subtype: 'Stocks' }, 'taxable'],
    [{ account_type: 'savings', subtype: 'Cash' }, 'cash'],
    [{ account_type: 'investment', subtype: 'none' }, 'taxable'],
    [{ account_type: 'checking' }, 'cash'],
    [{ account_type: 'savings' }, 'cash'],
    [{ account_type: 'cash', subtype: null }, 'cash'],
    [{ account_type: 'mortgage' }, 'none'],
    [{ type: 'Liability', account_type: 'other', subtype: '401k' }, 'none'],
    [{ account_type: 'business' }, 'none'],
    [{ account_type: 'other', subtype: 'constructor' }, 'none'],
    // Every kind the form offers, by its stored value, without case.
    [{ account_type: 'investment', subtype: 'Roth 401k' }, 'roth'],
    [{ account_type: 'investment', subtype: '403b' }, 'traditional'],
    [{ account_type: 'investment', subtype: '457b' }, 'traditional'],
    [{ account_type: 'investment', subtype: 'SEP IRA' }, 'traditional'],
    [{ account_type: 'investment', subtype: 'simple ira' }, 'traditional'],
    [{ account_type: 'savings', subtype: 'HSA' }, 'hsa'],
    [{ account_type: 'investment', subtype: '529' }, '529'],
    [{ account_type: 'other', subtype: 'Pension' }, 'pension'],
    [{ account_type: 'other', subtype: 'Annuity' }, 'pension'],
    // Free text the list doesn't have suggests nothing of its own: the type decides.
    [{ account_type: 'investment', subtype: 'Roth-ish 401(k)' }, 'taxable'],
    [{ account_type: 'other', subtype: 'Union pension plan' }, 'none'],
  ])('%j → %s', (accountRow, treatment) => {
    expect(suggestedTaxTreatment(accountRow)).toBe(treatment);
  });

  it('never reads the name', () => {
    expect(suggestedTaxTreatment({ account_type: 'investment', name: 'Fidelity Roth 401(k)' } as Parameters<typeof suggestedTaxTreatment>[0])).toBe('taxable');
  });

  it('suggests a treatment for every kind the form offers, never mixed', () => {
    for (const kind of ACCOUNT_SUBTYPES) {
      expect(suggestedTaxTreatment({ account_type: 'investment', subtype: kind.value })).toBe(kind.tax_treatment);
      expect(kind.tax_treatment).not.toBe('mixed');
    }
    expect(ACCOUNT_SUBTYPES.slice(0, 1).map((k) => k.value)).toEqual(['401k']);
    expect(ACCOUNT_SUBTYPES.map((k) => k.value)).toEqual(expect.arrayContaining(['401k', 'IRA', 'Roth IRA', 'Stocks', 'Cash']));
  });

  it('includes an open, shown account by its treatment or suggestion', () => {
    expect(defaultAccountIncluded({ account_type: 'checking' })).toBe(true);
    expect(defaultAccountIncluded({ account_type: 'checking', hide_account: true })).toBe(false);
    expect(defaultAccountIncluded({ account_type: 'checking', close_account: true })).toBe(false);
    expect(defaultAccountIncluded({ account_type: 'loan' })).toBe(false);
    expect(defaultAccountIncluded({ account_type: 'business', tax_treatment: 'cash' })).toBe(true);
    expect(defaultAccountIncluded({ account_type: 'investment', tax_treatment: 'none' })).toBe(false);
  });
});

describe('defaultSpendingFate', () => {
  it.each([
    ['Health', 'healthcare'],
    ['Medical bills', 'healthcare'],
    ['DENTAL', 'healthcare'],
    ['Car insurance', 'general'],
    ['Health insurance', 'healthcare'],
    ['Groceries', 'general'],
    [null, 'general'],
  ])('%s → %s', (category, inflation) => {
    expect(defaultSpendingFate({ category_name: category })).toEqual({
      fate: 'continues',
      amount_basis: 'actual',
      inflation_class: inflation,
      follows_curve: false,
      change_percent: null,
      milestone: null,
    });
  });
});

describe('mergeScenario', () => {
  const base = {
    settings: DEFAULT_RETIREMENT_SETTINGS,
    people: [
      { person_uuid: 'a', retirement_age_months: 780 },
      { person_uuid: 'b', retirement_age_months: 800 },
    ],
    accounts: [{ account_uuid: 'x', included: true }],
    spending: [{ budget_item_uuid: 'travel', fate: 'continues' }],
    cash_flows: [
      { uuid: 'car', overrides_cash_flow_uuid: null, excluded: false, amount: 1 },
      { uuid: 'pension', overrides_cash_flow_uuid: null, excluded: false, amount: 2 },
      { uuid: 'roof', overrides_cash_flow_uuid: null, excluded: false, amount: 3 },
    ],
  };

  it('is the base, tagged, without a scenario', () => {
    const merged = mergeScenario(base, null);
    expect(merged.settings).toBe(DEFAULT_RETIREMENT_SETTINGS);
    expect(merged.people.map((p) => p.source)).toEqual(['base', 'base']);
    expect(merged.cash_flows.map((f) => f.uuid)).toEqual(['car', 'pension', 'roof']);
  });

  it('replaces rows by key, adds new ones, and merges the settings', () => {
    const merged = mergeScenario(base, {
      settings: { ss_cut: { percent: 30 }, return_set: 'cautious' },
      people: [{ person_uuid: 'b', retirement_age_months: 744 }],
      accounts: [{ account_uuid: 'y', included: true }],
      spending: [{ budget_item_uuid: 'travel', fate: 'ends' }],
      cash_flows: [
        { uuid: 'car2', overrides_cash_flow_uuid: 'car', excluded: false, amount: 10 },
        { uuid: 'no-roof', overrides_cash_flow_uuid: 'roof', excluded: true, amount: 0 },
        { uuid: 'boat', overrides_cash_flow_uuid: null, excluded: false, amount: 4 },
        { uuid: 'nothing', overrides_cash_flow_uuid: null, excluded: true, amount: 5 },
      ],
    });
    expect(merged.settings.ss_cut).toEqual({ enabled: true, from_year: 2033, percent: 30 });
    expect(merged.settings.return_set).toBe('cautious');
    expect(merged.settings.inflation_percent).toBe(2.4);
    expect(merged.people).toEqual([
      { person_uuid: 'a', retirement_age_months: 780, source: 'base' },
      { person_uuid: 'b', retirement_age_months: 744, source: 'scenario' },
    ]);
    expect(merged.accounts).toEqual([
      { account_uuid: 'x', included: true, source: 'base' },
      { account_uuid: 'y', included: true, source: 'scenario' },
    ]);
    expect(merged.spending).toEqual([{ budget_item_uuid: 'travel', fate: 'ends', source: 'scenario' }]);
    expect(merged.cash_flows.map((f) => [f.uuid, f.amount, f.source])).toEqual([
      ['car2', 10, 'scenario'],
      ['pension', 2, 'base'],
      ['boat', 4, 'scenario'],
    ]);
  });
});

describe('mergeScenario: only the fields a scenario row overrides', () => {
  const base = {
    settings: DEFAULT_RETIREMENT_SETTINGS,
    people: [{ person_uuid: 'a', retirement_age_months: 780, annual_salary: '100000.00', overridden_fields: [] as string[] }],
    accounts: [] as { account_uuid: string; included: boolean; overridden_fields: string[] }[],
    spending: [] as { budget_item_uuid: string; fate: string; follows_curve: boolean; overridden_fields: string[] }[],
    cash_flows: [{ uuid: 'pension', name: 'Union pension', amount: '1100.00', overrides_cash_flow_uuid: null as string | null, excluded: false, overridden_fields: [] as string[] }],
  };

  it('takes the base row for every field not overridden, and the defaults where the base has no row', () => {
    const merged = mergeScenario(
      base,
      {
        settings: {},
        // Written when the base salary was 90,000: only the age is the scenario's.
        people: [{ person_uuid: 'a', retirement_age_months: 840, annual_salary: '90000.00', overridden_fields: ['retirement_age_months'] }],
        accounts: [],
        spending: [{ budget_item_uuid: 'new', fate: 'excluded', follows_curve: true, overridden_fields: ['follows_curve'] }],
        cash_flows: [{ uuid: 'change', name: 'Pension', amount: '1500.00', overrides_cash_flow_uuid: 'pension', excluded: false, overridden_fields: ['amount'] }],
      },
      { spending: () => ({ fate: 'continues', follows_curve: false }) },
    );
    expect(merged.people[0]).toMatchObject({ retirement_age_months: 840, annual_salary: '100000.00', source: 'scenario' });
    expect(merged.spending[0]).toMatchObject({ fate: 'continues', follows_curve: true, source: 'scenario' });
    expect(merged.cash_flows[0]).toMatchObject({ uuid: 'change', name: 'Union pension', amount: '1500.00', source: 'scenario' });
  });

  it('overrides a field with the rest of its group, keeping the order and what was overridden', () => {
    expect(overriddenFieldsAfter('spending', ['follows_curve'], ['change_percent'])).toEqual([
      'fate',
      'change_percent',
      'milestone_kind',
      'milestone_person_id',
      'milestone_age_years',
      'milestone_date',
      'milestone_account_id',
      'follows_curve',
    ]);
    expect(overriddenFieldsAfter('accounts', [], ['expected_return_percent'])).toEqual(['expected_return_percent']);
    expect(overriddenFieldsAfter('cash_flows', ['amount'], ['excluded', 'end_date'])).toEqual(['amount', 'end_kind', 'end_person_id', 'end_age_years', 'end_date']);
    expect(overriddenGroupLeads('cash_flows', ['amount', 'end_kind', 'end_person_id', 'end_age_years', 'end_date'])).toEqual(['amount', 'end_kind']);
  });
});

describe('cashFlowProblem', () => {
  const flow = (over: Partial<Parameters<typeof cashFlowProblem>[0]> = {}): Parameters<typeof cashFlowProblem>[0] => ({
    frequency: 'monthly',
    every_n_years: null,
    start_kind: 'now',
    start_person_id: null,
    start_age_years: null,
    start_date: null,
    end_kind: 'never',
    end_person_id: null,
    end_age_years: null,
    end_date: null,
    ...over,
  });

  it('refuses an end before the start on dates', () => {
    expect(cashFlowProblem(flow({ start_kind: 'date', start_date: '2030-01-01', end_kind: 'date', end_date: '2029-12-31' }))?.field).toBe('end_date');
    expect(cashFlowProblem(flow({ start_kind: 'date', start_date: '2030-01-01', end_kind: 'date', end_date: '2030-01-01' }))).toBeNull();
  });

  it("refuses an end at a younger age of the same person than the start's", () => {
    const ages = (start: number, end: number, endPerson = 7) =>
      cashFlowProblem(flow({ start_kind: 'person_age', start_person_id: 7, start_age_years: start, end_kind: 'person_age', end_person_id: endPerson, end_age_years: end }));
    expect(ages(70, 65)?.field).toBe('end_age_years');
    expect(ages(65, 65)).toBeNull();
    expect(ages(65, 70)).toBeNull();
    // Two people's ages can't be compared without their birth dates.
    expect(ages(70, 65, 8)).toBeNull();
  });
});
