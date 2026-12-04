import { useWatch, type Control, type FieldPath, type FieldValues } from 'react-hook-form';
import { Flex, Grid, Text } from '@radix-ui/themes';
import { MODEL_TAX_TREATMENTS, taxSplitProblem, type ModelTaxTreatment, type TaxSplit, type TaxSplitKind } from '@nuggets/shared';
import { createDefaultTaxSplitForm, type TaxSplitFormData } from '../../types/forms';
import { TONE_TEXT } from '../displayTones';
import { SMALL_TEXT, cx } from '../templateStyles';
import { TextNumberField } from './formParts';
import { TREATMENT_SHORT, percentText } from './retirementText';

/** A split's form from a stored split (percent), '' for a part it doesn't have. */
export function splitForm(split: TaxSplit | null | undefined): TaxSplitFormData {
  const form = createDefaultTaxSplitForm();
  if (!split) return form;
  for (const treatment of MODEL_TAX_TREATMENTS) {
    const value = split[treatment];
    if (value !== undefined && value !== null) form[treatment] = String(value);
  }
  return form;
}

/** A split's form as fractions (the model's), in percent. */
export function splitFormFromFractions(split: Partial<Record<ModelTaxTreatment, number>> | null | undefined): TaxSplitFormData {
  if (!split) return createDefaultTaxSplitForm();
  const percent: TaxSplit = {};
  for (const treatment of MODEL_TAX_TREATMENTS) {
    const value = split[treatment];
    if (value !== undefined) percent[treatment] = Math.round(value * 10_000) / 100;
  }
  return splitForm(percent);
}

/** The form's split as the API takes it: the parts given, as numbers (NaN for text that isn't one). */
export function splitOf(form: TaxSplitFormData): TaxSplit {
  const split: TaxSplit = {};
  for (const treatment of MODEL_TAX_TREATMENTS) {
    const text = form[treatment].trim();
    if (text !== '') split[treatment] = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
  }
  return split;
}

/** Why the split of its kind can't be saved, said for people, or null (taxSplitProblem: a balance's has two parts or more, a contribution's may have one). */
export function splitFormProblem(form: TaxSplitFormData, kind: TaxSplitKind = 'balance'): string | null {
  const split = splitOf(form);
  if (Object.values(split).some((v) => v !== undefined && Number.isNaN(v))) return 'Each part is a percent, like 62.5.';
  return taxSplitProblem(split, kind);
}

/** The parts' sum, in hundredths (exact for 2 decimals). */
const totalHundredths = (form: TaxSplitFormData): number =>
  Object.values(splitOf(form)).reduce<number>((sum, v) => sum + (v !== undefined && Number.isFinite(v) ? Math.round(v * 100) : 0), 0);

/** The treatments a workplace plan's sources are; the rest follow under "Other". */
const COMMON: readonly ModelTaxTreatment[] = ['traditional', 'roth', 'taxable'];

interface TaxSplitEditorProps<T extends FieldValues> {
  control: Control<T>;
  /** The form's split field (a TaxSplitFormData). */
  name: FieldPath<T>;
  idPrefix: string;
  /** What the split is of: "the balance", "your contributions". */
  label: string;
  /** The message to show (on save), or none. */
  error?: string | undefined;
}

/**
 * A percent for each treatment, with the running total, which must come to 100: a workplace
 * plan's pre-tax, Roth and after-tax sources in one balance, as its statement shows them.
 */
export function TaxSplitEditor<T extends FieldValues>({ control, name, idPrefix, label, error }: TaxSplitEditorProps<T>) {
  const value = useWatch({ control, name }) as TaxSplitFormData | undefined;
  const total = totalHundredths(value ?? createDefaultTaxSplitForm()) / 100;
  const done = Math.round(total * 100) === 10_000;
  const ordered = [...COMMON, ...MODEL_TAX_TREATMENTS.filter((t) => !COMMON.includes(t))];
  return (
    <Flex direction="column" gap="3" role="group" aria-label={`Split of ${label}`}>
      <Grid columns={{ initial: '2', sm: '4' }} gap="3">
        {ordered.map((treatment) => (
          <TextNumberField
            key={treatment}
            control={control}
            name={`${name}.${treatment}` as FieldPath<T>}
            id={`${idPrefix}-${treatment}`}
            label={TREATMENT_SHORT[treatment]}
            unit="%"
          />
        ))}
      </Grid>
      <Text as="p" weight="medium" className={cx(SMALL_TEXT, TONE_TEXT[done ? 'green' : 'amber'])} aria-live="polite">
        Total {percentText(total)}
        {done ? '' : ` of 100%: ${total < 100 ? `${percentText(100 - total)} left to assign` : `${percentText(total - 100)} too much`}`}
      </Text>
      {error && (
        <Text as="p" size="1" color="red" role="alert">
          {error}
        </Text>
      )}
    </Flex>
  );
}
