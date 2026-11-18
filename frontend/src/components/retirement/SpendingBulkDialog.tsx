import React from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Dialog, Flex, Grid } from '@radix-ui/themes';
import {
  INFLATION_CLASSES,
  MILESTONE_KINDS,
  SPENDING_AMOUNT_BASES,
  SPENDING_FATES,
  spendingItemProblem,
  type RetirementModelPerson,
  type RetirementModelSpendingMeta,
  type RetirementSpendingItemBody,
} from '@nuggets/shared';
import FormActions from '../FormActions';
import { FORM_GRID } from '../FormSection';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { usePutRetirementSpendingItemsMutation } from '../../hooks/queries/retirement';
import { createDefaultBulkSpendingFateForm, type BulkSpendingFateFormData } from '../../types/forms';
import { errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, choicesOf, numberOf, numberText, personChoices, type Choice } from './formParts';
import { BASIS_LABELS, FATE_LABELS, INFLATION_LABELS, MILESTONE_LABELS } from './retirementText';
import { retirementErrorText } from './retirementErrors';

/** The fates that happen at a milestone, and so need one. */
export const needsMilestone = (fate: string): boolean => fate === 'changes' || fate === 'ends' || fate === 'starts';

const KEEP: Choice = { value: 'keep', label: 'Leave each item’s as it is' };

const bulkSchema = z.object({
  fate: z.enum(['keep', ...SPENDING_FATES]),
  amount_basis: z.enum(['keep', ...SPENDING_AMOUNT_BASES]),
  custom_monthly_amount: amountValue('Custom amount', { optional: true }),
  change_percent: numberText('Change', -100, 1000, { optional: true }),
  milestone_kind: z.enum(MILESTONE_KINDS),
  milestone_person: z.string(),
  milestone_age_years: numberText('Age', 0, 120, { decimals: 0, optional: true }),
  milestone_date: z.string(),
  inflation_class: z.enum(['keep', ...INFLATION_CLASSES]),
  follows_curve: z.enum(['keep', 'yes', 'no']),
});

/**
 * The fields the form sets, as the bulk PUT takes them: a fate with the fields it goes with (the
 * milestone's whole, so a person or an age an item had doesn't stay behind), a basis with its
 * amount, the inflation and the curve; nothing for a field left as each item has it.
 */
export function bulkBodyOf(values: BulkSpendingFateFormData, personId: (uuid: string) => number | null): RetirementSpendingItemBody {
  const body: RetirementSpendingItemBody = {};
  if (values.fate !== 'keep') {
    body.fate = values.fate;
    if (values.fate === 'changes') body.change_percent = values.change_percent.trim() || null;
    if (needsMilestone(values.fate)) {
      const k = values.milestone_kind;
      body.milestone_kind = k;
      body.milestone_person_id = k !== 'date' && values.milestone_person !== 'household' ? personId(values.milestone_person) : null;
      body.milestone_age_years = k === 'person_age' ? numberOf(values.milestone_age_years) : null;
      body.milestone_date = k === 'date' ? values.milestone_date || null : null;
    }
  }
  if (values.amount_basis !== 'keep') {
    body.amount_basis = values.amount_basis;
    body.custom_monthly_amount = values.amount_basis === 'custom' ? amountText(values.custom_monthly_amount) : null;
  }
  if (values.inflation_class !== 'keep') body.inflation_class = values.inflation_class;
  if (values.follows_curve !== 'keep') body.follows_curve = values.follows_curve === 'yes';
  return body;
}

const FIELD_OF: Record<string, keyof BulkSpendingFateFormData> = {
  custom_monthly_amount: 'custom_monthly_amount',
  change_percent: 'change_percent',
  milestone_person_id: 'milestone_person',
  milestone_age_years: 'milestone_age_years',
  milestone_date: 'milestone_date',
};

const SAID: Partial<Record<keyof BulkSpendingFateFormData, string>> = {
  custom_monthly_amount: 'Give the custom amount a month.',
  change_percent: 'Give the change, in percent (−30 for 30% less).',
  milestone_person: 'Choose whose age.',
  milestone_age_years: 'Give the age.',
  milestone_date: 'Give the date.',
};

/** The items' names, the first few and how many more: "Groceries, Travel and 12 more". */
const SHOWN_NAMES = 5;
export function namesText(items: readonly { name: string }[]): string {
  const names = items.slice(0, SHOWN_NAMES).map((item) => item.name);
  const more = items.length - names.length;
  if (more > 0) return `${names.join(', ')} and ${more} more`;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}

interface SpendingBulkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The items selected, in the table's order. */
  items: readonly RetirementModelSpendingMeta[];
  planUuid: string;
  people: readonly RetirementModelPerson[];
  personId: (uuid: string) => number | null;
  isScenario: boolean;
  /** Called once the fate is saved, to clear the selection. */
  onDone: () => void;
}

