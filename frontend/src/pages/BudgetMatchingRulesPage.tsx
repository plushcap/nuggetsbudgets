import React, { useEffect, useMemo, useState } from 'react';
import { Routes, Route, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { useBudgetItemsQuery, useMerchantsQuery, useBudgetItemMatchingRulesQuery, useBudgetRuleConflictsQuery } from '../hooks/queries';
import BudgetRulesManager from '../components/budget/BudgetRulesManager';
import type { RuleEditorMode } from '../components/budget/BudgetRuleDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import NotFoundPage from './NotFoundPage';
import PageContainer from '../components/PageContainer';
import { useBreadcrumb, useHideGlobalSearch } from '../components/shell/pageChrome';
import { EMPTY_LIST } from '../utils/emptyList';

const LIST_PATH = '/settings/budget-matching';

/**
 * Settings > Budget matching (`/settings/budget-matching/*`): every rule that files imported
 * transactions under a budget item, in one list. Adding and editing happen in a dialog over
 * the list; `…/add` (with `?budget_item_uuid=` or `?budget_item_id=` to name the item) and
 * `…/:uuid/edit` open the list with that dialog already up, so links to them keep working.
 * Across the ledger it also shows where rules for different items match the same transactions
 * (the conflicts), and pauses or resumes the rules selected on a page at once.
 */
const BudgetMatchingRulesPage: React.FC = () => {
  return (
    <Routes>
      <Route index element={<BudgetMatchingRulesList />} />
      <Route path="add" element={<BudgetMatchingRulesList route="add" />} />
      <Route path=":uuid/edit" element={<BudgetMatchingRulesList route="edit" />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
};

/** The rule a positive whole number names in a query string, or null. */
const idParam = (value: string | null): number | null => {
  const id = value ? parseInt(value, 10) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
};

const BudgetMatchingRulesList: React.FC<{ route?: 'add' | 'edit' }> = ({ route }) => {
  const { uuid } = useParams<{ uuid: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { data: rules = EMPTY_LIST, isLoading: loading } = useBudgetItemMatchingRulesQuery();
  const { data: budgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const { data: merchants = EMPTY_LIST } = useMerchantsQuery({ lite: true });
  // Where two rules for different items match the same transactions: a warning, not the page's to fail on.
  const conflictsQuery = useBudgetRuleConflictsQuery({ meta: { suppressErrorToast: true } });
  // The dialog opened from the page's own buttons; an address that names one (`route`) wins.
  const [opened, setOpened] = useState<RuleEditorMode | null>(null);

  useHideGlobalSearch();
  useBreadcrumb([], route === 'add' ? 'Add rule' : route === 'edit' ? 'Edit rule' : undefined);

  const presetItemId = searchParams.get('budget_item_id');
  const presetItemUuid = searchParams.get('budget_item_uuid');
  const routeRule = route === 'edit' ? rules.find((rule) => rule.uuid === uuid) : undefined;
  const routeEditor = useMemo<RuleEditorMode | null>(() => {
    if (route === 'add') return { kind: 'add', budgetItemId: idParam(presetItemId), budgetItemUuid: presetItemUuid };
    if (route === 'edit' && routeRule) return { kind: 'edit', rule: routeRule };
    return null;
  }, [route, routeRule, presetItemId, presetItemUuid]);

  // An edit address for a rule the ledger doesn't have: say so, and show the list.
  const missing = route === 'edit' && !loading && !routeRule;
  useEffect(() => {
    if (missing) {
      toast.error('Rule not found');
      navigate(LIST_PATH);
    }
  }, [missing, navigate]);

  const closeEditor = () => {
    setOpened(null);
    if (route) navigate(LIST_PATH);
  };

  if (loading) {
    return (
      <PageContainer>
        <PageLoader label="Loading matching rules…" />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow="Settings · This ledger"
        title="Budget matching"
        subtitle="Every rule that files imported transactions into budget items."
        primaryAction={{ label: 'Add rule', onClick: () => setOpened({ kind: 'add' }) }}
      />
      <BudgetRulesManager
        rules={rules}
        budgetItems={budgetItems}
        merchants={merchants}
        editor={routeEditor ?? opened}
        onAdd={() => setOpened({ kind: 'add' })}
        onEdit={(rule) => setOpened({ kind: 'edit', rule })}
        onCloseEditor={closeEditor}
        conflicts={{ answer: conflictsQuery.data, failed: conflictsQuery.isError }}
        bulk
      />
    </PageContainer>
  );
};

export default BudgetMatchingRulesPage;
