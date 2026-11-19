import React, { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Dialog, Flex, Grid, Table, Text, TextField } from '@radix-ui/themes';
import { HOUSEHOLD_RELATIONSHIPS, HOUSEHOLD_SEXES, adultAgeProblem, type HouseholdPerson } from '@nuggets/shared';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import PageLoader from '../PageLoader';
import FormActions from '../FormActions';
import { FORM_GRID, FormField, ToggleField } from '../FormSection';
import ConfirmationDialog from '../ConfirmationDialog';
import { fieldErrorProps } from '../forms/FieldError';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import {
  useCreateHouseholdPersonMutation,
  useDeleteHouseholdPersonMutation,
  useUpdateHouseholdPersonMutation,
} from '../../hooks/queries/retirement';
import { createDefaultHouseholdPersonForm, type HouseholdPersonFormData } from '../../types/forms';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { parseCalendarDate, toCalendarDateString } from '../../utils/dateUtils';
import { subYears } from 'date-fns';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, choicesOf, numberText } from '../retirement/formParts';
import { RELATIONSHIP_LABELS, ageOn, mediumDate } from '../retirement/retirementText';
import { retirementErrorText } from '../retirement/retirementErrors';

const SEX_LABELS = { none: 'Not given', female: 'Female', male: 'Male' } as const;

/** The earliest birth date the picker offers: 120 years before today, so its year list reaches any adult's. */
const earliestBirthDate = (today: string): string => `${String(Number(today.slice(0, 4)) - 120).padStart(4, '0')}-01-01`;
/** The month a new birth date's calendar opens on: forty years back, an adult's, rather than this month. */
const birthDateOpenTo = (today: string): string => toCalendarDateString(subYears(parseCalendarDate(today), 40));

const personSchema = (today: string) =>
  z.object({
    name: z.string().trim().min(1, 'Give a name').max(100, 'At most 100 characters'),
    birth_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the birth date')
      .refine((day) => day <= today, 'A birth date can’t be in the future'),
    relationship: z.enum(HOUSEHOLD_RELATIONSHIPS),
    sex: z.enum(['none', ...HOUSEHOLD_SEXES]),
    in_high_school: z.boolean(),
    has_former_spouse: z.boolean(),
    former_spouse_benefit: amountValue('Their benefit at full retirement age', { optional: true }),
    former_spouse_birth_date: z.string(),
    former_spouse_marriage_years: numberText('Years married', 0, 100, { decimals: 0, optional: true }),
    former_spouse_divorce_date: z.string(),
    former_spouse_death_date: z.string(),
  })
  .superRefine((values, context) => {
    // As the server checks it: a self, spouse or partner is an adult of the plan, at least 16.
    if (/^\d{4}-\d{2}-\d{2}$/.test(values.birth_date) && values.birth_date <= today) {
      const adult = adultAgeProblem(values.birth_date, values.relationship, today);
      if (adult) context.addIssue({ code: 'custom', path: ['birth_date'], message: adult.message });
    }
    if (!values.has_former_spouse || !ADULT_RELATIONSHIPS.includes(values.relationship)) return;
    if (values.former_spouse_benefit === null || Number.isNaN(values.former_spouse_benefit)) context.addIssue({ code: 'custom', path: ['former_spouse_benefit'], message: 'Give their benefit at full retirement age' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(values.former_spouse_birth_date)) context.addIssue({ code: 'custom', path: ['former_spouse_birth_date'], message: 'Give their birth date' });
    if (values.former_spouse_marriage_years.trim() === '') context.addIssue({ code: 'custom', path: ['former_spouse_marriage_years'], message: 'Give how many years you were married' });
    for (const field of ['former_spouse_birth_date', 'former_spouse_divorce_date', 'former_spouse_death_date'] as const) {
      if (values[field] > today) context.addIssue({ code: 'custom', path: [field], message: 'Can’t be in the future' });
    }
  });

/** The relationships a former spouse is recorded for: the household's adults. */
const ADULT_RELATIONSHIPS: readonly string[] = ['self', 'spouse', 'partner'];

const formOf = (person: HouseholdPerson | null): HouseholdPersonFormData => {
  if (!person) return createDefaultHouseholdPersonForm();
  const former = person.former_spouse;
  return {
    name: person.name,
    birth_date: person.birth_date,
    relationship: person.relationship,
    sex: person.sex ?? 'none',
    in_high_school: person.in_high_school,
    has_former_spouse: former !== null,
    former_spouse_benefit: former ? Number(former.benefit_at_fra) : null,
    former_spouse_birth_date: former?.birth_date ?? '',
    former_spouse_marriage_years: former ? String(former.marriage_years) : '',
    former_spouse_divorce_date: former?.divorce_date ?? '',
    former_spouse_death_date: former?.death_date ?? '',
  };
};

/** The family facts a save sends: in_high_school for a child, the former spouse (or none) for an adult. */
export function familyBody(values: HouseholdPersonFormData) {
  const adult = ADULT_RELATIONSHIPS.includes(values.relationship);
  return {
    ...(values.relationship === 'child' ? { in_high_school: values.in_high_school } : {}),
    ...(adult
      ? {
          former_spouse: values.has_former_spouse
            ? {
                benefit_at_fra: amountText(values.former_spouse_benefit) ?? '0.00',
                birth_date: values.former_spouse_birth_date,
                marriage_years: Number(values.former_spouse_marriage_years),
                divorce_date: values.former_spouse_divorce_date === '' ? null : values.former_spouse_divorce_date,
                death_date: values.former_spouse_death_date === '' ? null : values.former_spouse_death_date,
              }
            : null,
        }
      : {}),
  };
}

interface PersonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The person edited; null adds one. */
  person: HouseholdPerson | null;
  /** The relationship a new person starts with. */
  relationship: HouseholdPersonFormData['relationship'];
  /** The household's people: there is one Self, so Self isn't offered while someone else is. */
  people: readonly HouseholdPerson[];
}

