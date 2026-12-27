import React, { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import NuggetSpinner from '../components/NuggetSpinner';
import RequireSettingsAccess from '../components/RequireSettingsAccess';
import { type SettingsPageKey } from '../components/settingsAccess';
import { useSettingsMenu, type SettingsGroupKey, type SettingsMenuItem } from '../components/shell/settingsMenu';
import { Flex } from '@radix-ui/themes';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import LinkCard, { LinkCardGrid } from '../components/LinkCard';
import StatusDot from '../components/StatusDot';
import { backupStatus, bankSyncStatus, mcpTokensStatus, type CardStatus } from '../components/settingsHubStatus';
import { useBackupRunsQuery, useLatestImportSyncQuery, useMcpTokensQuery } from '../hooks/queries';

// Lazy load the pages to avoid circular dependencies
const MerchantManagementPage = lazy(() => import('./MerchantManagementPage'));
const CategoriesPage = lazy(() => import('./CategoriesPage'));
const InstitutionsPage = lazy(() => import('./InstitutionsPage'));
const AddInstitutionPage = lazy(() => import('./AddInstitutionPage'));
const EditInstitutionPage = lazy(() => import('./EditInstitutionPage'));
const UserManagementPage = lazy(() => import('./UserManagementPage'));
const AddUserPage = lazy(() => import('./AddUserPage'));
const EditUserPage = lazy(() => import('./EditUserPage'));
const ImportSettingsPage = lazy(() => import('./ImportSettingsPage'));
const GeneralSettingsPage = lazy(() => import('./GeneralSettingsPage'));
const TestDataPage = lazy(() => import('./TestDataPage'));
const NetWorthResetPage = lazy(() => import('./NetWorthResetPage'));
const BudgetMatchingRulesPage = lazy(() => import('./BudgetMatchingRulesPage'));
const TagRulesPage = lazy(() => import('./TagRulesPage'));
const CategoryRulesPage = lazy(() => import('./CategoryRulesPage'));
const BudgetPeriodsPage = lazy(() => import('./BudgetPeriodsPage'));
const AddBudgetPeriodPage = lazy(() => import('./AddBudgetPeriodPage'));
const BackupPage = lazy(() => import('./BackupPage'));
const UtilitiesPage = lazy(() => import('./UtilitiesPage'));
const NotificationSettingsPage = lazy(() => import('./NotificationSettingsPage'));
const NotificationRulesPage = lazy(() => import('./NotificationRulesPage'));
const DataExportPage = lazy(() => import('./DataExportPage'));
const DataDeletionSettingsPage = lazy(() => import('./DataDeletionSettingsPage'));
const McpAccessPage = lazy(() => import('./McpAccessPage'));
const TenantSettingsPage = lazy(() => import('./TenantSettingsPage'));
const OrganizationSettingsPage = lazy(() => import('./OrganizationSettingsPage'));
const OrganizationsConsolePage = lazy(() => import('./OrganizationsConsolePage'));
const PriceSyncSettingsPage = lazy(() => import('./PriceSyncSettingsPage'));
const HouseholdPeopleSettingsPage = lazy(() => import('./HouseholdPeopleSettingsPage'));
const PaycheckCategoriesPage = lazy(() => import('./PaycheckCategoriesPage'));
const ActivityTypesSettingsPage = lazy(() => import('./ActivityTypesSettingsPage'));
const EmployersSettingsPage = lazy(() => import('./EmployersSettingsPage'));
const NotFoundPage = lazy(() => import('./NotFoundPage'));

type SettingsCardProps = { item: SettingsMenuItem; status?: CardStatus | undefined };

/**
 * A settings page's card on the hub: its name in the menu, one line about it, a status line
 * when it has one, and a gold top edge, red for a page that deletes data.
 */
const SettingsCard: React.FC<SettingsCardProps> = ({ item, status }) => (
  <LinkCard to={item.href} title={item.name} description={item.description} edge={item.danger ? 'danger' : 'gold'}>
    {status && (
      // Muted words beside the tone's dot while all is well; the words in the tone when not.
      <StatusDot tone={status.tone} variant={status.tone === 'green' || status.tone === 'blue' ? 'plain' : 'status'}>
        {status.text}
      </StatusDot>
    )}
  </LinkCard>
);

// The three cards below add a status line. Each asks its page's own endpoint (reads of this
// app's database: none reaches the bank, OneDrive or a mail server), only while its card is
// shown, so only for someone who may open the page, and shares the page's cached answer. A
// status that couldn't be loaded is left out without a word: the card still leads to the page
// that says why.
const quiet = { meta: { suppressErrorToast: true } };

/** MCP access: how many of your tokens still work, and when the first to stop soon stops. */
const McpAccessCard: React.FC<SettingsCardProps> = ({ item }) => {
  const { data: tokens } = useMcpTokensQuery(quiet);
  return <SettingsCard item={item} status={mcpTokensStatus(tokens)} />;
};

/** Bank connection: when this ledger's newest sync was, and how it went. */
const BankConnectionCard: React.FC<SettingsCardProps> = ({ item }) => {
  const { data: latest } = useLatestImportSyncQuery(quiet);
  return <SettingsCard item={item} status={bankSyncStatus(latest)} />;
};

/** Backups: the newest backup and its verify, or that one failed or is overdue. */
const BackupsCard: React.FC<SettingsCardProps> = ({ item }) => {
  const { data } = useBackupRunsQuery(quiet);
  return <SettingsCard item={item} status={backupStatus(data)} />;
};

/** The cards that show a status, by the page they lead to. */
const STATUS_CARDS: Record<string, React.FC<SettingsCardProps>> = {
  '/settings/mcp': McpAccessCard,
  '/settings/import-settings': BankConnectionCard,
  '/settings/backup': BackupsCard,
};

/** Cards to a row on a wide screen, as the design has each group (LinkCardGrid fits fewer on a narrower one). */
const GROUP_COLUMNS: Record<SettingsGroupKey, 2 | 3 | 4> = { account: 2, tenant: 4, organization: 2, deployment: 3 };

/** A settings page behind the role gate for it (the ledger gate is RequireLedger's). */
const guard = (page: SettingsPageKey, element: React.ReactElement) => (
  <RequireSettingsAccess page={page}>{element}</RequireSettingsAccess>
);

const SettingsPage: React.FC = () => {
  const location = useLocation();
  // The groups and pages this person may open (shell/settingsMenu.ts): the same list as the
  // settings menu beside each settings page.
  const sections = useSettingsMenu();

  // If we're on a specific settings page, render that page
  if (location.pathname !== '/settings') {
    return (
      <Suspense fallback={<Flex justify="center" align="center" height="256px"><NuggetSpinner size={32} /></Flex>}>
        <Routes>
          <Route path="merchants/*" element={guard('merchants', <MerchantManagementPage />)} />
          <Route path="categories/*" element={guard('categories', <CategoriesPage />)} />
          <Route path="institutions" element={guard('institutions', <InstitutionsPage />)} />
          <Route path="institutions/add" element={guard('institutions', <AddInstitutionPage />)} />
          <Route path="institutions/edit/:uuid" element={guard('institutions', <EditInstitutionPage />)} />
          <Route path="budget-matching/*" element={guard('budget-matching', <BudgetMatchingRulesPage />)} />
          <Route path="tag-rules/*" element={guard('tag-rules', <TagRulesPage />)} />
          <Route path="category-rules/*" element={guard('category-rules', <CategoryRulesPage />)} />
          <Route path="budget-periods" element={guard('budget-periods', <BudgetPeriodsPage />)} />
          <Route path="budget-periods/add" element={guard('budget-periods', <AddBudgetPeriodPage />)} />
          <Route path="import-settings" element={guard('import-settings', <ImportSettingsPage />)} />
          <Route path="general" element={guard('general', <GeneralSettingsPage />)} />
          {/*
            Income / Bills / Expenses are one budget_item entity, now managed
            entirely on the Budget page. The old Settings list, add, and
            edit routes are retired — redirect any lingering bookmarks to
            /budgets. Create/edit live at /budget-items/add and
            /budget-items/:uuid/edit.
          */}
          <Route path="income/*" element={<Navigate to="/budgets" replace />} />
          <Route path="bills/*" element={<Navigate to="/budgets" replace />} />
          <Route path="expenses/*" element={<Navigate to="/budgets" replace />} />
          <Route path="users" element={guard('users', <UserManagementPage />)} />
          <Route path="users/add" element={guard('users', <AddUserPage />)} />
          <Route path="users/edit/:uuid" element={guard('users', <EditUserPage />)} />
          {import.meta.env.DEV && <Route path="test-data" element={guard('test-data', <TestDataPage />)} />}
          <Route path="net-worth-reset" element={guard('net-worth-reset', <NetWorthResetPage />)} />
          <Route path="backup" element={guard('backup', <BackupPage />)} />
          <Route path="utilities" element={guard('utilities', <UtilitiesPage />)} />
          <Route path="data-management" element={guard('data-management', <DataDeletionSettingsPage />)} />
          <Route path="notifications" element={guard('notifications', <NotificationSettingsPage />)} />
          <Route path="notification-rules" element={guard('notification-rules', <NotificationRulesPage />)} />
          <Route path="export" element={guard('export', <DataExportPage />)} />
          <Route path="household-people" element={guard('household-people', <HouseholdPeopleSettingsPage />)} />
          <Route path="paycheck-categories" element={guard('paycheck-categories', <PaycheckCategoriesPage />)} />
          <Route path="employers/*" element={guard('employers', <EmployersSettingsPage />)} />
          <Route path="activity-types" element={guard('activity-types', <ActivityTypesSettingsPage />)} />
          <Route path="mcp" element={guard('mcp', <McpAccessPage />)} />
          <Route path="ledger" element={guard('ledger', <TenantSettingsPage />)} />
          {/* The ledger's page was /settings/budget, a name the envelope budget has. */}
          <Route path="budget" element={<Navigate to="/settings/ledger" replace />} />
          <Route path="organization" element={guard('organization', <OrganizationSettingsPage />)} />
          <Route path="price-sync" element={guard('price-sync', <PriceSyncSettingsPage />)} />
          <Route path="organizations" element={guard('organizations', <OrganizationsConsolePage />)} />
          <Route path="organizations/:uuid" element={guard('organizations/:uuid', <OrganizationSettingsPage />)} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Settings"
        title="Settings"
        subtitle="Everything is grouped by who it affects: you, this ledger, the organization, or the whole deployment."
      />
      <PageStack>
        {sections.map((section) => (
          <LinkCardGrid key={section.key} title={section.title} columns={GROUP_COLUMNS[section.key]}>
            {section.items.map((item) => {
              const HubCard = STATUS_CARDS[item.href] ?? SettingsCard;
              return <HubCard key={item.href} item={item} />;
            })}
          </LinkCardGrid>
        ))}
      </PageStack>
    </PageContainer>
  );
};

export default SettingsPage;
