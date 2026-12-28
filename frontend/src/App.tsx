import { Suspense } from 'react';
import { Flex } from '@radix-ui/themes';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute';
import FlexLayout from './components/FlexLayout';
import NuggetSpinner from './components/NuggetSpinner';
import ErrorBoundary from './components/ErrorBoundary';
import { lazyWithRetry as lazy } from './utils/lazyWithRetry';

// Page routes are lazy-loaded so each page ships as its own chunk. This
// keeps the initial bundle small — heavy pages (e.g. @nivo-powered charts) are
// only fetched when the user actually navigates to them. Mirrors the existing
// lazy/Suspense convention in pages/ReportsPage.tsx.
const LoginPage = lazy(() => import('./pages/LoginPage'));
const AdminSetupPage = lazy(() => import('./pages/AdminSetupPage'));
const UnsubscribePage = lazy(() => import('./pages/UnsubscribePage'));
const AcceptInvitationPage = lazy(() => import('./pages/AcceptInvitationPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const AccountsPage = lazy(() => import('./pages/AccountsPage'));
const AddAccountPage = lazy(() => import('./pages/AddAccountPage'));
const EditAccountPage = lazy(() => import('./pages/EditAccountPage'));
const AccountDetailPage = lazy(() => import('./pages/AccountDetailPage'));
const InvestmentsPage = lazy(() => import('./pages/InvestmentsPage'));
const SecuritiesPage = lazy(() => import('./pages/SecuritiesPage'));
const AddSecurityPage = lazy(() => import('./pages/AddSecurityPage'));
const RecordBuyPage = lazy(() => import('./pages/RecordBuyPage'));
const RecordSellPage = lazy(() => import('./pages/RecordSellPage'));
const RecordDividendPage = lazy(() => import('./pages/RecordDividendPage'));
const PositionDetailPage = lazy(() => import('./pages/PositionDetailPage'));
const InvestmentAllocationPage = lazy(() => import('./pages/InvestmentAllocationPage'));
const InvestmentExposurePage = lazy(() => import('./pages/InvestmentExposurePage'));
const InvestmentValueSeriesPage = lazy(() => import('./pages/InvestmentValueSeriesPage'));
const InvestmentCostsPage = lazy(() => import('./pages/InvestmentCostsPage'));
const InvestmentTaxPage = lazy(() => import('./pages/InvestmentTaxPage'));
const InvestmentActivityPage = lazy(() => import('./pages/InvestmentActivityPage'));
const RecordFeePage = lazy(() => import('./pages/RecordFeePage'));
const CorporateActionPage = lazy(() => import('./pages/CorporateActionPage'));
const AddPricePage = lazy(() => import('./pages/AddPricePage'));
const EditSecurityPage = lazy(() => import('./pages/EditSecurityPage'));
const CostBasisSettingsRedirect = lazy(() => import('./pages/CostBasisSettingsRedirect'));
const DataFreshnessPage = lazy(() => import('./pages/DataFreshnessPage'));
const InvestmentPlanningPage = lazy(() => import('./pages/InvestmentPlanningPage'));
const InvestmentPerformancePage = lazy(() => import('./pages/InvestmentPerformancePage'));
const InvestmentReconciliationPage = lazy(() => import('./pages/InvestmentReconciliationPage'));
const AddTransactionPage = lazy(() => import('./pages/AddTransactionPage'));
const TransactionsPage = lazy(() => import('./pages/TransactionsPage'));
const TransactionDetailPage = lazy(() => import('./pages/TransactionDetailPage'));
const TransferMoneyPage = lazy(() => import('./pages/TransferMoneyPage'));
const PaychecksPage = lazy(() => import('./pages/PaychecksPage'));
const PaycheckDetailPage = lazy(() => import('./pages/PaycheckDetailPage'));
const AddPaycheckPage = lazy(() => import('./pages/AddPaycheckPage'));
const EditPaycheckPage = lazy(() => import('./pages/EditPaycheckPage'));
const W2sPage = lazy(() => import('./pages/W2sPage'));
const DocumentsPage = lazy(() => import('./pages/DocumentsPage'));
const W2DetailPage = lazy(() => import('./pages/W2DetailPage'));
const AddW2Page = lazy(() => import('./pages/AddW2Page'));
const EditW2Page = lazy(() => import('./pages/EditW2Page'));
const TaxFilingsPage = lazy(() => import('./pages/TaxFilingsPage'));
const StartTaxFilingPage = lazy(() => import('./pages/StartTaxFilingPage'));
const TaxFilingPage = lazy(() => import('./pages/TaxFilingPage'));
const EditTaxFilingPage = lazy(() => import('./pages/EditTaxFilingPage'));
const StockGrantsPage = lazy(() => import('./pages/StockGrantsPage'));
const AddStockGrantPage = lazy(() => import('./pages/AddStockGrantPage'));
const StockGrantPage = lazy(() => import('./pages/StockGrantPage'));
const EditStockGrantPage = lazy(() => import('./pages/EditStockGrantPage'));
const StockVestPage = lazy(() => import('./pages/StockVestPage'));
const PayYearsPage = lazy(() => import('./pages/PayYearsPage'));
const PayYearPage = lazy(() => import('./pages/PayYearPage'));
const TasksPage = lazy(() => import('./pages/TasksPage'));
const AgentChatPage = lazy(() => import('./pages/AgentChatPage'));
const CategoriesPage = lazy(() => import('./pages/CategoriesPage'));
const TagsPage = lazy(() => import('./pages/TagsPage'));
const ViewTagPage = lazy(() => import('./pages/ViewTagPage'));
const BudgetPage = lazy(() => import('./pages/BudgetPage'));
const BillsPage = lazy(() => import('./pages/BillsPage'));
const ViewBudgetItemPage = lazy(() => import('./pages/ViewBudgetItemPage'));
const EditBudgetItemPage = lazy(() => import('./pages/EditBudgetItemPage'));
const AddBudgetItemPage = lazy(() => import('./pages/AddBudgetItemPage'));
const DeleteBudgetItemsPage = lazy(() => import('./pages/DeleteBudgetItemsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const BankImportSyncHistoryPage = lazy(() => import('./pages/BankImportSyncHistoryPage'));
const SimpleFinAccountsPage = lazy(() => import('./pages/SimpleFinAccountsPage'));
const BudgetItemRulesPage = lazy(() => import('./pages/BudgetItemRulesPage'));
const GoalsPage = lazy(() => import('./pages/GoalsPage'));
const RetirementPage = lazy(() => import('./pages/RetirementPage'));
const AddGoalPage = lazy(() => import('./pages/AddGoalPage'));
const EditGoalPage = lazy(() => import('./pages/EditGoalPage'));
const OrdersPage = lazy(() => import('./pages/OrdersPage'));
const OrderPage = lazy(() => import('./pages/OrderPage'));
const OrdersMissingPage = lazy(() => import('./pages/OrdersMissingPage'));
const OrderStoresPage = lazy(() => import('./pages/OrderStoresPage'));
const OrdersImportPage = lazy(() => import('./pages/OrdersImportPage'));
const LoansPage = lazy(() => import('./pages/LoansPage'));
const LoanPage = lazy(() => import('./pages/LoanPage'));
const AddLoanPage = lazy(() => import('./pages/AddLoanPage'));
const EditLoanPage = lazy(() => import('./pages/EditLoanPage'));
const LoanPayoffOrderPage = lazy(() => import('./pages/LoanPayoffOrderPage'));
const GoalAnalysisPage = lazy(() => import('./pages/GoalAnalysisPage'));
const CloseOutPage = lazy(() => import('./pages/CloseOutPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const HelpPage = lazy(() => import('./pages/HelpPage'));
const InvestmentActivityReportPage = lazy(() => import('./pages/InvestmentActivityReportPage'));
const ImportInvestmentActivityPage = lazy(() => import('./pages/ImportInvestmentActivityPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));

function App() {
  // AuthProvider and Toaster are mounted once at the root in index.tsx.
  // Don't re-mount them here — doing so registers the session-expired
  // listener twice (which is what was causing duplicate "session expired"
  // toasts) and creates two AuthContext instances that disagree about the
  // current user.
  const location = useLocation();
  return (
    <>
      {/* Error boundary: turns a lazy-chunk load failure or a render-time
          exception into a recoverable fallback instead of a blank screen.
          Resets on navigation so a transient error clears. */}
      <ErrorBoundary resetKeys={[location.pathname]}>
      {/* Outer Suspense: catches the lazy public routes and the very first load. */}
      <Suspense fallback={
        <Flex justify="center" align="center" height="100vh">
          <NuggetSpinner size={40} />
        </Flex>
      }>
      <Routes>
        {/* Public routes */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/admin-setup" element={<AdminSetupPage />} />
        <Route path="/unsubscribe" element={<UnsubscribePage />} />

        {/* Protected routes */}
        <Route path="/*" element={
          <ProtectedRoute>
            <FlexLayout>
              {/* Inner boundary: keeps the FlexLayout chrome mounted while only
                  the content region recovers from an error or shows a spinner
                  during protected page transitions. */}
              <ErrorBoundary resetKeys={[location.pathname]}>
              <Suspense fallback={
                <Flex justify="center" align="center" height="256px">
                  <NuggetSpinner size={32} />
                </Flex>
              }>
              <Routes>
                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/invitations/accept" element={<AcceptInvitationPage />} />
                <Route path="/accounts" element={<AccountsPage />} />
                <Route path="/accounts/add" element={<AddAccountPage />} />
                {/* Edit route with explicit path to avoid conflicts */}
                <Route path="/accounts/edit/:uuid" element={<EditAccountPage />} />
                <Route path="/accounts/:accountUuid/add-transaction" element={<AddTransactionPage />} />
                <Route path="/accounts/:uuid" element={<AccountDetailPage />} />
                <Route path="/investments" element={<InvestmentsPage />} />
                <Route path="/investments/securities" element={<SecuritiesPage />} />
                <Route path="/investments/securities/add" element={<AddSecurityPage />} />
                <Route path="/investments/securities/:uuid/edit" element={<EditSecurityPage />} />
                <Route path="/investments/prices/add" element={<AddPricePage />} />
                <Route path="/investments/fee" element={<RecordFeePage />} />
                <Route path="/investments/corporate-action" element={<CorporateActionPage />} />
                <Route path="/investments/settings" element={<CostBasisSettingsRedirect />} />
                <Route path="/investments/freshness" element={<DataFreshnessPage />} />
                <Route path="/investments/planning" element={<InvestmentPlanningPage />} />
                <Route path="/investments/performance" element={<InvestmentPerformancePage />} />
                <Route path="/investments/reconciliation" element={<InvestmentReconciliationPage />} />
                <Route path="/investments/buy" element={<RecordBuyPage />} />
                <Route path="/investments/sell" element={<RecordSellPage />} />
                <Route path="/investments/dividend" element={<RecordDividendPage />} />
                <Route path="/investments/positions/:securityUuid" element={<PositionDetailPage />} />
                <Route path="/investments/allocation" element={<InvestmentAllocationPage />} />
                <Route path="/investments/exposure" element={<InvestmentExposurePage />} />
                <Route path="/investments/value-series" element={<InvestmentValueSeriesPage />} />
                <Route path="/investments/costs" element={<InvestmentCostsPage />} />
                <Route path="/investments/tax" element={<InvestmentTaxPage />} />
                <Route path="/investments/activity" element={<InvestmentActivityPage />} />
                <Route path="/investments/activity-report" element={<InvestmentActivityReportPage />} />
                <Route path="/investments/activity-report/import" element={<ImportInvestmentActivityPage />} />
                <Route path="/help" element={<HelpPage />} />
                <Route path="/transactions" element={<TransactionsPage />} />
                <Route path="/transactions/:uuid" element={<TransactionDetailPage />} />
                <Route path="/transfertransaction" element={<TransferMoneyPage />} />
                <Route path="/paychecks" element={<PaychecksPage />} />
                <Route path="/paychecks/new" element={<AddPaycheckPage />} />
                <Route path="/paychecks/:uuid" element={<PaycheckDetailPage />} />
                <Route path="/paychecks/:uuid/edit" element={<EditPaycheckPage />} />
                <Route path="/paychecks/w2s" element={<W2sPage />} />
                <Route path="/paychecks/w2s/new" element={<AddW2Page />} />
                <Route path="/paychecks/w2s/:uuid" element={<W2DetailPage />} />
                <Route path="/paychecks/w2s/:uuid/edit" element={<EditW2Page />} />
                <Route path="/paychecks/tax-filings" element={<TaxFilingsPage />} />
                <Route path="/paychecks/tax-filings/new/:year" element={<StartTaxFilingPage />} />
                <Route path="/paychecks/tax-filings/:uuid" element={<TaxFilingPage />} />
                <Route path="/paychecks/tax-filings/:uuid/edit" element={<EditTaxFilingPage />} />
                <Route path="/paychecks/stock-grants" element={<StockGrantsPage />} />
                <Route path="/paychecks/stock-grants/new" element={<AddStockGrantPage />} />
                <Route path="/paychecks/stock-grants/:uuid" element={<StockGrantPage />} />
                <Route path="/paychecks/stock-grants/:uuid/edit" element={<EditStockGrantPage />} />
                <Route path="/paychecks/stock-vests/:uuid" element={<StockVestPage />} />
                <Route path="/documents" element={<DocumentsPage />} />
                <Route path="/paychecks/pay-years" element={<PayYearsPage />} />
                <Route path="/paychecks/pay-years/:personUuid/:year" element={<PayYearPage />} />
                <Route path="/tasks" element={<TasksPage />} />
                <Route path="/agent-chat" element={<AgentChatPage />} />
                <Route path="/activity" element={<Navigate to="/agent-chat" replace />} />
                <Route path="/budgets" element={<BudgetPage />} />
                <Route path="/bills" element={<BillsPage />} />
                <Route path="/budget-items/add" element={<AddBudgetItemPage />} />
                <Route path="/budget-items/delete" element={<DeleteBudgetItemsPage />} />
                <Route path="/budget-items/:budgetItemUuid/view" element={<ViewBudgetItemPage />} />
                <Route path="/budget-items/:uuid/edit" element={<EditBudgetItemPage />} />
                <Route path="/close-out" element={<CloseOutPage />} />
                <Route path="/budget-items/:budgetItemUuid/rules" element={<BudgetItemRulesPage />} />
                <Route path="/goals" element={<GoalsPage />} />
                <Route path="/retirement" element={<RetirementPage />} />
                <Route path="/goals/add" element={<AddGoalPage />} />
                <Route path="/goals/:uuid/view" element={<GoalAnalysisPage />} />
                <Route path="/goals/:uuid/edit" element={<EditGoalPage />} />
                <Route path="/orders" element={<OrdersPage />} />
                <Route path="/orders/missing" element={<OrdersMissingPage />} />
                <Route path="/orders/stores" element={<OrderStoresPage />} />
                <Route path="/orders/import" element={<OrdersImportPage />} />
                <Route path="/orders/:uuid" element={<OrderPage />} />
                <Route path="/loans" element={<LoansPage />} />
                <Route path="/loans/add" element={<AddLoanPage />} />
                <Route path="/loans/payoff-order" element={<LoanPayoffOrderPage />} />
                <Route path="/loans/:uuid" element={<LoanPage />} />
                <Route path="/loans/:uuid/edit" element={<EditLoanPage />} />
                <Route path="/categories/*" element={<CategoriesPage />} />
                <Route path="/tags" element={<TagsPage />} />
                <Route path="/tags/:tagUuid" element={<ViewTagPage />} />
                <Route path="/import/sync-history" element={<BankImportSyncHistoryPage />} />
                <Route path="/import/simplefin-accounts" element={<SimpleFinAccountsPage />} />
                {/* The Bank Import page's address is /settings/import-settings, behind its
                    settings gate; this one used to show it without. */}
                <Route path="/import/settings" element={<Navigate to="/settings/import-settings" replace />} />
                <Route path="/reports/*" element={<ReportsPage />} />
                <Route path="/settings/*" element={<SettingsPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
              </Suspense>
              </ErrorBoundary>
            </FlexLayout>
          </ProtectedRoute>
        } />
      </Routes>
      </Suspense>
      </ErrorBoundary>
    </>
  );
}

export default App;
