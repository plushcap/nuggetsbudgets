import React, { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Badge, Button, Dialog, DropdownMenu, Flex, Grid, Table, Text, TextField } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import {
  CASH_FLOW_DIRECTIONS,
  CASH_FLOW_END_KINDS,
  CASH_FLOW_FREQUENCIES,
  CASH_FLOW_KINDS,
  CASH_FLOW_START_KINDS,
  INFLATION_CLASSES,
  cashFlowProblem,
  problemTouches,
  type RetirementCashFlow,
  type RetirementModelCashFlow,
  type RetirementModelCashFlowMeta,
} from '@nuggets/shared';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import { FormField, ToggleField } from '../FormSection';
import Notice from '../Notice';
import ConfirmationDialog from '../ConfirmationDialog';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { fieldErrorProps } from '../forms/FieldError';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useFormReset } from '../../hooks/useFormReset';
import {
  useCreateRetirementCashFlowMutation,
  useDeleteRetirementCashFlowMutation,
  useRetirementCashFlowsQuery,
  useUpdateRetirementCashFlowMutation,
} from '../../hooks/queries/retirement';
import { createDefaultCashFlowForm, type CashFlowFormData } from '../../types/forms';
import { centsToAmount } from '../../utils/currency';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import ScenarioChange from './ScenarioChange';
import { cashFlowBody, cashFlowForm, cashFlowTemplates, hasSurvivorShare, type PersonIds } from './cashFlowForm';
import { bodyToSend } from './scenarioBody';
import { AmountField, DateField, SelectField, TextNumberField, amountValue, choicesOf, numberText, personChoices } from './formParts';
import { CASH_FLOW_KIND_LABELS, END_LABELS, FREQUENCY_LABELS, INFLATION_LABELS, START_LABELS, cashFlowTiming } from './retirementText';
import type { RetirementTabProps } from './types';

const flowSchema = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(100, 'At most 100 characters'),
  direction: z.enum(CASH_FLOW_DIRECTIONS),
  kind: z.enum(CASH_FLOW_KINDS),
  amount: amountValue('Amount'),
  frequency: z.enum(CASH_FLOW_FREQUENCIES),
  repeats: z.boolean(),
  every_n_years: z.string(),
  start_kind: z.enum(CASH_FLOW_START_KINDS),
  start_person: z.string(),
  start_age_years: numberText('Age', 0, 120, { decimals: 0, optional: true }),
  start_date: z.string(),
  end_kind: z.enum(CASH_FLOW_END_KINDS),
  end_person: z.string(),
  end_age_years: numberText('Age', 0, 120, { decimals: 0, optional: true }),
  end_date: z.string(),
  inflation_class: z.enum(INFLATION_CLASSES),
  cola_percent: numberText('Yearly increase', -20, 20, { decimals: 3, optional: true }),
  essential: z.boolean(),
  taxable: z.boolean(),
  owner_person: z.string(),
  survivor_percent: numberText('Survivor share', 0, 100, { decimals: 2, optional: true }),
});

const DIRECTION_LABELS = { income: 'Income', expense: 'Expense' } as const;

/** Where a problem the shared check names is shown in the form; PROBLEM_TEXT says a missing one for people (any other problem says its own message). */
const FORM_FIELD: Record<string, keyof CashFlowFormData> = {
  every_n_years: 'every_n_years',
  start_kind: 'start_kind',
  start_person_id: 'start_person',
  start_age_years: 'start_age_years',
  start_date: 'start_date',
  end_kind: 'end_kind',
  end_person_id: 'end_person',
  end_age_years: 'end_age_years',
  end_date: 'end_date',
};

const PROBLEM_TEXT: Partial<Record<keyof CashFlowFormData, string>> = {
  start_person: 'Choose whose age.',
  start_age_years: 'Give the age.',
  start_date: 'Give the date.',
  end_person: 'Choose whose age.',
  end_age_years: 'Give the age.',
  end_date: 'Give the date.',
};

interface FlowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  initial: CashFlowFormData;
  resetKey: string;
  ids: PersonIds;
  people: RetirementTabProps['answer']['model']['people'];
  /**
   * A scenario's change of a base flow: it sends only what differs, and a problem of the flow as it
   * reads that the change doesn't touch (the base moved under it) refuses nothing.
   */
  partial: boolean;
  /** The form's body, and the body it opened with (a scenario's change sends only what differs). */
  onSave: (body: ReturnType<typeof cashFlowBody>, opened: ReturnType<typeof cashFlowBody>) => Promise<void>;
}

