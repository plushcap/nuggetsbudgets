import React, { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import { useBudgetItemMatchingRulesQuery, useBudgetItemsQuery, useMerchantsQuery } from '../hooks/queries';
import BudgetRulesManager from '../components/budget/BudgetRulesManager';
import type { RuleEditorMode } from '../components/budget/BudgetRuleDialog';
import EmptyState from '../components/EmptyState';
import { eyebrowText } from '../components/Eyebrow';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import { useBreadcrumb, useHideGlobalSearch } from '../components/shell/pageChrome';
import { EMPTY_LIST } from '../utils/emptyList';

/**
 * One budget item's matching rules (`/budget-items/:uuid/rules`): the rules that file imported
 * transactions under it, with a panel to try a sample against them. Settings > Budget matching
 * shows every item's rules with the same component.
 */
const BudgetItemRulesPage: React.FC = () => {
  const { budgetItemUuid } = useParams<{ budgetItemUuid: string }>();
  const [editor, setEditor] = useState<RuleEditorMode | null>(null);

  // Every rule of the ledger: the table lists this item's, and the test says which rule wins overall.
  const { data: rules = EMPTY_LIST, isLoading: rulesLoading } = useBudgetItemMatchingRulesQuery();
  const { data: budgetItems = EMPTY_LIST, isLoading: itemsLoading } = useBudgetItemsQuery();
  const { data: merchants = EMPTY_LIST } = useMerchantsQuery({ lite: true });
  const budgetItem = useMemo(() => budgetItems.find((item) => item.uuid === budgetItemUuid) ?? null, [budgetItems, budgetItemUuid]);
  const itemPath = `/budget-items/${budgetItemUuid}/view`;

  useHideGlobalSearch();
  useBreadcrumb(budgetItem ? [{ label: budgetItem.name, to: itemPath }] : [], 'Rules');

  if (rulesLoading || itemsLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading rules…" />
      </PageContainer>
    );
  }

  if (!budgetItem) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Planning" title="Budget item not found" backPath="/budgets" backLabel="Back to budgets" />
        <EmptyState
          title="Budget item not found"
          description="The budget item you're looking for could not be found."
          action={
            <Button variant="soft" color="gray" asChild>
              <Link to="/budgets">Go to budgets</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', budgetItem.name)}
        title={`Rules for ${budgetItem.name}`}
        subtitle="Imported transactions matching these go to this budget item automatically."
        backPath={itemPath}
        backLabel={`Back to ${budgetItem.name}`}
        actions={
          <Button size="3" onClick={() => setEditor({ kind: 'add', budgetItemId: budgetItem.id })}>
            Add rule
          </Button>
        }
      />
      <BudgetRulesManager
        rules={rules}
        budgetItems={budgetItems}
        merchants={merchants}
        scopeItem={budgetItem}
        editor={editor}
        onAdd={() => setEditor({ kind: 'add', budgetItemId: budgetItem.id })}
        onEdit={(rule) => setEditor({ kind: 'edit', rule })}
        onCloseEditor={() => setEditor(null)}
      />
    </PageContainer>
  );
};

export default BudgetItemRulesPage;