/**
 * One fate for the selected budget items, in one request (all or none). Each field starts as
 * "Leave each item’s as it is" and only the fields set are sent: the server lays them over each
 * item's row, and a scenario stores just those as its overrides, as the single dialog's change does.
 */
const SpendingBulkDialog: React.FC<SpendingBulkDialogProps> = ({ open, onOpenChange, items, planUuid, people, personId, isScenario, onDone }) => {
  const put = usePutRetirementSpendingItemsMutation();
  const focus = useReturnFocus();
  const initial = createDefaultBulkSpendingFateForm();
  const { control, handleSubmit, reset, formState, setError } = useForm<BulkSpendingFateFormData>({
    defaultValues: initial,
    resolver: withTypedDates(zodResolver(bulkSchema)) as never,
  });
  useFormReset(reset, initial, [open]);
  const [fate, basis, kind] = useWatch({ control, name: ['fate', 'amount_basis', 'milestone_kind'] });
  const { errors } = formState;
  const id = (name: string) => `bulk-fate-${name}`;
  const count = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;

  const onSubmit = async (values: BulkSpendingFateFormData) => {
    const body = bulkBodyOf(values, personId);
    if (Object.keys(body).length === 0) {
      setError('fate', { message: 'Choose at least one thing to change.' });
      return;
    }
    // The fields the form sets, checked as a row: what each item keeps is checked by the server.
    const problem = spendingItemProblem({
      fate: body.fate ?? 'continues',
      amount_basis: body.amount_basis ?? 'actual',
      custom_monthly_amount: body.custom_monthly_amount ?? null,
      change_percent: body.change_percent ?? null,
      milestone_kind: body.milestone_kind ?? null,
      milestone_person_id: body.milestone_person_id ?? null,
      milestone_age_years: body.milestone_age_years ?? null,
      milestone_date: body.milestone_date ?? null,
    });
    if (problem) {
      const field = FIELD_OF[problem.field] ?? 'milestone_kind';
      setError(field, { message: (problem.missing && SAID[field]) || problem.message });
      return;
    }
    try {
      const result = await put.mutateAsync({ planUuid, data: { budget_item_uuids: items.map((item) => item.budget_item_uuid), ...body } });
      toast.success(`${result.saved} ${result.saved === 1 ? 'item' : 'items'} saved`);
      onDone();
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save spending fates in bulk');
      // A refusal of one item names it: say which, as nothing was saved.
      const refused = errorResponseData(err)?.budget_item_uuid;
      const name = items.find((item) => item.budget_item_uuid === refused)?.name;
      const { message } = retirementErrorText(err, 'Couldn’t save them');
      toast.error(name ? `${name}: ${message} Nothing was saved.` : message);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="600px" {...focus.contentProps}>
        <Dialog.Title>Set the fate of {count}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {namesText(items)}. Only what you change here is set
          {isScenario ? ' in this scenario; the rest keeps following the base plan' : ''}.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="fate" id={id('fate')} label="In retirement it" choices={[KEEP, ...choicesOf(FATE_LABELS)]} error={errors.fate} />
              <SelectField control={control} name="amount_basis" id={id('basis')} label="Amount" choices={[KEEP, ...choicesOf(BASIS_LABELS)]} />
            </Grid>
            {basis === 'custom' && (
              <AmountField control={control} name="custom_monthly_amount" id={id('custom')} label="Custom amount" unit="/ month" hint="For each item, in today’s dollars" error={errors.custom_monthly_amount} />
            )}
            {fate === 'changes' && (
              <TextNumberField control={control} name="change_percent" id={id('change')} label="Changes by" unit="% change" hint="−30 for 30% less, 20 for 20% more." error={errors.change_percent} />
            )}
            {needsMilestone(fate) && (
              <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                <SelectField control={control} name="milestone_kind" id={id('when')} label="When" choices={choicesOf(MILESTONE_LABELS)} error={errors.milestone_kind} />
                {kind === 'retirement' && (
                  <SelectField control={control} name="milestone_person" id={id('whose')} label="Whose retirement" choices={personChoices(people, { household: true, inPlanOnly: true })} />
                )}
                {kind === 'person_age' && (
                  <>
                    <SelectField control={control} name="milestone_person" id={id('whose-age')} label="Whose age" choices={personChoices(people)} error={errors.milestone_person} />
                    <TextNumberField control={control} name="milestone_age_years" id={id('age')} label="Age" unit="years" error={errors.milestone_age_years} />
                  </>
                )}
                {kind === 'date' && <DateField control={control} name="milestone_date" id={id('date')} label="Date" error={errors.milestone_date} />}
              </Grid>
            )}
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="inflation_class" id={id('inflation')} label="Grows with" choices={[KEEP, ...choicesOf(INFLATION_LABELS)]} />
              <SelectField
                control={control}
                name="follows_curve"
                id={id('curve')}
                label="Follows the spending curve"
                choices={[KEEP, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]}
              />
            </Grid>
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                Apply to {count}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default SpendingBulkDialog;
