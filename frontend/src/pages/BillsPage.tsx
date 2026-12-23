import React, { useEffect, useId, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { ChevronDown, ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';
import { Box, Button, Card, DropdownMenu, Flex, IconButton, Link, Table, Text } from '@radix-ui/themes';
import { billMonth, type BillMonthView, type BillOccurrence, type UnplacedBillPayment, billResolution, plural } from '@nuggets/shared';
import {
  useBillForecastQuery,
  useBillMonthQuery,
  useBudgetPeriodsQuery,
  useResolveBillOccurrenceMutation,
  useUnlinkBillPaymentMutation,
} from '../hooks/queries';
import { SELECTED_PERIOD_STORAGE_KEY, periodLabel, useBudgetPeriodSelection } from '../hooks/useBudgetPeriodSelection';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import SectionCard from '../components/SectionCard';
import StatBand, { Stat } from '../components/StatBand';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { CARD_FLUSH, cx } from '../components/templateStyles';
import BillForecast from '../components/bills/BillForecast';
import { shortDate } from '../components/transactions/transactionRows';
import { BillStatusDot, LinkPaymentDialog, MarkPaidDialog, PlacePaymentDialog, SkipDialog } from '../components/bills/BillDialogs';
import { periodKey } from '../utils/budgetPeriods';
import { formatCalendarMonth } from '../utils/dateUtils';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { EMPTY_LIST } from '../utils/emptyList';
import { writeStored } from '../utils/storage';
import { toCents } from '../utils/currency';

/** 'YYYY-MM' moved by `count` months. */
const shiftMonth = (month: string, count: number) => {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};

/** Paid, and by something other than what was expected: by how much, in whole cents. */
const paidDifferenceCents = (occurrence: BillOccurrence) =>
  occurrence.status === 'paid' ? toCents(occurrence.paid) - toCents(occurrence.expected) : 0;

/** Still open: nothing paid it in full, and nobody skipped it or marked it paid by hand. */
const awaitsPayment = (occurrence: BillOccurrence) =>
  occurrence.resolution === null && occurrence.status !== 'paid' && occurrence.status !== 'skipped';

/** The row's "Record payment": the design's 28px button with 13px words, between Radix's sizes 1 and 2. */
const RECORD_BUTTON = '[--base-button-height:calc(28px*var(--scaling))] px-[calc(10px*var(--scaling))] text-[length:calc(13px*var(--scaling))]';

/** "Assign": the design's 36px button, between Radix's sizes 2 and 3. */
const ASSIGN_BUTTON = '[--base-button-height:calc(36px*var(--scaling))] px-[calc(14px*var(--scaling))]';

/**
 * The table's rows as the design has them: 13px above and below (a row with a button is 54px),
 * 16px between columns (8px each side of a cell, in the heading row too), and the card's 20px
 * inset at its two ends (`ROW_INSET` on the first cell), in line with the card under it. The
 * more button's 28px square stops 24px from the card's edge (`MORE_INSET`, less the 6px a ghost
 * button reaches past its box).
 */
const ROW_PAD = '[--table-cell-padding:calc(13px*var(--scaling))_8px]';
const HEAD_PAD = '[--table-cell-padding:calc(10px*var(--scaling))_8px]';
const ROW_INSET = '20px';
const MORE_INSET = '30px';

type Dialog =
  | { kind: 'link' | 'paid' | 'skip'; occurrence: BillOccurrence }
  | { kind: 'place'; payment: UnplacedBillPayment }
  | null;

interface RowActions {
  link: (occurrence: BillOccurrence) => void;
  paid: (occurrence: BillOccurrence) => void;
  skip: (occurrence: BillOccurrence) => void;
  undo: (occurrence: BillOccurrence) => void;
  unlink: (occurrence: BillOccurrence, transactionUuid: string) => void;
}

interface RowProps {
  occurrence: BillOccurrence;
  month: string;
  actions: RowActions;
}

/** What paid a due date and where that transaction is, or the button that records a payment. */
const Payment: React.FC<RowProps> = ({ occurrence, month, actions }) => {
  if (occurrence.status === 'skipped') {
    return (
      <Text as="div" color="gray" className="note-text">
        {occurrence.note ? `Skipped: ${occurrence.note}` : 'Skipped this time'}
      </Text>
    );
  }
  const byHand = occurrence.resolution === billResolution.enum.paid_manually;
  const differenceCents = paidDifferenceCents(occurrence);
  return (
    <Flex direction="column" gap="1" minWidth="0" align="start">
      {occurrence.payments.map((payment) => (
        <Flex key={payment.transaction_uuid} direction="column" minWidth="0" maxWidth="100%">
          <Text as="div" className="note-text">
            <Money amount={payment.amount} /> on {shortDate(payment.date, month)}
            {payment.account ? ` · ${payment.account}` : ''}
          </Text>
          <Link asChild size="1" underline="always" truncate>
            <RouterLink to={`/transactions/${payment.transaction_uuid}`}>{payment.description ?? 'Transaction'}</RouterLink>
          </Link>
        </Flex>
      ))}
      {byHand && (
        <Text as="div" className="note-text">
          <Money amount={occurrence.paid} /> on {shortDate(occurrence.paid_date ?? occurrence.due_date, month)} · by hand
        </Text>
      )}
      {byHand && occurrence.note && (
        <Text as="div" color="gray" className="note-text">
          {occurrence.note}
        </Text>
      )}
      {differenceCents !== 0 && (
        <Text as="div" color="gray" className="note-text">
          {ledgerMoney(Math.abs(differenceCents) / 100)} {differenceCents > 0 ? 'more' : 'less'} than expected
        </Text>
      )}
      {occurrence.status === 'partly_paid' && (
        <Text as="div" color="gray" className="note-text">
          {ledgerMoney(occurrence.paid)} of {ledgerMoney(occurrence.expected)} so far
        </Text>
      )}
      {awaitsPayment(occurrence) && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            <Button
              size="1"
              variant="soft"
              color="gray"
              className={RECORD_BUTTON}
              aria-label={`Record payment for ${occurrence.bill.name}, due ${shortDate(occurrence.due_date, month)}`}
            >
              Record payment
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content>
            <DropdownMenu.Item onSelect={() => actions.link(occurrence)}>Link a payment…</DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => actions.paid(occurrence)}>Mark paid by hand…</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      )}
    </Flex>
  );
};

