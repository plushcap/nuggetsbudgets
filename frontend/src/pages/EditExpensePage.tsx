import React, { useState, useEffect, useMemo } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withUnreadableAmounts } from '../components/forms/optionalAmount';
import { budgetItemCreateSchema, budgetExpenseType } from '@nuggets/shared';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { currentPeriodFigures } from '../services/api';
import {
  useBudgetItemsQuery,
  useBudgetItemHistoryQuery,
  useCategoriesQuery,
  useTagsQuery,
  useBudgetItemTransactionsPage,
  useBudgetEventHistoryQuery,
  useUpdateBudgetItemMutation,
} from '../hooks/queries';
import RetireBudgetItemDialog from '../components/budget/RetireBudgetItemDialog';
import { logger } from '../utils/logger';
import { apiErrorMessage } from '../utils/errors';
import { sameOriginPath } from '../utils/safeUrls';
import { Button, Text } from '@radix-ui/themes';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import KeyValueList from '../components/KeyValueList';
import LinkCard from '../components/LinkCard';
import Notice from '../components/Notice';
import SectionCard from '../components/SectionCard';
import { Money } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';
import ProgressTowardGoalCard from '../components/ProgressTowardGoalCard';
import BudgetItemTransactionHistory from '../components/budget/BudgetItemTransactionHistory';
import BudgetChangeHistory from '../components/budget/BudgetChangeHistory';
import ExpenseFormFields, { type ExpenseFormData, createDefaultExpenseForm } from '../components/forms/ExpenseFormFields';
import ConvertToBillDialog from '../components/bills/ConvertToBillDialog';
import { RolloverLockedNote, rolloverLockedText, useRolloverLocked } from '../components/budget/RolloverLockedNote';
import { EMPTY_LIST } from '../utils/emptyList';
import { useBudgetItemTags } from '../hooks/useBudgetItemTags';
import { amountSpent } from '../utils/budgetRemaining';
import PageContainer from '../components/PageContainer';

/** Transactions per page in the history sidebar. */
const HISTORY_PER_PAGE = 10;

/** The day of a date the API sent as 'YYYY-MM-DD' or as a timestamp ('YYYY-MM-DDT…'). */
// split always returns a first part, so [0] is there.
const dayPart = (value: string): string => value.split('T')[0]!;

