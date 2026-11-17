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


/** An account the include limit ranks: its id, whether the plan chose it (explicit), its balance. */
export interface LimitCandidate {
  id: number;
  explicit: boolean;
  balanceCents: number;
}

/**
 * The accounts kept when more than RETIREMENT_LIMITS.plan_accounts are included: those the plan
 * chose (`explicit`: a row including one the default leaves out, or a scenario's own choice to
 * include it) first, then by balance, largest first, id as the tiebreak. A row that only says what
 * the default says (any write of an account's settings stores one) is no choice: it doesn't move
 * the account up. The model's build and the include limit's check both rank by it.
 */
export function keptAccountIds(candidates: readonly LimitCandidate[]): Set<number> {
  const ranked = [...candidates].sort((a, b) => Number(b.explicit) - Number(a.explicit) || b.balanceCents - a.balanceCents || a.id - b.id);
  return new Set(ranked.slice(0, RETIREMENT_LIMITS.plan_accounts).map((c) => c.id));
}