/** Everything a due date can have done to it, behind its "more" button. */
const MoreMenu: React.FC<RowProps> = ({ occurrence, month, actions }) => (
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      <IconButton variant="ghost" color="gray" aria-label={`Actions for ${occurrence.bill.name}, due ${shortDate(occurrence.due_date, month)}`}>
        <MoreHorizontal size={16} />
      </IconButton>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      <DropdownMenu.Item onSelect={() => actions.link(occurrence)}>Link a payment…</DropdownMenu.Item>
      {occurrence.resolution === null ? (
        <>
          <DropdownMenu.Item onSelect={() => actions.paid(occurrence)}>Mark paid by hand…</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => actions.skip(occurrence)}>Skip this time…</DropdownMenu.Item>
        </>
      ) : (
        <DropdownMenu.Item onSelect={() => actions.undo(occurrence)}>
          {occurrence.resolution === billResolution.enum.skipped ? 'Undo skip' : 'Undo paid by hand'}
        </DropdownMenu.Item>
      )}
      {occurrence.payments.length > 0 && <DropdownMenu.Separator />}
      {occurrence.payments.map((payment) => (
        <DropdownMenu.Item key={payment.transaction_uuid} onSelect={() => actions.unlink(occurrence, payment.transaction_uuid)}>
          Unlink {ledgerMoney(payment.amount)} on {shortDate(payment.date, month)}
        </DropdownMenu.Item>
      ))}
      <DropdownMenu.Separator />
      <DropdownMenu.Item asChild>
        <RouterLink to={`/budget-items/${occurrence.bill.uuid}/view`}>Open the bill</RouterLink>
      </DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
);

/** The bill's name, which opens the bill. */
const BillName: React.FC<{ occurrence: BillOccurrence }> = ({ occurrence }) => (
  <>
    {/* Plain text that is a link, as the design's rows have it: ink in both themes, underlined under the pointer. */}
    <Text asChild weight="medium">
      <RouterLink to={`/budget-items/${occurrence.bill.uuid}/view`} className="hover:underline underline-offset-[3px]">
        {occurrence.bill.name}
      </RouterLink>
    </Text>
    {occurrence.bill.varies && (
      <Text color="gray" className="note-text">
        {' · varies'}
      </Text>
    )}
    {occurrence.bill.loan && (
      <Text as="div" color="gray" className="note-text">
        Pays{' '}
        <Link asChild underline="always" color="gray">
          <RouterLink to={`/loans/${occurrence.bill.loan.uuid}`}>{occurrence.bill.loan.name}</RouterLink>
        </Link>
      </Text>
    )}
  </>
);

