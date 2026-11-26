import React, { useState, useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withUnreadableAmounts } from '../components/forms/optionalAmount';
import { budgetItemCreateSchema, budgetExpenseType } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { apiErrorMessage } from '../utils/errors';
import { sameOriginPath } from '../utils/safeUrls';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { currentPeriodFigures } from '../services/api';
import BudgetItemTransactionHistory from '../components/budget/BudgetItemTransactionHistory';
import {
  useBudgetItemsQuery,
  useBudgetItemHistoryQuery,
  useBudgetItemTransactionsPage,
  useTagsQuery,
  useUpdateBudgetItemMutation,
} from '../hooks/queries';
import RetireBudgetItemDialog from '../components/budget/RetireBudgetItemDialog';
import { BUDGET_STATUS_LABELS, BUDGET_STATUS_TONE, budgetStatus } from '../components/budget/budgetFigures';
import { Button } from '@radix-ui/themes';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import KeyValueList from '../components/KeyValueList';
import Notice from '../components/Notice';
import StatusDot from '../components/StatusDot';
import { Money } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';
import IncomeFormFields, { type IncomeFormData, createDefaultIncomeForm } from '../components/forms/IncomeFormFields';
import { EMPTY_LIST } from '../utils/emptyList';
import { useBudgetItemTags } from '../hooks/useBudgetItemTags';
import PageContainer from '../components/PageContainer';
import TagRulesCard from '../components/tagRules/TagRulesCard';
import { tagRulePaths } from '../components/tagRules/tagRulePaths';




/** Transactions per page in the history sidebar. */
const HISTORY_PER_PAGE = 10;

