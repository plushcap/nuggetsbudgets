import { RETIREMENT_LIMITS, defaultAccountIncluded, splitFractions, suggestedTaxTreatment, taxSplitSchema, taxTreatment, type ModelTaxTreatment, type TaxTreatment } from '@nuggets/shared';

/**
 * A stored split (percent) as fractions, or null when there is none or it doesn't read: an
 * account's balance split (taxSplitSchema), or with `schema` a contribution split (contributionSplitSchema, one part will do).
 */
export function readSplit(stored: unknown, schema: typeof taxSplitSchema = taxSplitSchema): Partial<Record<ModelTaxTreatment, number>> | null {
  if (stored === null || stored === undefined) return null;
  const parsed = schema.safeParse(stored);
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

/** What a plan's inclusion of an account rests on: the account's own facts. */
export interface InclusionAccount {
  id: number;
  account_type: string;
  subtype: string | null;
  type: string | null;
  tax_treatment: string | null;
  tax_split: unknown;
  close_account: boolean;
  hide_account: boolean;
}

/** A plan's row for an account, as far as its inclusion goes. */
export interface InclusionRow {
  account_id: number;
  included: boolean;
  included_chosen: boolean;
  overridden_fields: readonly string[];
}

/** The account's default inclusion (defaultAccountIncluded), from its stored facts. */
export const accountIncludedByDefault = (account: Pick<InclusionAccount, 'account_type' | 'subtype' | 'type' | 'tax_treatment' | 'close_account' | 'hide_account'>): boolean =>
  defaultAccountIncluded({ ...account, tax_treatment: account.tax_treatment as TaxTreatment | null } as Parameters<typeof defaultAccountIncluded>[0]);

/**
 * A row's `included` as the plan reads it: the row's own when it is a choice (a base row that
 * chose it, `included_chosen`, or a scenario row that overrides it), else the account's default,
 * as no row would. A row saved only for its contributions repeats the default, and stays no choice
 * when the default changes (the account hidden or shown).
 */
export function effectiveIncluded(row: Pick<InclusionRow, 'included' | 'included_chosen' | 'overridden_fields'>, byDefault: boolean): boolean {
  return row.included_chosen || row.overridden_fields.includes('included') ? row.included : byDefault;
}

/** What a plan includes of the ledger's accounts, and which of those the model keeps at the limit. */
export interface PlanAccountInclusion {
  /** The accounts the model can have that the plan includes (before the limit). */
  included: Set<number>;
  /** Those it keeps: all of them up to RETIREMENT_LIMITS.plan_accounts, else by keptAccountIds. */
  kept: Set<number>;
}

/**
 * One plan's inclusion of the accounts (a base plan: `scenarioRows` null; a scenario: its rows over
 * the base's), judged as the model judges: an account the model can't have (accountReading) isn't
 * counted; an included one is the plan's choice (`explicit`, ranked first) when the scenario's row
 * overrides `included` to true, or else the base's row chose to include it; a row that only says
 * what the default says is no choice. The model's build and the limit's guard both read it, so
 * they can't disagree.
 */
export function planAccountInclusion(
  accounts: readonly InclusionAccount[],
  balances: Map<number, number> | null,
  baseRows: readonly InclusionRow[],
  scenarioRows: readonly InclusionRow[] | null,
): PlanAccountInclusion {
  const baseOf = new Map(baseRows.map((r) => [r.account_id, r]));
  const scenarioOf = new Map((scenarioRows ?? []).map((r) => [r.account_id, r]));
  const candidates: LimitCandidate[] = [];
  for (const account of accounts) {
    const reading = accountReading(account, balances);
    if (!reading.inModel) continue;
    const own = scenarioOf.get(account.id);
    const base = baseOf.get(account.id);
    let included: boolean;
    let explicit: boolean;
    if (own && own.overridden_fields.includes('included')) {
      included = own.included;
      explicit = own.included;
    } else if (base && base.included_chosen) {
      included = base.included;
      explicit = base.included;
    } else {
      included = accountIncludedByDefault(account);
      explicit = false;
    }
    if (included) candidates.push({ id: account.id, explicit, balanceCents: reading.balanceCents ?? 0 });
  }
  return { included: new Set(candidates.map((c) => c.id)), kept: keptAccountIds(candidates) };
}
