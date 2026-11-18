import type { Control, FieldErrors, FieldPath, FieldValues } from 'react-hook-form';
import type { RetirementModelPerson } from '@nuggets/shared';
import { DateField, SelectField, TextNumberField, personChoices } from './formParts';

/** A form with a start's or an end's fields: `start_person`, `start_age_years`, `start_date` (and the same for `end_`). */
type TimingFormValues = FieldValues;

interface CashFlowTimingFieldsProps<T extends TimingFormValues> {
  control: Control<T>;
  errors: FieldErrors<T>;
  which: 'start' | 'end';
  /** The kind chosen: whose retirement, whose age and the age, or the date. */
  kind: string;
  people: readonly RetirementModelPerson[];
  /** The fields' ids are `${idPrefix}-start-person`, …. */
  idPrefix: string;
}

/**
 * The fields a start or an end takes after its kind, as the income-or-event dialog and the bulk
 * change of dates both ask them: whose retirement, whose age and the age, or the date.
 */
export function CashFlowTimingFields<T extends TimingFormValues>({ control, errors, which, kind, people, idPrefix }: CashFlowTimingFieldsProps<T>) {
  const name = (field: 'person' | 'age_years' | 'date') => `${which}_${field}` as FieldPath<T>;
  const error = (field: 'person' | 'age_years' | 'date') => errors[`${which}_${field}`] as Parameters<typeof SelectField>[0]['error'];
  const id = (field: string) => `${idPrefix}-${which}-${field}`;
  return (
    <>
      {(kind === 'retirement' || kind === 'person_age') && (
        <SelectField
          control={control}
          name={name('person')}
          id={id('person')}
          label={kind === 'retirement' ? 'Whose retirement' : 'Whose age'}
          choices={personChoices(people, { household: kind === 'retirement', inPlanOnly: kind === 'retirement' })}
          error={error('person')}
        />
      )}
      {kind === 'person_age' && <TextNumberField control={control} name={name('age_years')} id={id('age')} label="Age" unit="years" error={error('age_years')} />}
      {kind === 'date' && <DateField control={control} name={name('date')} id={id('date')} label="Date" error={error('date')} />}
    </>
  );
}
