import { RETIREMENT_LIMITS, splitFractions, suggestedTaxTreatment, taxSplitSchema, taxTreatment, type ModelTaxTreatment, type TaxTreatment } from '@nuggets/shared';

/** A stored split (percent) as fractions, or null when there is none or it doesn't read (taxSplitSchema). */
export function readSplit(stored: unknown): Partial<Record<ModelTaxTreatment, number>> | null {
  if (stored === null || stored === undefined) return null;
  const parsed = taxSplitSchema.safeParse(stored);
  return parsed.success ? splitFractions(parsed.data) : null;
}

/**
 * How a plan reads an account: its treatment, its balance in cents (null: unavailable, or past
 * what a projection reads), its split, and whether the model can have it at all (a balance, a
 * treatment other than none, a mixed account's split that reads). The model's build and the
 * include limit's count (refusePlanAccountLimit) both read it.
 */
export function accountReading(
  account: { id: number; account_type: string; subtype: string | null; type: string | null; tax_treatment: string | null; tax_split: unknown },
  balances: Map<number, number> | null,
) {
  const treatment = (account.tax_treatment as TaxTreatment | null) ?? suggestedTaxTreatment(account as Parameters<typeof suggestedTaxTreatment>[0]);
  const balance = balances ? (balances.get(account.id) ?? 0) : null;
  const summed = balance === null ? null : Math.round(balance * 100);
  // A balance past what a projection reads (a sum of amounts can be more than any one) is left out, as an unavailable one is.
  const outOfRange = summed !== null && Math.abs(summed) > RETIREMENT_LIMITS.amount_cents;
  const balanceCents = outOfRange ? null : summed;
  const mixed = treatment === taxTreatment.enum.mixed;
  // A mixed account's split as stored (the database holds one exactly when it is mixed).
  const taxSplit = mixed ? readSplit(account.tax_split) : null;
  const inModel = balanceCents !== null && treatment !== taxTreatment.enum.none && (!mixed || taxSplit !== null);
  return { treatment, outOfRange, balanceCents, mixed, taxSplit, inModel };
}