/**
 * A month's due dates: a table from the `lg` breakpoint (its six columns need about 860px, and
 * the sidebar leaves 688px of a 1024px window), a list of rows under it.
 */
const BillList: React.FC<{ view: BillMonthView; actions: RowActions }> = ({ view, actions }) => (
  <>
    <Box display={{ initial: 'none', lg: 'block' }}>
      <TableCard label="Bills" minWidth="640px">
        <Table.Header>
          <Table.Row className={HEAD_PAD}>
            <Table.ColumnHeaderCell pl={ROW_INSET}>Bill</Table.ColumnHeaderCell>
            {/* The design's columns: 90, 110 and 110px (and the 16px between), then the bill's name and the payment share the rest, 1 to 1.4. */}
            <Table.ColumnHeaderCell width="106px">Due</Table.ColumnHeaderCell>
            <MoneyHeaderCell width="126px">Expected</MoneyHeaderCell>
            <Table.ColumnHeaderCell width="126px">Status</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell width="35.3%">Payment</Table.ColumnHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {view.occurrences.map((occurrence) => (
            <TableRow key={occurrence.uuid} align="center" className={ROW_PAD}>
              <Table.RowHeaderCell pl={ROW_INSET}>
                <BillName occurrence={occurrence} />
              </Table.RowHeaderCell>
              <Table.Cell className="whitespace-nowrap">
                <Text color="gray">{shortDate(occurrence.due_date, view.month)}</Text>
              </Table.Cell>
              <MoneyCell>
                <Money amount={occurrence.expected} />
              </MoneyCell>
              <Table.Cell className="whitespace-nowrap">
                <BillStatusDot status={occurrence.status} />
              </Table.Cell>
              {/* No width of its own (max-w-0): the column keeps its share, and a long bank description is cut short. */}
              <Table.Cell maxWidth="0px">
                <Payment occurrence={occurrence} month={view.month} actions={actions} />
              </Table.Cell>
              <ActionsCell pl="14px" pr={MORE_INSET}>
                <MoreMenu occurrence={occurrence} month={view.month} actions={actions} />
              </ActionsCell>
            </TableRow>
          ))}
        </Table.Body>
      </TableCard>
    </Box>

    <Box display={{ initial: 'block', lg: 'none' }}>
      <Card asChild className={CARD_FLUSH}>
        <section aria-label="Bills">
          {view.occurrences.map((occurrence, index) => (
            <Flex
              key={occurrence.uuid}
              direction="column"
              gap="1"
              px="4"
              py="14px"
              className={cx(index < view.occurrences.length - 1 && 'border-b border-[var(--hairline-soft)]')}
            >
              <Flex justify="between" align="baseline" gap="3">
                <Text as="div" size="2">
                  <BillName occurrence={occurrence} />
                </Text>
                <Text size="2" weight="bold" className="whitespace-nowrap">
                  <Money amount={occurrence.expected} />
                </Text>
              </Flex>
              <Flex justify="between" align="center" gap="3">
                <Text color="gray" className="note-text">
                  Due {shortDate(occurrence.due_date, view.month)}
                </Text>
                <BillStatusDot status={occurrence.status} />
              </Flex>
              <Flex justify="between" align="center" gap="3" pt="1">
                <Payment occurrence={occurrence} month={view.month} actions={actions} />
                <Flex flexShrink="0" pr="1">
                  <MoreMenu occurrence={occurrence} month={view.month} actions={actions} />
                </Flex>
              </Flex>
            </Flex>
          ))}
        </section>
      </Card>
    </Box>
  </>
);

