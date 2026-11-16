import { useWatch, type Control, type FieldPath, type FieldValues } from 'react-hook-form';
import { Flex, Grid, Text } from '@radix-ui/themes';
import { assetMixProblem, type AssetMix } from '@nuggets/shared';
import { createDefaultAssetMixForm, type AssetMixFormData } from '../../types/forms';
import { TONE_TEXT } from '../displayTones';
import { SMALL_TEXT, cx } from '../templateStyles';
import { TextNumberField } from './formParts';
import { percentText } from './retirementText';

const PARTS: readonly (keyof AssetMixFormData)[] = ['stock', 'bond', 'cash'];

/** A mix's form from a stored mix (percent); all empty for none. */
export function mixForm(mix: AssetMix | null | undefined): AssetMixFormData {
  return mix ? { stock: String(mix.stock), bond: String(mix.bond), cash: String(mix.cash) } : createDefaultAssetMixForm();
}

/** Whether the form gives no mix at all (every part empty): saving it clears the account's. */
export const mixFormEmpty = (form: AssetMixFormData): boolean => PARTS.every((part) => form[part].trim() === '');

const partValue = (text: string): number => {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  return /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
};

/** The form's mix as the API takes it (an empty part is 0; NaN for text that isn't a number). */
export function mixOf(form: AssetMixFormData): AssetMix {
  return { stock: partValue(form.stock), bond: partValue(form.bond), cash: partValue(form.cash) };
}

/** Why the mix can't be saved, said for people, or null (an empty form is no mix, which is fine). */
export function mixFormProblem(form: AssetMixFormData): string | null {
  if (mixFormEmpty(form)) return null;
  const mix = mixOf(form);
  if ([mix.stock, mix.bond, mix.cash].some(Number.isNaN)) return 'Each part is a percent, like 62.5.';
  return assetMixProblem(mix);
}

/** The parts' sum, in hundredths (exact for 2 decimals). */
const totalHundredths = (form: AssetMixFormData): number =>
  PARTS.reduce((sum, part) => {
    const v = partValue(form[part]);
    return sum + (Number.isFinite(v) ? Math.round(v * 100) : 0);
  }, 0);

interface AssetMixEditorProps<T extends FieldValues> {
  control: Control<T>;
  /** The form's mix field (an AssetMixFormData). */
  name: FieldPath<T>;
  idPrefix: string;
  /** The message to show (on save), or none. */
  error?: string | undefined;
}

/** Stock, bonds and cash in percent, as a statement shows them, with the running total, which must come to 100. */
export function AssetMixEditor<T extends FieldValues>({ control, name, idPrefix, error }: AssetMixEditorProps<T>) {
  const value = (useWatch({ control, name }) as AssetMixFormData | undefined) ?? createDefaultAssetMixForm();
  const empty = mixFormEmpty(value);
  const total = totalHundredths(value) / 100;
  const done = Math.round(total * 100) === 10_000;
  return (
    <Flex direction="column" gap="3" role="group" aria-label="The account’s mix">
      <Grid columns="3" gap="3">
        <TextNumberField control={control} name={`${name}.stock` as FieldPath<T>} id={`${idPrefix}-stock`} label="Stock" unit="%" />
        <TextNumberField control={control} name={`${name}.bond` as FieldPath<T>} id={`${idPrefix}-bond`} label="Bonds" unit="%" />
        <TextNumberField control={control} name={`${name}.cash` as FieldPath<T>} id={`${idPrefix}-cash`} label="Cash" unit="%" />
      </Grid>
      <Text as="p" weight="medium" className={cx(SMALL_TEXT, TONE_TEXT[empty ? 'gray' : done ? 'green' : 'amber'])} aria-live="polite">
        {empty
          ? 'No mix given'
          : `Total ${percentText(total)}${done ? '' : ` of 100%: ${total < 100 ? `${percentText(100 - total)} left to assign` : `${percentText(total - 100)} too much`}`}`}
      </Text>
      {error && (
        <Text as="p" size="1" color="red" role="alert">
          {error}
        </Text>
      )}
    </Flex>
  );
}
