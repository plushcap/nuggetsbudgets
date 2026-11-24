import React, { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button, Checkbox, Dialog, Flex, Grid, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import { CornerDownRight } from 'lucide-react';
import {
  INFLATION_CLASSES,
  SPENDING_AMOUNT_BASES,
  SPENDING_FATES,
  SPENDING_MILESTONE_KINDS,
  defaultSpendingFate,
  householdRetirementMonthIndex,
  personWorks,
  spendingAtRetirementCents,
  spendingItemProblem,
  type RetirementLiabilityMeta,
  type RetirementModel,
  type RetirementModelAnswer,
  type RetirementModelPerson,
  type RetirementModelSpendingItem,
  type RetirementModelSpendingMeta,
  type RetirementSpendingItemBody,
  type SpendingMilestoneKind,
} from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import InfoPopover from '../InfoPopover';
import { Dot } from '../StatusDot';
import { Labelled } from './OverviewParts';
import SpendingCurveCard from './SpendingCurveCard';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import FormActions from '../FormActions';
import { FORM_GRID, ToggleField } from '../FormSection';
import Notice from '../Notice';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import { useFormReset } from '../../hooks/useFormReset';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import {
  useDeleteRetirementSpendingItemMutation,
  usePutRetirementSpendingItemMutation,
  useResetRetirementRowFieldsMutation,
  useResetRetirementSpendingItemsMutation,
} from '../../hooks/queries/retirement';
import { useConfirmation } from '../../hooks/useConfirmation';
import ConfirmationDialog from '../ConfirmationDialog';
import { createDefaultSpendingFateForm, type SpendingFateFormData } from '../../types/forms';
import { centsToAmount } from '../../utils/currency';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import ScenarioChange from './ScenarioChange';
import { retirementErrorText } from './retirementErrors';
import { fieldLabel } from './retirementFieldLabel';
import SpendingBulkDialog, { needsMilestone } from './SpendingBulkDialog';
import { bodyToSend } from './scenarioBody';
import { AmountField, DateField, SelectField, TextNumberField, amountText, amountValue, choicesOf, numberOf, numberText, personChoices } from './formParts';
import { BASIS_LABELS, FATE_LABELS, INFLATION_LABELS, MILESTONE_LABELS, mediumDate, milestoneText, monthYear, percentText } from './retirementText';
import type { RetirementTabProps } from './types';
import { INVALID_TYPED_DATE_MESSAGE, isTypedDateValid } from '../RadixDatePicker';
import { spendingGroups, spendingTotals, todayCents, type SpendingTotals } from './spendingGroups';
import { annualSummary } from './paycheckHints';

const fateSchema = z.object({
  fate: z.enum(SPENDING_FATES),
  amount_basis: z.enum(SPENDING_AMOUNT_BASES),
  custom_monthly_amount: amountValue('Custom amount', { optional: true }),
  change_percent: numberText('Change', -100, 1000, { optional: true }),
  milestone_kind: z.enum(SPENDING_MILESTONE_KINDS),
  milestone_person: z.string(),
  milestone_age_years: numberText('Age', 0, 120, { decimals: 0, optional: true }),
  milestone_date: z.string().refine(isTypedDateValid, INVALID_TYPED_DATE_MESSAGE),
  milestone_account: z.string(),
  inflation_class: z.enum(INFLATION_CLASSES),
  follows_curve: z.boolean(),
  include_one_offs: z.boolean(),
});

/** The milestones a spending fate can have: the cash flows' and a loan's payoff. */
export const SPENDING_MILESTONE_LABELS: Record<SpendingMilestoneKind, string> = { ...MILESTONE_LABELS, loan_payoff: 'When a loan is paid off' };

/** A loan's payoff in words: "paid off Mar 2031", or that it can't be told. */
export const payoffText = (liability: Pick<RetirementLiabilityMeta, 'payoff_date'> | undefined): string =>
  liability?.payoff_date ? `paid off ${monthYear(liability.payoff_date)}` : 'not falling: set an end date';

/**
 * The loan an item's fate ends with, as the plan has it: the row's loan payoff milestone, or the
 * default fate of an item that pays a loan (it ends when the loan is paid off). Null for any other.
 */
export function loanMilestoneOf(meta: Pick<RetirementModelSpendingMeta, 'row' | 'loan_account_uuid'>): string | null {
  if (meta.row) return meta.row.milestone_kind === 'loan_payoff' ? (meta.row.milestone_account_uuid ?? null) : null;
  return meta.loan_account_uuid ?? null;
}

/**
 * Whether the item pays a loan but goes on for the whole plan, its end unknown (the model's
 * LOAN_END_UNSET): its fate is to end at a loan's payoff, and that loan's balance isn't falling.
 */
export function loanEndUnset(meta: Pick<RetirementModelSpendingMeta, 'row' | 'loan_account_uuid'>, liabilities: readonly RetirementLiabilityMeta[]): boolean {
  const loan = loanMilestoneOf(meta);
  if (loan === null) return false;
  return !liabilities.find((l) => l.account_uuid === loan)?.payoff_date;
}

/** The form for an item's fate as the plan has it (its row, or the default fate). */
const formOf = (meta: RetirementModelSpendingMeta, item: RetirementModelSpendingItem | undefined): SpendingFateFormData => {
  const form = createDefaultSpendingFateForm();
  const row = meta.row;
  if (!row) {
    const defaults = {
      ...form,
      inflation_class: defaultSpendingFate({ category_name: meta.category_name, parent_category_name: meta.parent_category_name }).inflation_class,
    };
    // An item that pays a loan ends, by default, when the loan is paid off.
    return meta.loan_account_uuid ? { ...defaults, fate: 'ends', milestone_kind: 'loan_payoff', milestone_account: meta.loan_account_uuid } : defaults;
  }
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
    milestone_account: row.milestone_account_uuid ?? '',
    inflation_class: row.inflation_class,
    follows_curve: row.follows_curve,
    include_one_offs: row.include_one_offs ?? false,
  };
};