/** The month's three figures, each with what it counts. */
const Totals: React.FC<{ view: BillMonthView }> = ({ view }) => {
  const counted = view.occurrences.filter((occurrence) => occurrence.status !== 'skipped');
  const skipped = view.occurrences.length - counted.length;
  const paid = counted.filter((occurrence) => occurrence.status === 'paid').length;
  const partly = counted.filter((occurrence) => occurrence.status === 'partly_paid').length;
  const overdue = counted.filter((occurrence) => occurrence.status === 'overdue').length;
  const unpaid = counted.length - paid;
  return (
    <StatBand surface="card" label={`Bills in ${formatCalendarMonth(view.month)}`}>
      <Stat
        label="Expected"
        value={<Money amount={view.totals.expected} />}
        note={skipped > 0 ? `${plural(counted.length, 'bill', 'bills')}, ${skipped} skipped` : plural(counted.length, 'bill', 'bills')}
      />
      <Stat
        label="Paid"
        value={<Money amount={view.totals.paid} />}
        {...(view.totals.paid > 0 ? { tone: 'green' as const } : {})}
        note={partly > 0 ? `${plural(paid, 'bill', 'bills')}, ${partly} partly paid` : paid > 0 ? plural(paid, 'bill', 'bills') : 'None yet'}
      />
      <Stat
        label="Still to pay"
        value={<Money amount={view.totals.remaining} />}
        note={overdue > 0 ? `${overdue} overdue` : unpaid > 0 ? plural(unpaid, 'bill', 'bills') : 'Nothing left to pay'}
        {...(overdue > 0 ? { noteTone: 'red' as const } : {})}
      />
    </StatBand>
  );
};

/** Bill payments that pay no due date, a row each with a way to say which one it pays. */
const UnplacedPayments: React.FC<{
  title: string;
  description: string;
  payments: readonly UnplacedBillPayment[];
  month: string;
  onAssign: (payment: UnplacedBillPayment) => void;
}> = ({ title, description, payments, month, onAssign }) =>
  payments.length === 0 ? null : (
    <SectionCard title={title} description={description}>
      {payments.map((payment, index) => (
        <Flex
          key={payment.transaction_uuid}
          justify="between"
          align="center"
          gap="3"
          wrap="wrap"
          px="20px"
          py="14px"
          className={cx(index < payments.length - 1 && 'border-b border-[var(--hairline-soft)]')}
        >
          <Flex direction="column" minWidth="0">
            <Text size="2" weight="medium">
              {payment.bill.name}
            </Text>
            <Text color="gray" className="note-text">
              {shortDate(payment.date, month)} · {ledgerMoney(payment.amount)}
              {payment.description ? ` · ${payment.description}` : ''}
            </Text>
          </Flex>
          <Button
            size="2"
            variant="soft"
            color="gray"
            className={ASSIGN_BUTTON}
            aria-label={`Assign the ${shortDate(payment.date, month)} ${payment.bill.name} payment`}
            onClick={() => onAssign(payment)}
          >
            Assign
          </Button>
        </Flex>
      ))}
    </SectionCard>
  );

/** One month of bills: its totals, its due dates, and the bill payments no due date took. */
const BillMonth: React.FC<{ month: string }> = ({ month }) => {
  const view = useBillMonthQuery(month);
  const unlink = useUnlinkBillPaymentMutation();
  const resolve = useResolveBillOccurrenceMutation();
  const [dialog, setDialog] = useState<Dialog>(null);

  const actions: RowActions = {
    link: (occurrence) => setDialog({ kind: 'link', occurrence }),
    paid: (occurrence) => setDialog({ kind: 'paid', occurrence }),
    skip: (occurrence) => setDialog({ kind: 'skip', occurrence }),
    undo: async (occurrence) => {
      try {
        await resolve.mutateAsync({ occurrenceUuid: occurrence.uuid, body: { resolution: null } });
        toast.success(occurrence.resolution === billResolution.enum.skipped ? 'No longer skipped' : 'No longer marked paid by hand');
      } catch {
        toast.error('Couldn’t undo that');
      }
    },
    unlink: async (occurrence, transactionUuid) => {
      try {
        await unlink.mutateAsync({ occurrenceUuid: occurrence.uuid, transactionUuid });
        toast.success(`Unlinked from ${occurrence.bill.name}`);
      } catch {
        toast.error('Couldn’t unlink that payment');
      }
    },
  };

  if (view.isPending) return <PageLoader label="Loading bills…" />;
  if (view.isError) {
    return (
      <Flex direction="column" gap="3">
        <Notice tone="danger">Couldn’t load the bills. Try again in a moment.</Notice>
        <Flex>
          <Button size="2" variant="soft" color="gray" onClick={() => void view.refetch()} loading={view.isFetching}>
            Try again
          </Button>
        </Flex>
      </Flex>
    );
  }

  const data = view.data;
  // A loan's payment once its month's is made is extra, all of it off the balance; before that it may be the month's own.
  const paidBills = new Set(data.occurrences.filter((occurrence) => occurrence.status === 'paid').map((occurrence) => occurrence.bill.uuid));
  const isExtra = (payment: UnplacedBillPayment) => payment.bill.loan !== null && paidBills.has(payment.bill.uuid);
  return (
    <>
      {data.occurrences.length === 0 ? (
        <EmptyState
          title={`No bills due in ${formatCalendarMonth(month)}`}
          description={
            <>
              Bills are budget items marked as bills, with an amount, how often they’re due, and a due date.
              {month < data.today.slice(0, 7) && ' Months before bill tracking started have no due dates.'}
            </>
          }
        />
      ) : (
        <>
          <Totals view={data} />
          <BillList view={data} actions={actions} />
        </>
      )}

      <UnplacedPayments
        title="Extra principal"
        description="Paid toward a loan on top of the month’s payment, so all of it comes off what is owed."
        payments={data.unplaced.filter(isExtra)}
        month={month}
        onAssign={(payment) => setDialog({ kind: 'place', payment })}
      />
      <UnplacedPayments
        title="Payments without a due date"
        description="Paid more than 10 days from any due date of their bill. Assign each to the due date it pays."
        payments={data.unplaced.filter((payment) => !isExtra(payment))}
        month={month}
        onAssign={(payment) => setDialog({ kind: 'place', payment })}
      />

      <LinkPaymentDialog occurrence={dialog?.kind === 'link' ? dialog.occurrence : null} onClose={() => setDialog(null)} />
      <MarkPaidDialog occurrence={dialog?.kind === 'paid' ? dialog.occurrence : null} onClose={() => setDialog(null)} today={data.today} />
      <SkipDialog occurrence={dialog?.kind === 'skip' ? dialog.occurrence : null} onClose={() => setDialog(null)} />
      <PlacePaymentDialog payment={dialog?.kind === 'place' ? dialog.payment : null} onClose={() => setDialog(null)} />
    </>
  );
};

