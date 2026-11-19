import React from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Dialog, Flex, Grid } from '@radix-ui/themes';
import { CASH_FLOW_END_KINDS, CASH_FLOW_START_KINDS, cashFlowProblem, type RetirementCashFlowsBulkBody, type RetirementModelCashFlow, type RetirementModelPerson } from '@nuggets/shared';
import FormActions from '../FormActions';
import { FORM_GRID } from '../FormSection';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useBulkRetirementCashFlowsMutation } from '../../hooks/queries/retirement';
import { createDefaultBulkCashFlowDatesForm, type BulkCashFlowDatesFormData } from '../../types/forms';
import { errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { CashFlowTimingFields } from './CashFlowTimingFields';
import { MISSING_TEXT, PROBLEM_FORM_FIELD, endGroup, startGroup, timingForm, type PersonIds } from './cashFlowForm';
import { SelectField, choicesOf, numberText, type Choice } from './formParts';
import { retirementErrorText } from './retirementErrors';
import { END_LABELS, START_LABELS } from './retirementText';
import { namesText } from './SpendingBulkDialog';

/** "1 item", "3 items": incomes and events counted. */
export const itemsText = (n: number): string => `${n} ${n === 1 ? 'item' : 'items'}`;

const KEEP: Choice = { value: 'keep', label: 'Leave each item’s as it is' };

const datesSchema = z.object({
  start_kind: z.enum(['keep', ...CASH_FLOW_START_KINDS]),
  start_person: z.string(),
  start_age_years: numberText('Age', 0, 120, { decimals: 0, optional: true }),
  start_date: z.string(),
  end_kind: z.enum(['keep', ...CASH_FLOW_END_KINDS]),
  end_person: z.string(),
  end_age_years: numberText('Age', 0, 120, { decimals: 0, optional: true }),
  end_date: z.string(),
});

type Changes = Extract<RetirementCashFlowsBulkBody, { action: 'update' }>['changes'];

/** The changes the form sets: a start or an end with its whole group (so a person, age or date an item had doesn't stay behind); nothing for one left as it is. */
export function datesChangesOf(values: BulkCashFlowDatesFormData, ids: PersonIds): Changes {
  return {
    ...(values.start_kind !== 'keep' ? startGroup(values.start_kind, timingForm(values, 'start'), ids) : {}),
    ...(values.end_kind !== 'keep' ? endGroup(values.end_kind, timingForm(values, 'end'), ids) : {}),
  };
}

interface CashFlowsBulkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The incomes and events selected, in the table's order. */
  flows: readonly RetirementModelCashFlow[];
  planUuid: string;
  people: readonly RetirementModelPerson[];
  ids: PersonIds;
  isScenario: boolean;
  /** Called once the change is saved, to clear the selection. */
  onDone: () => void;
}

/**
 * A new start or end for the selected incomes and events, in one request (all or none): the same
 * choices the single dialog offers, each starting as "Leave each item’s as it is". In a scenario a
 * base plan's item gets a change of its own, as the single dialog's Change makes.
 */
const CashFlowsBulkDialog: React.FC<CashFlowsBulkDialogProps> = ({ open, onOpenChange, flows, planUuid, people, ids, isScenario, onDone }) => {
  const bulk = useBulkRetirementCashFlowsMutation();
  const focus = useReturnFocus();
  const initial = createDefaultBulkCashFlowDatesForm();
  const { control, handleSubmit, reset, formState, setError } = useForm<BulkCashFlowDatesFormData>({
    defaultValues: initial,
    resolver: withTypedDates(zodResolver(datesSchema)) as never,
  });
  useFormReset(reset, initial, [open]);
  const [startKind, endKind] = useWatch({ control, name: ['start_kind', 'end_kind'] });
  const { errors } = formState;
  const id = (name: string) => `bulk-dates-${name}`;
  const count = itemsText(flows.length);

  const onSubmit = async (values: BulkCashFlowDatesFormData) => {
    const changes = datesChangesOf(values, ids);
    if (Object.keys(changes).length === 0) {
      setError('start_kind', { message: 'Choose a start or an end to change.' });
      return;
    }
    // The groups the form sets, checked as a row (an end before its start, what each needs); the rest of each item is checked by the server.
    const start = startGroup(changes.start_kind ?? 'now', timingForm(values, 'start'), ids);
    const end = endGroup(changes.end_kind ?? 'never', timingForm(values, 'end'), ids);
    const problem = cashFlowProblem({ frequency: 'annual', every_n_years: null, ...start, ...end });
    if (problem) {
      const field = PROBLEM_FORM_FIELD[problem.field];
      const shown = field === undefined || field === 'every_n_years' ? 'start_kind' : field;
      setError(shown, { message: (problem.missing && MISSING_TEXT[shown]) || problem.message });
      return;
    }
    try {
      const result = await bulk.mutateAsync({ planUuid, data: { action: 'update', flow_uuids: flows.map((flow) => flow.uuid), changes } });
      toast.success(`${itemsText(result.changed)} changed`);
      onDone();
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to change the dates of incomes and events in bulk');
      // A refusal of one item names it: say which, as nothing was saved.
      const refused = errorResponseData(err)?.cash_flow_uuid;
      const name = flows.find((flow) => flow.uuid === refused)?.name;
      const message = retirementErrorText(err, 'Couldn’t change them').message;
      toast.error(name ? `${name}: ${message} Nothing was saved.` : message);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="600px" {...focus.contentProps}>
        <Dialog.Title>Change the dates of {count}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {namesText(flows)}. Only what you change here is set
          {isScenario ? ' in this scenario; the base plan keeps its own' : ''}. A one-time event that doesn’t come back has no end.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="start_kind" id={id('start')} label="Starts" choices={[KEEP, ...choicesOf(START_LABELS)]} error={errors.start_kind} />
              {startKind !== 'keep' && <CashFlowTimingFields control={control} errors={errors} which="start" kind={startKind} people={people} idPrefix="bulk-dates" />}
            </Grid>
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="end_kind" id={id('end')} label="Ends" choices={[KEEP, ...choicesOf(END_LABELS)]} error={errors.end_kind} />
              {endKind !== 'keep' && <CashFlowTimingFields control={control} errors={errors} which="end" kind={endKind} people={people} idPrefix="bulk-dates" />}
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

export default CashFlowsBulkDialog;
