import React from 'react';
import { Flex, Table, Text } from '@radix-ui/themes';
import { budgetEventTransactionType, type BudgetEventType } from '@nuggets/shared';
import type { BudgetEventHistory } from '../../services/api';
import { formatInstantDate } from '../../utils/dateUtils';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import PageLoader from '../PageLoader';
import { Money } from '../LedgerMoneyFormat';
import { CapsLabel } from '../Eyebrow';
import { SMALL_TEXT } from '../templateStyles';

/** The periods shown, newest first, and the events shown in each. */
const PERIODS_SHOWN = 3;
const EVENTS_PER_PERIOD = 5;

/** What each kind of budget event is called. */
const EVENT_WORDS: Record<BudgetEventType, string> = {
  budget_update: 'Budget change',
  starting_balance: 'Starting balance',
  transfer: 'Transfer',
};

interface BudgetChangeHistoryProps {
  /** The item's budget events, newest first (GET /budgets/events). */
  events: readonly BudgetEventHistory[];
  loading: boolean;
  /** What the empty card says ("No budget changes for this bill yet"). */
  emptyText: string;
}

/**
 * A budget item's recent budget events beside its edit form: each change to its budget, each
 * transfer in or out and its starting balance, by period. The log is appended to and never
 * edited, so this is what happened; an amount added or moved in is a plus, one removed or
 * moved out a minus.
 */
const BudgetChangeHistory: React.FC<BudgetChangeHistoryProps> = ({ events, loading, emptyText }) => {
  const byPeriod = events.reduce<Record<string, BudgetEventHistory[]>>((groups, event) => {
    (groups[event.periodName || 'No period'] ||= []).push(event);
    return groups;
  }, {});
  const periods = Object.entries(byPeriod).slice(0, PERIODS_SHOWN);

  const instead = loading ? (
    <PageLoader label="Loading budget changes…" minHeight="9rem" size={28} />
  ) : events.length === 0 ? (
    <EmptyState bare compact level={3} title="No budget changes yet" description={emptyText} />
  ) : undefined;

  return (
    <TableCard title="Budget changes" minWidth="0" {...(instead ? { empty: instead } : {})}>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Event</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Amount</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {periods.map(([periodName, periodEvents]) => (
          <React.Fragment key={periodName}>
            <Table.Row>
              <Table.Cell colSpan={3} className="bg-[var(--surface-subtle)]">
                <CapsLabel>{periodName}</CapsLabel>
              </Table.Cell>
            </Table.Row>
            {periodEvents.slice(0, EVENTS_PER_PERIOD).map((event) => {
              const added = event.transactionType === budgetEventTransactionType.enum.add || event.transactionType === budgetEventTransactionType.enum.move_in;
              const amount = Math.abs(Number(event.amount) || 0);
              return (
                <TableRow key={event.eventId}>
                  <Table.Cell className="whitespace-nowrap text-[var(--gray-11)]">
                    {formatInstantDate(event.timestamp, 'en-US', { month: 'short', day: 'numeric' })}
                  </Table.Cell>
                  <Table.RowHeaderCell maxWidth="0px" width="100%">
                    <Flex direction="column" minWidth="0">
                      <Text truncate weight="medium">{EVENT_WORDS[event.eventType as BudgetEventType] ?? event.eventType}</Text>
                      <Text truncate color="gray" weight="regular" className={SMALL_TEXT} title={event.description ?? undefined}>
                        {[event.description, event.userName].filter(Boolean).join(' · ')}
                      </Text>
                    </Flex>
                  </Table.RowHeaderCell>
                  <MoneyCell>
                    <Money amount={added ? amount : -amount} tone="signed" plusSign />
                  </MoneyCell>
                </TableRow>
              );
            })}
          </React.Fragment>
        ))}
      </Table.Body>
    </TableCard>
  );
};

export default BudgetChangeHistory;
