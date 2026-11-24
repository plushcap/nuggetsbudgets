import React, { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Button, Grid } from '@radix-ui/themes';
import { budgetExpenseType, envelopeReconciliation } from '@nuggets/shared';
import { type BudgetPeriodItem } from '../services/api';
import {
  useAccountsQuery,
  useBudgetPeriodsQuery,
  useBudgetPeriodItemsQuery,
  useCloseOutStatusQuery,
  useEnvelopeBalanceQuery,
  useZeroBalanceAccountsQuery,
} from '../hooks/queries';
import { withEnvelopeBalances } from '../utils/envelopeBalance';
import ZeroBalanceAccountsSection from '../components/closeout/ZeroBalanceAccountsSection';
import EnvelopeReconciliationSection, { type EnvelopeUnavailable } from '../components/closeout/EnvelopeReconciliationSection';
import EnvelopeSavingsTransferSection from '../components/closeout/EnvelopeSavingsTransferSection';
import OverspentItemsModal from '../components/closeout/OverspentItemsModal';
import OverspentSummaryCard from '../components/closeout/OverspentSummaryCard';
import { closeOutSteps } from '../components/closeout/closeOutSteps';
import ClosePeriodCard from '../components/closeout/ClosePeriodCard';
import ClosedPeriodNotice from '../components/closeout/ClosedPeriodNotice';
import CloseStatementNotice from '../components/closeout/CloseStatementNotice';
import {
  savedEnvelopeReconciliation,
  savedSavingsTransfer,
  savedStatementFigures,
  savedZeroBalance,
} from '../components/closeout/savedStatement';
import { periodMonth } from '../components/closeout/periodMonth';
import { periodLabel, useBudgetPeriodSelection } from '../hooks/useBudgetPeriodSelection';
import { EMPTY_LIST } from '../utils/emptyList';
import { periodKey } from '../utils/budgetPeriods';
import { centsOf } from '../utils/currency';
import { calculateActualRemaining } from '../utils/budgetRemaining';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import StepList from '../components/StepList';
import SectionCard from '../components/SectionCard';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import DetailLayout from '../components/DetailLayout';
import Notice from '../components/Notice';
import EmptyState from '../components/EmptyState';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import { Money } from '../components/LedgerMoneyFormat';
import { ROOMY_GAP } from '../components/templateStyles';

const NO_ZERO_BALANCE_SUMMARY = { total_accounts: 0, balanced_count: 0, needs_adjustment_count: 0, total_adjustment_amount: 0 };

/** Whether today's figures were asked for on this period (not another one, earlier). */
const showingTodayFor = (todayFor: string | null, period: { uuid: string } | null | undefined) => !!period && todayFor === period.uuid;