/** The fate form's field a server refusal of a spending row's field is shown on (the rest go in a toast). */
const FORM_FIELD_OF: Readonly<Record<string, keyof SpendingFateFormData>> = {
  custom_monthly_amount: 'custom_monthly_amount',
  change_percent: 'change_percent',
  milestone_person_id: 'milestone_person',
  milestone_age_years: 'milestone_age_years',
  milestone_date: 'milestone_date',
  milestone_account_uuid: 'milestone_account',
  milestone_account_id: 'milestone_account',
  milestone_kind: 'milestone_kind',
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
  /** The ledger's loans: a fate may end at one's payoff. */
  liabilities: readonly RetirementLiabilityMeta[];
}

const FateDialog: React.FC<FateDialogProps> = ({ open, onOpenChange, meta, item, planUuid, people, personId, isScenario, liabilities }) => {
  const put = usePutRetirementSpendingItemMutation();
  const focus = useReturnFocus();
  const initial = formOf(meta, item);
  const { control, handleSubmit, reset, formState, setValue, setError } = useForm<SpendingFateFormData>({
    defaultValues: initial,
    resolver: zodResolver(fateSchema) as never,
  });
  useFormReset(reset, initial, [open, meta.budget_item_uuid]);
  const [fate, basis, kind, followsCurve, includeOneOffs, loanUuid] = useWatch({ control, name: ['fate', 'amount_basis', 'milestone_kind', 'follows_curve', 'include_one_offs', 'milestone_account'] });
  const oneOffs = meta.one_offs ?? EMPTY_LIST;
  const loan = liabilities.find((l) => l.account_uuid === loanUuid);
  // A loan payoff is offered while there is a loan (or the item already ends at one).
  const kinds = SPENDING_MILESTONE_KINDS.filter((k) => k !== 'loan_payoff' || liabilities.length > 0 || initial.milestone_kind === 'loan_payoff');
  const { errors } = formState;
  const id = (name: string) => `fate-${name}`;

  /** The body the form says. */
  const bodyOf = (values: SpendingFateFormData): RetirementSpendingItemBody => {
    const withMilestone = needsMilestone(values.fate);
    const k = values.milestone_kind;
    const person = values.milestone_person === 'household' ? null : personId(values.milestone_person);
    const byLoan = withMilestone && k === 'loan_payoff';
    return {
      fate: values.fate,
      amount_basis: values.amount_basis,
      custom_monthly_amount: values.amount_basis === 'custom' ? amountText(values.custom_monthly_amount) : null,
      change_percent: values.fate === 'changes' ? values.change_percent.trim() || null : null,
      milestone_kind: withMilestone ? k : null,
      milestone_person_id: withMilestone && k !== 'date' && k !== 'loan_payoff' ? person : null,
      milestone_age_years: withMilestone && k === 'person_age' ? numberOf(values.milestone_age_years) : null,
      milestone_date: withMilestone && k === 'date' ? values.milestone_date || null : null,
      milestone_account_uuid: byLoan ? values.milestone_account || null : null,
      inflation_class: values.inflation_class,
      follows_curve: values.follows_curve,
      include_one_offs: values.include_one_offs,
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
      // Only whether one is given matters here: the server reads the account by its uuid.
      milestone_account_id: body.milestone_account_uuid ? 0 : null,
    });
    if (problem) {
      const field = ({
        milestone_account_uuid: 'milestone_account',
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
        milestone_account: 'Choose the loan.',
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
      // A refusal of one field the form shows is said on it, in the page's words.
      const { field, message } = retirementErrorText(err, 'Couldn’t save it');
      const formField = field === null ? undefined : FORM_FIELD_OF[field];
      if (formField !== undefined) setError(formField, { message }, { shouldFocus: true });
      else toast.error(message);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="600px" {...focus.contentProps}>
        <Dialog.Title>{meta.name} in retirement</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Actual: <Money amount={centsToAmount(meta.actual_monthly_cents)} /> a month
          {meta.actual_source === 'history' ? ` (the last ${meta.history_months} months)` : meta.actual_source === 'bill' ? ' (its bill schedule)' : ' (no history yet: its budget amount)'}
          . Planned: <Money amount={centsToAmount(meta.planned_monthly_cents)} /> a month.
          {meta.short_history && meta.actual_source === 'history' && ` Fewer than 12 months of history: the actual figure may not be a whole year’s pattern.`}
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
              <SelectField control={control} name="fate" id={id('fate')} label="In retirement it" choices={choicesOf(FATE_LABELS)} />
              <SelectField control={control} name="amount_basis" id={id('basis')} label="Amount" choices={choicesOf(BASIS_LABELS)} />
            </Grid>
            {basis === 'custom' && (
              <AmountField
                control={control}
                name="custom_monthly_amount"
                id={id('custom')}
                label="Custom amount"
                unit="/ month"
                hint="The plan grows it with the item’s inflation from today."
                error={errors.custom_monthly_amount}
              />
            )}
            {oneOffs.length > 0 && (
              <Flex direction="column" gap="2">
                <ToggleField
                  label="Count the one-off months"
                  hint={
                    includeOneOffs
                      ? <>Counted: the actual figure is <Money amount={centsToAmount(meta.actual_with_one_offs_monthly_cents)} /> a month with them.</>
                      : <>Left out of the actual figure (a month over 3 times the item’s usual and $500). With them it would be <Money amount={centsToAmount(meta.actual_with_one_offs_monthly_cents)} /> a month.</>
                  }
                  checked={includeOneOffs}
                  onCheckedChange={(checked) => setValue('include_one_offs', checked, { shouldDirty: true })}
                />
                <Flex direction="column" gap="1" m="0" p="0" asChild>
                  <ul className="list-none" aria-label={includeOneOffs ? 'One-offs counted' : 'One-offs left out'}>
                    {oneOffs.map((o) => (
                      <li key={o.month}>
                        <Text className={SMALL_TEXT} color="gray">
                          {monthYear(`${o.month}-01`)}: <Money amount={centsToAmount(o.cents)} />
                        </Text>
                      </li>
                    ))}
                  </ul>
                </Flex>
              </Flex>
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
              <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                <SelectField control={control} name="milestone_kind" id={id('when')} label="When" choices={choicesOf(SPENDING_MILESTONE_LABELS, kinds)} error={errors.milestone_kind} />
                {kind === 'loan_payoff' && (
                  <SelectField
                    control={control}
                    name="milestone_account"
                    id={id('loan')}
                    label="Which loan"
                    choices={liabilities.map((l) => ({ value: l.account_uuid, label: l.name }))}
                    error={errors.milestone_account}
                    hint={loan ? `${loan.name}: ${payoffText(loan)}, at the pace its balance fell over the last 12 months.` : undefined}
                  />
                )}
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

/** An item's fate in words: "Continues", "Ends when the last of us retires", "Changes −30% at Sam's retirement", "Ends when the Mortgage is paid off (Mar 2031)". */
export const fateText = (
  item: RetirementModelSpendingItem | undefined,
  people: readonly RetirementModelPerson[],
  meta?: Pick<RetirementModelSpendingMeta, 'row' | 'loan_account_uuid'>,
  liabilities: readonly RetirementLiabilityMeta[] = [],
): string => {
  const loanUuid = meta ? loanMilestoneOf(meta) : null;
  if (loanUuid !== null) {
    const loan = liabilities.find((l) => l.account_uuid === loanUuid);
    const name = loan?.name ?? 'the loan';
    // A payoff that can't be told leaves the item going on (the engine's LOAN_END_UNSET).
    if (!loan?.payoff_date) return `Continues: ${name}’s end is unknown`;
    const verb = item?.fate === 'changes' ? `Changes ${item.change_percent !== null && item.change_percent > 0 ? '+' : ''}${percentText(item.change_percent ?? 0)}` : FATE_LABELS[item?.fate ?? 'ends'];
    return `${verb} when ${name} is paid off (${monthYear(loan.payoff_date)})`;
  }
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

/** What the actual figures rest on and leave out (the answer's spending basis). */
export const SpendingBasisNote: React.FC<{ basis: RetirementModelAnswer['spending_basis'] | undefined }> = ({ basis }) => {
  if (!basis) return null;
  const left: React.ReactNode[] = [];
  if (basis.unreviewed.count > 0) {
    left.push(
      <>
        {basis.unreviewed.count} {basis.unreviewed.count === 1 ? 'transaction' : 'transactions'} not yet reviewed (<Money amount={centsToAmount(basis.unreviewed.cents)} />), counted under whatever item they are filed under, or none
      </>,
    );
  }
  if (basis.archived.count > 0) {
    left.push(
      <>
        the spending of {basis.archived.count} archived {basis.archived.count === 1 ? 'item' : 'items'} ({basis.archived.names.join(', ')}), <Money amount={centsToAmount(basis.archived.monthly_cents)} /> a month
      </>,
    );
  }
  if (basis.loan_transfers.count > 0) {
    left.push(
      <>
        {basis.loan_transfers.count} loan {basis.loan_transfers.count === 1 ? 'payment' : 'payments'} booked as transfers, <Money amount={centsToAmount(basis.loan_transfers.monthly_cents)} /> a month: in no expense item, so not spending unless a loan’s payment item is in the plan
      </>,
    );
  }
  return (
    <Notice tone={left.length > 0 ? 'warn' : 'neutral'} title="Spending basis">
      {/* Inside the notice's own paragraph: spans as blocks, not paragraphs. */}
      <Text as="span" size="2" className="block">
        The actual figures average the 12 months from {mediumDate(basis.window_start)} to {mediumDate(basis.window_end)}.{' '}
        {left.length === 0 ? 'Nothing in them is left out.' : 'Left out of them: '}
        {left.map((part, at) => (
          <React.Fragment key={at}>
            {at > 0 && '; '}
            {part}
          </React.Fragment>
        ))}
        {left.length > 0 && '.'}
      </Text>
      <Text as="span" size="2" mt="2" className="block">
        Savings moves and transfer items aren’t spending: money put into the plan’s accounts is their contributions (Accounts tab).
      </Text>
    </Notice>
  );
};

/** The ledger's loans: what is owed, the payment a month, and when each is paid off. */
export const LoansCard: React.FC<{ liabilities: readonly RetirementLiabilityMeta[] }> = ({ liabilities }) => {
  if (liabilities.length === 0) return null;
  return (
    <TableCard title="Loans" description="Paid off at the pace each balance fell over the last 12 months">
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Loan</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Owed</MoneyHeaderCell>
          <MoneyHeaderCell>Payment a month</MoneyHeaderCell>
          <Table.ColumnHeaderCell>Paid off</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {liabilities.map((loan) => (
          <TableRow key={loan.account_uuid}>
            <Table.RowHeaderCell>{loan.name}</Table.RowHeaderCell>
            <MoneyCell>
              <Money amount={centsToAmount(loan.owed_cents)} />
            </MoneyCell>
            <MoneyCell>
              <Money amount={centsToAmount(loan.monthly_payment_cents)} />
            </MoneyCell>
            <Table.Cell>
              {loan.payoff_date ? monthYear(loan.payoff_date) : <Text color="amber">Not falling: set an end date on the item that pays it</Text>}
            </Table.Cell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

/**
 * The first whole calendar year of the household's retirement, as the engine counts it (when the
 * last working person in the plan retires; that year itself when it is in January), or null when
 * no one in the plan works.
 */
export function firstRetiredYear(model: RetirementModel): number | null {
  if (!model.people.some((p) => personWorks(model, p))) return null;
  return Math.ceil(householdRetirementMonthIndex(model) / 12);
}

/** A fate's dot: green where the spending stops, amber where it changes or starts, gray where it goes on. */
const FATE_TONE: Record<RetirementModelSpendingItem['fate'], 'green' | 'amber' | 'gray'> = { continues: 'gray', changes: 'amber', starts: 'amber', ends: 'green', excluded: 'green' };

/** A subtotal's essential and optional parts a month: today, and at retirement when the plan has a retirement. */
const EssentialSplit: React.FC<{ totals: SpendingTotals; showRetired: boolean }> = ({ totals, showRetired }) => (
  <Flex direction="column" gap="1">
    <Text className={SMALL_TEXT} color="gray">
      Essential <Money amount={centsToAmount(totals.essentialToday)} />
      {showRetired && (
        <>
          {' → '}
          <Money amount={centsToAmount(totals.essentialRetired)} />
        </>
      )}
    </Text>
    <Text className={SMALL_TEXT} color="gray">
      Optional <Money amount={centsToAmount(totals.optionalToday)} />
      {showRetired && (
        <>
          {' → '}
          <Money amount={centsToAmount(totals.optionalRetired)} />
        </>
      )}
    </Text>
  </Flex>
);

/**
 * Spending: the band (today, in retirement, essential, optional), the budget's expense items with
 * what happens to each in retirement (amounts are the budget's: a link goes there), and the
 * spending curve.
 */
const RetirementSpending: React.FC<RetirementTabProps> = ({ answer, plan, base, isScenario, projection }) => {
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const remove = useDeleteRetirementSpendingItemMutation();
  const resetMany = useResetRetirementSpendingItemsMutation();
  const resetFields = useResetRetirementRowFieldsMutation();
  const [busyField, setBusyField] = useState<string | null>(null);
  const { confirmAsync, dialogProps } = useConfirmation();
  const people = answer.model.people;
  const itemOf = useMemo(() => new Map(answer.model.spending.map((item) => [item.budget_item_uuid, item])), [answer.model.spending]);
  const personId = (uuid: string) => answer.people.find((p) => p.person_uuid === uuid)?.person_id ?? null;
  const liabilities = answer.liabilities ?? EMPTY_LIST;
  const loanName = (uuid: string | null) => liabilities.find((l) => l.account_uuid === uuid)?.name ?? null;

  // By category › subcategory, Uncategorized last.
  const groups = useMemo(() => spendingGroups(answer.spending), [answer.spending]);
  // Each line's figure a month as the household retires, by its fate (today's dollars).
  const atRetirement = useMemo(() => spendingAtRetirementCents(answer.model), [answer.model]);

  // Today: each item's monthly figure, as it is now (an item that starts later isn't spent yet).
  const now = answer.model.spending.filter((item) => item.fate !== 'excluded' && item.fate !== 'starts');
  const todayTotalCents = now.reduce((sum, item) => sum + item.monthly_cents, 0);
  const essentialCents = now.filter((item) => item.essential).reduce((sum, item) => sum + item.monthly_cents, 0);
  const essentialCount = now.filter((item) => item.essential).length;
  // At retirement: the projection's first whole year after the household retires, a month.
  const retireYear = firstRetiredYear(answer.model);
  // The engine's year for it: the last projected when the plan ends before that one.
  const retiredYear = retireYear === null ? undefined : (projection.years.find((y) => y.year >= retireYear && y.months === 12) ?? projection.years[projection.years.length - 1]);
  const retiredBudgetCents = retiredYear ? Math.round(retiredYear.spending.total_cents / 12) : null;
  // Of it, the plan's own healthcare premiums: set on the Healthcare tab, not a budget item.
  const retiredHealthcareCents = retiredYear ? Math.round(retiredYear.spending.healthcare_cents / 12) : 0;

  const restoreBase = async (meta: RetirementModelSpendingMeta) => {
    try {
      await remove.mutateAsync({ planUuid: plan.uuid, budgetItemUuid: meta.budget_item_uuid });
      toast.success(`${meta.name}: the base plan’s fate again`);
    } catch (err) {
      logger.error({ err }, 'Failed to remove a scenario spending row');
      toast.error(apiErrorMessage(err, 'Couldn’t change it'));
    }
  };

  /** One field of a scenario's row back to the base plan's (with the fields it goes with: a fate with its milestone). */
  const restoreBaseField = async (meta: RetirementModelSpendingMeta, field: string) => {
    setBusyField(field);
    try {
      await resetFields.mutateAsync({ planUuid: plan.uuid, kind: 'spending', rowUuid: meta.budget_item_uuid, fields: [field] });
      toast.success(`${meta.name}: the base plan’s ${fieldLabel(field)} again`);
    } catch (err) {
      logger.error({ err }, 'Failed to put a spending row’s field back to the base');
      toast.error(retirementErrorText(err, 'Couldn’t change it').message);
    } finally {
      setBusyField(null);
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
  const selectedItems = groups.flatMap((group) => group.items).filter((meta) => selected.has(meta.budget_item_uuid));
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
  // The At retirement column, while someone in the plan works (else there is no retirement to look at).
  const showRetired = retireYear !== null;
  const totalsOf = (items: readonly RetirementModelSpendingMeta[]) => spendingTotals(items.map((meta) => meta.budget_item_uuid), itemOf, atRetirement);
  const allTotals = totalsOf(answer.spending);
  const incomeMonthly = answer.income_items.reduce((sum, item) => sum + item.actual_monthly_cents, 0);
  // Pay a year now from paychecks, the salary hint where there is one: the budget's income is take-home pay.
  const paycheckPay = answer.paycheck_hints.flatMap((hint) => (hint.earnings.annual_cents !== null ? [{ hint, annualCents: hint.earnings.annual_cents }] : []));
  const nameOf = (uuid: string) => people.find((p) => p.uuid === uuid)?.name ?? 'Someone';

  return (
    <PageStack roomy>
      <StatBand label="Spending a month">
        <Stat
          label={
            <Labelled text="Spending today">
              <InfoPopover
                label="About spending today"
                title="Spending today"
                rows={[
                  { label: `Essential items (${essentialCount})`, value: <Money amount={centsToAmount(essentialCents)} /> },
                  { label: `Optional items (${now.length - essentialCount})`, value: <Money amount={centsToAmount(todayTotalCents - essentialCents)} /> },
                  { label: 'Spending today', value: <Money amount={centsToAmount(todayTotalCents)} />, total: true },
                ]}
                foot="Change the amounts on Budget, and the basis (actual, planned or your own) for each item below."
              >
                The monthly amount of every expense item in the plan as it is now, by each item’s basis: an item that starts later isn’t spent yet.
              </InfoPopover>
            </Labelled>
          }
          value={<><Money amount={centsToAmount(todayTotalCents)} wholeUnits /> / mo</>}
          labelTone="gold"
          note="From the budget’s expense items"
        />
        <Stat
          label={
            <Labelled text="In retirement">
              {retiredBudgetCents !== null && retiredYear && (
                <InfoPopover
                  label="About spending in retirement"
                  title="Spending in retirement"
                  rows={[
                    { label: 'Spending today', value: <Money amount={centsToAmount(todayTotalCents)} /> },
                    { label: 'Fates, the curve, income & events', value: <>{retiredBudgetCents - retiredHealthcareCents - todayTotalCents < 0 ? '−' : '+'}<Money amount={centsToAmount(Math.abs(retiredBudgetCents - retiredHealthcareCents - todayTotalCents))} /></> },
                    { label: 'The plan’s healthcare (Healthcare tab)', value: <>+<Money amount={centsToAmount(retiredHealthcareCents)} /></> },
                    { label: `A month in ${retiredYear.year}`, value: <Money amount={centsToAmount(retiredBudgetCents)} />, total: true },
                  ]}
                  foot="From the plan’s projection, at steady returns."
                >
                  The projection’s spending a month in the first whole year of the household’s retirement, in today’s dollars: each item with its fate, the spending curve, the plan’s healthcare and the expenses on Income &amp; events.
                </InfoPopover>
              )}
            </Labelled>
          }
          value={retiredBudgetCents === null ? 'No retirement date' : <><Money amount={centsToAmount(retiredBudgetCents)} wholeUnits /> / mo</>}
          note={retireYear === null ? 'No one in the plan is working' : `After the changes below, ${retiredYear?.year ?? retireYear}`}
        />
        <Stat
          label={
            <Labelled text="Essential">
              <InfoPopover
                label="About essential spending"
                title="Essential"
                rows={[
                  { label: 'Essential items', value: String(essentialCount) },
                  ...(showRetired ? [{ label: 'At retirement', value: <Money amount={centsToAmount(allTotals.essentialRetired)} /> }] : []),
                  { label: 'A month today', value: <Money amount={centsToAmount(essentialCents)} />, total: true },
                ]}
                foot="Whether an item is essential or optional is set on its budget item."
              >
                Items marked Essential on their budget item: spending today. In a bad market the plan keeps these and cuts optional spending first.
              </InfoPopover>
            </Labelled>
          }
          value={<><Money amount={centsToAmount(essentialCents)} wholeUnits /> / mo</>}
          note="Kept in a bad market"
        />
        <Stat
          label={
            <Labelled text="Optional">
              <InfoPopover
                label="About optional spending"
                title="Optional"
                rows={[
                  { label: 'Optional items', value: String(now.length - essentialCount) },
                  ...(showRetired ? [{ label: 'At retirement', value: <Money amount={centsToAmount(allTotals.optionalRetired)} /> }] : []),
                  { label: 'A month today', value: <Money amount={centsToAmount(todayTotalCents - essentialCents)} />, total: true },
                ]}
              >
                The other items: travel, dining out and the like. The spending the plan supports scales these first.
              </InfoPopover>
            </Labelled>
          }
          value={<><Money amount={centsToAmount(todayTotalCents - essentialCents)} wholeUnits /> / mo</>}
          note="Cut first"
        />
      </StatBand>

      {answer.spending.length === 0 ? (
        <EmptyState title="No expense items" description="The plan’s spending comes from the budget’s expense items. Add them on the Budgets page." />
      ) : (
        <TableCard
          title="Budget items in retirement"
          description={`Each expense item from the budget by category › subcategory, and what happens to it. Amounts are the budget’s; change them on Budget.${showRetired ? ' At retirement is a month as the household retires, by each item’s fate, in today’s dollars, before inflation and the spending curve.' : ''}`}
          minWidth={showRetired ? '1000px' : '880px'}
          footer={
            <Flex align="center" justify="between" gap="3" wrap="wrap" px="4" py="3">
              <Text size="2" color="gray">
                {answer.spending.length} {answer.spending.length === 1 ? 'item' : 'items'}
              </Text>
              <TextLink asChild size="2" weight="medium">
                <RouterLink to="/budgets">Open Budget →</RouterLink>
              </TextLink>
            </Flex>
          }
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
              <Table.ColumnHeaderCell>Budget item</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Today / month</MoneyHeaderCell>
              {showRetired && <MoneyHeaderCell>At retirement</MoneyHeaderCell>}
              <Table.ColumnHeaderCell>What happens</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Essential?</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {groups.map((group) => {
              const uuids = group.items.map((meta) => meta.budget_item_uuid);
              const totals = totalsOf(group.items);
              return (
                <React.Fragment key={group.key}>
                  <Table.Row className="bg-[var(--gray-a2)]">
                    <Table.Cell>
                      <Flex align="center">
                        <Checkbox aria-label={`Select every item in ${group.name}`} checked={checkedOf(uuids)} onCheckedChange={() => toggleItems(uuids)} />
                      </Flex>
                    </Table.Cell>
                    <Table.RowHeaderCell>
                      <Text weight="bold" size="2" color={group.uncategorized ? 'gray' : undefined}>
                        {group.name}
                      </Text>{' '}
                      <Text color="gray" className={SMALL_TEXT}>
                        {group.items.length} {group.items.length === 1 ? 'item' : 'items'}
                      </Text>
                    </Table.RowHeaderCell>
                    <MoneyCell>
                      <Money amount={centsToAmount(totals.today)} />
                    </MoneyCell>
                    {showRetired && (
                      <MoneyCell>
                        <Money amount={centsToAmount(totals.retired)} />
                      </MoneyCell>
                    )}
                    <Table.Cell colSpan={2}>
                      <EssentialSplit totals={totals} showRetired={showRetired} />
                    </Table.Cell>
                    <Table.Cell />
                  </Table.Row>
                  {group.subgroups.map((subgroup) => (
                  <React.Fragment key={subgroup.key}>
                  {subgroup.name !== null && (() => {
                    const subUuids = subgroup.items.map((meta) => meta.budget_item_uuid);
                    const subTotals = totalsOf(subgroup.items);
                    return (
                      <Table.Row>
                        <Table.Cell>
                          <Flex align="center">
                            <Checkbox aria-label={`Select every item in ${group.name} › ${subgroup.name}`} checked={checkedOf(subUuids)} onCheckedChange={() => toggleItems(subUuids)} />
                          </Flex>
                        </Table.Cell>
                        <Table.RowHeaderCell>
                          <Flex align="center" gap="2" pl="3">
                            <CornerDownRight aria-hidden size={14} className="shrink-0 text-[var(--gray-9)]" />
                            <Text weight="medium" size="2">
                              <Text color="gray">{group.name} › </Text>
                              {subgroup.name}
                            </Text>
                          </Flex>
                        </Table.RowHeaderCell>
                        <MoneyCell>
                          <Money amount={centsToAmount(subTotals.today)} />
                        </MoneyCell>
                        {showRetired && (
                          <MoneyCell>
                            <Money amount={centsToAmount(subTotals.retired)} />
                          </MoneyCell>
                        )}
                        <Table.Cell colSpan={2}>
                          <EssentialSplit totals={subTotals} showRetired={showRetired} />
                        </Table.Cell>
                        <Table.Cell />
                      </Table.Row>
                    );
                  })()}
                  {subgroup.items.map((meta) => {
                    const item = itemOf.get(meta.budget_item_uuid);
                    const basis = meta.row?.amount_basis ?? 'actual';
                    const retired = atRetirement.get(meta.budget_item_uuid) ?? 0;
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
                          <Flex direction="column" gap="1" pl={subgroup.name !== null ? '6' : '3'}>
                            <Text weight="medium">{meta.name}</Text>
                            {meta.short_history && meta.actual_source === 'history' && (
                              <Text color="gray" className={SMALL_TEXT}>
                                Short history: {meta.history_months} {meta.history_months === 1 ? 'month' : 'months'}
                              </Text>
                            )}
                            {(meta.one_offs?.length ?? 0) > 0 && (
                              <Text color="gray" className={SMALL_TEXT}>
                                {meta.row?.include_one_offs
                                  ? `${meta.one_offs.length} one-off ${meta.one_offs.length === 1 ? 'month' : 'months'} counted`
                                  : `${meta.one_offs.length} one-off ${meta.one_offs.length === 1 ? 'month' : 'months'} left out`}
                              </Text>
                            )}
                            {meta.loan_account_uuid && (
                              <Text color="gray" className={SMALL_TEXT}>
                                Pays {loanName(meta.loan_account_uuid) ?? 'a loan'}: {meta.loan_payoff_date ? `paid off ${monthYear(meta.loan_payoff_date)}` : 'its payoff can’t be told'}
                              </Text>
                            )}
                            {loanEndUnset(meta, liabilities) && (
                              <Flex gap="2" align="center" wrap="wrap">
                                <Text color="amber" className={SMALL_TEXT}>
                                  Goes on for the whole plan: the loan’s end is unknown.
                                </Text>
                                <Button size="1" variant="soft" color="amber" onClick={() => setEditing(meta.budget_item_uuid)} aria-label={`Set an end date for ${meta.name}`}>
                                  Set an end date
                                </Button>
                              </Flex>
                            )}
                            <ScenarioChange
                              source={meta.source}
                              isScenario={isScenario}
                              what={meta.name}
                              kind="spending"
                              fields={meta.row?.overridden_fields}
                              onUseBase={() => void restoreBase(meta)}
                              busy={remove.isPending}
                              onUseBaseField={(field) => void restoreBaseField(meta, field)}
                              busyField={busyField}
                            />
                          </Flex>
                        </Table.RowHeaderCell>
                        <MoneyCell>
                          <Money amount={centsToAmount(item?.monthly_cents ?? (basis === 'planned' ? meta.planned_monthly_cents : meta.actual_monthly_cents))} />
                          <Text as="div" color="gray" className={SMALL_TEXT}>
                            {basis === 'custom'
                              ? 'Your own figure'
                              : basis === 'planned'
                                ? 'Planned'
                                : meta.actual_source === 'history'
                                  ? `Actual, ${meta.history_months} months`
                                  : meta.actual_source === 'bill'
                                    ? 'Actual, bill schedule'
                                    : 'Actual: no history, planned'}
                          </Text>
                          {(basis === 'planned' ? meta.actual_monthly_cents : meta.planned_monthly_cents) !== (item?.monthly_cents ?? (basis === 'planned' ? meta.planned_monthly_cents : meta.actual_monthly_cents)) && (
                          <Text as="div" color="gray" className={SMALL_TEXT}>
                            {basis === 'planned' ? (
                              <>
                                Actual <Money amount={centsToAmount(meta.actual_monthly_cents)} />
                              </>
                            ) : (
                              <>
                                Planned <Money amount={centsToAmount(meta.planned_monthly_cents)} />
                              </>
                            )}
                          </Text>
                          )}
                        </MoneyCell>
                        {showRetired && (
                          <MoneyCell>
                            <Text {...(retired === 0 ? { color: 'gray' as const } : {})}>
                              <Money amount={centsToAmount(retired)} />
                            </Text>
                            {item && todayCents(item) !== retired && (
                              <Text as="div" color="gray" className={SMALL_TEXT}>
                                {retired === 0 ? 'Not spent then' : retired > todayCents(item) ? 'More than today' : 'Less than today'}
                              </Text>
                            )}
                          </MoneyCell>
                        )}
                        <Table.Cell>
                          <Flex align="center" gap="2">
                            <Dot tone={item ? FATE_TONE[item.fate] : 'gray'} size="2" />
                            <Text>{fateText(item, people, meta, liabilities)}</Text>
                          </Flex>
                          {item && item.inflation_class !== 'general' && (
                            <Text as="div" color="gray" className={SMALL_TEXT}>
                              {INFLATION_LABELS[item.inflation_class]}
                            </Text>
                          )}
                        </Table.Cell>
                        <Table.Cell>
                          <Text {...(item?.essential ? {} : { color: 'gray' as const })}>{item?.essential ? 'Essential' : 'Optional'}</Text>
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
                  ))}
                </React.Fragment>
              );
            })}
            {/* Every item: today, at retirement, essential and optional apart. */}
            <Table.Row className="bg-[var(--gray-a2)]">
              <Table.Cell />
              <Table.RowHeaderCell>
                <Text weight="bold" size="2">
                  All items
                </Text>
              </Table.RowHeaderCell>
              <MoneyCell>
                <Money amount={centsToAmount(allTotals.today)} />
              </MoneyCell>
              {showRetired && (
                <MoneyCell>
                  <Money amount={centsToAmount(allTotals.retired)} />
                </MoneyCell>
              )}
              <Table.Cell colSpan={2}>
                <EssentialSplit totals={allTotals} showRetired={showRetired} />
              </Table.Cell>
              <Table.Cell />
            </Table.Row>
          </Table.Body>
        </TableCard>
      )}

      <SpendingCurveCard settings={answer.model.settings} plan={plan} base={base} isScenario={isScenario} />
      <SpendingBasisNote basis={answer.spending_basis} />
      <LoansCard liabilities={liabilities} />

      {paycheckPay.length > 0 ? (
        <Notice tone="neutral" title="Pay from paychecks">
          A hint for the salaries on the People tab (gross pay now, before taxes and deductions):{' '}
          {paycheckPay.map(({ hint, annualCents }, at) => (
            <React.Fragment key={hint.person_uuid}>
              {at > 0 && '; '}
              {nameOf(hint.person_uuid)} <Money amount={centsToAmount(annualCents)} wholeUnits /> a year ({annualSummary(hint)})
            </React.Fragment>
          ))}
          .
          {answer.income_items.length > 0 && (
            <>
              {' '}
              The budget’s income is take-home pay:{' '}
              {answer.income_items.map((item, at) => (
                <React.Fragment key={item.budget_item_uuid}>
                  {at > 0 && '; '}
                  {item.name} <Money amount={centsToAmount(item.actual_monthly_cents)} /> a month
                </React.Fragment>
              ))}
              .
            </>
          )}
        </Notice>
      ) : answer.income_items.length > 0 ? (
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
      ) : null}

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
          liabilities={liabilities}
        />
      )}
    </PageStack>
  );
};

export default RetirementSpending;
