import { z } from 'zod';
import { TAX_TREATMENTS, type AssetMix, type TaxSplit, type TaxTreatment } from '@nuggets/shared';
import type { AccountRetirementFacts } from '../../hooks/queries/retirement';
import { createDefaultAccountFactsForm, type AccountFactsFormData } from '../../types/forms';
import { mixForm, mixFormEmpty, mixFormProblem, mixOf } from '../retirement/AssetMixEditor';
import { splitForm, splitFormProblem, splitOf } from '../retirement/TaxSplitEditor';
import { SPLIT_STALE_DAYS, ageOfDay } from '../retirement/retirementText';

/**
 * An account's own tax and retirement facts as a form: the one definition the edit account page's
 * "Taxes & retirement" tab (the treatment, owner and split) and the Retirement page's account dialog
 * both use (AccountFactsFields
 * draws it). They are saved through PUT /api/accounts/:uuid/retirement.
 */

const splitShape = z.record(z.string(), z.string());

/** The facts' fields as the form holds them; the checks across fields are {@link accountFactsProblem}'s. */
export const accountFactsSchema = z.object({
  tax_treatment: z.enum(['unset', ...TAX_TREATMENTS]),
  owner_person: z.string(),
  tax_split: splitShape,
  tax_split_as_of: z.string(),
  asset_mix: z.object({ stock: z.string(), bond: z.string(), cash: z.string() }),
  asset_mix_as_of: z.string(),
  use_look_through: z.boolean(),
});

/** The stored facts a form starts from (an account's own, or the retirement model's for it). */
export interface StoredAccountFacts {
  tax_treatment?: TaxTreatment | string | null | undefined;
  tax_split?: TaxSplit | null | undefined;
  tax_split_as_of?: string | null | undefined;
  asset_mix?: AssetMix | null | undefined;
  asset_mix_as_of?: string | null | undefined;
  use_look_through?: boolean | undefined;
}

const TREATMENTS: ReadonlySet<string> = new Set(TAX_TREATMENTS);

/** The form for an account's stored facts, its owner by uuid (null: no one). */
export function accountFactsForm(stored: StoredAccountFacts | undefined, ownerUuid: string | null): AccountFactsFormData {
  const treatment = stored?.tax_treatment;
  return {
    ...createDefaultAccountFactsForm(),
    tax_treatment: treatment && TREATMENTS.has(treatment) ? (treatment as TaxTreatment) : 'unset',
    owner_person: ownerUuid ?? 'none',
    tax_split: splitForm(stored?.tax_split),
    tax_split_as_of: stored?.tax_split_as_of ?? '',
    asset_mix: mixForm(stored?.asset_mix),
    asset_mix_as_of: stored?.asset_mix_as_of ?? '',
    use_look_through: stored?.use_look_through ?? false,
  };
}

/** The treatment the form says, or the suggestion while it says none. */
export const effectiveTreatment = (values: Pick<AccountFactsFormData, 'tax_treatment'>, suggested: TaxTreatment): TaxTreatment =>
  values.tax_treatment === 'unset' ? suggested : values.tax_treatment;

const STATEMENT_DATE = 'Give the statement’s date, so the plan can ask for a newer one.';

/** What's wrong with the facts as a whole, on the field to show it by; null when they can be saved. */
export function accountFactsProblem(
  values: AccountFactsFormData,
  suggested: TaxTreatment,
): { field: 'tax_split' | 'tax_split_as_of' | 'asset_mix' | 'asset_mix_as_of'; message: string } | null {
  if (effectiveTreatment(values, suggested) === 'mixed') {
    const problem = splitFormProblem(values.tax_split);
    if (problem) return { field: 'tax_split', message: problem };
    if (!values.tax_split_as_of) return { field: 'tax_split_as_of', message: STATEMENT_DATE };
  }
  const mixProblem = mixFormProblem(values.asset_mix);
  if (mixProblem) return { field: 'asset_mix', message: mixProblem };
  if (!mixFormEmpty(values.asset_mix) && !values.asset_mix_as_of) return { field: 'asset_mix_as_of', message: STATEMENT_DATE };
  return null;
}

const TAX_FACT_FIELDS = ['tax_treatment', 'owner_person', 'tax_split', 'tax_split_as_of'] as const;
const MIX_FACT_FIELDS = ['asset_mix', 'asset_mix_as_of', 'use_look_through'] as const;
const changed = (a: AccountFactsFormData, b: AccountFactsFormData, keys: readonly (keyof AccountFactsFormData)[]) =>
  keys.some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));

/** Whether any fact differs from what the form started with. */
export const accountFactsChanged = (values: AccountFactsFormData, initial: AccountFactsFormData): boolean =>
  changed(values, initial, [...TAX_FACT_FIELDS, ...MIX_FACT_FIELDS]);

/**
 * The PUT's body for what changed since `initial`: the treatment group (treatment, owner and a
 * mixed account's split) and the mix group (mix, its date, the look-through) each whole, or not at
 * all; null when nothing changed. Check {@link accountFactsProblem} first.
 */
export function accountFactsBody(
  values: AccountFactsFormData,
  initial: AccountFactsFormData,
  suggested: TaxTreatment,
  personId: (uuid: string) => number | null,
): AccountRetirementFacts | null {
  const taxChanged = changed(values, initial, TAX_FACT_FIELDS);
  const mixChanged = changed(values, initial, MIX_FACT_FIELDS);
  if (!taxChanged && !mixChanged) return null;
  const isMixed = effectiveTreatment(values, suggested) === 'mixed';
  const noMix = mixFormEmpty(values.asset_mix);
  return {
    ...(taxChanged
      ? {
          tax_treatment: values.tax_treatment === 'unset' ? null : values.tax_treatment,
          owner_person_id: values.owner_person === 'none' ? null : personId(values.owner_person),
          // Mixed needs its split; any other treatment clears it.
          tax_split: isMixed ? splitOf(values.tax_split) : null,
          tax_split_as_of: isMixed ? values.tax_split_as_of : null,
        }
      : {}),
    ...(mixChanged
      ? {
          // An emptied mix clears it, with its date.
          asset_mix: noMix ? null : mixOf(values.asset_mix),
          asset_mix_as_of: noMix ? null : values.asset_mix_as_of,
          use_look_through: values.use_look_through,
        }
      : {}),
  };
}

/** Whether a mixed account's split, or an account's mix, is old enough to ask for a newer statement (or has no date). */
export function splitIsStale(asOf: string | null | undefined, today: string): boolean {
  return !asOf || ageOfDay(asOf, today).days >= SPLIT_STALE_DAYS;
}

/** A statement date's hint: how old it is, and a prompt for a newer one past six months. */
export const statementAgeHint = (asOf: string, today: string, what: string): string =>
  `${ageOfDay(asOf, today).text}.${splitIsStale(asOf, today) ? ` Over six months: update ${what} from a recent statement.` : ''}`;
