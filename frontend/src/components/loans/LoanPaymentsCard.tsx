import React, { useState } from 'react';
import { Button, Table, Text } from '@radix-ui/themes';
import { plural, type Loan } from '@nuggets/shared';
import { useLoanPaymentsQuery } from '../../hooks/queries';
import EmptyState from '../EmptyState';
import PageLoader from '../PageLoader';
import { Money } from '../LedgerMoneyFormat';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../TableCard';
import { mediumDate } from '../../utils/dateUtils';

const SHOWN = 12;
/** The most the route gives. */
const MOST = 600;

/** A part of a payment; a dash where what was owed that day isn't known, or the part is nothing. */
const Part: React.FC<{ amount: number | null }> = ({ amount }) => (amount ? <Money amount={amount} /> : <>—</>);

/** The payments filed under the loan's bill, each split into what the loan's rate says it paid. */
const LoanPaymentsCard: React.FC<{ loan: Loan }> = ({ loan }) => {
  const [limit, setLimit] = useState(SHOWN);
  const { data, isPending, isError, refetch, isFetching } = useLoanPaymentsQuery(loan.uuid, limit);
  const escrow = loan.escrow_amount > 0;
  const empty = isPending ? (
    <PageLoader minHeight="8rem" label="Loading payments…" />
  ) : isError ? (
    <EmptyState
      bare
      compact
      level={3}
      title="The payments didn’t load"
      action={
        <Button size="2" variant="soft" color="gray" onClick={() => void refetch()} loading={isFetching}>
          Try again
        </Button>
      }
    />
  ) : data.payments.length === 0 ? (
    <EmptyState
      bare
      compact
      level={3}
      title="No payments yet"
      description={loan.bill ? `Transactions filed under ${loan.bill.name} show here, split into interest and principal.` : 'Give the loan a bill, and the transactions filed under it show here.'}
    />
  ) : undefined;
  return (
    <TableCard
      title="Payments"
      description="Split by the loan’s rate. Your lender’s own split can differ by a little."
      minWidth="680px"
      {...(empty ? { empty } : {})}
      {...(data && data.total > data.payments.length && limit < MOST
        ? {
            footer: (
              <Button size="2" variant="soft" color="gray" loading={isFetching} onClick={() => setLimit(MOST)}>
                Show all {plural(Math.min(data.total, MOST), 'payment', 'payments')}
              </Button>
            ),
          }
        : {})}
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Payment</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Amount</MoneyHeaderCell>
          <MoneyHeaderCell>Principal</MoneyHeaderCell>
          <MoneyHeaderCell>Interest</MoneyHeaderCell>
          {escrow && <MoneyHeaderCell>Escrow</MoneyHeaderCell>}
          <MoneyHeaderCell>Extra</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {data?.payments.map((payment) => (
          <TableRow key={payment.transaction_uuid}>
            <Table.Cell className="whitespace-nowrap">{mediumDate(payment.date)}</Table.Cell>
            <Table.RowHeaderCell maxWidth="0px" width="35%">
              <Text as="div" truncate>
                <RowLink to={`/transactions/${payment.transaction_uuid}`}>{payment.description ?? 'Payment'}</RowLink>
              </Text>
            </Table.RowHeaderCell>
            <MoneyCell>
              <Money amount={payment.amount} />
            </MoneyCell>
            <Table.Cell justify="end"><Part amount={payment.principal} /></Table.Cell>
            <Table.Cell justify="end"><Part amount={payment.interest} /></Table.Cell>
            {escrow && <Table.Cell justify="end"><Part amount={payment.escrow} /></Table.Cell>}
            <Table.Cell justify="end"><Part amount={payment.extra} /></Table.Cell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

export default LoanPaymentsCard;