const EditExpensePage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const [searchParams] = useSearchParams();

  const [converting, setConverting] = useState(false);

  const form = useForm<ExpenseFormData>({
    defaultValues: createDefaultExpenseForm(),
    resolver: withUnreadableAmounts(zodResolver(budgetItemCreateSchema)) as never,
  });
  const { handleSubmit, reset, getValues, control } = form;

  // Data
  const { data: budgetItems = EMPTY_LIST, isLoading: itemsLoading } = useBudgetItemsQuery();
  const { data: categories = [] } = useCategoriesQuery();
  const { data: tags = EMPTY_LIST, isLoading: tagsLoading } = useTagsQuery();
  const expenseItem = useMemo(
    () => budgetItems.find(item => item.uuid === uuid) ?? null,
    [budgetItems, uuid],
  );
  const loading = itemsLoading || tagsLoading;

  // The item's tags (saved as they change) and auto-tag (saved with the form).
  const { selectedTags, changeTags, autoTag, setAutoTag } = useBudgetItemTags(expenseItem, tags);
  // One page of this item's transactions at a time, from the server.
  const historyPage = useBudgetItemTransactionsPage(expenseItem?.uuid, HISTORY_PER_PAGE);

  const updateBudgetItemMutation = useUpdateBudgetItemMutation();
  const saving = updateBudgetItemMutation.isPending;
  const [retiring, setRetiring] = useState(false);


  // Where Back, Cancel and leaving go: the returnTo parameter if it is a path on this app, else the list.
  const returnUrl = sameOriginPath(searchParams.get('returnTo')) ?? '/settings/expenses';

  // Populate the form (and auto-tag) when the expense item loads.
  useEffect(() => {
    if (!expenseItem) return;

    reset({
      name: expenseItem.name,
      description: expenseItem.description || '',
      expense_type: (expenseItem.expense_type as 'Expense' | 'Income') || 'Expense',
      priority: (expenseItem.priority as 'Optional' | 'Essential') || 'Optional',
      type: (expenseItem.type as 'Monthly' | 'Envelope') || 'Monthly',
      subtype: (expenseItem.subtype as 'Fixed' | 'Flexible' | 'Paycheck') || 'Fixed',
      rollover: expenseItem.rollover || false,
      isbill: false, // Always false for expenses
      // An amount the item doesn't have (or has as 0), or no starting-balance date, is left out.
      ...(expenseItem.default_budget_amount ? { default_budget_amount: expenseItem.default_budget_amount } : {}),
      ...(expenseItem.rollover_target_amount ? { rollover_target_amount: expenseItem.rollover_target_amount } : {}),
      ...(expenseItem.rollover_starting_balance ? { rollover_starting_balance: expenseItem.rollover_starting_balance } : {}),
      ...(expenseItem.rollover_starting_balance_date ? { rollover_starting_balance_date: dayPart(expenseItem.rollover_starting_balance_date) } : {}),
      rollover_target_date: expenseItem.rollover_target_date ? dayPart(expenseItem.rollover_target_date) : null,
      notes: expenseItem.notes || '',
      instructions: expenseItem.instructions ?? '',
      color: expenseItem.color || '#3B82F6',
      icon: expenseItem.icon || 'CreditCard',
      category_id: expenseItem.category_id || null,
    });
    // The item alone: the tag list reloads after each tag saved from this page, and resetting on
    // it threw away what was typed but not yet saved.
  }, [expenseItem, reset]);

  // Redirect when the expense can't be found after data has loaded.
  useEffect(() => {
    if (!loading && uuid && !expenseItem) {
      toast.error('Failed to load expense');
      navigate(returnUrl);
    }
  }, [loading, uuid, expenseItem, navigate, returnUrl]);

  // Supplementary budget progress for the current period: the item's figures there from
  // the event-sourced functions, one request. Keyed under the item, so a budget
  // edit (which invalidates budgetKeys.all) refreshes it.
  const currentHistory = useBudgetItemHistoryQuery(expenseItem?.uuid, 1, { enabled: !!expenseItem });
  const currentBudgetData = useMemo(() => currentPeriodFigures(currentHistory.data), [currentHistory.data]);
  // The item's budget events (budget set, moved, rolled over): appended by the server, read here.
  const { data: eventHistory, isLoading: eventHistoryLoading } = useBudgetEventHistoryQuery(expenseItem?.uuid as string);

  // The header's breadcrumb: Budgets / the item / Edit.
  useBreadcrumb(expenseItem ? [{ label: expenseItem.name, to: `/budget-items/${expenseItem.uuid}/view` }] : [], 'Edit');



  const onSubmit = async () => {
    // Its history fixes whether it rolls over: the note above the buttons says so,
    // and nothing is sent that the server would refuse.
    if (changesLockedRollover) {
      toast.error(rolloverLockedText(expenseItem!.name));
      return;
    }
    try {
      const expenseData = {
        ...getValues(),
        isbill: false, // Always false for expenses
        recurring_payment: false, // Always false for expenses
        transaction_auto_tag_id: autoTag?.id || null,
      };
      // Remove recurring payment fields since they're not used for expenses
      delete expenseData.recurring_payment_amount;
      delete expenseData.recurring_payment_frequency;
      delete expenseData.recurring_next_payment_date;

      await updateBudgetItemMutation.mutateAsync({ uuid: expenseItem!.uuid, data: expenseData });
      toast.success('Expense updated successfully!');
      navigate(returnUrl);
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to update expense');
      toast.error((error instanceof Error && error.message) || 'Failed to update expense');
    }
  };

  // Archive, merge or delete: the dialog offers what fits this item.
  const openRetire = () => setRetiring(true);




  // Used by the "Progress Toward Goal" sidebar (envelope items only).
  const watchedTarget = useWatch({ control, name: 'rollover_target_amount' });
  // Monthly ↔ Envelope changes whether it rolls over, which its history may fix.
  const watchedRollover = useWatch({ control, name: 'rollover' });
  const rolloverLock = useRolloverLocked(expenseItem?.uuid);
  const changesLockedRollover = !!expenseItem && rolloverLock.locked && !!watchedRollover !== !!expenseItem.rollover;

  if (loading) {
    return (
      <PageContainer width="editor">
        <PageLoader label="Loading expense…" />
      </PageContainer>
    );
  }

  if (!expenseItem) {
    return (
      <PageContainer width="editor">
        <EmptyState title="Expense not found" description="It may have been deleted, or the link is wrong." />
      </PageContainer>
    );
  }

  const hasTarget = !!watchedTarget && watchedTarget > 0;
  const isIncome = expenseItem.expense_type === budgetExpenseType.enum.Income;
  // A goal is a savings item of the Goal type (GoalService): its target, date, photo and links
  // have a page of their own.
  const isGoal = expenseItem.expense_type === budgetExpenseType.enum.Savings && expenseItem.type === 'Goal';
  // The header's line: what kind of item it is, in its own words.
  const kindWords = `${expenseItem.expense_type && expenseItem.expense_type !== budgetExpenseType.enum.Expense ? expenseItem.expense_type : 'Expense'} · ${
    expenseItem.rollover ? 'envelope' : isGoal ? 'goal' : 'monthly'
  }`;

  return (
    <PageContainer width="editor">
      <PageHeader
        eyebrow="Planning · Budget item"
        title={`Edit ${expenseItem.name}`}
        subtitle={kindWords}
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
            {/* An envelope with a target: how far along it is. Any other expense: this month's figures. */}
            {hasTarget && currentBudgetData ? (
              <ProgressTowardGoalCard
                targetAmount={watchedTarget}
                currentSavings={Math.max(0, currentBudgetData.calculated_remaining)}
                monthlyBudget={currentBudgetData.calculated_budget}
                previouslySpent={amountSpent(currentBudgetData.calculated_actual)}
                transfers={currentBudgetData.calculated_transfers !== 0 ? currentBudgetData.calculated_transfers : undefined}
              />
            ) : currentBudgetData ? (
              <KeyValueList
                title="This month"
                items={[
                  { label: 'Budgeted', value: <Money amount={currentBudgetData.calculated_budget} /> },
                  { label: 'Spent', value: <Money amount={currentBudgetData.calculated_actual} tone="negative" /> },
                  ...(currentBudgetData.calculated_transfers !== 0
                    ? [{ label: 'Transfers', value: <Money amount={currentBudgetData.calculated_transfers} tone="signed" plusSign /> }]
                    : []),
                  { label: 'Left', value: <Money amount={currentBudgetData.calculated_remaining} tone="negative" />, total: true },
                ]}
              />
            ) : currentHistory.isError ? (
              <Notice tone="danger">{apiErrorMessage(currentHistory.error, "Could not load this period's budget figures")}</Notice>
            ) : (
              <SectionCard label={hasTarget ? 'Progress toward target' : 'This month'} padded>
                <Text as="p" color="gray" className="note-text">
                  {currentHistory.isLoading ? 'Loading budget figures…' : 'No budget for this item in the current period.'}
                </Text>
              </SectionCard>
            )}

            <BudgetItemTransactionHistory
              transactions={historyPage.transactions}
              total={historyPage.total}
              page={historyPage.page}
              onPageChange={historyPage.setPage}
              loading={historyPage.loading}
              error={historyPage.error ? apiErrorMessage(historyPage.error, 'Could not load the transactions') : null}
              recordsPerPage={HISTORY_PER_PAGE}
              emptyStateDescription="Transactions will appear here once you start spending from this item."
            />

            <BudgetChangeHistory
              events={eventHistory?.data ?? EMPTY_LIST}
              loading={eventHistoryLoading}
              emptyText="Each change to this item’s budget is listed here."
            />

            {isGoal && (
              <LinkCard
                to={`/goals/${expenseItem.uuid}/edit`}
                title="Goal settings"
                description="Its target, date, photo and the accounts and envelopes that count toward it."
              />
            )}

            {!isIncome && (
              <LinkCard
                title="Convert to bill"
                description="If this has a due date and an amount. It keeps its transactions and budget history."
                metric={
                  <Button size="2" type="button" variant="soft" color="gray" onClick={() => setConverting(true)}>
                    Convert
                  </Button>
                }
              />
            )}
          </>
        }
      >
        <FormCard onSubmit={handleSubmit(onSubmit)}>
          <ExpenseFormFields
            form={form}
            categories={categories}
            loading={loading}
            tags={tags}
            selectedTags={selectedTags}
            onTagsChange={changeTags}
            autoTag={autoTag}
            onAutoTagChange={setAutoTag}
            budgetItemUuid={uuid}
            currentBalance={currentBudgetData ? Math.max(0, currentBudgetData.calculated_remaining) : null}
            envelopeNote={changesLockedRollover ? <RolloverLockedNote name={expenseItem.name} /> : undefined}
            moreOpen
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

      <RetireBudgetItemDialog
        item={retiring ? { uuid: expenseItem.uuid, name: expenseItem.name, income: isIncome } : null}
        onClose={() => setRetiring(false)}
        onDone={(outcome) => outcome !== 'restored' && navigate(returnUrl)}
      />
      <ConvertToBillDialog
        open={converting}
        onClose={() => setConverting(false)}
        item={{ uuid: expenseItem.uuid, name: expenseItem.name, rollover: expenseItem.rollover === true }}
        defaults={expenseItem.rollover
          ? {
            amount: expenseItem.rollover_target_amount ?? null,
            dueDate: expenseItem.rollover_target_date ? dayPart(expenseItem.rollover_target_date) : null,
          }
          : { amount: expenseItem.default_budget_amount ?? null, frequency: 1 }}
      />
    </PageContainer>
  );
};

export default EditExpensePage;
