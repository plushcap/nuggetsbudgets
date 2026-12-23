import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Flex, Link as TextLink, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { LOAN_KIND_LABELS, accountType, loanMilestones, loanStatus, loanTermsOf, projectLoan, type Loan, type LoanDetail, type LoanMonth } from '@nuggets/shared';
import { useDeleteLoanMutation, useLoanQuery, useUpdateLoanMutation } from '../hooks/queries';
import { useConfirmation, type UseConfirmationReturn } from '../hooks/useConfirmation';
import { useSeededState } from '../hooks/useSeededState';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import ConfirmationDialog from '../components/ConfirmationDialog';
import DetailLayout from '../components/DetailLayout';
import KeyValueList, { type KeyValueItem } from '../components/KeyValueList';
import Notice, { NoticeLink } from '../components/Notice';
import SectionCard from '../components/SectionCard';
import StatBand, { Stat } from '../components/StatBand';
import StatusDot from '../components/StatusDot';
import RecordDocumentsCard from '../components/attachments/RecordDocumentsCard';
import LoanNotFound from '../components/loans/LoanNotFound';
import LenderSiteLink from '../components/loans/LenderSiteLink';
import LoanBurnDown from '../components/loans/LoanBurnDown';
import LoanCalculator from '../components/loans/LoanCalculator';
import LoanPaymentsCard from '../components/loans/LoanPaymentsCard';
import LoanPlans from '../components/loans/LoanPlans';
import LoanRefinance from '../components/loans/LoanRefinance';
import LoanYearsChart from '../components/loans/LoanYearsChart';
import UpdateOwedDialog from '../components/loans/UpdateOwedDialog';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { eyebrowText } from '../components/Eyebrow';
import { toCents } from '../utils/currency';
import { calendarDaysBetween, mediumDate, monthsText } from '../utils/dateUtils';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { STALE_BALANCE_DAYS, planOfTried, presentPayment, rateText, sameTried, shortMonth, type TriedPayment } from '../utils/loans';

const InlineLink: React.FC<{ to: string; children: React.ReactNode }> = ({ to, children }) => (
  <TextLink asChild underline="always">
    <Link to={to}>{children}</Link>
  </TextLink>
);

/** What to know before the figures: a payment below the interest, no bill, a balance that is out of date. */
const Warnings: React.FC<{ loan: Loan; today: string; onUpdateBalance: () => void }> = ({ loan, today, onUpdateBalance }) => {
  if (loan.paid_off) return <Notice tone="success" title="Paid off">Nothing is owed on this loan any more.</Notice>;
  const age = loan.account.balance_as_of ? calendarDaysBetween(loan.account.balance_as_of, today) : null;
  return (
    <>
      {loan.owed === null && <Notice tone="warn">The account’s balance couldn’t be worked out, so there is no payoff to show.</Notice>}
      {!loan.bill && (
        <Notice tone="info" title="No bill pays this loan yet" actions={<NoticeLink to={`/loans/${loan.uuid}/edit`}>Add its bill</NoticeLink>}>
          The bill’s monthly amount is the loan’s payment: with one, this page shows when the loan is paid off and what paying more would do.
        </Notice>
      )}
      {loan.outlook && !loan.outlook.covers_interest && (
        <Notice tone="danger" title="This loan isn’t shrinking">
          The payment doesn’t cover the month’s interest, so what is owed grows.
        </Notice>
      )}
      {!loan.account.synced && age !== null && age > STALE_BALANCE_DAYS && (
        <Notice tone="warn" title="The balance may be out of date" actions={<NoticeLink onClick={onUpdateBalance}>Update the balance</NoticeLink>}>
          Its account last changed on {mediumDate(loan.account.balance_as_of ?? today)}.
        </Notice>
      )}
    </>
  );
};

/** How the loan runs against the schedule it began with. */
const scheduleWords = (loan: Loan): string | null => {
  const ahead = loan.schedule?.months_ahead;
  if (ahead == null) return null;
  return ahead === 0 ? 'On its original schedule' : `${monthsText(Math.abs(ahead))} ${ahead > 0 ? 'ahead of' : 'behind'} schedule`;
};

