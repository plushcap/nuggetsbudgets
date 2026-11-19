import React, { useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withTypedDates } from '../forms/typedDates';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Badge, Button, Checkbox, Dialog, DropdownMenu, Flex, Grid, Table, Text, TextField } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import {
  CASH_FLOW_DIRECTIONS,
  CASH_FLOW_END_KINDS,
  CASH_FLOW_FREQUENCIES,
  CASH_FLOW_KINDS,
  CASH_FLOW_START_KINDS,
  INFLATION_CLASSES,
  cashFlowAmountProblem,
  cashFlowProblem,
  problemTouches,
  type RetirementCashFlow,
  type RetirementModelCashFlow,
  type RetirementModelCashFlowMeta,
} from '@nuggets/shared';
import { Dot } from '../StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import { FORM_GRID, FormField, ToggleField } from '../FormSection';
import Notice from '../Notice';
import ConfirmationDialog from '../ConfirmationDialog';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { fieldErrorProps } from '../forms/FieldError';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import {
  useBulkRetirementCashFlowsMutation,
  useCreateRetirementCashFlowMutation,
  useDeleteRetirementCashFlowMutation,
  useResetRetirementRowFieldsMutation,
  useRetirementCashFlowsQuery,
  useUpdateRetirementCashFlowMutation,
} from '../../hooks/queries/retirement';
import { createDefaultCashFlowForm, type CashFlowFormData } from '../../types/forms';
import { centsToAmount } from '../../utils/currency';
import { EMPTY_LIST } from '../../utils/emptyList';
import { errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import ScenarioChange from './ScenarioChange';
import CashFlowsBulkDialog, { itemsText } from './CashFlowsBulkDialog';
import { CashFlowTimingFields } from './CashFlowTimingFields';
import { MISSING_TEXT, PROBLEM_FORM_FIELD, cashFlowBody, cashFlowForm, cashFlowTemplates, hasSurvivorShare, type PersonIds } from './cashFlowForm';
import { bodyToSend } from './scenarioBody';
import { fieldLabel } from './retirementFieldLabel';
import { retirementErrorText } from './retirementErrors';
import { AmountField, SelectField, TextNumberField, amountValue, choicesOf, numberText, personChoices } from './formParts';
import { CASH_FLOW_KIND_LABELS, END_LABELS, FREQUENCY_LABELS, INFLATION_LABELS, START_LABELS, cashFlowTiming, percentText } from './retirementText';
import type { RetirementTabProps } from './types';

/** The most years a flow may come back after (the server's every_n_years: a whole number from 1). */
const EVERY_N_YEARS_MAX = 100;

const flowSchema = z
  .object({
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
  })
  // A flow that comes back does so every 1 to 100 years, as the server takes it: said on the field.
  .superRefine((values, ctx) => {
    if (values.frequency === 'monthly' || !values.repeats) return;
    const text = values.every_n_years.trim();
    const n = Number(text);
    if (!/^\d+$/.test(text) || n < 1 || n > EVERY_N_YEARS_MAX) {
      ctx.addIssue({ code: 'custom', path: ['every_n_years'], message: `Give the number of years, 1 to ${EVERY_N_YEARS_MAX}.` });
    }
  });

const DIRECTION_LABELS = { income: 'Income', expense: 'Expense' } as const;

type ReturnFocus = ReturnType<typeof useReturnFocus>;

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
  /** Focus back on the control that opened it. */
  focus: ReturnFocus;
  /** The form's body, and the body it opened with (a scenario's change sends only what differs). */
  onSave: (body: ReturnType<typeof cashFlowBody>, opened: ReturnType<typeof cashFlowBody>) => Promise<void>;
}