const CloseOutPage: React.FC = () => {
  const periodsQuery = useBudgetPeriodsQuery();
  const budgetPeriods = periodsQuery.data ?? EMPTY_LIST;
  const [overspentModal, setOverspentModal] = useState<'monthly' | 'envelope' | null>(null);
  // A closed month shows the figures saved at its close; this shows today's instead, for the
  // period it was asked for (another period starts again from its saved figures).
  const [todayFor, setTodayFor] = useState<string | null>(null);

  // The one selected period: the URL's `period`, else the one chosen last in this tab, else
  // today's month. Reading it puts the period stepper in the header.
  const { currentPeriod } = useBudgetPeriodSelection(budgetPeriods);
  // The Budget page on the period shown here: the address's period isn't saved to the session,
  // so a bare /budgets could open another month than the items listed.
  const budgetPath = currentPeriod ? `/budgets?period=${periodKey(currentPeriod)}` : '/budgets';

  const zeroBalanceQuery = useZeroBalanceAccountsQuery(currentPeriod?.uuid);
  const zeroBalanceData = zeroBalanceQuery.data;
  const budgetItemsQuery = useBudgetPeriodItemsQuery(currentPeriod?.uuid);
  const accountsQuery = useAccountsQuery(false);
  const accounts = accountsQuery.data ?? EMPTY_LIST;
  // The envelope account's side of the reconciliation: its money through the chosen period,
  // counted as its envelopes are, by the period a transaction is filed under. Its balance today
  // made a past month disagree by everything since.
  const envelopeBalanceQuery = useEnvelopeBalanceQuery(currentPeriod?.uuid);
  // The checks as the server works them out, which closing enforces: the steps and the Close
  // button read these, never figures worked out again here.
  const statusQuery = useCloseOutStatusQuery(currentPeriod?.uuid);
  const closeOutStatus = statusQuery.data;
  // Closed (the periods list says so first; the status once it has loaded): read-only.
  const periodClosed = closeOutStatus?.closed ?? !!currentPeriod?.closed_at;
  // The statement saved at the close, which a closed month shows (null: an open month, one closed
  // before statements were kept, or today's figures asked for). Its figures replace the sections'
  // live ones: what closing doesn't lock (an unfiled transaction dated in the month, the accounts'
  // envelope and zero-balance flags) moves those.
  const showingToday = showingTodayFor(todayFor, currentPeriod);
  const saved = closeOutStatus?.closed && !showingToday ? closeOutStatus.statement : null;
  const periodAccounts = useMemo(
    () => withEnvelopeBalances(accounts, envelopeBalanceQuery.data?.data),
    [accounts, envelopeBalanceQuery.data],
  );
  // The accounts count too: until they load, the envelope section would say that no
  // envelope account is configured.
  // A closed month waits for its status, which carries the figures saved at its close (today's
  // would show first, and then change); with them, only the items (the overspent lists) and the
  // accounts (the rows' links) are waited for.
  const loading = periodsQuery.isLoading || accountsQuery.isLoading
    || (!!currentPeriod && (budgetItemsQuery.isLoading || (!saved && (zeroBalanceQuery.isLoading || envelopeBalanceQuery.isLoading))))
    || (periodClosed && statusQuery.isLoading);

  const budgetPeriodItems: BudgetPeriodItem[] = useMemo(
    () => (budgetItemsQuery.data?.success && budgetItemsQuery.data.data ? budgetItemsQuery.data.data : []),
    [budgetItemsQuery.data],
  );

  // The month's figures: the same formula, in whole cents, as the Budget page's Actual box and
  // the Dashboard card. Close-Out had kept a copy that counted every Envelope item's plan.
  const statement = useMemo(() => {
    if (saved) return savedStatementFigures(saved);
    if (budgetPeriodItems.length === 0) return null;
    const { remaining, ...figures } = calculateActualRemaining(budgetPeriodItems);
    // Today's figures take nothing off for goals: a savings goal isn't in the budget. Only a
    // statement saved while goals were in it has "Less: saved to goals".
    return { ...figures, actualRemaining: remaining, savedToGoals: null };
  }, [budgetPeriodItems, saved]);

  // In whole cents: an item a cent over is overspent, as the Dashboard counts it.
  const overspentMonthly = useMemo(
    () => budgetPeriodItems.filter((item) =>
      item.type === 'Monthly' && item.expense_type === budgetExpenseType.enum.Expense && centsOf(item.calculated_remaining) < 0),
    [budgetPeriodItems],
  );
  const overspentEnvelopes = useMemo(
    () => budgetPeriodItems.filter((item) => item.type === 'Envelope' && centsOf(item.calculated_remaining) < 0),
    [budgetPeriodItems],
  );

  // The envelope accounts' money against what the envelopes should hold: the same figures, in
  // whole cents, as the Budget page's Envelope Comparison (envelopeReconciliation, @nuggets/shared).
  // An unavailable envelope balance (null) skips it; the banner below says why.
  const envelopeBalanceUnavailable = envelopeBalanceQuery.isSuccess
    && periodAccounts.some(a => a.is_envelope_account && a.calculated_balance == null);
  const closeOutData = useMemo(
    () => (saved
      ? { zero_balance: savedZeroBalance(saved), envelope: savedEnvelopeReconciliation(saved) }
      : currentPeriod && zeroBalanceData && envelopeBalanceQuery.isSuccess
        ? { zero_balance: zeroBalanceData, envelope: envelopeReconciliation(budgetPeriodItems, periodAccounts) }
        : null),
    [saved, currentPeriod, zeroBalanceData, envelopeBalanceQuery.isSuccess, periodAccounts, budgetPeriodItems],
  );

  // Surface query failures in the inline error banner, and the same reason in the envelope
  // section, which otherwise said no envelope account was configured. The accounts are
  // among them: without them there is no envelope account to find. A household with
  // none, whose other data failed, is still told it has none.
  const loadFailed = saved
    ? budgetItemsQuery.isError
    : zeroBalanceQuery.isError || budgetItemsQuery.isError || accountsQuery.isError || envelopeBalanceQuery.isError;
  // The saved figures need none of today's: only the overspent lists still come from the items.
  const error = loadFailed
    ? 'Failed to load close-out data'
    : envelopeBalanceUnavailable && !saved
      ? 'Envelope account balance unavailable; envelope reconciliation skipped'
      : null;
  const envelopeAccountMayExist = accountsQuery.isError || envelopeBalanceQuery.isError || accounts.some((a) => a.is_envelope_account);
  const envelopeUnavailable: EnvelopeUnavailable | null = saved
    ? null
    : loadFailed && envelopeAccountMayExist ? 'failed' : envelopeBalanceUnavailable ? 'balance' : null;

  // The month after the period shown, when the ledger has it: the envelope transfer's advice names it.
  const nextPeriod = useMemo(() => {
    if (!currentPeriod) return null;
    const later = budgetPeriods
      .filter((p) => p.year > currentPeriod.year || (p.year === currentPeriod.year && p.month_number > currentPeriod.month_number))
      .sort((a, b) => a.year - b.year || a.month_number - b.month_number);
    return later[0] ?? null;
  }, [budgetPeriods, currentPeriod]);

  const header = (
    <PageHeader
      eyebrow={eyebrowText('Planning', currentPeriod && periodLabel(currentPeriod))}
      title="Monthly close-out"
      subtitle="Reconcile every account, then close the period."
    />
  );

  // The periods themselves didn't load: there is no month to close out.
  if (periodsQuery.isError) {
    return (
      <PageContainer>
        <LoadError
          title="Close-out didn't load"
          message="The budget periods didn't load, so there is no month to close out yet."
          error={periodsQuery.error}
          onRetry={() => void periodsQuery.refetch()}
          retrying={periodsQuery.isFetching}
        />
      </PageContainer>
    );
  }

  if (!loading && !currentPeriod) {
    return (
      <PageContainer>
        {header}
        <EmptyState
          title="No budget period to close out"
          description="Close-out works through one budget period at a time. Create the first one on the Budget page."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to="/budgets">Open budget</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const steps = closeOutSteps(
    closeOutStatus
      ? { state: 'ready', status: closeOutStatus }
      : statusQuery.isError ? { state: 'failed' } : { state: 'loading' },
    { today: showingToday },
  );

  return (
    <PageContainer>
      {header}
      <PageStack roomy>
        <StepList label="Close-out steps" steps={steps} />

        <ClosedPeriodNotice period={currentPeriod} />

        <CloseStatementNotice
          status={closeOutStatus}
          showingToday={showingToday}
          onToggle={() => setTodayFor(showingToday ? null : currentPeriod?.uuid ?? null)}
        />

        {error && <Notice tone="danger">{error}</Notice>}

        {loading ? (
          <PageLoader label="Loading…" />
        ) : (
          <>
            {statement && (
              <DetailLayout
                roomy
                side={
                  <>
                    <OverspentSummaryCard
                      label="Overspent monthly expenses"
                      items={overspentMonthly}
                      onReview={() => setOverspentModal('monthly')}
                    />
                    <OverspentSummaryCard
                      label="Overspent envelopes"
                      items={overspentEnvelopes}
                      onReview={() => setOverspentModal('envelope')}
                    />
                  </>
                }
              >
                {/* What comes off shows as the signed amount it adds: a literal "less" sign
                    before it showed -$0.00 for nothing, and a doubled sign below zero. */}
                <SectionCard label="Period statement" padded>
                  <KeyValueList>
                    <KeyValueRow plain label="Actual income" value={<Money amount={statement.actualIncome} />} />
                    <KeyValueRow label="Less: spent, monthly expenses" value={<Money amount={statement.monthlyActual} />} />
                    <KeyValueRow
                      label="Less: planned envelopes"
                      value={<Money amount={-statement.envelopeBudgetAmount} />}
                      {...(statement.savedToGoals == null ? { rule: 'ink' as const } : {})}
                    />
                    {statement.savedToGoals != null && (
                      <KeyValueRow label="Less: saved to goals" value={<Money amount={-statement.savedToGoals} />} rule="ink" />
                    )}
                    <KeyValueRow total label="Actual remaining" value={<Money amount={statement.actualRemaining} tone="negative" />} />
                    <KeyValueRow label="Less: unpaid fixed bills" value={<Money amount={-statement.fixedRemaining} />} rule="double" />
                    <KeyValueRow total large label="Estimated remaining" value={<Money amount={statement.estimatedRemaining} tone="negative" />} />
                  </KeyValueList>
                </SectionCard>
              </DetailLayout>
            )}

            <OverspentItemsModal
              open={overspentModal === 'monthly'}
              onClose={() => setOverspentModal(null)}
              title="Overspent monthly expenses"
              items={overspentMonthly}
              budgetPath={budgetPath}
            />
            <OverspentItemsModal
              open={overspentModal === 'envelope'}
              onClose={() => setOverspentModal(null)}
              title="Overspent envelopes"
              items={overspentEnvelopes}
              budgetPath={budgetPath}
            />

            <ZeroBalanceAccountsSection
              accounts={closeOutData?.zero_balance.accounts ?? []}
              summary={closeOutData?.zero_balance.summary ?? NO_ZERO_BALANCE_SUMMARY}
              periodId={currentPeriod?.uuid ?? ''}
              failed={zeroBalanceQuery.isError}
              fullAccounts={accounts}
              budgetPeriods={budgetPeriods}
              readOnly={periodClosed}
              atClose={!!saved}
            />

            <Grid columns="repeat(auto-fit, minmax(min(100%, 420px), 1fr))" gap={ROOMY_GAP}>
              <EnvelopeReconciliationSection
                reconciliation={closeOutData?.envelope ?? null}
                unavailable={envelopeUnavailable}
                fullAccounts={accounts}
                budgetPeriods={budgetPeriods}
                periodId={currentPeriod?.uuid ?? ''}
                readOnly={periodClosed}
              />
              <EnvelopeSavingsTransferSection
                budgetPeriodItems={budgetPeriodItems}
                periodUuid={currentPeriod?.uuid ?? ''}
                isLoading={false}
                itemsFailed={budgetItemsQuery.isError}
                nextMonth={nextPeriod ? periodMonth(nextPeriod) : null}
                saved={saved ? savedSavingsTransfer(saved) : null}
              />
            </Grid>

            {currentPeriod && (
              <ClosePeriodCard
                periodName={currentPeriod.name}
                month={periodMonth(currentPeriod)}
                periodUuid={currentPeriod.uuid}
                status={closeOutStatus}
                failed={statusQuery.isError}
              />
            )}
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default CloseOutPage;