/** The coming months' expected bills, fetched when the page opens them. */
const Forecast: React.FC<{ shownMonth: string; monthHref: (month: string) => string }> = ({ shownMonth, monthHref }) => {
  const forecast = useBillForecastQuery(12);
  if (forecast.isPending) return <PageLoader label="Loading the forecast…" minHeight="12rem" />;
  if (forecast.isError) return <Notice tone="danger">Couldn’t load the forecast. Try again in a moment.</Notice>;
  return <BillForecast months={forecast.data} shownMonth={shownMonth} monthHref={monthHref} />;
};

/**
 * Bills: what is due in a month and whether it is paid. The month is the selected budget
 * period's, which the header's stepper steps. A month no budget period covers is still a page
 * of bills: `?month=YYYY-MM` shows it (the address this page has always had), and the links at
 * the foot walk to the months the stepper doesn't list.
 */
const BillsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const periods = useBudgetPeriodsQuery();
  const budgetPeriods = periods.data ?? EMPTY_LIST;
  const { currentPeriod, isCurrentMonth } = useBudgetPeriodSelection(budgetPeriods);
  const forecastId = useId();

  const periodMonth = currentPeriod ? periodKey(currentPeriod) : null;
  const asked = searchParams.get('month');
  const askedMonth = asked && billMonth.safeParse(asked).success ? asked : null;
  // This month is the household's (the server's app_today()), not the browser's: it decides the
  // month asked for before any answer carries the server's day.
  const thisMonth = useHouseholdToday().today.slice(0, 7);
  const month = askedMonth ?? periodMonth ?? thisMonth;
  const hasPeriod = (key: string) => budgetPeriods.some((period) => periodKey(period) === key);
  const askedHasPeriod = askedMonth !== null && hasPeriod(askedMonth);
  /** The month shown is one the header's stepper can't reach. */
  const offPeriod = askedMonth !== null && !periods.isPending && !askedHasPeriod;
  const showsForecast = searchParams.get('forecast') === '1';

  // A month that has a budget period is that period: select it, so the header's stepper shows
  // the month the page does, and the address names it the way every period page's does.
  useEffect(() => {
    if (!askedMonth || !askedHasPeriod) return;
    const params = new URLSearchParams(searchParams);
    params.delete('month');
    params.set('period', askedMonth);
    setSearchParams(params, { replace: true });
    writeStored('session', SELECTED_PERIOD_STORAGE_KEY, askedMonth);
  }, [askedMonth, askedHasPeriod, searchParams, setSearchParams]);

  // A month without one stays in the address beside the selected period, which the stepper
  // still shows. Stepping it asks for that period's bills: let go of the month.
  const periodWhenAsked = useRef<string | null>(null);
  useEffect(() => {
    if (!askedMonth || !periodMonth) {
      periodWhenAsked.current = null;
    } else if (periodWhenAsked.current === null) {
      periodWhenAsked.current = periodMonth;
    } else if (periodWhenAsked.current !== periodMonth) {
      periodWhenAsked.current = null;
      const params = new URLSearchParams(searchParams);
      params.delete('month');
      setSearchParams(params, { replace: true });
    }
  }, [askedMonth, periodMonth, searchParams, setSearchParams]);

  /** This page showing `next`: the month in the address; the selected period stays as it is. */
  const monthHref = (next: string) => {
    const params = new URLSearchParams(searchParams);
    params.set('month', next);
    params.delete('forecast');
    return `?${params.toString()}`;
  };
  const backToPeriodHref = () => {
    const params = new URLSearchParams(searchParams);
    params.delete('month');
    return `?${params.toString()}`;
  };
  const toggleForecast = () => {
    const params = new URLSearchParams(searchParams);
    if (showsForecast) params.delete('forecast');
    else params.set('forecast', '1');
    setSearchParams(params, { replace: true });
  };

  const monthName = formatCalendarMonth(month);
  const isThisMonth = askedMonth ? askedMonth === thisMonth : isCurrentMonth;
  const earlier = shiftMonth(month, -1);
  const later = shiftMonth(month, 1);
  // The months beside this one that the stepper doesn't lead to. Month names a request would refuse aren't offered.
  const offerEarlier = !periods.isPending && (offPeriod || !hasPeriod(earlier)) && billMonth.safeParse(earlier).success;
  const offerLater = !periods.isPending && (offPeriod || !hasPeriod(later)) && billMonth.safeParse(later).success;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', periods.isPending && !askedMonth ? null : monthName)}
        title="Bills"
        subtitle={isThisMonth ? 'What’s due this month, and whether it’s paid.' : `What’s due in ${monthName}, and whether it’s paid.`}
        actions={
          <Button size="3" asChild>
            <RouterLink to="/budget-items/add?kind=bill&returnTo=/bills">Add bill</RouterLink>
          </Button>
        }
      />
      {periods.isPending && !askedMonth ? (
        <PageLoader label="Loading bills…" />
      ) : (
        <PageStack roomy>
          {offPeriod && currentPeriod && (
            <Notice tone="neutral" title={`${monthName} has no budget period`}>
              The header’s stepper lists budget periods, so it still shows {periodLabel(currentPeriod)}.{' '}
              <Link asChild underline="always">
                <RouterLink to={backToPeriodHref()} replace>
                  Back to {periodLabel(currentPeriod)}
                </RouterLink>
              </Link>
            </Notice>
          )}

          <BillMonth key={month} month={month} />

          <Flex align="center" justify="between" gap="4" wrap="wrap" px="1">
            <Button variant="ghost" aria-expanded={showsForecast} aria-controls={forecastId} onClick={toggleForecast}>
              Next 12 months
              <ChevronDown size={14} aria-hidden="true" className={cx('transition-transform', showsForecast && 'rotate-180')} />
            </Button>
            {(offerEarlier || offerLater) && (
              <Flex align="center" gap="5" wrap="wrap">
                {offerEarlier && (
                  <Button asChild variant="ghost" color="gray">
                    <RouterLink to={monthHref(earlier)} aria-label={`Bills in ${formatCalendarMonth(earlier)}`}>
                      <ChevronLeft size={14} aria-hidden="true" />
                      {formatCalendarMonth(earlier)}
                    </RouterLink>
                  </Button>
                )}
                {offerLater && (
                  <Button asChild variant="ghost" color="gray">
                    <RouterLink to={monthHref(later)} aria-label={`Bills in ${formatCalendarMonth(later)}`}>
                      {formatCalendarMonth(later)}
                      <ChevronRight size={14} aria-hidden="true" />
                    </RouterLink>
                  </Button>
                )}
              </Flex>
            )}
          </Flex>
          <Box id={forecastId} hidden={!showsForecast}>
            {showsForecast && <Forecast shownMonth={month} monthHref={monthHref} />}
          </Box>
        </PageStack>
      )}
    </PageContainer>
  );
};

export default BillsPage;