/** The form's fields a server refusal can name, shown on the field. */
const FORM_FIELDS: readonly string[] = ['name', 'birth_date', 'relationship', 'sex'];

const PersonDialog: React.FC<PersonDialogProps> = ({ open, onOpenChange, person, relationship, people }) => {
  const { today } = useHouseholdToday();
  const create = useCreateHouseholdPersonMutation();
  const update = useUpdateHouseholdPersonMutation();
  const focus = useReturnFocus();
  const otherSelf = people.some((p) => p.relationship === 'self' && p.uuid !== person?.uuid);
  // (Self stays for one who is Self already, so their own choice still shows.)
  const relationships = choicesOf(RELATIONSHIP_LABELS).filter((choice) => !(otherSelf && choice.value === 'self' && person?.relationship !== 'self'));
  const initial = person ? formOf(person) : { ...createDefaultHouseholdPersonForm(relationship) };
  const { register, control, handleSubmit, reset, formState, setValue, setError } = useForm<HouseholdPersonFormData>({
    defaultValues: initial,
    resolver: withTypedDates(zodResolver(personSchema(today))) as never,
  });
  useFormReset(reset, initial, [open, person?.uuid]);
  const { errors } = formState;
  const relationshipNow = useWatch({ control, name: 'relationship' });
  const inHighSchool = useWatch({ control, name: 'in_high_school' });
  const hasFormer = useWatch({ control, name: 'has_former_spouse' });

  const onSubmit = async (values: HouseholdPersonFormData) => {
    const data = { name: values.name.trim(), birth_date: values.birth_date, relationship: values.relationship, sex: values.sex === 'none' ? null : values.sex, ...familyBody(values) };
    try {
      if (person) await update.mutateAsync({ uuid: person.uuid, data });
      else await create.mutateAsync(data);
      toast.success(person ? 'Saved' : `${data.name} added`);
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save a household person');
      // A refusal of one of the form's fields (a second Self, a Self too young) is said on it.
      const { field, message } = retirementErrorText(err, 'Couldn’t save the person');
      if (field !== null && FORM_FIELDS.includes(field)) setError(field as keyof HouseholdPersonFormData, { message }, { shouldFocus: true });
      else toast.error(message);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="480px" {...focus.contentProps}>
        <Dialog.Title>{person ? `Edit ${person.name}` : 'Add a person'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          The household’s people: the adults a plan retires, and the children a milestone or a college cost counts age by.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Name" htmlFor="household-person-name" error={errors.name?.message}>
              <TextField.Root id="household-person-name" size="3" {...register('name')} {...fieldErrorProps('household-person-name', errors.name)} />
            </FormField>
            <DateField control={control} name="birth_date" id="household-person-birth" label="Birth date" error={errors.birth_date} earliest={earliestBirthDate(today)} latest={today} openTo={birthDateOpenTo(today)} />
            <SelectField
              control={control}
              name="relationship"
              id="household-person-relationship"
              label="Relationship"
              choices={relationships}
              error={errors.relationship}
              {...(otherSelf ? { hint: 'The household has its Self already: one person is Self.' } : {})}
            />
            <SelectField
              control={control}
              name="sex"
              id="household-person-sex"
              label="Sex"
              hint="Optional. Kept for life-expectancy tables a later version may use."
              choices={choicesOf(SEX_LABELS)}
            />
            {relationshipNow === 'child' && (
              <ToggleField
                label="Still in high school at 18"
                hint="Social Security pays a child’s benefit on a parent’s record to 18, or to 19 while still a full-time student in high school."
                checked={inHighSchool}
                onCheckedChange={(checked) => setValue('in_high_school', checked, { shouldDirty: true })}
              />
            )}
            {ADULT_RELATIONSHIPS.includes(relationshipNow) && (
              <>
                <ToggleField
                  label="A former spouse"
                  hint="After a marriage of 10 years or more, a divorced person not remarried may be paid on a former spouse’s record: up to half their benefit from 62, or a survivor’s benefit from 60 after their death. It doesn’t reduce what the former spouse or their family is paid."
                  checked={hasFormer}
                  onCheckedChange={(checked) => setValue('has_former_spouse', checked, { shouldDirty: true })}
                />
                {hasFormer && (
                  <Flex direction="column" gap="4">
                    <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                      <AmountField
                        control={control}
                        name="former_spouse_benefit"
                        id="household-person-former-benefit"
                        label="Their benefit at full age"
                        unit="/ month"
                        error={errors.former_spouse_benefit}
                        hint="In today’s dollars, from their Statement if you know it, or an estimate."
                      />
                      <TextNumberField
                        control={control}
                        name="former_spouse_marriage_years"
                        id="household-person-former-years"
                        label="Years married"
                        unit="years"
                        error={errors.former_spouse_marriage_years}
                      />
                    </Grid>
                    <DateField
                      control={control}
                      name="former_spouse_birth_date"
                      id="household-person-former-birth"
                      label="Their birth date"
                      error={errors.former_spouse_birth_date}
                      earliest={earliestBirthDate(today)}
                      latest={today}
                    />
                    <DateField
                      control={control}
                      name="former_spouse_divorce_date"
                      id="household-person-former-divorce"
                      label="Divorced on (optional)"
                      hint="Empty for more than two years ago. While the former spouse lives, the benefit waits until the divorce is two years old."
                      error={errors.former_spouse_divorce_date}
                      latest={today}
                    />
                    <DateField
                      control={control}
                      name="former_spouse_death_date"
                      id="household-person-former-death"
                      label="Died on (optional)"
                      hint="Empty while they are alive."
                      error={errors.former_spouse_death_date}
                      latest={today}
                    />
                    <Text as="p" size="1" color="gray">
                      Remarried? A spouse in the plan stops this benefit: the plan pays it only to a person with no spouse in it.
                    </Text>
                  </Flex>
                )}
              </>
            )}
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                {person ? 'Save' : 'Add person'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

interface HouseholdPeopleCardProps {
  people: readonly HouseholdPerson[];
  loading?: boolean;
}

/** The household's people (every retirement plan and Edit account's Owner picker read them): add, edit, delete. */
const HouseholdPeopleCard: React.FC<HouseholdPeopleCardProps> = ({ people, loading = false }) => {
  const { today } = useHouseholdToday();
  const [editing, setEditing] = useState<HouseholdPerson | null>(null);
  const [open, setOpen] = useState(false);
  const remove = useDeleteHouseholdPersonMutation();
  const { confirmAsync, dialogProps } = useConfirmation();

  const openFor = (person: HouseholdPerson | null) => {
    setEditing(person);
    setOpen(true);
  };

  const deletePerson = async (person: HouseholdPerson) => {
    const confirmed = await confirmAsync({
      title: `Delete ${person.name}?`,
      message: 'They leave the household’s people, with their Social Security statement if they have one. Accounts they own keep their balances, with no owner.',
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(person.uuid);
      toast.success(`${person.name} deleted`);
    } catch (err) {
      logger.error({ err, code: errorCode(err) }, 'Failed to delete a household person');
      toast.error(apiErrorMessage(err, 'Couldn’t delete the person'));
    }
  };

  const adults = people.some((p) => p.relationship === 'self');
  return (
    <>
      <TableCard
        title="Household"
        note="Every plan and scenario reads these"
        actions={
          <Button size="2" variant="soft" onClick={() => openFor(null)}>
            Add person
          </Button>
        }
        {...(people.length === 0
          ? {
              empty: loading ? (
                <PageLoader label="Loading the household…" />
              ) : (
                <EmptyState bare compact level="none" title="No one yet" description="Add yourself first, then a spouse or partner and any children." />
              ),
            }
          : {})}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Relationship</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Born</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Age</Table.ColumnHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {people.map((person) => (
            <TableRow key={person.uuid}>
              <Table.RowHeaderCell>{person.name}</Table.RowHeaderCell>
              <Table.Cell>{RELATIONSHIP_LABELS[person.relationship]}</Table.Cell>
              <Table.Cell>{mediumDate(person.birth_date)}</Table.Cell>
              <Table.Cell>{ageOn(person.birth_date, today)}</Table.Cell>
              <ActionsCell>
                <Button size="1" variant="ghost" onClick={() => openFor(person)} aria-label={`Edit ${person.name}`}>
                  Edit
                </Button>
                <Button size="1" variant="ghost" color="red" onClick={() => void deletePerson(person)} aria-label={`Delete ${person.name}`}>
                  Delete
                </Button>
              </ActionsCell>
            </TableRow>
          ))}
        </Table.Body>
      </TableCard>
      <PersonDialog open={open} onOpenChange={setOpen} person={editing} relationship={adults ? 'spouse' : 'self'} people={people} />
      <ConfirmationDialog {...dialogProps} isLoading={remove.isPending} />
    </>
  );
};

export default HouseholdPeopleCard;
