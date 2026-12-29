import React, { useState, useEffect, useMemo } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withUnreadableAmounts } from '../components/forms/optionalAmount';
import { budgetItemCreateSchema, billStatuses, budgetPriority, type UnpaidDueDate } from '@nuggets/shared';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { currentPeriodFigures, type BudgetItem } from '../services/api';
import {
  useBudgetItemsQuery,
  useBudgetItemHistoryQuery,
  useTagsQuery,
  useBudgetItemTransactionsPage,
  useBudgetEventHistoryQuery,
  useUpdateBudgetItemMutation,
  useSkipBillOccurrencesMutation,
  useBillMonthQuery,
  useBillDueDatesQuery,
} from '../hooks/queries';
import { logger } from '../utils/logger';
import RetireBudgetItemDialog from '../components/budget/RetireBudgetItemDialog';
import ConvertToExpenseDialog from '../components/bills/ConvertToExpenseDialog';
import { BillStatusDot } from '../components/bills/BillDialogs';
import {
  definitionLockedText,
  startingBalanceCorrectionText,
  startingBalanceDateControl,
  startingBalanceFilingText,
  useDefinitionLock,
} from '../components/budget/DefinitionLock';
import { DateUtils, toCalendarDateString, todayLocal, monthDay } from '../utils/dateUtils';
import { Button } from '@radix-ui/themes';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import LinkCard from '../components/LinkCard';
import Notice from '../components/Notice';
import SectionCard from '../components/SectionCard';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { useConfirmation, type UseConfirmationOptions } from '../hooks/useConfirmation';
import { useBreadcrumb } from '../components/shell/pageChrome';
import ProgressTowardGoalCard from '../components/ProgressTowardGoalCard';
import BudgetItemTransactionHistory from '../components/budget/BudgetItemTransactionHistory';
import BudgetChangeHistory from '../components/budget/BudgetChangeHistory';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';
import { sameOriginPath } from '../utils/safeUrls';
import { useBudgetItemTags } from '../hooks/useBudgetItemTags';
import BillFormFields, {
  type BillFormData,
  createDefaultBillForm,
} from '../components/forms/BillFormFields';
import { billBudgetToSave, billKind, calculateNextPaymentDate, nextDueDate } from '../utils/billSchedule';
import { amountSpent } from '../utils/budgetRemaining';
import PageContainer from '../components/PageContainer';
import TagRulesCard from '../components/tagRules/TagRulesCard';
import { tagRulePaths } from '../components/tagRules/tagRulePaths';


/** Transactions per page in the history sidebar. */
const HISTORY_PER_PAGE = 10;

/**
 * The frequency the form starts from: the bill's, or Monthly for one below 1, which an item may
 * hold from before the API refused it (no schedule: the Bills page leaves it out).
 * The select shows Monthly for it, and saving saves that.
 */
export const formFrequency = (months: number | null | undefined): number => (months != null && months >= 1 ? months : 1);

/**
 * The kind a bill is saved as when its Frequency says it saves up in an envelope (`envelope`) or
 * not: a change of that makes it the other kind (an Envelope or a Monthly item). Any other save
 * keeps the type and rollover it holds, which a bill made through the API or MCP may hold in any
 * pairing with its frequency.
 */
export const billKindAfterSave = (
  bill: Pick<BudgetItem, 'type' | 'rollover'>,
  envelope: boolean,
): { type: string | null; rollover: boolean } =>
  (envelope === (bill.rollover === true) ? { type: bill.type, rollover: envelope } : billKind(envelope));

/** How often a bill is due, as the header's line says it. */
const FREQUENCY_WORDS: Record<number, string> = {
  1: 'monthly',
  2: 'every 2 months',
  3: 'quarterly',
  6: 'every 6 months',
  12: 'yearly',
  24: 'every 2 years',
};

/** A bill's schedule in a few words: "due monthly, next Dec 13, 2026". Nothing without a first due date. */
export function billScheduleWords(bill: Pick<BudgetItem, 'recurring_payment_frequency' | 'recurring_next_payment_date'>): string | null {
  const months = formFrequency(bill.recurring_payment_frequency);
  const next = nextDueDate(bill.recurring_next_payment_date, months);
  if (!next) return null;
  return `due ${FREQUENCY_WORDS[months] ?? `every ${months} months`}, next ${DateUtils.formatForDisplay(next)}`;
}

