import { retirementFieldLabel } from '@nuggets/shared';

/** Where a form's label reads badly in a summary line ("Travel: In retirement it"), the summary's own words. */
const SUMMARY_LABELS: Readonly<Record<string, string>> = { fate: 'Fate in retirement' };

/**
 * A field's name as the scenario summaries say it ("retirement_age_months" → "Retirement age"):
 * the page's label for it (@nuggets/shared), a key it doesn't know in words.
 */
export function fieldLabel(field: string): string {
  return SUMMARY_LABELS[field] ?? retirementFieldLabel(field);
}
