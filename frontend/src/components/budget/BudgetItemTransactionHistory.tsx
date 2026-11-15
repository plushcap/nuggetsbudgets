import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Flex, IconButton, Table, Text } from '@radix-ui/themes';
import type { Transaction } from '../../services/api';
import { calendarMonthKey, formatCalendarDate, formatCalendarMonth } from '../../utils/dateUtils';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../TableCard';
import EmptyState from '../EmptyState';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import { Money } from '../LedgerMoneyFormat';
import { CapsLabel } from '../Eyebrow';
import { SMALL_TEXT } from '../templateStyles';

/**
 * Transaction-history sidebar shared by the budget-item edit pages (Income, Expense
 * and Bill). A small table of one page of the item's transactions grouped by month, newest
 * first; the page comes from the server (useBudgetItemTransactionsPage). Pulled out of EditIncomePage/EditExpensePage,
 * which carried near-identical copies; the bill page's own widget
 * went too.
 */
export interface BudgetItemTransactionHistoryProps {
  /** One page of the item's transactions, newest first. */
  transactions: Transaction[];
  /** All of the item's transactions, across pages. */
  total: number;
  /** The page shown, from 1. */
  page: number;
  onPageChange: (page: number) => void;
  loading: boolean;
  /** Why the transactions couldn't be loaded, shown in place of the list. */
  error?: string | null;
  /** Empty-state copy (differs by kind, e.g. income vs expense). */
  emptyStateDescription: string;
  /** Page size (the page asked of the server holds this many). */
  recordsPerPage?: number;
  /** Fallback label when a transaction has no merchant/description. */
  fallbackMerchantName?: string;
}


/** Merchant display, in priority order, falling back to a kind-specific label. */
const merchantLabel = (tx: Transaction, fallback: string): string => {
  if (tx.merchant_name && tx.merchant_name.trim()) return tx.merchant_name;
  if (tx.synced_name && tx.synced_name.trim()) return tx.synced_name;
  if (tx.import_description && tx.import_description.trim()) return tx.import_description;
  if (tx.description && tx.description.trim()) return tx.description;
  return fallback;
};

// transaction_date is a calendar day ('YYYY-MM-DD' or 'YYYY-MM-DDT…'); its month heads the group.
const formatTxDate = (raw: string): string =>
  formatCalendarDate(raw, 'en-US', { month: 'short', day: 'numeric' });

const monthLabel = (monthKey: string): string =>
  formatCalendarMonth(monthKey, 'en-US', { year: 'numeric', month: 'long' });

const BudgetItemTransactionHistory: React.FC<BudgetItemTransactionHistoryProps> = ({
  transactions,
  total,
  page,
  onPageChange,
  loading,
  error = null,
  emptyStateDescription,
  recordsPerPage = 20,
  fallbackMerchantName = 'Unknown Merchant',
}) => {
  const totalPages = Math.ceil(total / recordsPerPage);

  // Group the current page's transactions by 'YYYY-MM' month, newest month first.
  const groupedByMonth = transactions.reduce<Record<string, Transaction[]>>((groups, tx) => {
    const key = calendarMonthKey(tx.transaction_date) ?? '';
    (groups[key] ||= []).push(tx);
    return groups;
  }, {});
  const sortedGroups = Object.entries(groupedByMonth).sort(([a], [b]) => b.localeCompare(a));

  // Where a transaction's page returns to: this editor, as it is now.
  const returnTo = encodeURIComponent(window.location.pathname + window.location.search);

  const instead = error ? (
    <Flex direction="column" p="4">
      <Notice tone="danger">{error}</Notice>
    </Flex>
  ) : loading ? (
    <PageLoader label="Loading transactions…" minHeight="9rem" size={28} />
  ) : total === 0 ? (
    <EmptyState bare compact level={3} title="No transactions yet" description={emptyStateDescription} />
  ) : undefined;

  const pager = totalPages > 1 && !error && !loading ? (
    <Flex align="center" justify="between" gap="3">
      <Text color="gray" className={SMALL_TEXT}>
        {((page - 1) * recordsPerPage) + 1}–{Math.min(page * recordsPerPage, total)} of {total}
      </Text>
      <Flex align="center" gap="3">
        <IconButton
          type="button"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page === 1}
          variant="ghost"
          color="gray"
          size="2"
          aria-label="Previous page"
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </IconButton>
        <Text weight="medium" className={SMALL_TEXT}>Page {page} of {totalPages}</Text>
        <IconButton
          type="button"
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          disabled={page === totalPages}
          variant="ghost"
          color="gray"
          size="2"
          aria-label="Next page"
        >
          <ChevronRight size={16} aria-hidden="true" />
        </IconButton>
      </Flex>
    </Flex>
  ) : undefined;

  return (
    <TableCard
      title="History"
      {...(error || loading ? {} : { note: `${total} transaction${total === 1 ? '' : 's'}` })}
      minWidth="0"
      {...(instead ? { empty: instead } : {})}
      {...(pager ? { footer: pager } : {})}
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Transaction</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Amount</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {sortedGroups.map(([month, monthTransactions]) => (
          <React.Fragment key={month}>
            <Table.Row>
              <Table.Cell colSpan={3} className="bg-[var(--surface-subtle)]">
                <CapsLabel>{monthLabel(month)}</CapsLabel>
              </Table.Cell>
            </Table.Row>
            {monthTransactions.map((transaction) => (
              <TableRow key={transaction.id}>
                <Table.Cell className="whitespace-nowrap text-[var(--gray-11)]">{formatTxDate(transaction.transaction_date)}</Table.Cell>
                <Table.RowHeaderCell maxWidth="0px" width="100%">
                  <Flex direction="column" minWidth="0">
                    <Text truncate>
                      <RowLink
                        to={`/transactions/${transaction.uuid}?edit=true&returnTo=${returnTo}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Edit transaction (opens in new tab)"
                      >
                        {merchantLabel(transaction, fallbackMerchantName)}
                      </RowLink>
                    </Text>
                    {transaction.account_name && (
                      <Text truncate color="gray" weight="regular" className={SMALL_TEXT}>
                        {transaction.account_name}
                      </Text>
                    )}
                  </Flex>
                </Table.RowHeaderCell>
                <MoneyCell>
                  <Money amount={transaction.amount} tone="signed" plusSign />
                </MoneyCell>
              </TableRow>
            ))}
          </React.Fragment>
        ))}
      </Table.Body>
    </TableCard>
  );
};

export default BudgetItemTransactionHistory;
