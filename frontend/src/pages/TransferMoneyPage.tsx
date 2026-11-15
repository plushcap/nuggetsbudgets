import React, { useMemo } from 'react';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import PageLoader from '../components/PageLoader';
import PageHeader from '../components/PageHeader';
import FormCard from '../components/FormCard';
import { useAccountsQuery, useBudgetPeriodsQuery } from '../hooks/queries';
import TransferForm, { type TransferFormData } from '../components/transfer/TransferForm';
import PageContainer from '../components/PageContainer';
import { EMPTY_LIST } from '../utils/emptyList';

const TransferMoneyPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const { data: accounts = EMPTY_LIST, isLoading: accountsLoading } = useAccountsQuery();
  const { data: periodsRaw = EMPTY_LIST, isLoading: periodsLoading } = useBudgetPeriodsQuery();
  const loading = accountsLoading || periodsLoading;

  // The 3 most recent budget periods a transfer can be filed under: not archived, not closed
  // (year desc, month desc).
  const budgetPeriods = useMemo(() => {
    return periodsRaw
      .filter((period) => !period.archived_at && !period.closed_at)
      .sort((a, b) => (b.year !== a.year ? b.year - a.year : b.month_number - a.month_number))
      .slice(0, 3);
  }, [periodsRaw]);

  // Preserve the existing deep-link: ?source=<account uuid> pre-selects the source.
  const initialValues = useMemo<Partial<TransferFormData>>(() => {
    const sourceUuid = searchParams.get('source');
    if (!sourceUuid) return {};
    const sourceAccount = accounts.find((acc) => acc.uuid === sourceUuid);
    return sourceAccount ? { source_account_id: sourceAccount.id } : {};
  }, [accounts, searchParams]);

  const goBack = () => navigate(location.state?.from || '/transactions');

  if (loading) {
    return (
      <PageContainer width="form">
        <PageLoader label="Loading…" />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow="Ledger · Transactions"
        title="Transfer money"
        subtitle="Move money between two of your accounts."
        onBack={goBack}
      />

      <FormCard>
        <TransferForm
          accounts={accounts}
          budgetPeriods={budgetPeriods}
          initialValues={initialValues}
          onSuccess={goBack}
          onCancel={goBack}
        />
      </FormCard>
    </PageContainer>
  );
};

export default TransferMoneyPage;
