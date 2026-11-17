import React, { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Badge, Button, Checkbox, Dialog, Flex, Grid, Table, Text } from '@radix-ui/themes';
import {
  INFLATION_CLASSES,
  MILESTONE_KINDS,
  SPENDING_AMOUNT_BASES,
  SPENDING_FATES,
  defaultSpendingFate,
  householdRetirementMonthIndex,
  spendingItemProblem,
  type RetirementModel,
  type RetirementModelPerson,
  type RetirementModelSpendingItem,
  type RetirementModelSpendingMeta,
  type RetirementSpendingItemBody,
} from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import { ToggleField } from '../FormSection';
import Notice from '../Notice';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useFormReset } from '../../hooks/useFormReset';
import { useDeleteRetirementSpendingItemMutation, usePutRetirementSpendingItemMutation, useResetRetirementSpendingItemsMutation } from '../../hooks/queries/retirement';
import { useConfirmation } from '../../hooks/useConfirmation';
import ConfirmationDialog from '../ConfirmationDialog';
import { createDefaultSpendingFateForm, type SpendingFateFormData } from '../../types/forms';
import { centsToAmount } from '../../utils/currency';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import ScenarioChange from './ScenarioChange';
import SpendingBulkDialog, { needsMilestone } from './SpendingBulkDialog';
import { bodyToSend } from './scenarioBody';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, choicesOf, numberOf, numberText, personChoices } from './formParts';
import { BASIS_LABELS, FATE_LABELS, INFLATION_LABELS, MILESTONE_LABELS, milestoneText, percentText } from './retirementText';
import type { RetirementTabProps } from './types';

const fateSchema = z.object({
  fate: z.enum(SPENDING_FATES),
  amount_basis: z.enum(SPENDING_AMOUNT_BASES),
  custom_monthly_amount: amountValue('Custom amount', { optional: true }),
  change_percent: numberText('Change', -100, 1000, { optional: true }),
  milestone_kind: z.enum(MILESTONE_KINDS),
  milestone_person: z.string(),
  milestone_age_years: numberText('Age', 0, 120, { decimals: 0, optional: true }),
  milestone_date: z.string(),
  inflation_class: z.enum(INFLATION_CLASSES),
  follows_curve: z.boolean(),
});

/** The form for an item's fate as the plan has it (its row, or the default fate). */
const formOf = (meta: RetirementModelSpendingMeta, item: RetirementModelSpendingItem | undefined): SpendingFateFormData => {
  const form = createDefaultSpendingFateForm();
  const row = meta.row;
  if (!row) return { ...form, inflation_class: defaultSpendingFate({ category_name: meta.category_name }).inflation_class };
  const milestone = item?.milestone ?? null;
  return {
    fate: row.fate,
    amount_basis: row.amount_basis,
    custom_monthly_amount: row.custom_monthly_amount === null || row.custom_monthly_amount === undefined ? null : Number(row.custom_monthly_amount),
    change_percent: row.change_percent === null || row.change_percent === undefined ? '' : String(Number(row.change_percent)),
    milestone_kind: row.milestone_kind ?? 'retirement',
    milestone_person: milestone && milestone.kind !== 'date' && milestone.person_uuid ? milestone.person_uuid : 'household',
    milestone_age_years: row.milestone_age_years === null || row.milestone_age_years === undefined ? '' : String(row.milestone_age_years),
    milestone_date: row.milestone_date ?? '',
    inflation_class: row.inflation_class,
    follows_curve: row.follows_curve,
  };
};

interface FateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meta: RetirementModelSpendingMeta;
  item: RetirementModelSpendingItem | undefined;
  planUuid: string;
  people: readonly RetirementModelPerson[];
  personId: (uuid: string) => number | null;
  isScenario: boolean;
}

