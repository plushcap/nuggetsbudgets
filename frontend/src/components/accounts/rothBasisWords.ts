import type { BasisEntryKind, BasisRuleSource } from '@nuggets/shared';

/** How the Roth basis views name its values. */

export const BASIS_RULE_SOURCE_LABEL: Record<BasisRuleSource, string> = {
  pre_tax: 'Pre-tax',
  roth: 'Roth',
  employer: 'Employer (pre-tax)',
  after_tax: 'After-tax',
  plan_split: 'The plan’s contribution split',
};

export const BASIS_KIND_LABEL: Record<BasisEntryKind, string> = {
  contribution: 'Contribution',
  conversion: 'Conversion',
  rollover_in: 'Rollover in',
  distribution: 'Distribution',
  opening: 'Opening basis',
  correction: 'Correction',
};

/** An amount in dollars as the API takes it: decimal text with two places. */
export const amountText = (dollars: number): string => dollars.toFixed(2);