const Standing: React.FC<{ loan: Loan }> = ({ loan }) => {
  const { outlook } = loan;
  const schedule = scheduleWords(loan);
  return (
    <StatBand label="Where the loan stands">
      <Stat
        lead
        label="Owed"
        value={loan.owed === null ? 'Unavailable' : <Money amount={loan.owed} />}
        note={loan.original_amount === null ? rateText(loan.rate) : <>of <Money amount={loan.original_amount} /> borrowed, at {rateText(loan.rate)}</>}
      />
      <Stat
        label="Paid off"
        labelTone="gold"
        tone="gold"
        value={loan.paid_off ? 'Done' : outlook ? (outlook.payoff_date ? shortMonth(outlook.payoff_date) : 'Never') : '—'}
        note={outlook ? (outlook.months === null ? 'At the present payment' : `${monthsText(outlook.months)} at ${ledgerMoney(outlook.monthly_payment)} a month`) : loan.paid_off ? undefined : 'Needs a bill'}
      />
      <Stat label="Interest left" value={outlook && outlook.interest !== null ? <Money amount={outlook.interest} /> : '—'} note={outlook ? 'As it is paid now' : undefined} />
      <Stat
        label="Paid so far"
        value={loan.paid_percent === null ? '—' : `${loan.paid_percent.toFixed(1)}%`}
        note={schedule ?? (loan.original_amount === null ? 'Add what was borrowed to see it' : undefined)}
      />
    </StatBand>
  );
};

/** When a quarter, half, three quarters and all of the loan are paid. */
const Milestones: React.FC<{ loan: Loan; months: readonly LoanMonth[] }> = ({ loan, months }) => {
  if (loan.original_amount === null || loan.owed === null) return null;
  const milestones = loanMilestones(toCents(loan.original_amount), toCents(loan.owed), months);
  return (
    <KeyValueList
      title="Milestones"
      items={milestones.map(({ percent, reached, date }) => ({
        key: String(percent),
        label: percent === 100 ? 'Paid off' : `${percent}% paid`,
        value: reached ? <StatusDot tone="green">Reached</StatusDot> : date ? shortMonth(date) : '—',
      }))}
    />
  );
};

const detailRows = (loan: Loan, today: string): KeyValueItem[] => {
  const coming = loan.rates.filter((rate) => rate.effective_date > today);
  return [
    { label: 'Kind', value: LOAN_KIND_LABELS[loan.kind] },
    { label: 'Interest rate', value: rateText(loan.rate) },
    ...coming.map((rate) => ({ key: rate.effective_date, label: `From ${mediumDate(rate.effective_date)}`, value: rateText(rate.rate) })),
    { label: 'Term', value: loan.term_months === null ? 'Not set' : monthsText(loan.term_months) },
    { label: 'Began', value: loan.start_date === null ? 'Not set' : mediumDate(loan.start_date) },
    ...(loan.schedule ? [{ label: 'Original payoff', value: shortMonth(loan.schedule.payoff_date) }] : []),
    ...(loan.escrow_amount > 0 ? [{ label: 'Escrow each month', value: <Money amount={loan.escrow_amount} /> }] : []),
    {
      label: 'Bill',
      value: loan.bill ? <InlineLink to={`/budget-items/${loan.bill.uuid}/view`}>{loan.bill.name}</InlineLink> : 'None yet',
      ...(loan.bill && !loan.paid_off ? { valueNote: `Next due ${mediumDate(loan.bill.next_payment_date)}` } : {}),
    },
    {
      label: 'Account',
      value: <InlineLink to={`/accounts/${loan.account.uuid}`}>{loan.account.name}</InlineLink>,
      valueNote: loan.account.balance_as_of ? `Updated ${mediumDate(loan.account.balance_as_of)}` : loan.account.synced ? 'From your bank' : 'Kept by hand',
    },
  ];
};

