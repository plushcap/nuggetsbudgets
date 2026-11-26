import React from 'react';
import { Checkbox, Flex, Table, VisuallyHidden } from '@radix-ui/themes';
import { Check } from 'lucide-react';
import type { Transaction } from '../../services/api';
import { cx } from '../templateStyles';
import type { TransactionRowViewProps } from './transactionRows';
import TransactionTableRow from './TransactionTableRow';

interface TransactionTableDesktopProps
  extends Omit<TransactionRowViewProps, 'transaction' | 'selected'> {
  transactions: Transaction[];
  selectedTransactions: ReadonlySet<string>;
  onSelectAll?: (() => void) | undefined;
  /** A row's right-click menu. */
  menuFor: (transaction: Transaction) => React.ReactNode;
  /** Whether a footer follows the table inside its card (the last row then keeps its divider). */
  hasFooter?: boolean;
}

/**
 * The table's look inside its card: the design's 12px between columns and 16px at the card's
 * edges, a row 67px high (two lines, 13px above and below, and its divider), the headings in a
 * 41px tinted bar (10px above and below a 20px line, and its hairline). Below its narrowest
 * width it scrolls sideways inside the card.
 */
const TABLE = cx(
  '[--table-cell-padding:calc(13px*var(--scaling))_calc(6px*var(--scaling))] [--table-cell-min-height:calc(67px*var(--scaling))]',
  '[&_thead]:[--table-row-background-color:var(--surface-subtle)]',
  '[&_thead]:[--table-cell-min-height:calc(41px*var(--scaling))] [&_thead]:[--table-cell-padding:calc(10px*var(--scaling))_calc(6px*var(--scaling))]',
  '[&_tr>*:first-child]:pl-[var(--space-4)] [&_tr>*:last-child]:pr-[var(--space-4)]',
  // The card's own width decides the columns (COLUMN, FIT), not the window's: the table also sits beside a detail page's side panel.
  '@container',
);

/**
 * How the table fits its card. With room for every column (940px; 1040px with a balance) it
 * shows them all. In a narrower card (a small laptop, a tablet on its side) it leaves out the
 * Type, Category and Status columns rather than push the amount off the edge: all three are on
 * the transaction's page, and the type is a filter. Narrower than that table (752px; 852px with a
 * balance) the list shows its phone rows instead (RadixTransactionTable).
 */
const FIT = {
  plain: {
    table: '[&_table]:min-w-[752px] @min-[940px]:[&_table]:min-w-[940px]',
    optional: '@max-[940px]:hidden',
  },
  balance: {
    table: '[&_table]:min-w-[852px] @min-[1040px]:[&_table]:min-w-[1040px]',
    optional: '@max-[1040px]:hidden',
  },
} as const;

/**
 * The narrow columns' widths where the card has the room (1040px and wider): the design's
 * grid (20, 28, 56, 84, 68, 30, 80, 100 and 60px, with the 12px between columns), so the
 * columns stand in the same place from one page of rows to the next. A cell with more in it
 * (a third tag, a long amount) still grows, and in a narrower card each column takes only what
 * its content needs.
 */
const COLUMN = {
  select: '@min-[1040px]:min-w-[calc(42px*var(--scaling))]',
  review: '@min-[1040px]:min-w-[calc(40px*var(--scaling))]',
  date: '@min-[1040px]:min-w-[calc(68px*var(--scaling))]',
  type: '@min-[1040px]:min-w-[calc(96px*var(--scaling))]',
  tags: '@min-[1040px]:min-w-[calc(80px*var(--scaling))]',
  by: '@min-[1040px]:min-w-[calc(42px*var(--scaling))]',
  status: '@min-[1040px]:min-w-[calc(92px*var(--scaling))]',
  amount: '@min-[1040px]:min-w-[calc(112px*var(--scaling))]',
  actions: '@min-[1040px]:min-w-[calc(82px*var(--scaling))]',
} as const;

/** The transaction table on a desktop: one row a transaction, its columns as the page asks. */
const TransactionTableDesktop: React.FC<TransactionTableDesktopProps> = ({
  transactions,
  selectedTransactions,
  onSelectAll,
  menuFor,
  hasFooter = false,
  ...rowProps
}) => {
  const selectedHere = transactions.filter((transaction) => selectedTransactions.has(transaction.uuid)).length;
  const allSelected = transactions.length > 0 && selectedHere === transactions.length;
  const fit = FIT[rowProps.showBalance ? 'balance' : 'plain'];
  return (
    <Table.Root
      variant="ghost"
      size="2"
      className={cx(TABLE, fit.table, !hasFooter && '[&_tbody>tr:last-child]:[--table-row-box-shadow:none]')}
    >
      <Table.Header>
        <Table.Row align="center">
          {rowProps.showCheckboxes && (
            <Table.ColumnHeaderCell width="1%" className={COLUMN.select}>
              <Flex align="center">
                <Checkbox
                  aria-label="Select all transactions"
                  checked={allSelected ? true : selectedHere > 0 ? 'indeterminate' : false}
                  onCheckedChange={onSelectAll}
                />
              </Flex>
            </Table.ColumnHeaderCell>
          )}
          <Table.ColumnHeaderCell width="1%" justify="center" className={COLUMN.review}>
            <Check size={12} strokeWidth={3} aria-hidden="true" />
            <VisuallyHidden>Reviewed</VisuallyHidden>
          </Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="1%" className={COLUMN.date}>Date</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="40%">Description</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="1%" className={cx(COLUMN.type, fit.optional)}>Type</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="32%">Budget item</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="28%" className={fit.optional}>Category</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="1%" className={COLUMN.tags}>Tags</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="1%" className={COLUMN.by}>By</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="1%" className={cx(COLUMN.status, fit.optional)}>Status</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell width="1%" justify="end" className={COLUMN.amount}>
            Amount
          </Table.ColumnHeaderCell>
          {rowProps.showBalance && (
            <Table.ColumnHeaderCell width="1%" justify="end" className={COLUMN.amount}>
              Balance
            </Table.ColumnHeaderCell>
          )}
          <Table.ColumnHeaderCell width="1%" justify="end" className={COLUMN.actions}>
            <VisuallyHidden>Actions</VisuallyHidden>
          </Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>

      <Table.Body>
        {transactions.map((transaction) => (
          <TransactionTableRow
            key={transaction.id}
            {...rowProps}
            transaction={transaction}
            selected={selectedTransactions.has(transaction.uuid)}
            menu={menuFor(transaction)}
            optional={fit.optional}
          />
        ))}
      </Table.Body>
    </Table.Root>
  );
};

export default TransactionTableDesktop;