const FlowDialog: React.FC<FlowDialogProps> = ({ open, onOpenChange, title, description, initial, resetKey, ids, people, partial, focus, onSave }) => {
  const { register, control, handleSubmit, reset, formState, setValue, setError } = useForm<CashFlowFormData>({
    defaultValues: initial,
    resolver: withTypedDates(zodResolver(flowSchema)) as never,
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
    const body = cashFlowBody(values, ids);
    const opened = cashFlowBody(initial, ids);
    const changed = Object.keys(bodyToSend(body, opened, true));
    // A scenario's change with nothing changed: nothing to store.
    if (partial && changed.length === 0) {
      onOpenChange(false);
      return;
    }
    // A pension or annuity pays more than zero: the server's rule, checked when the kind or the amount is sent.
    const amountProblem = cashFlowAmountProblem({ kind: body.kind, amount: body.amount });
    if (amountProblem && (!partial || changed.includes('kind') || changed.includes('amount'))) {
      setError('amount', { message: amountProblem.message });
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
      const field = PROBLEM_FORM_FIELD[problem.field] ?? 'start_kind';
      setError(field, { message: (problem.missing && field !== 'every_n_years' && MISSING_TEXT[field]) || problem.message });
      return;
    }
    await onSave(body, opened);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="640px" {...focus.contentProps}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {description}
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Name" htmlFor={id('name')} error={errors.name?.message}>
              <TextField.Root id={id('name')} size="3" {...register('name')} {...fieldErrorProps(id('name'), errors.name)} />
            </FormField>
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="direction" id={id('direction')} label="Money" choices={choicesOf(DIRECTION_LABELS)} />
              <SelectField control={control} name="kind" id={id('kind')} label="Kind" choices={choicesOf(CASH_FLOW_KIND_LABELS)} />
              <AmountField
                control={control}
                name="amount"
                id={id('amount')}
                label="Amount"
                {...(once ? {} : { unit: frequency === 'monthly' ? '/ month' : '/ year' })}
                error={errors.amount}
                hint={once ? 'The whole sum, in today’s dollars.' : 'In today’s dollars.'}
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
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="start_kind" id={id('start')} label={once && !repeats ? 'When' : 'Starts'} choices={choicesOf(START_LABELS)} error={errors.start_kind} />
              <CashFlowTimingFields control={control} errors={errors} which="start" kind={startKind} people={people} idPrefix="cash-flow" />
            </Grid>
            {hasEnd && (
              <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                <SelectField control={control} name="end_kind" id={id('end')} label="Ends" choices={choicesOf(END_LABELS)} error={errors.end_kind} />
                <CashFlowTimingFields control={control} errors={errors} which="end" kind={endKind} people={people} idPrefix="cash-flow" />
              </Grid>
            )}
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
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

/** Income & events: the plan's incomes and events (its cash flows), the things that aren't budget items. */
const RetirementCashFlows: React.FC<RetirementTabProps> = ({ answer, plan, base, isScenario, today }) => {
  const own = useRetirementCashFlowsQuery(plan.uuid);
  const baseFlows = useRetirementCashFlowsQuery(isScenario ? base.uuid : undefined);
  const create = useCreateRetirementCashFlowMutation();
  const update = useUpdateRetirementCashFlowMutation();
  const remove = useDeleteRetirementCashFlowMutation();
  const bulk = useBulkRetirementCashFlowsMutation();
  const resetFields = useResetRetirementRowFieldsMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [datesOpen, setDatesOpen] = useState(false);
  const [busyField, setBusyField] = useState<string | null>(null);
  const flowFocus = useReturnFocus();
  const addTrigger = useRef<HTMLButtonElement>(null);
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
    toast.error(retirementErrorText(err, fallback).message);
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
      fail(err, 'Couldn’t save it');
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

  /** One group of a scenario's change back to the base flow's (the group's lead names it); the rest of the change stays. */
  const takeBaseField = async (scenarioRowUuid: string, name: string, field: string) => {
    setBusyField(`${scenarioRowUuid}:${field}`);
    try {
      await resetFields.mutateAsync({ planUuid: plan.uuid, kind: 'cash_flows', rowUuid: scenarioRowUuid, fields: [field] });
      toast.success(`${name}: ${fieldLabel(field)} back to the base plan’s`);
    } catch (err) {
      fail(err, 'Couldn’t change it');
    } finally {
      setBusyField(null);
    }
  };

  const flowDialog = (() => {
    if (!dialog) return null;
    if (dialog.mode === 'add') return { title: 'Add an income or event', description: 'Income or spending that isn’t a budget item: a pension, a college bill, an inheritance.', initial: dialog.form, key: dialog.key };
    if (dialog.mode === 'edit') return { title: `Edit ${dialog.row.name}`, description: isScenario ? 'This scenario’s own row.' : 'Every scenario that hasn’t changed it reads it too.', initial: cashFlowForm(dialog.row, ids), key: dialog.row.uuid };
    return { title: `Change ${dialog.base.name} in this scenario`, description: 'The base plan keeps it as it is.', initial: cashFlowForm(dialog.base, ids), key: `override-${dialog.base.uuid}` };
  })();

  /** An Add menu's item: the dialog's focus comes back to the menu's button (the item is gone by then). */
  const addFrom = (form: CashFlowFormData, key: string) => {
    flowFocus.from(addTrigger.current);
    setDialog({ mode: 'add', form, key });
  };

  const addMenu = (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button ref={addTrigger} size="2" variant="soft">
          Add
          <ChevronDown size={15} aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item onSelect={() => addFrom(createDefaultCashFlowForm(), 'blank')}>A blank income or event</DropdownMenu.Item>
        <DropdownMenu.Separator />
        {templates.map((template) => (
          <DropdownMenu.Item key={template.key} onSelect={() => addFrom(template.form, template.key)}>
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

  // Another plan starts with nothing selected (the tab stays mounted while its model loads).
  const [selectionPlan, setSelectionPlan] = useState(plan.uuid);
  if (selectionPlan !== plan.uuid) {
    setSelectionPlan(plan.uuid);
    setSelected(new Set());
    setDatesOpen(false);
  }
  // The selection in the table's order: only flows the plan still lists.
  const selectedFlows = flows.map(({ flow }) => flow).filter((flow) => selected.has(flow.uuid));
  if (datesOpen && selectedFlows.length === 0) setDatesOpen(false);
  const clearSelection = () => setSelected(new Set());
  const allUuids = flows.map(({ flow }) => flow.uuid);
  const toggle = (uuids: readonly string[]) =>
    setSelected((current) => {
      const next = new Set(current);
      const all = uuids.every((uuid) => current.has(uuid));
      for (const uuid of uuids) {
        if (all) next.delete(uuid);
        else next.add(uuid);
      }
      return next;
    });
  const allChecked = (() => {
    const count = allUuids.filter((uuid) => selected.has(uuid)).length;
    return count === 0 ? false : count === allUuids.length ? true : 'indeterminate';
  })();

  const removeSelected = async () => {
    const count = itemsText(selectedFlows.length);
    // In a scenario a base flow (or the scenario's change of one) is left out of it; its own additions are deleted.
    const baseOnes = selectedFlows.filter((flow) => {
      const meta = metaOf.get(flow.uuid);
      return meta?.source === 'base' || meta?.overrides_cash_flow_uuid != null;
    }).length;
    const confirmed = await confirmAsync({
      title: `Remove ${count}?`,
      message: !isScenario
        ? 'They are deleted from the plan.'
        : baseOnes === 0
          ? 'They were added in this scenario and are deleted.'
          : `The base plan’s ${baseOnes === selectedFlows.length ? 'items are' : 'items among them are'} removed from this scenario only; the base plan keeps them.${baseOnes < selectedFlows.length ? ' Those added in this scenario are deleted.' : ''}`,
      confirmText: 'Remove',
    });
    if (!confirmed) return;
    try {
      const result = await bulk.mutateAsync({ planUuid: plan.uuid, data: { action: 'delete', flow_uuids: selectedFlows.map((flow) => flow.uuid) } });
      toast.success(`${itemsText(result.changed)} removed`);
      clearSelection();
    } catch (err) {
      const refused = selectedFlows.find((flow) => flow.uuid === errorResponseData(err)?.cash_flow_uuid)?.name;
      logger.error({ err }, 'Failed to remove incomes and events in bulk');
      const message = retirementErrorText(err, 'Couldn’t remove them').message;
      toast.error(refused ? `${refused}: ${message} Nothing was removed.` : message);
    }
  };

  return (
    <PageStack roomy>
      <TableCard
        title="Income and events"
        description="Money in or out that isn’t a salary, Social Security or a budget item. Today’s dollars."
        actions={addMenu}
        minWidth="860px"
        {...(flows.length === 0
          ? { empty: <EmptyState bare compact level="none" title="No income or events yet" description="Add a pension, part-time work, college costs, a car every few years, a home sale or an inheritance." /> }
          : {})}
        {...(selectedFlows.length > 0
          ? {
              toolbar: (
                <Flex align="center" gap="2" wrap="wrap" px="4" py="2" role="group" aria-label="Selected items">
                  <Text weight="medium" className={SMALL_TEXT} aria-live="polite">
                    {selectedFlows.length} selected
                  </Text>
                  <Button type="button" size="2" variant="soft" onClick={() => setDatesOpen(true)}>
                    Change dates…
                  </Button>
                  <Button type="button" size="2" variant="soft" color="red" disabled={bulk.isPending} onClick={() => void removeSelected()}>
                    Remove…
                  </Button>
                  <Button type="button" size="2" variant="ghost" onClick={clearSelection}>
                    Clear selection
                  </Button>
                </Flex>
              ),
            }
          : {})}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell width="1%">
              <Flex align="center">
                <Checkbox aria-label="Select every item" checked={allChecked} onCheckedChange={() => toggle(allUuids)} />
              </Flex>
            </Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Kind</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Money</Table.ColumnHeaderCell>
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
                <Table.Cell>
                  <Flex align="center">
                    <Checkbox aria-label={`Select ${flow.name}`} checked={selected.has(flow.uuid)} onCheckedChange={() => toggle([flow.uuid])} />
                  </Flex>
                </Table.Cell>
                <Table.RowHeaderCell>
                  <Flex direction="column" gap="1">
                    <Text weight="bold">{flow.name}</Text>
                    {problem !== null && (
                      <>
                        <Badge color="red" variant="soft">
                          Left out of the projection
                        </Badge>
                        <Text color="red" className={SMALL_TEXT}>
                          The base plan’s item changed and this scenario’s change no longer fits it: {problem} Edit it, or use the base.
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
                      <Text color="gray" className={SMALL_TEXT}>
                        Only in the scenario “{plan.name}”
                      </Text>
                    )}
                    {isOverride && (
                      <ScenarioChange
                        source="scenario"
                        isScenario
                        what={flow.name}
                        kind="cash_flows"
                        fields={meta?.overridden_fields}
                        onUseBase={() => void restoreBase(flow.uuid, flow.name)}
                        onUseBaseField={(field) => void takeBaseField(flow.uuid, flow.name, field)}
                        busyField={busyField?.startsWith(`${flow.uuid}:`) ? busyField.slice(flow.uuid.length + 1) : null}
                        busy={remove.isPending}
                      />
                    )}
                  </Flex>
                </Table.RowHeaderCell>
                <Table.Cell>{CASH_FLOW_KIND_LABELS[flow.kind]}</Table.Cell>
                <Table.Cell>
                  <Flex align="center" gap="2">
                    <Dot tone={flow.direction === 'income' ? 'green' : 'red'} size="2" />
                    {flow.direction === 'income' ? 'In' : 'Out'}
                  </Flex>
                </Table.Cell>
                <MoneyCell>
                  <Text weight="medium" className="whitespace-nowrap">
                    <Money amount={centsToAmount(flow.amount_cents)} />
                    {flow.frequency === 'monthly' ? ' / month' : flow.frequency === 'annual' ? ' / year' : ''}
                  </Text>
                </MoneyCell>
                <Table.Cell>
                  {cashFlowTiming(flow, people)}
                  {(flow.kind === 'pension' || flow.kind === 'annuity') && flow.survivor_percent !== null && flow.survivor_percent > 0 && ` · ${percentText(flow.survivor_percent)} to the survivor after`}
                </Table.Cell>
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
              const name = rowOf.get(removed.base_cash_flow_uuid)?.name ?? 'An item of the base plan';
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
          focus={flowFocus}
          onSave={save}
        />
      )}
      {datesOpen && selectedFlows.length > 0 && (
        <CashFlowsBulkDialog open onOpenChange={setDatesOpen} flows={selectedFlows} planUuid={plan.uuid} people={people} ids={ids} isScenario={isScenario} onDone={clearSelection} />
      )}
      <ConfirmationDialog {...dialogProps} isLoading={remove.isPending || bulk.isPending} />
    </PageStack>
  );
};

export default RetirementCashFlows;
