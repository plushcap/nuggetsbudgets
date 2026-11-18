import { Controller, useFormState, useWatch, type Control, type FieldValues } from 'react-hook-form';
import { Text } from '@radix-ui/themes';
import type { TaxTreatment } from '@nuggets/shared';
import FormSection from '../FormSection';
import SettingsCheckField from '../SettingsCheckField';
import type { AccountFactsFormData } from '../../types/forms';
import { AssetMixEditor } from '../retirement/AssetMixEditor';
import { TaxSplitEditor } from '../retirement/TaxSplitEditor';
import { DateField, SelectField, choicesOf } from '../retirement/formParts';
import { TREATMENT_LABELS, mediumDate } from '../retirement/retirementText';
import { effectiveTreatment, statementAgeHint } from './accountFacts';

/** What's known of the account's priced holdings, which the look-through reads. */
interface FactsHoldings {
  has: boolean;
  /** The latest price day among them. */
  pricesAsOf: string | null;
}

interface AccountFactsFieldsProps<T extends AccountFactsFormData & FieldValues> {
  /** A form holding the facts' fields (AccountFactsFormData), and any others beside them. */
  control: Control<T>;
  /** Prefixes the fields' ids, so two forms on a page don't share one. */
  idPrefix: string;
  /** What the plans use while no treatment is set (suggestedTaxTreatment). */
  suggested: TaxTreatment;
  /** The household's people, the owner's choices. */
  people: readonly { uuid: string; name: string }[];
  /** The household's today ('YYYY-MM-DD'): statement dates go up to it. */
  today: string;
  /** The account's priced holdings; left out where the page doesn't know them. */
  holdings?: FactsHoldings | undefined;
}

/**
 * The account's own tax and retirement facts, as a form's groups: how withdrawals are taxed and
 * whose it is, a mixed account's balance by source, and its mix of stock, bonds and cash, all in one
 * form: the Retirement page's account dialog (saved with accountFactsBody). Edit account splits them:
 * the treatment, owner and split on its Taxes & retirement tab, the mix and look-through on its
 * Investments tab.
 */
export function AccountFactsFields<T extends AccountFactsFormData & FieldValues>({ control: anyControl, idPrefix, suggested, people, today, holdings }: AccountFactsFieldsProps<T>) {
  // The facts' own fields, whatever else the form holds.
  const control = anyControl as unknown as Control<AccountFactsFormData>;
  const { errors } = useFormState({ control });
  const [treatment, asOf, mixAsOf, useLookThrough] = useWatch({ control, name: ['tax_treatment', 'tax_split_as_of', 'asset_mix_as_of', 'use_look_through'] });
  const effective = effectiveTreatment({ tax_treatment: treatment }, suggested);
  const id = (name: string) => `${idPrefix}-${name}`;
  const splitError = (errors.tax_split as { message?: string } | undefined)?.message;
  const mixError = (errors.asset_mix as { message?: string } | undefined)?.message;
  const hasHoldings = holdings?.has;
  const lookThroughHint =
    hasHoldings === false
      ? `The account has no priced holdings to look through, so the plan uses the mix above${useLookThrough ? ' (or the default) even with this on' : ''}.`
      : useLookThrough
        ? `On: the plan reads the mix from the funds held (their compositions), from holdings${holdings?.pricesAsOf ? `, prices as of ${mediumDate(holdings.pricesAsOf)}` : ''}, not the figures above.`
        : 'Off: the plan uses the mix above. On, it reads the mix from the funds held (their compositions) instead.';

  return (
    <>
      <FormSection title="The account" description="Facts about the account itself: every plan and scenario reads them.">
        <SelectField
          control={control}
          name="tax_treatment"
          id={id('treatment')}
          label="How withdrawals are taxed"
          hint={treatment === 'unset' ? `Not set: the plan uses the suggestion, ${TREATMENT_LABELS[suggested]}.` : 'Mixed is a workplace plan with several sources (pre-tax, Roth, after-tax) in one balance.'}
          choices={[{ value: 'unset', label: `Suggested: ${TREATMENT_LABELS[suggested]}` }, ...choicesOf(TREATMENT_LABELS)]}
        />
        <SelectField
          control={control}
          name="owner_person"
          id={id('owner')}
          label="Owner"
          choices={[{ value: 'none', label: 'No one' }, ...people.map((p) => ({ value: p.uuid, label: p.name }))]}
          hint="Contributions stop when the owner retires."
        />
      </FormSection>
      {effective === 'mixed' && (
        <FormSection title="The balance by source" description="From the plan’s statement: the share of the balance in each source. The plan treats each part by its own taxes.">
          <TaxSplitEditor control={control} name="tax_split" idPrefix={id('split')} label="the balance" error={splitError} />
          <DateField
            control={control}
            name="tax_split_as_of"
            id={id('split-as-of')}
            label="Statement date"
            latest={today}
            error={errors.tax_split_as_of}
            hint={asOf ? statementAgeHint(asOf, today, 'it') : 'The date of the statement the shares come from.'}
          />
        </FormSection>
      )}
      <FormSection
        title="The mix"
        description="From the account’s statement: its share in stock, bonds and cash. A fact of the account, so it is the same in every plan and scenario; a scenario that tries another return sets the account’s expected return in the plan."
      >
        <AssetMixEditor control={control} name="asset_mix" idPrefix={id('mix')} error={mixError} />
        <DateField
          control={control}
          name="asset_mix_as_of"
          id={id('mix-as-of')}
          label="Statement date"
          latest={today}
          error={errors.asset_mix_as_of}
          hint={mixAsOf ? statementAgeHint(mixAsOf, today, 'the mix') : 'The date of the statement the mix comes from.'}
        />
        <Controller
          control={control}
          name="use_look_through"
          render={({ field }) => (
            <SettingsCheckField
              id={id('look-through')}
              label="Use the look-through data"
              checked={field.value}
              disabled={hasHoldings === false && !field.value}
              onCheckedChange={(checked) => field.onChange(checked)}
              hint={lookThroughHint}
            >
              {/* Where the page doesn't know the holdings, it says nothing it can't tell. */}
              {hasHoldings !== undefined && (
                <Text as="p" size="1" color="gray">
                  {hasHoldings
                    ? 'The fee comes from the funds held either way.'
                    : `Without a mix, the plan assumes ${effective === 'cash' ? 'all cash' : '60% stock and 40% bonds'}.`}
                </Text>
              )}
            </SettingsCheckField>
          )}
        />
      </FormSection>
    </>
  );
}