const FlowDialog: React.FC<FlowDialogProps> = ({ open, onOpenChange, title, description, initial, resetKey, ids, people, partial, onSave }) => {
  const { register, control, handleSubmit, reset, formState, setValue, setError } = useForm<CashFlowFormData>({
    defaultValues: initial,
    resolver: zodResolver(flowSchema) as never,
  });
  useFormReset(reset, initial, [open, resetKey]);
  const [direction, kind, frequency, repeats, startKind, endKind, essential, taxable, owner] = useWatch({
    control,
    name: ['direction', 'kind', 'frequency', 'repeats', 'start_kind', 'end_kind', 'essential', 'taxable', 'owner_person'],
  });
  const { errors } = formState;
  const id = (name: string) => `cash-flow-${name}`;
  const once = frequency === 'once';
  const canRepeat = frequency !== 'monthly';
  const hasEnd = !once || repeats;

  const onSubmit = async (values: CashFlowFormData) => {
    if (values.frequency !== 'monthly' && values.repeats && !/^\d+$/.test(values.every_n_years.trim())) {
      setError('every_n_years', { message: 'Give the number of years, 1 to 100.' });
      return;
    }
    const body = cashFlowBody(values, ids);
    const opened = cashFlowBody(initial, ids);
    const changed = Object.keys(bodyToSend(body, opened, true));
    // A scenario's change with nothing changed: nothing to store.
    if (partial && changed.length === 0) {
      onOpenChange(false);
      return;
    }
    const problem = cashFlowProblem({
      frequency: body.frequency,
      every_n_years: body.every_n_years,
      start_kind: body.start_kind,
      start_person_id: body.start_person_id,
      start_age_years: body.start_age_years,
      start_date: body.start_date,
      end_kind: body.end_kind,
      end_person_id: body.end_person_id,
      end_age_years: body.end_age_years,
      end_date: body.end_date,
    });
    if (problem && (!partial || problemTouches('cash_flows', problem, changed))) {
      const field = FORM_FIELD[problem.field] ?? 'start_kind';
      setError(field, { message: (problem.missing && PROBLEM_TEXT[field]) || problem.message });
      return;
    }
    await onSave(body, opened);
  };

  const timing = (which: 'start' | 'end', kind: string) => (
    <>
      {(kind === 'retirement' || kind === 'person_age') && (
        <SelectField
          control={control}
          name={`${which}_person`}
          id={id(`${which}-person`)}
          label={kind === 'retirement' ? 'Whose retirement' : 'Whose age'}
          choices={personChoices(people, { household: kind === 'retirement', inPlanOnly: kind === 'retirement' })}
          error={errors[`${which}_person`]}
        />
      )}
      {kind === 'person_age' && (
        <TextNumberField control={control} name={`${which}_age_years`} id={id(`${which}-age`)} label="Age" unit="years" error={errors[`${which}_age_years`]} />
      )}
      {kind === 'date' && <DateField control={control} name={`${which}_date`} id={id(`${which}-date`)} label="Date" error={errors[`${which}_date`]} />}
    </>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="640px">
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {description}
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Name" htmlFor={id('name')} error={errors.name?.message}>
              <TextField.Root id={id('name')} size="3" {...register('name')} {...fieldErrorProps(id('name'), errors.name)} />
            </FormField>
            <Grid columns={{ initial: '1', sm: '2' }} gap="4">
              <SelectField control={control} name="direction" id={id('direction')} label="Money" choices={choicesOf(DIRECTION_LABELS)} />
              <SelectField control={control} name="kind" id={id('kind')} label="Kind" choices={choicesOf(CASH_FLOW_KIND_LABELS)} />
              <AmountField
                control={control}
                name="amount"
                id={id('amount')}
                label="Amount, in today’s dollars"
                error={errors.amount}
                hint={once ? 'The whole sum.' : frequency === 'monthly' ? 'A month.' : 'A year.'}
              />
              <SelectField control={control} name="frequency" id={id('frequency')} label="How often" choices={choicesOf(FREQUENCY_LABELS)} />
            </Grid>
            {canRepeat && (
              <ToggleField
                label="Comes back every few years"
                hint="A car every 8 years, a roof every 20."
                checked={repeats}
                onCheckedChange={(checked) => setValue('repeats', checked, { shouldDirty: true })}
              />
            )}
            {canRepeat && repeats && (
              <TextNumberField control={control} name="every_n_years" id={id('every')} label="Every" unit="years" error={errors.every_n_years} />
            )}
            <Grid columns={{ initial: '1', sm: '2' }} gap="4">
              <SelectField control={control} name="start_kind" id={id('start')} label={once && !repeats ? 'When' : 'Starts'} choices={choicesOf(START_LABELS)} error={errors.start_kind} />
              {timing('start', startKind)}
            </Grid>
            {hasEnd && (
              <Grid columns={{ initial: '1', sm: '2' }} gap="4">
                <SelectField control={control} name="end_kind" id={id('end')} label="Ends" choices={choicesOf(END_LABELS)} error={errors.end_kind} />
                {timing('end', endKind)}
              </Grid>
            )}
            <Grid columns={{ initial: '1', sm: '2' }} gap="4">
              <SelectField control={control} name="inflation_class" id={id('inflation')} label="Grows with" choices={choicesOf(INFLATION_LABELS)} />
              <SelectField control={control} name="owner_person" id={id('owner')} label="Whose" choices={personChoices(people, { none: true })} />
            </Grid>
            {direction === 'income' ? (
              <>
                <TextNumberField
                  control={control}
                  name="cola_percent"
                  id={id('cola')}
                  label="Yearly increase (COLA)"
                  unit="%"
                  hint="A pension’s cost-of-living increase, in dollars a year. Leave it empty to keep pace with inflation; 0 for a fixed pension. The amount is in today’s dollars at its start; a COLA (or none) applies from its start."
                  error={errors.cola_percent}
                />
                {hasSurvivorShare({ direction, kind }) && (
                  <TextNumberField
                    control={control}
                    name="survivor_percent"
                    id={id('survivor')}
                    label="Paid on after the owner’s death"
                    unit="%"
                    hint={
                      owner === 'none'
                        ? 'For a pension with an owner (Whose): a death in the plan doesn’t change one with none.'
                        : 'A joint-and-survivor option: the share the survivor keeps, often 50%, 75% or 100%. 0 for a single-life pension, which stops (left empty, it stops too, and a married couple’s plan asks which it is).'
                    }
                    error={errors.survivor_percent}
                  />
                )}
                <ToggleField label="Taxed as income" checked={taxable} onCheckedChange={(checked) => setValue('taxable', checked, { shouldDirty: true })} />
              </>
            ) : (
              <ToggleField
                label="Essential"
                hint="Essential spending stays when the plan works out what it can afford; optional spending is what it scales."
                checked={essential}
                onCheckedChange={(checked) => setValue('essential', checked, { shouldDirty: true })}
              />
            )}
            <FormActions>
              <Dialog.Close>
                <Button type="button" size="3" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" size="3" loading={formState.isSubmitting}>
                Save
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** What the dialog is doing: adding, editing a row of this plan, or changing a base flow in a scenario. */
type DialogState =
  | { mode: 'add'; form: CashFlowFormData; key: string }
  | { mode: 'edit'; row: RetirementCashFlow }
  | { mode: 'override'; base: RetirementCashFlow };

/** Income & events: the plan's cash flows, the things that aren't budget items. */
const RetirementCashFlows: React.FC<RetirementTabProps> = ({ answer, plan, base, isScenario, today }) => {
  const own = useRetirementCashFlowsQuery(plan.uuid);
  const baseFlows = useRetirementCashFlowsQuery(isScenario ? base.uuid : undefined);
  const create = useCreateRetirementCashFlowMutation();
  const update = useUpdateRetirementCashFlowMutation();
  const remove = useDeleteRetirementCashFlowMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const people = answer.model.people;

  const ids: PersonIds = useMemo(
    () => ({
      uuidOf: (id) => (id === null ? null : (answer.people.find((p) => p.person_id === id)?.person_uuid ?? null)),
      idOf: (uuid) => answer.people.find((p) => p.person_uuid === uuid)?.person_id ?? null,
    }),
    [answer.people],
  );
  const rowOf = useMemo(() => {
    const map = new Map<string, RetirementCashFlow>();
    for (const row of [...(baseFlows.data?.cash_flows ?? EMPTY_LIST), ...(own.data?.cash_flows ?? EMPTY_LIST)]) map.set(row.uuid, row);
    return map;
  }, [own.data, baseFlows.data]);
  const metaOf = new Map<string, RetirementModelCashFlowMeta>(answer.cash_flows.map((meta) => [meta.uuid, meta]));
  const templates = cashFlowTemplates(people, today);

  const fail = (err: unknown, fallback: string) => {
    logger.error({ err }, fallback);
    toast.error(apiErrorMessage(err, fallback));
  };

  const save = async (body: ReturnType<typeof cashFlowBody>, opened: ReturnType<typeof cashFlowBody>) => {
    if (!dialog) return;
    try {
      if (dialog.mode === 'add') await create.mutateAsync({ planUuid: plan.uuid, data: body });
      // A scenario's change of a base flow stores only the fields sent: the rest keep following the base flow.
      else if (dialog.mode === 'edit')
        await update.mutateAsync({ planUuid: plan.uuid, flowUuid: dialog.row.uuid, data: bodyToSend(body, opened, dialog.row.overrides_cash_flow_id !== null) });
      else await create.mutateAsync({ planUuid: plan.uuid, data: { ...bodyToSend(body, opened, true), overrides_cash_flow_id: dialog.base.id } });
      toast.success(`${body.name} saved`);
      setDialog(null);
    } catch (err) {
      fail(err, 'Couldn’t save the cash flow');
    }
  };

  const deleteFlow = async (flow: RetirementModelCashFlow) => {
    const confirmed = await confirmAsync({ title: `Delete ${flow.name}?`, message: 'It leaves the plan.', confirmText: 'Delete' });
    if (!confirmed) return;
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, flowUuid: flow.uuid });
      toast.success(`${flow.name} deleted`);
    } catch (err) {
      fail(err, 'Couldn’t delete it');
    }
  };

  const removeInScenario = async (flow: RetirementModelCashFlow) => {
    const row = rowOf.get(flow.uuid);
    if (!row) return;
    try {
      await create.mutateAsync({ planUuid: plan.uuid, data: { overrides_cash_flow_id: row.id, excluded: true } });
      toast.success(`${flow.name} is out of this scenario`);
    } catch (err) {
      fail(err, 'Couldn’t remove it');
    }
  };

  /** Deletes the scenario's row: its change, or its removal of a base flow. */
  const restoreBase = async (scenarioRowUuid: string, name: string) => {
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, flowUuid: scenarioRowUuid });
      toast.success(`${name}: the base plan’s again`);
    } catch (err) {
      fail(err, 'Couldn’t change it');
    }
  };

  const flowDialog = (() => {
    if (!dialog) return null;
    if (dialog.mode === 'add') return { title: 'Add a cash flow', description: 'Income or spending that isn’t a budget item: a pension, a college bill, an inheritance.', initial: dialog.form, key: dialog.key };
    if (dialog.mode === 'edit') return { title: `Edit ${dialog.row.name}`, description: isScenario ? 'This scenario’s own row.' : 'Every scenario that hasn’t changed it reads it too.', initial: cashFlowForm(dialog.row, ids), key: dialog.row.uuid };
    return { title: `Change ${dialog.base.name} in this scenario`, description: 'The base plan keeps it as it is.', initial: cashFlowForm(dialog.base, ids), key: `override-${dialog.base.uuid}` };
  })();

  const addMenu = (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button size="2" variant="soft">
          Add
          <ChevronDown size={15} aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item onSelect={() => setDialog({ mode: 'add', form: createDefaultCashFlowForm(), key: 'blank' })}>A blank cash flow</DropdownMenu.Item>
        <DropdownMenu.Separator />
        {templates.map((template) => (
          <DropdownMenu.Item key={template.key} onSelect={() => setDialog({ mode: 'add', form: template.form, key: template.key })}>
            {template.label}
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );

  // The merged flows in order: the model's, and a scenario's change left out of it (it no longer fits the base) with its problem.
  const modelFlowOf = new Map(answer.model.cash_flows.map((flow) => [flow.uuid, flow]));
  const flows = answer.cash_flows.flatMap((meta) => {
    const flow = modelFlowOf.get(meta.uuid) ?? meta.left_out?.flow;
    return flow ? [{ flow, problem: meta.left_out?.problem ?? null }] : [];
  });
  // A pension or annuity of one of a married couple with no survivor percent: it stops at its owner's death.
  const survivorUnset = new Map(answer.warnings.filter((w) => w.code === 'PENSION_SURVIVOR_UNSET' && w.cash_flow_uuid !== undefined).map((w) => [w.cash_flow_uuid, w.message]));
  return (
    <PageStack roomy>
      <TableCard
        title="Income & events"
        note="Today’s dollars"
        actions={addMenu}
        minWidth="820px"
        {...(flows.length === 0
          ? { empty: <EmptyState bare compact level="none" title="No cash flows yet" description="Add a pension, part-time work, college costs, a car every few years, a home sale or an inheritance." /> }
          : {})}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Kind</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Amount</MoneyHeaderCell>
            <Table.ColumnHeaderCell>When</Table.ColumnHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {flows.map(({ flow, problem }) => {
            const meta = metaOf.get(flow.uuid);
            const source = meta?.source ?? 'base';
            const row = rowOf.get(flow.uuid);
            const isOverride = source === 'scenario' && meta?.overrides_cash_flow_uuid != null;
            return (
              <TableRow key={flow.uuid}>
                <Table.RowHeaderCell>
                  <Flex direction="column" gap="1">
                    <Text>{flow.name}</Text>
                    {problem !== null && (
                      <>
                        <Badge color="red" variant="soft">
                          Left out of the projection
                        </Badge>
                        <Text color="red" className={SMALL_TEXT}>
                          The base plan’s flow changed and this scenario’s change no longer fits it: {problem} Edit it, or use the base.
                        </Text>
                      </>
                    )}
                    {survivorUnset.has(flow.uuid) && (
                      <>
                        <Badge color="amber" variant="soft">
                          Stops at a death
                        </Badge>
                        <Text color="amber" className={SMALL_TEXT}>
                          {survivorUnset.get(flow.uuid)}
                        </Text>
                      </>
                    )}
                    {isScenario && source === 'scenario' && !isOverride && (
                      <Badge color="amber" variant="soft">
                        Added in this scenario
                      </Badge>
                    )}
                    {isOverride && (
                      <ScenarioChange
                        source="scenario"
                        isScenario
                        what={flow.name}
                        kind="cash_flows"
                        fields={meta?.overridden_fields}
                        onUseBase={() => void restoreBase(flow.uuid, flow.name)}
                        busy={remove.isPending}
                      />
                    )}
                  </Flex>
                </Table.RowHeaderCell>
                <Table.Cell>
                  <Badge color={flow.direction === 'income' ? 'green' : 'gray'} variant="soft">
                    {flow.direction === 'income' ? 'Income' : 'Expense'}
                  </Badge>{' '}
                  {CASH_FLOW_KIND_LABELS[flow.kind]}
                </Table.Cell>
                <MoneyCell>
                  <Money amount={centsToAmount(flow.amount_cents)} />
                  <Text as="div" color="gray" className={SMALL_TEXT}>
                    {flow.frequency === 'once' ? 'each time' : FREQUENCY_LABELS[flow.frequency].toLowerCase()}
                  </Text>
                </MoneyCell>
                <Table.Cell>{cashFlowTiming(flow, people)}</Table.Cell>
                <ActionsCell>
                  {isScenario && source === 'base' ? (
                    <>
                      <Button size="1" variant="ghost" disabled={!row} onClick={() => row && setDialog({ mode: 'override', base: row })} aria-label={`Change ${flow.name} in this scenario`}>
                        Change
                      </Button>
                      <Button size="1" variant="ghost" color="red" onClick={() => void removeInScenario(flow)} aria-label={`Remove ${flow.name} from this scenario`}>
                        Remove
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button size="1" variant="ghost" disabled={!row} onClick={() => row && setDialog({ mode: 'edit', row })} aria-label={`Edit ${flow.name}`}>
                        Edit
                      </Button>
                      {!isOverride && (
                        <Button size="1" variant="ghost" color="red" onClick={() => void deleteFlow(flow)} aria-label={`Delete ${flow.name}`}>
                          Delete
                        </Button>
                      )}
                    </>
                  )}
                </ActionsCell>
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>

      {answer.removed_cash_flows.length > 0 && (
        <Notice tone="neutral" title="Removed in this scenario">
          {/* Inside the notice's own paragraph: spans laid out as flex, not divs. */}
          <Flex as="span" direction="column" gap="2" mt="1">
            {answer.removed_cash_flows.map((removed) => {
              const name = rowOf.get(removed.base_cash_flow_uuid)?.name ?? 'A base cash flow';
              return (
                <Flex as="span" key={removed.exclusion_uuid} align="center" justify="between" gap="3">
                  <Text as="span">{name}</Text>
                  <Button size="1" variant="soft" onClick={() => void restoreBase(removed.exclusion_uuid, name)} aria-label={`Bring back ${name}`}>
                    Use base
                  </Button>
                </Flex>
              );
            })}
          </Flex>
        </Notice>
      )}

      {dialog && flowDialog && (
        <FlowDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={flowDialog.title}
          description={flowDialog.description}
          initial={flowDialog.initial}
          resetKey={flowDialog.key}
          ids={ids}
          people={people}
          partial={dialog.mode === 'override' || (dialog.mode === 'edit' && dialog.row.overrides_cash_flow_id !== null)}
          onSave={save}
        />
      )}
      <ConfirmationDialog {...dialogProps} isLoading={remove.isPending} />
    </PageStack>
  );
};

export default RetirementCashFlows;