const FateDialog: React.FC<FateDialogProps> = ({ open, onOpenChange, meta, item, planUuid, people, personId, isScenario }) => {
  const put = usePutRetirementSpendingItemMutation();
  const initial = formOf(meta, item);
  const { control, handleSubmit, reset, formState, setValue, setError } = useForm<SpendingFateFormData>({
    defaultValues: initial,
    resolver: zodResolver(fateSchema) as never,
  });
  useFormReset(reset, initial, [open, meta.budget_item_uuid]);
  const [fate, basis, kind, followsCurve] = useWatch({ control, name: ['fate', 'amount_basis', 'milestone_kind', 'follows_curve'] });
  const { errors } = formState;
  const id = (name: string) => `fate-${name}`;

  /** The body the form says. */
  const bodyOf = (values: SpendingFateFormData): RetirementSpendingItemBody => {
    const withMilestone = needsMilestone(values.fate);
    const k = values.milestone_kind;
    const person = values.milestone_person === 'household' ? null : personId(values.milestone_person);
    return {
      fate: values.fate,
      amount_basis: values.amount_basis,
      custom_monthly_amount: values.amount_basis === 'custom' ? amountText(values.custom_monthly_amount) : null,
      change_percent: values.fate === 'changes' ? values.change_percent.trim() || null : null,
      milestone_kind: withMilestone ? k : null,
      milestone_person_id: withMilestone && k !== 'date' ? person : null,
      milestone_age_years: withMilestone && k === 'person_age' ? numberOf(values.milestone_age_years) : null,
      milestone_date: withMilestone && k === 'date' ? values.milestone_date || null : null,
      inflation_class: values.inflation_class,
      follows_curve: values.follows_curve,
    };
  };

  const onSubmit = async (values: SpendingFateFormData) => {
    const body = bodyOf(values);
    const problem = spendingItemProblem({
      fate: body.fate as string,
      amount_basis: body.amount_basis as string,
      custom_monthly_amount: body.custom_monthly_amount ?? null,
      change_percent: body.change_percent ?? null,
      milestone_kind: body.milestone_kind ?? null,
      milestone_person_id: body.milestone_person_id ?? null,
      milestone_age_years: body.milestone_age_years ?? null,
      milestone_date: body.milestone_date ?? null,
    });
    if (problem) {
      const field = ({
        custom_monthly_amount: 'custom_monthly_amount',
        change_percent: 'change_percent',
        milestone_person_id: 'milestone_person',
        milestone_age_years: 'milestone_age_years',
        milestone_date: 'milestone_date',
      } as Record<string, keyof SpendingFateFormData>)[problem.field] ?? 'milestone_kind';
      const said: Record<string, string> = {
        custom_monthly_amount: 'Give the custom amount a month.',
        change_percent: 'Give the change, in percent (−30 for 30% less).',
        milestone_person: 'Choose whose age.',
        milestone_age_years: 'Give the age.',
        milestone_date: 'Give the date.',
      };
      setError(field, { message: (problem.missing && said[field]) || problem.message });
      return;
    }
    // A scenario stores only what changed here (the server adds the fields each goes with); the rest keeps following the base plan.
    const data = bodyToSend(body, bodyOf(initial), isScenario);
    // Nothing changed in a scenario: nothing to store (an empty row would only mark the item changed).
    if (Object.keys(data).length === 0) {
      onOpenChange(false);
      return;
    }
    try {
      await put.mutateAsync({ planUuid, budgetItemUuid: meta.budget_item_uuid, data });
      toast.success(`${meta.name} saved`);
      onOpenChange(false);
    } catch (err) {
      logger.error({ err }, 'Failed to save a spending fate');
      toast.error(apiErrorMessage(err, 'Couldn’t save it'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="600px">
        <Dialog.Title>{meta.name} in retirement</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Actual: <Money amount={centsToAmount(meta.actual_monthly_cents)} /> a month
          {meta.actual_source === 'history' ? ` (the last ${meta.history_months} months)` : meta.actual_source === 'bill' ? ' (its bill schedule)' : ' (no history yet: its budget amount)'}
          . Planned: <Money amount={centsToAmount(meta.planned_monthly_cents)} /> a month.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <Grid columns={{ initial: '1', sm: '2' }} gap="4">
              <SelectField control={control} name="fate" id={id('fate')} label="In retirement it" choices={choicesOf(FATE_LABELS)} />
              <SelectField control={control} name="amount_basis" id={id('basis')} label="Amount" choices={choicesOf(BASIS_LABELS)} />
            </Grid>
            {basis === 'custom' && (
              <AmountField control={control} name="custom_monthly_amount" id={id('custom')} label="Custom amount, a month" error={errors.custom_monthly_amount} />
            )}
            {fate === 'changes' && (
              <TextNumberField
                control={control}
                name="change_percent"
                id={id('change')}
                label="Changes by"
                unit="%"
                hint="−30 for 30% less (a commute that ends), 20 for 20% more (travel)."
                error={errors.change_percent}
              />
            )}
            {needsMilestone(fate) && (
              <Grid columns={{ initial: '1', sm: '2' }} gap="4">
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
            <SelectField control={control} name="inflation_class" id={id('inflation')} label="Grows with" choices={choicesOf(INFLATION_LABELS)} />
            <ToggleField
              label="Follows the spending curve"
              hint="After retirement, this item follows the plan’s curve (Assumptions): less as the years go on."
              checked={followsCurve}
              onCheckedChange={(checked) => setValue('follows_curve', checked, { shouldDirty: true })}
            />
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

/** An item's fate in words: "Continues", "Ends when the last of us retires", "Changes −30% at Sam's retirement". */
const fateText = (item: RetirementModelSpendingItem | undefined, people: readonly RetirementModelPerson[]): string => {
  if (!item) return FATE_LABELS.continues;
  switch (item.fate) {
    case 'continues':
    case 'excluded':
      return FATE_LABELS[item.fate];
    case 'changes':
      return `Changes ${item.change_percent !== null && item.change_percent > 0 ? '+' : ''}${percentText(item.change_percent ?? 0)} ${milestoneText(item.milestone, people)}`;
    default:
      return `${FATE_LABELS[item.fate]} ${milestoneText(item.milestone, people)}`;
  }
};

/**
 * The first whole calendar year of the household's retirement, as the engine counts it (when the
 * last working person in the plan retires; that year itself when it is in January), or null when
 * no one in the plan works.
 */
export function firstRetiredYear(model: RetirementModel): number | null {
  if (!model.people.some((p) => p.in_plan && p.retirement_age_months !== null)) return null;
  return Math.ceil(householdRetirementMonthIndex(model) / 12);
}

/** Spending: the budget's expense items, each with its figures and its fate in retirement. */
const RetirementSpending: React.FC<RetirementTabProps> = ({ answer, plan, isScenario, projection }) => {
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const remove = useDeleteRetirementSpendingItemMutation();
  const resetMany = useResetRetirementSpendingItemsMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const people = answer.model.people;
  const itemOf = useMemo(() => new Map(answer.model.spending.map((item) => [item.budget_item_uuid, item])), [answer.model.spending]);
  const personId = (uuid: string) => answer.people.find((p) => p.person_uuid === uuid)?.person_id ?? null;

  const groups = useMemo(() => {
    const byCategory = new Map<string, RetirementModelSpendingMeta[]>();
    for (const meta of answer.spending) {
      const key = meta.category_name ?? 'No category';
      byCategory.set(key, [...(byCategory.get(key) ?? []), meta]);
    }
    return [...byCategory.entries()];
  }, [answer.spending]);

  // Today: each item's monthly figure, as it is now (an item that starts later isn't spent yet).
  const now = answer.model.spending.filter((item) => item.fate !== 'excluded' && item.fate !== 'starts');
  const todayCents = now.reduce((sum, item) => sum + item.monthly_cents, 0);
  const essentialCents = now.filter((item) => item.essential).reduce((sum, item) => sum + item.monthly_cents, 0);
  // At retirement: the projection's first whole year after the household retires, a month.
  const retireYear = firstRetiredYear(answer.model);
  // The engine's year for it: the last projected when the plan ends before that one.
  const retiredYear = retireYear === null ? undefined : (projection.years.find((y) => y.year >= retireYear && y.months === 12) ?? projection.years[projection.years.length - 1]);
  const retiredBudgetCents = retiredYear ? Math.round(retiredYear.spending.total_cents / 12) : null;

  const restoreBase = async (meta: RetirementModelSpendingMeta) => {
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, budgetItemUuid: meta.budget_item_uuid });
      toast.success(`${meta.name}: the base plan’s fate again`);
    } catch (err) {
      logger.error({ err }, 'Failed to remove a scenario spending row');
      toast.error(apiErrorMessage(err, 'Couldn’t change it'));
    }
  };

  // Another plan starts with nothing selected (the tab stays mounted while its model loads).
  const [selectionPlan, setSelectionPlan] = useState(plan.uuid);
  if (selectionPlan !== plan.uuid) {
    setSelectionPlan(plan.uuid);
    setSelected(new Set());
    setBulkOpen(false);
  }
  // The selection, in the table's order (by category): only items the plan still lists.
  const selectedItems = groups.flatMap(([, items]) => items).filter((meta) => selected.has(meta.budget_item_uuid));
  // The dialog closes when its items are gone (a refetch without them), rather than open again on the next selection.
  if (bulkOpen && selectedItems.length === 0) setBulkOpen(false);
  const clearSelection = () => setSelected(new Set());
  /** Add the items to the selection, or take them out when every one is in it already. */
  const toggleItems = (uuids: readonly string[]) =>
    setSelected((current) => {
      const next = new Set(current);
      const all = uuids.every((uuid) => current.has(uuid));
      for (const uuid of uuids) {
        if (all) next.delete(uuid);
        else next.add(uuid);
      }
      return next;
    });
  const checkedOf = (uuids: readonly string[]): boolean | 'indeterminate' => {
    const count = uuids.filter((uuid) => selected.has(uuid)).length;
    return count === 0 ? false : count === uuids.length ? true : 'indeterminate';
  };
  const allUuids = answer.spending.map((meta) => meta.budget_item_uuid);
  // What a reset of the selection does: a scenario's rows go (the base's fate again); the base plan's go back to the default fates.
  const resettable = selectedItems.filter((meta) => (isScenario ? meta.source === 'scenario' : meta.row !== null));

  const resetSelected = async () => {
    const n = `${resettable.length} ${resettable.length === 1 ? 'item' : 'items'}`;
    const confirmed = await confirmAsync({
      title: isScenario ? `Use the base plan’s fate for ${n}?` : `Reset the fate of ${n}?`,
      message: isScenario
        ? 'This scenario’s changes to their fates are removed; they follow the base plan again.'
        : 'Their fates in the plan are removed: each goes back to the default for its category. Scenarios that change them keep their changes.',
      confirmText: isScenario ? 'Use base' : 'Reset',
      variant: 'warning',
    });
    if (!confirmed) return;
    try {
      const result = await resetMany.mutateAsync({ planUuid: plan.uuid, budgetItemUuids: resettable.map((meta) => meta.budget_item_uuid) });
      toast.success(`${result.reset} ${result.reset === 1 ? 'item' : 'items'} reset`);
      clearSelection();
    } catch (err) {
      logger.error({ err }, 'Failed to reset spending fates in bulk');
      toast.error(apiErrorMessage(err, 'Couldn’t reset them'));
    }
  };

  const editingMeta = answer.spending.find((meta) => meta.budget_item_uuid === editing);
  const incomeMonthly = answer.income_items.reduce((sum, item) => sum + item.actual_monthly_cents, 0);

  return (
    <PageStack roomy>
      <StatBand surface="card" label="Spending a month">
        <Stat label="Spending today" value={<Money amount={centsToAmount(todayCents)} />} note="a month, by each item’s amount" />
        <Stat label="Essential" value={<Money amount={centsToAmount(essentialCents)} />} note="high-priority items" />
        <Stat label="Optional" value={<Money amount={centsToAmount(todayCents - essentialCents)} />} note="the rest" />
        <Stat
          label="At retirement"
          value={retiredBudgetCents === null ? 'No retirement date' : <Money amount={centsToAmount(retiredBudgetCents)} />}
          note={retireYear === null ? 'No one in the plan is working' : `a month in ${retiredYear?.year ?? retireYear}, with fates and cash flows`}
        />
      </StatBand>

      {answer.spending.length === 0 ? (
        <EmptyState title="No expense items" description="The plan’s spending comes from the budget’s expense items. Add them on the Budgets page." />
      ) : (
        <TableCard
          title="Budget expense items"
          note="Today’s dollars a month"
          minWidth="880px"
          {...(selectedItems.length > 0
            ? {
                toolbar: (
                  <Flex align="center" gap="2" wrap="wrap" px="4" py="2" role="group" aria-label="Selected items">
                    <Text weight="medium" className={SMALL_TEXT} aria-live="polite">
                      {selectedItems.length} selected
                    </Text>
                    <Button type="button" size="2" variant="soft" onClick={() => setBulkOpen(true)}>
                      Set fate…
                    </Button>
                    <Button type="button" size="2" variant="soft" color="gray" disabled={resettable.length === 0 || resetMany.isPending} onClick={() => void resetSelected()}>
                      {isScenario ? 'Use base' : 'Reset to default'}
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
                  <Checkbox aria-label="Select every item" checked={checkedOf(allUuids)} onCheckedChange={() => toggleItems(allUuids)} />
                </Flex>
              </Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Item</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Actual</MoneyHeaderCell>
              <MoneyHeaderCell>Planned</MoneyHeaderCell>
              <Table.ColumnHeaderCell>Basis</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>In retirement</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {groups.map(([category, items]) => {
              const uuids = items.map((meta) => meta.budget_item_uuid);
              return (
                <React.Fragment key={category}>
                  <Table.Row>
                    <Table.Cell>
                      <Flex align="center">
                        <Checkbox aria-label={`Select every item in ${category}`} checked={checkedOf(uuids)} onCheckedChange={() => toggleItems(uuids)} />
                      </Flex>
                    </Table.Cell>
                    <Table.Cell colSpan={6}>
                      <Text weight="bold" size="2">
                        {category}
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                  {items.map((meta) => {
                    const item = itemOf.get(meta.budget_item_uuid);
                    const basis = meta.row?.amount_basis ?? 'actual';
                    return (
                      <TableRow key={meta.budget_item_uuid}>
                        <Table.Cell>
                          <Flex align="center">
                            <Checkbox
                              aria-label={`Select ${meta.name}`}
                              checked={selected.has(meta.budget_item_uuid)}
                              onCheckedChange={() => toggleItems([meta.budget_item_uuid])}
                            />
                          </Flex>
                        </Table.Cell>
                        <Table.RowHeaderCell>
                          <Flex direction="column" gap="1">
                            <Flex gap="2" align="center" wrap="wrap">
                              <Text>{meta.name}</Text>
                              <Badge color={item?.essential ? 'blue' : 'gray'} variant="soft">
                                {item?.essential ? 'Essential' : 'Optional'}
                              </Badge>
                            </Flex>
                            <ScenarioChange
                              source={meta.source}
                              isScenario={isScenario}
                              what={meta.name}
                              kind="spending"
                              fields={meta.row?.overridden_fields}
                              onUseBase={() => void restoreBase(meta)}
                              busy={remove.isPending}
                            />
                          </Flex>
                        </Table.RowHeaderCell>
                        <MoneyCell>
                          <Money amount={centsToAmount(meta.actual_monthly_cents)} />
                          <Text as="div" color="gray" className={SMALL_TEXT}>
                            {meta.actual_source === 'history' ? `${meta.history_months} months` : meta.actual_source === 'bill' ? 'bill schedule' : 'no history'}
                          </Text>
                        </MoneyCell>
                        <MoneyCell>
                          <Money amount={centsToAmount(meta.planned_monthly_cents)} />
                        </MoneyCell>
                        <Table.Cell>
                          {basis === 'custom' && item ? (
                            <>
                              Custom, <Money amount={centsToAmount(item.monthly_cents)} />
                            </>
                          ) : (
                            BASIS_LABELS[basis].split(' (')[0]
                          )}
                        </Table.Cell>
                        <Table.Cell>
                          {fateText(item, people)}
                          {item && item.inflation_class !== 'general' && (
                            <Text as="div" color="gray" className={SMALL_TEXT}>
                              {INFLATION_LABELS[item.inflation_class]}
                            </Text>
                          )}
                        </Table.Cell>
                        <ActionsCell>
                          <Button size="1" variant="ghost" onClick={() => setEditing(meta.budget_item_uuid)} aria-label={`Edit ${meta.name}`}>
                            Edit
                          </Button>
                        </ActionsCell>
                      </TableRow>
                    );
                  })}
                </React.Fragment>
              );
            })}
          </Table.Body>
        </TableCard>
      )}

      {answer.income_items.length > 0 && (
        <Notice tone="neutral" title="Income in the budget">
          A hint for the salaries on the People tab (take-home pay, not gross):{' '}
          {answer.income_items.map((item, at) => (
            <React.Fragment key={item.budget_item_uuid}>
              {at > 0 && '; '}
              {item.name} <Money amount={centsToAmount(item.actual_monthly_cents)} /> a month
            </React.Fragment>
          ))}
          {answer.income_items.length > 1 && (
            <>
              . Together <Money amount={centsToAmount(incomeMonthly)} /> a month
            </>
          )}
          .
        </Notice>
      )}

      {bulkOpen && selectedItems.length > 0 && (
        <SpendingBulkDialog
          open
          onOpenChange={setBulkOpen}
          items={selectedItems}
          planUuid={plan.uuid}
          people={people}
          personId={personId}
          isScenario={isScenario}
          onDone={clearSelection}
        />
      )}
      <ConfirmationDialog {...dialogProps} />

      {editingMeta && (
        <FateDialog
          open
          onOpenChange={(open) => !open && setEditing(null)}
          meta={editingMeta}
          item={itemOf.get(editingMeta.budget_item_uuid)}
          planUuid={plan.uuid}
          people={people}
          personId={personId}
          isScenario={isScenario}
        />
      )}
    </PageStack>
  );
};

export default RetirementSpending;
