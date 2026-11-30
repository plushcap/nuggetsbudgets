import type { PaycheckCountsAs, PaycheckEffect, PaycheckTaxTreatment } from './paychecks.js';

/**
 * The paycheck categories a ledger starts with: seeded when it is created, and added back, the
 * ones missing, by "Restore defaults" (ledger admins). Data, not rules: once seeded they are the
 * ledger's own rows, which it renames, moves, merges or deletes like any it makes; nothing reads
 * this list but the seeding and the restore.
 *
 * Each default has a `default_key`, stored on its row, which stays when the row is renamed, so
 * "Restore defaults" can tell which are missing. A key is never renamed or reused (a ledger's
 * rows carry it); the list only grows. Keys have no digits: a key's name holding a code with
 * digits reads to the secret scan as a credential.
 */

export interface PaycheckDefaultCategory {
  default_key: string;
  name: string;
  tax_treatment: PaycheckTaxTreatment | null;
  counts_as: PaycheckCountsAs | null;
}

export interface PaycheckDefaultGroup {
  default_key: string;
  name: string;
  effect: PaycheckEffect;
  categories: readonly PaycheckDefaultCategory[];
}

const category = (default_key: string, name: string, counts_as: PaycheckCountsAs | null, tax_treatment: PaycheckTaxTreatment | null = null): PaycheckDefaultCategory => ({
  default_key,
  name,
  tax_treatment,
  counts_as,
});

/** The default groups, in order, each with its categories in order. */
export const PAYCHECK_CATEGORY_DEFAULTS: readonly PaycheckDefaultGroup[] = [
  {
    default_key: 'earnings',
    name: 'Earnings',
    effect: 'adds_to_gross',
    categories: [
      category('regular_pay', 'Regular pay', 'regular_pay'),
      category('overtime', 'Overtime', 'regular_pay'),
      category('bonus', 'Bonus', 'irregular_pay'),
      category('commission', 'Commission', 'commission_pay'),
      category('paid_time_off', 'Paid time off', 'regular_pay'),
      category('other_earnings', 'Other earnings', 'irregular_pay'),
    ],
  },
  {
    default_key: 'taxes',
    name: 'Taxes',
    effect: 'comes_off_net',
    categories: [
      category('federal_income_tax', 'Federal income tax', 'federal_income_tax'),
      category('social_security', 'Social Security', 'social_security_tax'),
      category('medicare', 'Medicare', 'medicare_tax'),
      category('state_income_tax', 'State income tax', 'state_income_tax'),
      category('local_income_tax', 'Local income tax', 'local_income_tax'),
      category('state_disability_paid_leave', 'State disability or paid leave', 'state_disability_tax'),
    ],
  },
  {
    default_key: 'retirement',
    name: 'Retirement',
    effect: 'comes_off_net',
    categories: [
      category('pretax_retirement_deferral', 'Traditional 401(k)/403(b)', 'pretax_retirement_deferral', 'pre_tax'),
      category('roth_retirement_deferral', 'Roth 401(k)/403(b)', 'roth_retirement_deferral', 'after_tax'),
      category('after_tax_retirement_deferral', 'After-tax 401(k)', 'after_tax_retirement_deferral', 'after_tax'),
      category('retirement_loan_repayment', '401(k) loan repayment', 'retirement_loan_repayment', 'after_tax'),
    ],
  },
  {
    default_key: 'health_benefits',
    name: 'Health & benefits',
    effect: 'comes_off_net',
    categories: [
      category('hsa', 'HSA', 'hsa_contribution', 'pre_tax'),
      category('health_fsa', 'Health FSA', 'health_fsa_contribution', 'pre_tax'),
      category('dependent_care_fsa', 'Dependent care FSA', 'dependent_care_fsa_contribution', 'pre_tax'),
      category('medical', 'Medical', 'health_premium', 'pre_tax'),
      category('dental', 'Dental', 'health_premium', 'pre_tax'),
      category('vision', 'Vision', 'health_premium', 'pre_tax'),
      category('life_insurance', 'Life insurance', null, 'after_tax'),
      category('disability_insurance', 'Disability insurance', null, 'after_tax'),
    ],
  },
  {
    default_key: 'other_deductions',
    name: 'Other deductions',
    effect: 'comes_off_net',
    categories: [
      category('union_dues', 'Union dues', null, 'after_tax'),
      category('charity', 'Charity', null, 'after_tax'),
      category('garnishment', 'Garnishment', null, 'after_tax'),
      category('other_deduction', 'Other deduction', null, 'after_tax'),
    ],
  },
  {
    default_key: 'employer_paid',
    name: 'Employer-paid',
    effect: 'no_effect',
    categories: [
      category('employer_retirement_match', '401(k) match', 'employer_retirement_match'),
      category('employer_hsa', 'Employer HSA', 'employer_hsa_contribution'),
      category('employer_health_cost', 'Employer health cost', null),
    ],
  },
];
