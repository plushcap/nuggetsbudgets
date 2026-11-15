import React from 'react';
import { Box, IconButton, Text } from '@radix-ui/themes';
import { MoreHorizontal, Pencil } from 'lucide-react';
import type { BudgetItem, Transaction } from '../../services/api';
import { useTransactionQuickActions } from '../../hooks/useTransactionQuickActions';
import { useTransactionActionsSheet } from '../../hooks/useTransactionActionsSheet';
import { useTransactionTableReferenceData } from '../../hooks/useTransactionTableReferenceData';
import { useOpenTransactionEdit } from '../../hooks/useOpenTransactionEdit';
import TransactionActionsDialog from '../transactions/TransactionActionsDialog';
import { payeeOf, rowLabel } from '../transactions/transactionRows';
import { formatCalendarDate, todayLocal } from '../../utils/dateUtils';
import { EMPTY_LIST } from '../../utils/emptyList';

/**
 * What a budget item's and a merchant's pages share: their slim transaction rows (date, name,
 * one fact, amount) with the transaction table's own quick actions behind a button, and the
 * small pieces their charts are drawn with.
 */

const NO_PERIODS: never[] = [];
const NO_USERS: never[] = [];

export interface TransactionRowActions {
  /** Opens the transaction for editing; Back returns to this page. */
  edit: (transaction: Transaction) => void;
  /** Opens the quick-actions sheet for a row; `opener` takes the focus back when it closes. */
  openActions: (transaction: Transaction, opener?: HTMLElement | null) => void;
  /** The sheet itself: render it once on the page. */
  dialog: React.ReactNode;
}

/**
 * The transaction table's quick actions (review, budget period, budget item, assignee, tags)
 * for a page that draws its own rows: the same sheet `RadixTransactionTable` opens from a row's
 * "Quick actions" button. The mutations refresh every list derived from transactions;
 * `onUpdated` is for a page whose rows come from a query they don't reach.
 */
export function useTransactionRowActions(options: { budgetItems?: BudgetItem[]; onUpdated?: () => void } = {}): TransactionRowActions {
  const edit = useOpenTransactionEdit();
  const { budgetPeriods, users, budgetItems, allTags, activeTags } = useTransactionTableReferenceData({
    budgetPeriods: NO_PERIODS,
    users: NO_USERS,
    budgetItems: options.budgetItems ?? (EMPTY_LIST as BudgetItem[]),
  });
  const actions = useTransactionQuickActions({ budgetPeriods, budgetItems, users, tags: allTags }, options.onUpdated);
  const sheet = useTransactionActionsSheet(actions);
  return {
    edit,
    openActions: sheet.openFor,
    dialog: (
      <TransactionActionsDialog
        sheet={sheet}
        actions={actions}
        budgetPeriods={budgetPeriods}
        budgetItems={budgetItems}
        users={users}
        tags={activeTags}
        onEdit={edit}
      />
    ),
  };
}

/** A row's two buttons: edit the transaction, and open its quick actions. */
export const TransactionRowButtons: React.FC<{ transaction: Transaction; actions: TransactionRowActions }> = ({ transaction, actions }) => (
  <>
    <IconButton
      variant="ghost"
      color="gray"
      size="1"
      title="Edit transaction"
      aria-label={`Edit ${rowLabel(transaction)}`}
      onClick={() => actions.edit(transaction)}
      // A phone has the row's link and the sheet's Edit: the room goes to the amount.
      className="max-sm:hidden"
    >
      <Pencil size={15} aria-hidden="true" />
    </IconButton>
    <IconButton
      variant="ghost"
      color="gray"
      size="1"
      title="Quick actions"
      aria-label={`Quick actions for ${rowLabel(transaction)}`}
      aria-haspopup="dialog"
      onClick={(event) => actions.openActions(transaction, event.currentTarget)}
    >
      <MoreHorizontal size={16} aria-hidden="true" />
    </IconButton>
  </>
);

/** Who or what a transaction row is: the merchant's name, else the bank's description. */
export const transactionName = (transaction: Transaction): string => payeeOf(transaction) || 'No description';

/** A calendar day as a row shows it: "Nov 12", with the year when it isn't this one. */
export function rowDay(day: string, today: string = todayLocal()): string {
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return formatCalendarDate(day, 'en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** A chart's tooltip: the figure in bold over what it is. */
export const ChartTooltip: React.FC<{ value: React.ReactNode; label?: React.ReactNode }> = ({ value, label }) => (
  <Box px="3" py="2" className="rounded-[var(--radius-3)] border border-[var(--hairline)] bg-[var(--color-panel-solid)] shadow-[var(--shadow-3)]">
    <Text as="div" size="2" weight="bold" className="whitespace-nowrap">
      {value}
    </Text>
    {label !== undefined && (
      <Text as="div" color="gray" className="note-text whitespace-nowrap">
        {label}
      </Text>
    )}
  </Box>
);

/** A column a phone leaves out: its fact moves under the row's name. */
export const WIDE_ONLY = 'max-sm:hidden';

/** What only a phone shows: the facts of the columns it leaves out. */
export const PHONE_ONLY = 'sm:hidden';

/**
 * A slim table's cell padding: a phone halves the space between columns, and the first and
 * last cells keep the card's own inset.
 */
export const CELL = { pl: { initial: '2', xs: '4' }, pr: { initial: '2', xs: '4' } } as const;
export const FIRST_CELL = { pl: '4', pr: { initial: '2', xs: '4' } } as const;
export const LAST_CELL = { pl: { initial: '2', xs: '4' }, pr: '4' } as const;
