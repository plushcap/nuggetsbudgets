import React, { useId } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Flex, Grid, Heading, Text } from '@radix-ui/themes';
import { LOAN_KIND_LABELS, loanStatus, plural, type Loan, type LoanStatus } from '@nuggets/shared';
import { useLoansQuery } from '../hooks/queries';
import { useUrlParams } from '../hooks/useUrlParams';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import CardPhoto from '../components/CardPhoto';
import ProgressBar from '../components/ProgressBar';
import StatBand, { Stat } from '../components/StatBand';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import LenderSiteLink from '../components/loans/LenderSiteLink';
import { eyebrowText } from '../components/Eyebrow';
import { FilterChoice } from '../components/FilterBar';
import { Money } from '../components/LedgerMoneyFormat';
import { CARD_FLUSH, CARD_PAD_X, SMALL_TEXT, scaled } from '../components/templateStyles';
import { mediumDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { isOwedOn, loanTotals, rateText, shortMonth } from '../utils/loans';

/** The filter's choices: a loan's status, the paid-off ones apart, or all. */
type LoanView = LoanStatus | 'paid-off' | 'all';

const DEFAULT_VIEW: LoanView = loanStatus.enum.active;

const VIEWS: readonly { value: LoanView; label: string }[] = [
  { value: DEFAULT_VIEW, label: 'Active' },
  { value: 'paid-off', label: 'Paid off' },
  { value: loanStatus.enum.archived, label: 'Archived' },
  { value: 'all', label: 'All' },
];

const inView: Record<LoanView, (loan: Loan) => boolean> = {
  active: isOwedOn,
  'paid-off': (loan) => loan.status === loanStatus.enum.active && loan.paid_off,
  archived: (loan) => loan.status === loanStatus.enum.archived,
  all: () => true,
};

type LoanSort = 'payoff' | 'rate' | 'balance';

const SORTS: readonly { value: LoanSort; label: string }[] = [
  { value: 'payoff', label: 'Payoff date' },
  { value: 'rate', label: 'Rate' },
  { value: 'balance', label: 'Balance' },
];

/** Soonest paid off first (the ones with no payoff date last), else the highest rate or balance first. */
const compare: Record<LoanSort, (a: Loan, b: Loan) => number> = {
  payoff: (a, b) => (a.outlook?.payoff_date ?? '9999').localeCompare(b.outlook?.payoff_date ?? '9999'),
  rate: (a, b) => b.rate - a.rate,
  balance: (a, b) => (b.owed ?? 0) - (a.owed ?? 0),
};

/** The cards' narrowest width: as many to a row as fit, one on a phone. */
const MIN_CARD_WIDTH = scaled(300);

/** When a loan is paid off, in the words its card has room for. */
const payoffWords = (loan: Loan): string => {
  if (loan.paid_off) return 'Paid off';
  if (!loan.outlook) return 'No bill yet';
  return loan.outlook.payoff_date ? shortMonth(loan.outlook.payoff_date) : 'Never, at this payment';
};

const LoanCard: React.FC<{ loan: Loan }> = ({ loan }) => {
  const nameId = useId();
  const path = `/loans/${loan.uuid}`;
  const badge = loan.status === loanStatus.enum.archived ? 'Archived' : loan.paid_off ? 'Paid off' : undefined;
  return (
    <Card asChild className={CARD_FLUSH}>
      <article aria-labelledby={nameId}>
        <Flex direction="column" height="100%">
          <CardPhoto path={loan.image_path} name={loan.name} editTo={`${path}/edit`} badge={badge} />
          <Flex direction="column" gap="14px" flexGrow="1" px={CARD_PAD_X} py={CARD_PAD_X}>
            <Flex direction="column" gap="1">
              <Flex justify="between" align="baseline" gap="2">
                <Heading as="h2" id={nameId} className="figure-3 min-w-0 break-words">
                  {loan.name}
                </Heading>
                {loan.paid_percent !== null && <Text className="figure-2 whitespace-nowrap">{loan.paid_percent.toFixed(1)}%</Text>}
              </Flex>
              <Text as="p" color="gray" className={SMALL_TEXT}>
                {eyebrowText(LOAN_KIND_LABELS[loan.kind], loan.account.institution_name)}
              </Text>
            </Flex>

            {loan.paid_percent !== null && (
              <ProgressBar size="3" tone="gold" value={loan.paid_percent} over={false} label={`${loan.name}: paid of what was borrowed`} />
            )}

            <KeyValueList density="compact">
              <KeyValueRow label="Owed" value={loan.owed === null ? 'Unavailable' : <Money amount={loan.owed} />} />
              <KeyValueRow label="Rate" value={rateText(loan.rate)} />
              <KeyValueRow label="Paid off" value={payoffWords(loan)} {...(loan.outlook && !loan.outlook.covers_interest ? { tone: 'red' as const } : {})} />
              {loan.bill && !loan.paid_off && (
                <KeyValueRow
                  label="Next payment"
                  value={
                    <>
                      <Money amount={loan.bill.monthly_amount} /> on {mediumDate(loan.bill.next_payment_date)}
                    </>
                  }
                />
              )}
            </KeyValueList>

            <Flex gap="2" mt="auto" wrap="wrap">
              <Button asChild size="3" variant="soft" color="gray" className="grow">
                <Link to={path} aria-label={`Details of ${loan.name}`}>
                  Details
                </Link>
              </Button>
              <LenderSiteLink website={loan.website} loanName={loan.name} grow />
            </Flex>
          </Flex>
        </Flex>
      </article>
    </Card>
  );
};

/** What the active loans come to: owed, paid each month, and the day the last is paid off. */
const Totals: React.FC<{ loans: readonly Loan[] }> = ({ loans }) => {
  const owing = loans.filter(isOwedOn);
  const { owed, monthly, debtFreeBy } = loanTotals(loans);
  const unplanned = owing.filter((loan) => !loan.bill).length;
  return (
    <StatBand label="Loans together">
      <Stat lead label="Total owed" value={owed === null ? 'Unavailable' : <Money amount={owed} />} note={plural(owing.length, 'loan', 'loans')} />
      <Stat label="Payments each month" value={<Money amount={monthly} />} note={unplanned > 0 ? `${plural(unplanned, 'loan has', 'loans have')} no bill yet` : 'Escrow included'} />
      <Stat
        label="Debt-free by"
        labelTone="gold"
        tone="gold"
        value={debtFreeBy ? shortMonth(debtFreeBy) : '—'}
        note={debtFreeBy ? 'At the present payments' : unplanned > 0 ? 'Give every loan a bill to see it' : 'A payment doesn’t cover its interest'}
      />
    </StatBand>
  );
};

/** Loans: every loan as a card with its picture, what is owed, and when it is paid off. The view and the order live in the address. */
const LoansPage: React.FC = () => {
  const { params, set } = useUrlParams({ replace: true });
  const { data, isLoading, isError, error, refetch, isFetching } = useLoansQuery();
  const all: readonly Loan[] = data?.loans ?? EMPTY_LIST;
  const view = VIEWS.find((option) => option.value === params.get('view'))?.value ?? DEFAULT_VIEW;
  const sort = SORTS.find((option) => option.value === params.get('sort'))?.value ?? 'payoff';

  if (isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading loans…" />
      </PageContainer>
    );
  }
  if (isError && !data) {
    return (
      <LoadError
        title="Couldn’t load your loans"
        message="The server didn’t answer, or failed to. Try again in a moment."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }

  const owing = all.filter(isOwedOn);
  const loans = all.filter(inView[view]).sort(compare[sort]);
  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', owing.length > 0 && `${owing.length} active`)}
        title="Loans"
        subtitle="What is owed, when each loan is paid off, and what paying more would do."
        actions={
          <>
            {owing.length > 1 && (
              <Button asChild size="3" variant="soft" color="gray">
                <Link to="/loans/payoff-order">Pay off faster</Link>
              </Button>
            )}
            <Button asChild size="3">
              <Link to="/loans/add">Add loan</Link>
            </Button>
          </>
        }
      />
      <PageStack roomy>
        {owing.length > 0 && <Totals loans={all} />}
        {all.length > 0 && (
          <Flex justify="between" align="center" gapX="5" gapY="3" wrap="wrap">
            <FilterChoice label="Show loans" shape="square" value={view} onValueChange={(next) => set({ view: next === DEFAULT_VIEW ? null : next })} options={VIEWS} />
            <Flex align="center" gap="3" wrap="wrap">
              <Text color="gray" className={SMALL_TEXT}>
                Sort by
              </Text>
              <FilterChoice label="Sort loans by" shape="square" value={sort} onValueChange={(next) => set({ sort: next === 'payoff' ? null : next })} options={SORTS} />
            </Flex>
          </Flex>
        )}
        {all.length === 0 ? (
          <EmptyState
            title="No loans yet"
            description="Add a mortgage, a car loan or a student loan to see when it is paid off, and what paying more each month would save."
            action={
              <Button asChild variant="soft" color="gray">
                <Link to="/loans/add">Add your first loan</Link>
              </Button>
            }
          />
        ) : loans.length === 0 ? (
          <EmptyState
            title="No loans in this view"
            description="Your other loans are under the other filters."
            action={
              <Button variant="soft" color="gray" onClick={() => set({ view: 'all' })}>
                Show all loans
              </Button>
            }
          />
        ) : (
          <Grid columns={`repeat(auto-fill, minmax(min(100%, ${MIN_CARD_WIDTH}), 1fr))`} gap={scaled(20)}>
            {loans.map((loan) => (
              <LoanCard key={loan.uuid} loan={loan} />
            ))}
          </Grid>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default LoansPage;