/** What the page asks when a saved schedule leaves unpaid due dates behind, gone by and no longer on it. */
const skipQuestion = (name: string, unpaid: readonly UnpaidDueDate[]): UseConfirmationOptions => {
  const buttons = { confirmText: 'Skip', cancelText: 'Keep', variant: 'warning' } as const;
  const day = (due: UnpaidDueDate) => DateUtils.formatForDisplay(due.due_date);
  const [first] = unpaid;
  if (first && unpaid.length === 1) {
    return {
      ...buttons,
      title: 'Skip the old due date?',
      message: `${name} still has an unpaid bill due ${day(first)} for ${ledgerMoney(first.expected)}, from before you changed when it’s due. Skip it if it was never really due, or keep it to pay. You can undo a skip on the Bills page.`,
    };
  }
  return {
    ...buttons,
    title: 'Skip the old due dates?',
    message: `${name} still has ${unpaid.length} unpaid bills from before you changed when it’s due. Skip them if they were never really due, or keep them to pay. You can undo a skip on the Bills page.`,
    details: unpaid.map((due) => `${day(due)}: ${ledgerMoney(due.expected)}`),
  };
};

/** The statuses of a due date nothing is owed on any more. */
const SETTLED: readonly (typeof billStatuses)[number][] = ['paid', 'skipped'];

