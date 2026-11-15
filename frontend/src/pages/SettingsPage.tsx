import React, { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import NuggetSpinner from '../components/NuggetSpinner';
import RequireSettingsAccess from '../components/RequireSettingsAccess';
import { type SettingsPageKey } from '../components/settingsAccess';
import { useSettingsMenu, type SettingsGroupKey, type SettingsMenuItem } from '../components/shell/settingsMenu';
import { Flex } from '@radix-ui/themes';
import { backupRunOutcome } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import LinkCard, { LinkCardGrid } from '../components/LinkCard';
import { useBackupRunsQuery, useLatestImportSyncQuery, useMcpTokensQuery } from '../hooks/queries';
import { formatInstantDate } from '../utils/dateUtils';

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
const NotFoundPage = lazy(() => import('./NotFoundPage'));

/**
 * When something last happened, short enough for a card's badge: `today` (the time of day, or
 * the word) if that was today here, else the day ("Nov 3"; with its year when that isn't this
 * one). Undefined for no instant or one that doesn't parse.
 */
function shortWhen(instant: string | null | undefined, today: 'time' | 'word'): string | undefined {
  if (!instant) return undefined;
  const then = new Date(instant);
  if (Number.isNaN(then.getTime())) return undefined;
  const now = new Date();
  if (then.toDateString() === now.toDateString()) {
    return today === 'word' ? 'today' : then.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  return formatInstantDate(instant, undefined, {
    month: 'short',
    day: 'numeric',
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

type SettingsCardProps = { item: SettingsMenuItem; badge?: string | undefined };

/**
 * A settings page's card on the hub: its name in the menu, one line about it, and a gold top
 * edge, red for a page that deletes data.
 */
const SettingsCard: React.FC<SettingsCardProps> = ({ item, badge }) => (
  <LinkCard
    to={item.href}
    title={item.name}
    description={item.description}
    edge={item.danger ? 'danger' : 'gold'}
    {...(badge ? { badge } : {})}
  />
);

// The three cards below add a status to their corner. Each asks the page's own endpoint, only
// while its card is shown (so only for someone who may open the page), and a status that
// couldn't be loaded is left out without a word: the card still leads to the page that says why.
const quiet = { meta: { suppressErrorToast: true } };

/** MCP access: how many of your tokens still work. */
const McpAccessCard: React.FC<SettingsCardProps> = ({ item }) => {
  const { data: tokens } = useMcpTokensQuery(quiet);
  return <SettingsCard item={item} badge={tokens?.length ? `${tokens.length} active` : undefined} />;
};

/** Bank connection: when this ledger's newest import finished, or that it failed. */
const BankConnectionCard: React.FC<SettingsCardProps> = ({ item }) => {
  const { data: latest } = useLatestImportSyncQuery(quiet);
  const ran = latest?.sync_status === 'completed' || latest?.sync_status === 'partial';
  const finished = ran ? shortWhen(latest?.sync_end_time, 'time') : undefined;
  const badge = finished ? `Synced ${finished}` : latest?.sync_status === 'failed' ? 'Sync failed' : undefined;
  return <SettingsCard item={item} badge={badge} />;
};

/** Backups: when the newest backup that succeeded was made. */
const BackupsCard: React.FC<SettingsCardProps> = ({ item }) => {
  const { data } = useBackupRunsQuery(quiet);
  const made = shortWhen(data?.runs.find((run) => run.outcome === backupRunOutcome.enum.succeeded)?.finishedAt, 'word');
  return <SettingsCard item={item} badge={made ? `Last: ${made}` : undefined} />;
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
