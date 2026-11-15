import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Box, Button, Flex, Table, Text } from '@radix-ui/themes';
import type { BillForecastMonth } from '@nuggets/shared';
import SectionCard from '../SectionCard';
import StatusDot from '../StatusDot';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { MoneyCell, MoneyHeaderCell } from '../TableCard';
import { BAR_FILL } from '../displayTones';
import { cx } from '../templateStyles';
import { formatCalendarDate, formatCalendarMonth } from '../../utils/dateUtils';

const shortMonth = (month: string) => formatCalendarMonth(month, 'en-US', { month: 'short', year: '2-digit' });

const basisWords = { expected: 'Expected', paid: 'Paid', skipped: 'Skipped' } as const;

type ForecastItem = BillForecastMonth['items'][number];

const shortDay = (day: string) => formatCalendarDate(day, 'en-US', { month: 'short', day: 'numeric' });

/** What a month's figure for a bill rests on: its expected amount, a payment made, or a skip. */
const Basis: React.FC<{ item: ForecastItem }> = ({ item }) => (
  <StatusDot tone={item.basis === 'paid' ? 'green' : 'gray'}>{basisWords[item.basis]}</StatusDot>
);

const BillName: React.FC<{ item: ForecastItem }> = ({ item }) => (
  <>
    <Text weight="medium">{item.bill.name}</Text>
    {item.bill.varies && <Text color="gray" className="note-text"> · varies</Text>}
  </>
);

interface BillForecastProps {
  months: BillForecastMonth[];
  /** The month the page shows ('YYYY-MM'): the opened month offers a link to any other. */
  shownMonth?: string;
  /** Where a month's own page is; without it the opened month has no link. */
  monthHref?: (month: string) => string;
}

/**
 * Expected bill spending for each of the coming months: a bar per month, and
 * the bills behind a month when it's opened.
 */
const BillForecast: React.FC<BillForecastProps> = ({ months, shownMonth, monthHref }) => {
  const [open, setOpen] = useState<string | null>(null);
  const highest = Math.max(1, ...months.map((m) => m.total));
  const opened = months.find((m) => m.month === open);

  return (
    <SectionCard
      label="Expected bill spending"
      description={`The next ${months.length} months. Bills that vary use their last 3 payments. Choose a month to see its bills.`}
      padded
    >
      <Flex direction="column" gap="5">
        <Box overflowX="auto">
          <Flex align="end" style={{ minWidth: `${months.length * 64}px` }} role="list" aria-label="Expected bill spending by month">
            {months.map((m, index) => {
              const chosen = open === m.month || (!open && index === 0);
              return (
                <Flex key={m.month} direction="column" align="center" gap="6px" flexGrow="1" flexBasis="0" minWidth="0" role="listitem">
                  {/* The bars stand on one hairline: each column draws its stretch of it. */}
                  <Flex direction="column" align="center" justify="end" gap="1" width="100%" height="180px" px="3px" className="border-b border-[var(--hairline)]">
                    <Text size="1" color="gray" className="tabular-nums whitespace-nowrap">{ledgerMoney(m.total)}</Text>
                    <Button
                      variant="ghost"
                      color="gray"
                      onClick={() => setOpen(open === m.month ? null : m.month)}
                      aria-pressed={open === m.month}
                      aria-label={`${formatCalendarMonth(m.month)}: ${ledgerMoney(m.total)} in ${m.items.length} ${m.items.length === 1 ? 'bill' : 'bills'}`}
                      style={{ width: '100%', height: `${Math.max(4, (m.total / highest) * 140)}px`, padding: 0, margin: 0 }}
                    >
                      <Box width="100%" height="100%" className={cx('rounded-t-[2px]', chosen ? BAR_FILL.gold : BAR_FILL.ink)} />
                    </Button>
                  </Flex>
                  <Text size="1" weight={chosen ? 'bold' : 'regular'} {...(chosen ? {} : { color: 'gray' as const })} className="whitespace-nowrap">
                    {shortMonth(m.month)}
                  </Text>
                </Flex>
              );
            })}
          </Flex>
        </Box>

        {opened && (
          <Flex direction="column" gap="3">
            <Flex align="center" justify="between" gap="3" wrap="wrap">
              <Text size="2" weight="bold">{formatCalendarMonth(opened.month)}: {ledgerMoney(opened.total)}</Text>
              {monthHref && opened.month !== shownMonth && (
                <Button asChild size="2" variant="soft" color="gray">
                  <Link to={monthHref(opened.month)}>Open {formatCalendarMonth(opened.month)}</Link>
                </Button>
              )}
            </Flex>
            {opened.items.length === 0 ? (
              <Text size="2" color="gray">No bills are due this month.</Text>
            ) : (
              <>
                {/* Four columns from the `sm` breakpoint; under it, the page's own phone rows. */}
                <Box display={{ initial: 'none', sm: 'block' }}>
                  <Table.Root size="1" variant="surface">
                    <Table.Header>
                      <Table.Row>
                        <Table.ColumnHeaderCell>Bill</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>Due</Table.ColumnHeaderCell>
                        <MoneyHeaderCell>Amount</MoneyHeaderCell>
                        <Table.ColumnHeaderCell className="whitespace-nowrap">Based on</Table.ColumnHeaderCell>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {opened.items.map((item) => (
                        <Table.Row key={`${item.bill.uuid}-${item.due_date}`} align="center">
                          <Table.RowHeaderCell>
                            <BillName item={item} />
                          </Table.RowHeaderCell>
                          <Table.Cell className="whitespace-nowrap">
                            <Text color="gray">{shortDay(item.due_date)}</Text>
                          </Table.Cell>
                          <MoneyCell><Money amount={item.amount} /></MoneyCell>
                          <Table.Cell className="whitespace-nowrap">
                            <Basis item={item} />
                          </Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table.Root>
                </Box>
                <Box display={{ initial: 'block', sm: 'none' }} className="border-t border-[var(--hairline-soft)]">
                  {opened.items.map((item) => (
                    <Flex key={`${item.bill.uuid}-${item.due_date}`} direction="column" gap="1" py="3" className="border-b border-[var(--hairline-soft)]">
                      <Flex justify="between" align="baseline" gap="3">
                        <Text as="div" size="2">
                          <BillName item={item} />
                        </Text>
                        <Text size="2" weight="bold" className="whitespace-nowrap">
                          <Money amount={item.amount} />
                        </Text>
                      </Flex>
                      <Flex justify="between" align="center" gap="3">
                        <Text color="gray" className="note-text">Due {shortDay(item.due_date)}</Text>
                        <Basis item={item} />
                      </Flex>
                    </Flex>
                  ))}
                </Box>
              </>
            )}
          </Flex>
        )}
      </Flex>
    </SectionCard>
  );
};

export default BillForecast;
