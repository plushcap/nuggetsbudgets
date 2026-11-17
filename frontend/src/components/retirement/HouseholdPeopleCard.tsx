import React, { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Dialog, Flex, Table, TextField } from '@radix-ui/themes';
import { HOUSEHOLD_RELATIONSHIPS, HOUSEHOLD_SEXES, type HouseholdPerson } from '@nuggets/shared';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import PageLoader from '../PageLoader';
import FormActions from '../FormActions';
import { FormField } from '../FormSection';
import ConfirmationDialog from '../ConfirmationDialog';
import { fieldErrorProps } from '../forms/FieldError';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useFormReset } from '../../hooks/useFormReset';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import {
  useCreateHouseholdPersonMutation,
  useDeleteHouseholdPersonMutation,
  useUpdateHouseholdPersonMutation,
} from '../../hooks/queries/retirement';
import { createDefaultHouseholdPersonForm, type HouseholdPersonFormData } from '../../types/forms';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { DateField, SelectField, choicesOf } from './formParts';
import { RELATIONSHIP_LABELS, ageOn, mediumDate } from './retirementText';

const SEX_LABELS = { none: 'Not given', female: 'Female', male: 'Male' } as const;

/** The earliest birth date the picker offers: 120 years before today, so its year list reaches any adult's. */
const earliestBirthDate = (today: string): string => `${String(Number(today.slice(0, 4)) - 120).padStart(4, '0')}-01-01`;

const personSchema = (today: string) =>
  z.object({
    name: z.string().trim().min(1, 'Give a name').max(100, 'At most 100 characters'),
    birth_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the birth date')
      .refine((day) => day <= today, 'A birth date can’t be in the future'),
    relationship: z.enum(HOUSEHOLD_RELATIONSHIPS),
    sex: z.enum(['none', ...HOUSEHOLD_SEXES]),
  });

const formOf = (person: HouseholdPerson | null): HouseholdPersonFormData =>
  person
    ? { name: person.name, birth_date: person.birth_date, relationship: person.relationship, sex: person.sex ?? 'none' }
    : createDefaultHouseholdPersonForm();

interface PersonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The person edited; null adds one. */
  person: HouseholdPerson | null;
  /** The relationship a new person starts with. */
  relationship: HouseholdPersonFormData['relationship'];
}

const PersonDialog: React.FC<PersonDialogProps> = ({ open, onOpenChange, person, relationship }) => {
  const { today } = useHouseholdToday();
  const create = useCreateHouseholdPersonMutation();
  const update = useUpdateHouseholdPersonMutation();
  const initial = person ? formOf(person) : { ...createDefaultHouseholdPersonForm(relationship) };
  const { register, control, handleSubmit, reset, formState } = useForm<HouseholdPersonFormData>({
    defaultValues: initial,
    resolver: zodResolver(personSchema(today)),
  });
  useFormReset(reset, initial, [open, person?.uuid]);
  const { errors } = formState;

  const onSubmit = async (values: HouseholdPersonFormData) => {
    const data = { name: values.name.trim(), birth_date: values.birth_date, relationship: values.relationship, sex: values.sex === 'none' ? null : values.sex };
    try {
      if (person) await update.mutateAsync({ uuid: person.uuid, data });
      else await create.mutateAsync(data);
      toast.success(person ? 'Saved' : `${data.name} added`);
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save a household person');
      toast.error(apiErrorMessage(err, 'Couldn’t save the person'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>{person ? `Edit ${person.name}` : 'Add a person'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          The household’s people: the adults a plan retires, and the children a milestone or a college cost counts age by.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Name" htmlFor="household-person-name" error={errors.name?.message}>
              <TextField.Root id="household-person-name" size="3" {...register('name')} {...fieldErrorProps('household-person-name', errors.name)} />
            </FormField>
            <DateField control={control} name="birth_date" id="household-person-birth" label="Birth date" error={errors.birth_date} earliest={earliestBirthDate(today)} latest={today} />
            <SelectField control={control} name="relationship" id="household-person-relationship" label="Relationship" choices={choicesOf(RELATIONSHIP_LABELS)} />
            <SelectField
              control={control}
              name="sex"
              id="household-person-sex"
              label="Sex"
              hint="Optional. Kept for life-expectancy tables a later version may use."
              choices={choicesOf(SEX_LABELS)}
            />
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

/** The household's people (every plan reads them): add, edit, delete. */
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
      <PersonDialog open={open} onOpenChange={setOpen} person={editing} relationship={adults ? 'spouse' : 'self'} />
      <ConfirmationDialog {...dialogProps} isLoading={remove.isPending} />
    </>
  );
};

export default HouseholdPeopleCard;