const EditBillsPage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const [searchParams] = useSearchParams();

  const form = useForm<BillFormData>({
    defaultValues: createDefaultBillForm(),
    resolver: withUnreadableAmounts(zodResolver(budgetItemCreateSchema)) as never,
  });
  const { handleSubmit, reset, control } = form;

  // Watched values consumed by the "Progress Toward Goal" sidebar, and whether it saves up.
  const [watchedDefaultBudget, watchedFrequency, watchedTarget, watchedNextDate, watchedRollover] = useWatch({
    control,
    name: ['default_budget_amount', 'recurring_payment_frequency', 'rollover_target_amount', 'recurring_next_payment_date', 'rollover'],
  });

  // Data
  const { data: budgetItems = EMPTY_LIST, isLoading: itemsLoading } = useBudgetItemsQuery();
  const { data: tags = EMPTY_LIST, isLoading: tagsLoading } = useTagsQuery();
  const billItem = useMemo(
    () => budgetItems.find(item => item.uuid === uuid && item.isbill === true) ?? null,
    [budgetItems, uuid],
  );
  const loading = itemsLoading || tagsLoading;
  // Whether it saves up in an envelope changes only with a Frequency that says the other, and its
  // history fixes that: such a change is refused.
  const definitionLocked = billItem?.definition_locked === true;
  const changesLockedKind = definitionLocked && (watchedRollover === true) !== (billItem?.rollover === true);
  // Where a change of its envelope's starting balance is filed, when its month is closed.
  const { startingBalanceFiling, startingBalanceDate } = useDefinitionLock(billItem?.rollover ? billItem.uuid : null);

  // The item's tags (saved as they change).
  const { selectedTags, changeTags } = useBudgetItemTags(billItem);
  // One page of this bill's transactions at a time, from the server.
  const historyPage = useBudgetItemTransactionsPage(billItem?.uuid, HISTORY_PER_PAGE);
  const { data: eventHistory, isLoading: eventHistoryLoading } = useBudgetEventHistoryQuery(billItem?.uuid as string);

  const updateBudgetItemMutation = useUpdateBudgetItemMutation();
  const skipDueDates = useSkipBillOccurrencesMutation();
  const saving = updateBudgetItemMutation.isPending || skipDueDates.isPending;
  const { confirmAsync, dialogProps } = useConfirmation();
  const [retiring, setRetiring] = useState(false);
  const [converting, setConverting] = useState(false);

  // This month's due date of the bill, with its status and what is paid (the Bills page's own
  // figures); a bill not due this month shows its next open due date instead.
  const billMonth = useBillMonthQuery(todayLocal().slice(0, 7));
  const dueDates = useBillDueDatesQuery(billItem?.uuid ?? null);
  // One skipped, as a wrong date is, gives way to another this month.
  const monthsDueDates = billMonth.data?.occurrences.filter((occurrence) => occurrence.bill.uuid === billItem?.uuid) ?? EMPTY_LIST;
  const dueThisMonth = monthsDueDates.find((occurrence) => occurrence.status !== 'skipped') ?? monthsDueDates[0] ?? null;
  const nextOpenDue = dueDates.data?.find((due) => !SETTLED.includes(due.status)) ?? null;

  // The header's breadcrumb: Budgets / the bill / Edit.
  useBreadcrumb(billItem ? [{ label: billItem.name, to: `/budget-items/${billItem.uuid}/view` }] : [], 'Edit');

  // Where Back, Cancel and leaving go: the returnTo parameter if it is a path on this app, else the list.
  const returnUrl = sameOriginPath(searchParams.get('returnTo')) ?? '/settings/bills';

  // Populate the form (and envelope warning) when the bill loads.
  useEffect(() => {
    if (!billItem) return;

    // A payment amount, a date or instructions the bill doesn't have are left out (empty fields).
    const nextPaymentDate = billItem.recurring_next_payment_date;
    const startingBalanceDate = billItem.rollover_starting_balance_date;
    reset({
      name: billItem.name,
      merchant_id: billItem.merchant_id || null,
      ...(billItem.recurring_payment_amount != null ? { recurring_payment_amount: billItem.recurring_payment_amount } : {}),
      recurring_amount_varies: billItem.recurring_amount_varies === true,
      recurring_payment_frequency: formFrequency(billItem.recurring_payment_frequency),
      // Whether it saves up in an envelope, which the Frequency shows and changes.
      rollover: billItem.rollover === true,
      category_id: billItem.category_id || null,
      // Essential or Optional as stored. A bill without one (or with an older value) shows neither
      // and is saved without one until one is chosen, rather than as the add form's Essential.
      priority: budgetPriority.safeParse(billItem.priority).success ? budgetPriority.parse(billItem.priority) : null,
      ...(nextPaymentDate ? { recurring_next_payment_date: nextPaymentDate } : {}),
      icon: billItem.icon,
      color: billItem.color || '#F59E0B',
      default_budget_amount: billItem.default_budget_amount,
      rollover_target_amount: billItem.rollover_target_amount,
      rollover_starting_balance: billItem.rollover_starting_balance,
      ...(startingBalanceDate ? { rollover_starting_balance_date: startingBalanceDate } : {}),
      notes: billItem.notes,
      ...(billItem.instructions != null ? { instructions: billItem.instructions } : {}),
    });
    // The item alone: the tag list reloads after each tag saved from this page, and resetting on
    // it threw away what was typed but not yet saved.
  }, [billItem, reset]);

  // Redirect when the bill can't be found after data has loaded.
  useEffect(() => {
    if (!loading && uuid && !billItem) {
      toast.error('Bill not found');
      navigate(returnUrl);
    }
  }, [loading, uuid, billItem, navigate, returnUrl]);

  // Supplementary budget progress for the current period: the item's figures there from
  // the event-sourced functions, one request. Keyed under the item, so a budget
  // edit (which invalidates budgetKeys.all) refreshes it.
  const currentHistory = useBudgetItemHistoryQuery(billItem?.uuid, 1, { enabled: !!billItem });
  const currentBudgetData = useMemo(() => currentPeriodFigures(currentHistory.data), [currentHistory.data]);




  // Calculate expected total by next payment date
  const calculateExpectedTotal = (): { amount: number; status: 'success' | 'warning' | 'danger' } | null => {
    if (!currentBudgetData || !watchedTarget || watchedTarget <= 0) {
      return null;
    }

    const nextPaymentDate = calculateNextPaymentDate(watchedNextDate, watchedFrequency);
    if (!nextPaymentDate) {
      return null;
    }
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    // Calculate months until next payment
    const monthsUntilPayment = (nextPaymentDate.getFullYear() - today.getFullYear()) * 12 + 
                               (nextPaymentDate.getMonth() - today.getMonth());
    
    // Expected total = current savings + (monthly budget * months remaining)
    const currentSavings = Math.max(0, currentBudgetData.calculated_remaining);
    const monthlyBudget = watchedDefaultBudget || 0;
    const expectedTotal = currentSavings + (monthlyBudget * monthsUntilPayment);

    // Determine status based on target amount
    const targetAmount = watchedTarget;
    let status: 'success' | 'warning' | 'danger';
    
    if (expectedTotal < targetAmount) {
      status = 'danger'; // Red: won't have enough
    } else if (expectedTotal < targetAmount * 1.05) {
      status = 'warning'; // Yellow: within 5% buffer
    } else {
      status = 'success'; // Green: over the amount
    }
    
    return { amount: expectedTotal, status };
  };

  /** Offer to skip the unpaid due dates the saved schedule left behind; one that can't be skipped stays, and is said. */
  const offerSkip = async (name: string, unpaid: readonly UnpaidDueDate[]) => {
    if (!(await confirmAsync(skipQuestion(name, unpaid)))) return;
    try {
      await skipDueDates.mutateAsync(unpaid.map((due) => due.uuid));
      toast.success(unpaid.length === 1 ? 'Old due date skipped' : 'Old due dates skipped');
    } catch (err) {
      logger.error({ err, uuid }, 'Failed to skip an old due date');
      toast.error(apiErrorMessage(err, 'The bill was saved, but an old due date couldn’t be skipped. Skip it on the Bills page.'));
    }
  };

  // The values the resolver passes on, not getValues(): an envelope amount hidden by a monthly
  // frequency that can't be read is left out there (withUnreadableAmounts).
  const onSubmit = async (formData: BillFormData) => {
    if (!billItem) return;
    // Its history fixes its kind: the frequencies that would change it are disabled; nothing is sent.
    if (changesLockedKind) {
      toast.error(definitionLockedText(billItem.name));
      return;
    }

    try {
      const frequency = formData.recurring_payment_frequency || 1;
      // Calculate default_budget_amount if not provided
      const defaultBudgetAmount = billBudgetToSave(formData, frequency);

      const submitData = {
        ...formData,
        // Bill-specific defaults
        recurring_payment: true,
        isbill: true,
        // Once its history fixes its kind, what the bill holds is sent back as it is.
        expense_type: definitionLocked ? billItem.expense_type : ('Expense' as const),
        subtype: 'Fixed' as const,
        // Its kind (type and rollover): kept, unless the Frequency changes whether it saves up
        // (refused above once its history fixes that).
        ...billKindAfterSave(billItem, formData.rollover === true),
        recurring_payment_frequency: frequency,
        // Left out when the form has none.
        ...(defaultBudgetAmount !== undefined ? { default_budget_amount: defaultBudgetAmount } : {}),
      };

      const saved = await updateBudgetItemMutation.mutateAsync({ uuid: billItem.uuid, data: submitData });
      // A starting balance changed while its month is closed: say where the correction went.
      const correction = startingBalanceCorrectionText(saved.starting_balance_correction);
      toast.success(correction ? `Bill updated. ${correction}` : 'Bill updated successfully', correction ? { duration: 8000 } : undefined);
      if (saved.unpaid_due_dates?.length) await offerSkip(saved.name, saved.unpaid_due_dates);
      navigate(returnUrl);
    } catch (err) {
      // The server's refusal (its kind is fixed, its month is closed) in its own words.
      logger.error({ err, uuid }, 'Failed to update bill');
      toast.error(apiErrorMessage(err, 'Failed to update bill'));
    }
  };

  // Archive, merge or delete: the dialog offers what fits this item.
  const openRetire = () => setRetiring(true);

  if (loading) {
    return (
      <PageContainer width="editor">
        <PageLoader label="Loading bill…" />
      </PageContainer>
    );
  }

  if (!billItem) {
    return (
      <PageContainer width="editor">
        <EmptyState title="Bill not found" description="It may have been deleted, or it is no longer a bill." />
      </PageContainer>
    );
  }

  const hasTarget = !!watchedTarget && watchedTarget > 0;
  const schedule = billScheduleWords(billItem);
  // What the envelope should hold by its next payment at this month's pace.
  const pace = hasTarget ? calculateExpectedTotal() : null;
  const paceDay = pace ? calculateNextPaymentDate(watchedNextDate, watchedFrequency) : null;

  return (
    <PageContainer width="editor">
      <PageHeader
        eyebrow="Planning · Budget item"
        title={`Edit ${billItem.name}`}
        subtitle={schedule ? `Bill · ${schedule}` : 'Bill'}
        backPath={returnUrl}
        actions={
          <Button size="3" type="button" variant="soft" color="gray" onClick={openRetire}>
            Archive or delete…
          </Button>
        }
      />

      <DetailLayout
        side={
          <>
            {dueThisMonth ? (
              <SectionCard label="This month" viewTo="/bills" viewLabel="All bills" padded>
                <KeyValueList>
                  <KeyValueRow label="Due" value={monthDay(dueThisMonth.due_date)} />
                  <KeyValueRow label="Status" value={<BillStatusDot status={dueThisMonth.status} />} />
                  <KeyValueRow label="Expected" value={<Money amount={dueThisMonth.expected} />} />
                  <KeyValueRow
                    label="Paid"
                    value={Number(dueThisMonth.paid) > 0 ? <Money amount={dueThisMonth.paid} /> : '—'}
                    {...(dueThisMonth.paid_date ? { note: `On ${monthDay(dueThisMonth.paid_date)}` } : {})}
                  />
                </KeyValueList>
              </SectionCard>
            ) : nextOpenDue ? (
              <SectionCard label="Next due" viewTo="/bills" viewLabel="All bills" padded>
                <KeyValueList>
                  <KeyValueRow label="Due" value={DateUtils.formatForDisplay(nextOpenDue.due_date)} />
                  <KeyValueRow label="Status" value={<BillStatusDot status={nextOpenDue.status} />} />
                  <KeyValueRow label="Expected" value={<Money amount={nextOpenDue.expected} />} />
                </KeyValueList>
              </SectionCard>
            ) : null}

            {hasTarget && currentHistory.isError && (
              <Notice tone="danger">{apiErrorMessage(currentHistory.error, "Could not load this period's budget figures")}</Notice>
            )}
            {hasTarget && currentBudgetData && (
              <ProgressTowardGoalCard
                targetAmount={watchedTarget}
                currentSavings={Math.max(0, currentBudgetData.calculated_remaining)}
                monthlyBudget={currentBudgetData.calculated_budget}
                monthlySpent={currentBudgetData.calculated_actual}
                previouslySpent={amountSpent(currentBudgetData.calculated_actual)}
                transfers={currentBudgetData.calculated_transfers !== 0 ? currentBudgetData.calculated_transfers : undefined}
                expectedTotal={pace && paceDay
                  ? { amount: pace.amount, date: DateUtils.formatForDisplay(toCalendarDateString(paceDay)), status: pace.status }
                  : null}
              />
            )}

            {/* History: the bill's transactions, a page at a time (the edit pages' shared panel) */}
            <BudgetItemTransactionHistory
              transactions={historyPage.transactions}
              total={historyPage.total}
              page={historyPage.page}
              onPageChange={historyPage.setPage}
              loading={historyPage.loading}
              error={historyPage.error ? apiErrorMessage(historyPage.error, 'Could not load the transactions') : null}
              recordsPerPage={HISTORY_PER_PAGE}
              emptyStateDescription="Transactions will appear here once this bill is paid."
            />

            <BudgetChangeHistory
              events={eventHistory?.data ?? EMPTY_LIST}
              loading={eventHistoryLoading}
              emptyText="Each change to this bill’s budget is listed here."
            />

            <TagRulesCard
              filter={{ budget_item_uuid: billItem.uuid }}
              what="budget item"
              addPath={tagRulePaths.addFor({ budget_item: billItem.uuid })}
            />

            <LinkCard
              title="Convert to expense"
              description="If it has no fixed due date. It keeps its transactions and budget history."
              metric={
                <Button size="2" type="button" variant="soft" color="gray" onClick={() => setConverting(true)}>
                  Convert
                </Button>
              }
            />
          </>
        }
      >
        <FormCard onSubmit={handleSubmit(onSubmit)}>
          <BillFormFields
            form={form}
            loading={saving}
            tags={tags}
            selectedTags={selectedTags}
            onTagsChange={changeTags}
            currentBudgetData={currentBudgetData}
            kindLocked={definitionLocked ? { rollover: billItem.rollover === true } : null}
            startingBalanceNote={startingBalanceFilingText(startingBalanceFiling)}
            startingBalanceDate={startingBalanceDateControl(startingBalanceDate)}
            // Folded, as the design has this editor, unless the bill has something written there.
            moreOpen={Boolean(billItem.notes || billItem.instructions)}
          />
          <FormActions>
            <Button asChild size="3" variant="soft" color="gray">
              <Link to={returnUrl}>Cancel</Link>
            </Button>
            <Button size="3" type="submit" disabled={saving} loading={saving}>
              Save
            </Button>
          </FormActions>
        </FormCard>
      </DetailLayout>

      <ConfirmationDialog {...dialogProps} />
      <RetireBudgetItemDialog
        item={retiring ? { uuid: billItem.uuid, name: billItem.name, income: false } : null}
        onClose={() => setRetiring(false)}
        onDone={(outcome) => outcome !== 'restored' && navigate(returnUrl)}
      />
      <ConvertToExpenseDialog
        open={converting}
        onClose={() => setConverting(false)}
        item={{ uuid: billItem.uuid, name: billItem.name, rollover: billItem.rollover === true }}
      />
    </PageContainer>
  );
};

export default EditBillsPage;