const LoanView: React.FC<{ detail: LoanDetail; confirmAsync: UseConfirmationReturn['confirmAsync'] }> = ({ detail, confirmAsync }) => {
  const { today, loan, history } = detail;
  const navigate = useNavigate();
  const remove = useDeleteLoanMutation();
  const update = useUpdateLoanMutation();
  const [updating, setUpdating] = useState(false);

  // The calculator starts from how the loan is paid, again whenever that changes.
  const present = presentPayment(loan);
  const [tried, setTried] = useSeededState<TriedPayment>(() => present, [JSON.stringify(present)]);
  const changed = !sameTried(present, tried);
  const terms = useMemo(() => (loan.paid_off ? null : loanTermsOf(loan, today)), [loan, today]);
  const now = useMemo(() => (terms ? projectLoan(terms) : null), [terms]);
  const outcome = useMemo(() => {
    const plan = loan.paid_off ? null : loanTermsOf(loan, today, planOfTried(tried));
    return plan && plan.paymentCents > 0 ? projectLoan(plan) : null;
  }, [loan, today, tried]);

  const archived = loan.status === loanStatus.enum.archived;
  const setArchived = async () => {
    try {
      await update.mutateAsync({ uuid: loan.uuid, data: { status: archived ? loanStatus.enum.active : loanStatus.enum.archived } });
      toast.success(archived ? `${loan.name} restored` : `${loan.name} archived`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t change the loan'));
    }
  };
  const confirmDelete = async () => {
    const confirmed = await confirmAsync({
      title: 'Delete loan',
      message: `Delete ${loan.name}, with its picture and its saved plans? Its account, its bill, its payments and its documents stay.`,
      variant: 'danger',
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(loan.uuid);
      toast.success(`${loan.name} deleted`);
      navigate('/loans');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t delete the loan'));
    }
  };

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', 'Loan', archived && 'Archived')}
        title={loan.name}
        subtitle={eyebrowText(LOAN_KIND_LABELS[loan.kind], loan.account.institution_name)}
        backPath="/loans"
        backLabel="Back to loans"
        actions={
          <>
            <LenderSiteLink website={loan.website} loanName={loan.name} />
            {!loan.account.synced && (
              <Button size="3" variant="soft" color="gray" onClick={() => setUpdating(true)}>
                Update balance
              </Button>
            )}
            <Button size="3" asChild>
              <Link to={`/loans/${loan.uuid}/edit`}>Edit loan</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        <Warnings loan={loan} today={today} onUpdateBalance={() => setUpdating(true)} />
        <Standing loan={loan} />

        {now ? (
          <DetailLayout side={<LoanCalculator today={today} loan={loan} tried={tried} onTry={setTried} now={now} outcome={outcome} />}>
            <LoanBurnDown today={today} loan={loan} history={history} now={now} tried={changed ? outcome : null} />
            <LoanPlans today={today} loan={loan} confirmAsync={confirmAsync} onTry={setTried} />
            <LoanYearsChart months={now.months} />
          </DetailLayout>
        ) : (
          <LoanBurnDown today={today} loan={loan} history={history} now={null} tried={null} />
        )}

        <DetailLayout
          side={
            <>
              <KeyValueList title="Loan details" items={detailRows(loan, today)} />
              <Milestones loan={loan} months={now?.months ?? []} />
              {terms && <LoanRefinance terms={terms} escrow={loan.escrow_amount} />}
            </>
          }
        >
          <LoanPaymentsCard loan={loan} />
          <RecordDocumentsCard kind="loan" recordUuid={loan.uuid} confirmAsync={confirmAsync} />
          {loan.notes && (
            <SectionCard label="Notes" flush padded>
              <Text as="p" size="2" className="whitespace-pre-wrap">
                {loan.notes}
              </Text>
            </SectionCard>
          )}
          <SectionCard label="How this is worked out" flush padded>
            <Text as="p" size="2" color="gray">
              Interest is counted once a month on what is owed. A loan that charges it by the day comes out a little different.
              {loan.account.account_type === accountType.enum.line_of_credit && ' A line of credit is shown as if nothing more is borrowed.'} The dates assume every payment is made as planned.
            </Text>
          </SectionCard>
          <Flex gap="2" wrap="wrap" justify="end">
            <Button variant="soft" color="gray" onClick={() => void setArchived()} loading={update.isPending}>
              {archived ? 'Restore loan' : 'Archive loan'}
            </Button>
            <Button variant="soft" color="red" onClick={() => void confirmDelete()} loading={remove.isPending}>
              Delete loan
            </Button>
          </Flex>
        </DetailLayout>
      </PageStack>
      <UpdateOwedDialog loan={loan} open={updating} onOpenChange={setUpdating} />
    </PageContainer>
  );
};

/** One loan: where it stands, when it is paid off, what paying more would do, its payments and its documents. */
const LoanPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const { data, isLoading, isError, error, refetch, isFetching } = useLoanQuery(uuid);
  const { dialogProps, confirmAsync } = useConfirmation();

  if (isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading loan…" />
      </PageContainer>
    );
  }
  if (!data) {
    if (isError && errorStatus(error) !== 404) {
      return (
        <LoadError
          title="This loan didn’t load"
          message="The server couldn’t be reached, or the loan couldn’t be read. Try again in a moment."
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      );
    }
    return (
      <PageContainer>
        <LoanNotFound />
      </PageContainer>
    );
  }
  return (
    <>
      <LoanView key={data.loan.uuid} detail={data} confirmAsync={confirmAsync} />
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default LoanPage;
