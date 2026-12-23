import { describe, it, expect } from 'vitest';
import { DEFAULT_RETIREMENT_SETTINGS, spendingAtRetirementCents, type RetirementModel, type RetirementModelSpendingItem, type RetirementModelSpendingMeta } from '@nuggets/shared';
import { spendingGroups, spendingTotals, todayCents, UNCATEGORIZED } from '../spendingGroups';

const meta = (over: Partial<RetirementModelSpendingMeta> & { budget_item_uuid: string }): RetirementModelSpendingMeta => ({
  name: over.budget_item_uuid,
  category_uuid: null,
  category_name: null,
  parent_category_uuid: null,
  parent_category_name: null,
  priority: 'Essential',
  source: 'default',
  actual_monthly_cents: 0,
  actual_source: 'history',
  history_months: 12,
  planned_monthly_cents: 0,
  row: null,
  one_offs: [],
  actual_with_one_offs_monthly_cents: 0,
  short_history: false,
  loan_account_uuid: null,
  loan_payoff_date: null, loan_change_percent: null,
  ...over,
});

const line = (uuid: string, over: Partial<RetirementModelSpendingItem> = {}): RetirementModelSpendingItem => ({
  budget_item_uuid: uuid,
  name: uuid,
  monthly_cents: 10_000,
  essential: true,
  fate: 'continues',
  change_percent: null,
  milestone: null,
  inflation_class: 'general',
  follows_curve: false,
  ...over,
});

describe('spendingGroups', () => {
  it('groups by top-level category, then subcategory (the items in the category itself first), Uncategorized last', () => {
    const groups = spendingGroups([
      meta({ budget_item_uuid: 'none' }),
      meta({ budget_item_uuid: 'water', category_uuid: 'util', category_name: 'Utilities', parent_category_uuid: 'home', parent_category_name: 'Home' }),
      meta({ budget_item_uuid: 'rent', category_uuid: 'home', category_name: 'Home' }),
      meta({ budget_item_uuid: 'fix', category_uuid: 'other-home', category_name: 'Other', parent_category_uuid: 'home', parent_category_name: 'Home' }),
      meta({ budget_item_uuid: 'snacks', category_uuid: 'other-food', category_name: 'Other', parent_category_uuid: 'food', parent_category_name: 'food' }),
      meta({ budget_item_uuid: 'power', category_uuid: 'util', category_name: 'Utilities', parent_category_uuid: 'home', parent_category_name: 'Home' }),
    ]);
    expect(groups.map((g) => [g.name, g.uncategorized, g.subgroups.map((s) => [s.name, s.items.map((i) => i.budget_item_uuid)])])).toEqual([
      ['food', false, [['Other', ['snacks']]]],
      [
        'Home',
        false,
        [
          [null, ['rent']],
          ['Other', ['fix']],
          ['Utilities', ['water', 'power']],
        ],
      ],
      [UNCATEGORIZED, true, [[null, ['none']]]],
    ]);
    expect(groups[1]?.items.map((i) => i.budget_item_uuid)).toEqual(['rent', 'fix', 'water', 'power']);
  });

  it('adds a group’s lines today and at retirement, essential and optional apart', () => {
    const lines = new Map([
      ['a', line('a', { monthly_cents: 10_000, essential: true })],
      ['b', line('b', { monthly_cents: 4_000, essential: false })],
      ['c', line('c', { monthly_cents: 2_000, essential: false, fate: 'starts' })],
      ['d', line('d', { monthly_cents: 1_000, essential: true, fate: 'excluded' })],
    ]);
    const at = new Map([
      ['a', 10_000],
      ['b', 2_000],
      ['c', 2_000],
      ['d', 0],
    ]);
    expect(spendingTotals(['a', 'b', 'c', 'd'], lines, at)).toEqual({
      today: 14_000,
      essentialToday: 10_000,
      optionalToday: 4_000,
      retired: 14_000,
      essentialRetired: 10_000,
      optionalRetired: 4_000,
    });
    expect(todayCents(lines.get('c'))).toBe(0);
    expect(todayCents(undefined)).toBe(0);
  });
});

describe('spendingAtRetirementCents', () => {
  // Sam retires at 62, in May 2032.
  const model = (spending: RetirementModelSpendingItem[]): RetirementModel => ({
    start_date: '2026-11-17',
    settings: DEFAULT_RETIREMENT_SETTINGS,
    people: [
      {
        uuid: 'sam',
        name: 'Sam',
        birth_date: '1970-05-15',
        relationship: 'self',
        in_plan: true,
        retirement_age_months: 62 * 12,
        annual_salary_cents: 12_000_000,
        salary_growth_percent: 0,
        ss_benefit_at_fra_cents: null,
        ss_claim_age_months: 67 * 12,
        planning_age_years: 95,
        death_age_years: null,
        ss_benefit_in_payment_cents: null,
        healthcare: null,
      } as unknown as RetirementModel['people'][number],
    ],
    accounts: [],
    spending,
    cash_flows: [],
  });

  it('is each line by its fate as the household retires, in today’s dollars', () => {
    const at = spendingAtRetirementCents(
      model([
        line('goes-on'),
        line('ends-at-retirement', { fate: 'ends' }),
        line('ends-later', { fate: 'ends', milestone: { kind: 'date', date: '2040-01-01' } }),
        line('ended-before', { fate: 'ends', milestone: { kind: 'date', date: '2031-03-01' } }),
        line('halved', { fate: 'changes', change_percent: -50 }),
        line('changes-later', { fate: 'changes', change_percent: 20, milestone: { kind: 'date', date: '2035-01-01' } }),
        line('starts-at-retirement', { fate: 'starts' }),
        line('starts-later', { fate: 'starts', milestone: { kind: 'date', date: '2040-01-01' } }),
        line('left-out', { fate: 'excluded' }),
      ]),
    );
    expect(Object.fromEntries(at)).toEqual({
      'goes-on': 10_000,
      'ends-at-retirement': 0,
      'ends-later': 10_000,
      'ended-before': 0,
      halved: 5_000,
      'changes-later': 10_000,
      'starts-at-retirement': 10_000,
      'starts-later': 0,
      'left-out': 0,
    });
  });
});