const EditIncomePage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const [searchParams] = useSearchParams();

  // Where Back, Cancel and leaving go: the returnTo parameter if it is a path on this app, else the list.
  const returnUrl = sameOriginPath(searchParams.get('returnTo')) ?? '/settings/income';

  // Data
  const { data: budgetItems = EMPTY_LIST, isLoading: itemsLoading } = useBudgetItemsQuery();
  const { data: tags = EMPTY_LIST, isLoading: tagsLoading } = useTagsQuery();
  const incomeItem = useMemo(
    () => budgetItems.find(item => item.uuid === uuid && item.expense_type === budgetExpenseType.enum.Income) ?? null,
    [budgetItems, uuid],
  );
  const loading = itemsLoading || tagsLoading;

  // The item's tags (saved as they change).
  const { selectedTags, changeTags } = useBudgetItemTags(incomeItem);
  // One page of this item's transactions at a time, from the server.
  const historyPage = useBudgetItemTransactionsPage(incomeItem?.uuid, HISTORY_PER_PAGE);

  const updateBudgetItemMutation = useUpdateBudgetItemMutation();
  const saving = updateBudgetItemMutation.isPending;
  const [retiring, setRetiring] = useState(false);


  const form = useForm<IncomeFormData>({
    defaultValues: createDefaultIncomeForm(),
    resolver: withUnreadableAmounts(zodResolver(budgetItemCreateSchema)) as never,
  });
  const { handleSubmit, reset, getValues } = form;

  // Populate the form when the income item loads.
  useEffect(() => {
    if (!incomeItem) return;

    reset({
      name: incomeItem.name,
      description: incomeItem.description || '',
      expense_type: 'Income',
      priority: 'Essential',
      type: 'Monthly',
      subtype: 'Fixed',
      rollover: false,
      isbill: false,
      // No amount (or 0) is left out.
      ...(incomeItem.default_budget_amount ? { default_budget_amount: incomeItem.default_budget_amount } : {}),
      notes: incomeItem.notes || '',
      instructions: incomeItem.instructions ?? '',
      color: incomeItem.color || '#10B981',
      icon: incomeItem.icon || 'DollarSign',
      category_id: incomeItem.category_id ?? null,
    });
    // The item alone: the tag list reloads after each tag saved from this page, and resetting on
    // it threw away what was typed but not yet saved.
  }, [incomeItem, reset]);

  // Redirect when the income item can't be found after data has loaded.
  useEffect(() => {
    if (!loading && uuid && !incomeItem) {
      toast.error('Income item not found');
      navigate(returnUrl);
    }
  }, [loading, uuid, incomeItem, navigate, returnUrl]);



  // This month's expected and received: the item's figures in the current period, from the
  // event-sourced functions, one request.
  const currentHistory = useBudgetItemHistoryQuery(incomeItem?.uuid, 1, { enabled: !!incomeItem });
  const thisMonth = useMemo(() => currentPeriodFigures(currentHistory.data), [currentHistory.data]);

  // The header's breadcrumb: Budgets / the item / Edit.
  useBreadcrumb(incomeItem ? [{ label: incomeItem.name, to: `/budget-items/${incomeItem.uuid}/view` }] : [], 'Edit');

  const onSubmit = async () => {
    if (!incomeItem) return;

    try {
      const incomeData = {
        ...getValues(),
        expense_type: 'Income' as const,
        // An income item that rolls over keeps doing so: the page doesn't offer the change, and
        // once it has history the server refuses it, as it does a change of type (so the type
        // the item holds is sent back as it is).
        type: incomeItem.rollover || incomeItem.definition_locked ? incomeItem.type : 'Monthly',
        rollover: incomeItem.rollover === true,
        isbill: false,
        recurring_payment: false,
      };

      await updateBudgetItemMutation.mutateAsync({ uuid: incomeItem.uuid, data: incomeData });
      toast.success('Income updated successfully!');
      navigate(returnUrl);
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to save income');
      toast.error(apiErrorMessage(error, 'Failed to save income'));
    }
  };

  // Archive, merge or delete: the dialog offers what fits this item.
  const openRetire = () => setRetiring(true);

  if (loading) {
    return (
      <PageContainer width="editor">
        <PageLoader label="Loading income…" />
      </PageContainer>
    );
  }

  if (!incomeItem) {
    return (
      <PageContainer width="editor">
        <EmptyState title="Income not found" description="It may have been deleted, or the link is wrong." />
      </PageContainer>
    );
  }

  // Received against expected, in the Budget page's own words.
  const status = thisMonth ? budgetStatus(thisMonth.calculated_actual, thisMonth.calculated_budget, thisMonth.calculated_remaining, 'income') : null;

  return (
    <PageContainer width="editor">
      <PageHeader
        eyebrow="Planning · Budget item"
        title={`Edit ${incomeItem.name}`}
        subtitle="Income"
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
            {thisMonth && status ? (
              <KeyValueList
                title="This month"
                items={[
                  { label: 'Expected', value: <Money amount={thisMonth.calculated_budget} /> },
                  { label: 'Received', value: <Money amount={thisMonth.calculated_actual} tone="negative" /> },
                  {
                    label: 'Status',
                    value: <StatusDot tone={BUDGET_STATUS_TONE[status]}>{BUDGET_STATUS_LABELS[status]}</StatusDot>,
                    total: true,
                  },
                ]}
              />
            ) : currentHistory.isError ? (
              <Notice tone="danger">{apiErrorMessage(currentHistory.error, "Could not load this period's budget figures")}</Notice>
            ) : null}

            <BudgetItemTransactionHistory
              transactions={historyPage.transactions}
              total={historyPage.total}
              page={historyPage.page}
              onPageChange={historyPage.setPage}
              loading={historyPage.loading}
              error={historyPage.error ? apiErrorMessage(historyPage.error, 'Could not load the transactions') : null}
              recordsPerPage={HISTORY_PER_PAGE}
              emptyStateDescription="Income will appear here once this source pays in."
              fallbackMerchantName="Income Source"
            />

            <TagRulesCard
              filter={{ budget_item_uuid: incomeItem.uuid }}
              what="budget item"
              addPath={tagRulePaths.addFor({ budget_item: incomeItem.uuid })}
            />
          </>
        }
      >
        <FormCard onSubmit={handleSubmit(onSubmit)}>
          <IncomeFormFields
            form={form}
            loading={saving}
            tags={tags}
            selectedTags={selectedTags}
            onTagsChange={changeTags}
            // Folded, as the design has this editor, unless someone wrote notes there.
            moreOpen={Boolean(incomeItem.notes)}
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
        item={retiring ? { uuid: incomeItem.uuid, name: incomeItem.name, income: true } : null}
        onClose={() => setRetiring(false)}
        onDone={(outcome) => outcome !== 'restored' && navigate(returnUrl)}
      />
    </PageContainer>
  );
};

export default EditIncomePage;
