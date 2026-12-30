import { Tag as TagIcon } from 'lucide-react';
import type { Account, BudgetPeriod, Transaction, User } from '../../services/api';
import { DateUtils, calendarDatePart, formatCalendarDate, formatCalendarMonth, todayLocal, MEDIUM_DATE, MONTH_DAY } from '../../utils/dateUtils';
import { periodKey } from '../../utils/budgetPeriods';
import { getIconByName, type IconComponent } from '../../utils/iconCatalog';
import { TRANSACTION_STATUS_LABELS, TRANSACTION_TYPE_LABELS, transactionReviewStatus, transactionStatus, transactionType, vocabularyLabel } from '@nuggets/shared';
import type { StatusTone } from '../displayTones';

/**
 * What the transaction table shows in its columns, worked out from a transaction and the
 * ledger's lists, for the desktop rows, the mobile cards and the quick-actions sheet alike.
 */

/** Who or what the row is: the merchant's name, else the bank's description. */
export const payeeOf = (transaction: Pick<Transaction, 'merchant_name' | 'description'>): string | null => transaction.merchant_name || transaction.description;

/** Which transaction a row's controls act on, for their names ("Corner store, 10/20/2026"). */
export const rowLabel = (transaction: Transaction): string =>
  `${payeeOf(transaction)}, ${DateUtils.formatDateUS(transaction.transaction_date)}`;

/** The accessible name of a row's selection checkbox: the payee the row shows, and its date. */
export const selectLabel = (transaction: Transaction): string => `Select ${rowLabel(transaction)}`;

/**
 * Whether the bank has the transaction: green once it is cleared or reconciled, gray while it's
 * pending or a value from before today's list (the database's lower-case values, compared as
 * they are, and shown with their label).
 */
export const statusBadgeColor = (status: Transaction['status']): 'green' | 'gray' =>
  status === transactionStatus.enum.cleared || status === transactionStatus.enum.reconciled ? 'green' : 'gray';

/** A status dot's tone: green once the bank has it, amber while it's pending, gray for a value from before today's list. */
export const statusDotTone = (status: Transaction['status']): StatusTone =>
  status === transactionStatus.enum.pending ? 'amber' : statusBadgeColor(status);

/** The bank's status in its label ("Cleared"); a value from before today's list as it is. */
export const statusLabel = (status: Transaction['status']): string => vocabularyLabel(TRANSACTION_STATUS_LABELS, status);

/**
 * The types the type column words its own way: the two whose labels are too long for it, by
 * the word it shows, and a savings move in sentence case, as the rest of the app says it.
 */
const SHORT_TYPE_LABELS: Record<string, string> = {
  [transactionType.enum['balance adjustment']]: 'Adjustment',
  [transactionType.enum['starting balance']]: 'Starting',
  [transactionType.enum['savings move']]: 'Savings move',
};

/** A transaction's type in its label ("Expense", "Balance Adjustment"); a value from before today's list as it is. */
export const typeLabel = (type: Transaction['type']): string => vocabularyLabel(TRANSACTION_TYPE_LABELS, type);

/** The type as the table's badge shows it: its label, or a shorter word for the two long ones. */
export const shortTypeLabel = (type: Transaction['type']): string => SHORT_TYPE_LABELS[type] ?? typeLabel(type);

/**
 * A row's date as the table shows it: "Nov 13", with the year for a day of another year
 * ("Nov 13, 2025"). `today` is the browser's day unless given.
 */
export const shortDate = (date: string, today: string = todayLocal()): string => {
  const day = calendarDatePart(date);
  if (!day) return date;
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return formatCalendarDate(day, 'en-US', sameYear ? MONTH_DAY : MEDIUM_DATE);
};

/** Whether the transaction has been reviewed. */
export const isReviewed = (transaction: Transaction): boolean => transaction.review_status === transactionReviewStatus.enum.reviewed;

/** Whether the transaction is flagged for another look. */
export const isFlagged = (transaction: Transaction): boolean => transaction.review_status === transactionReviewStatus.enum.flagged;

/**
 * The closed budget period that locks the row, by name, or null: the list's own word
 * (`closed_period_name`, the server's answer to "would a change be refused"), never worked
 * out here. A locked row keeps its amount, date, budget and review status until an admin
 * reopens the period; its notes, tags, attachments and assignee still change.
 */
export const closedPeriodNameOf = (transaction: Transaction): string | null => transaction.closed_period_name || null;

/** Whether a closed budget period locks the row. */
export const isLockedByClosedPeriod = (transaction: Transaction): boolean => closedPeriodNameOf(transaction) !== null;

/** Why a locked row's review circle and financial quick actions are off, for a tooltip and a screen reader; null for a row that isn't locked. */
export const closedPeriodLockWords = (transaction: Transaction): string | null => {
  const period = closedPeriodNameOf(transaction);
  return period === null ? null : `${period} is closed: the amount, date, budget and review status stay as they are`;
};

/** What a click on the review circle does, for its name and tooltip; on a locked row, its status and why it stays. */
export const reviewActionWords = (transaction: Transaction): string => {
  const period = closedPeriodNameOf(transaction);
  if (period !== null) return `${reviewStatusWords(transaction)}. ${period} is closed`;
  return isReviewed(transaction) ? 'Reviewed. Mark as not reviewed' : `${reviewStatusWords(transaction)}. Mark reviewed`;
};

const REVIEW_STATUS_WORDS: Record<string, string> = { reviewed: 'Reviewed', flagged: 'Flagged' };

/** How a review status reads at a glance: done, asked about, or still to do. */
export const REVIEW_TONE: Record<string, StatusTone> = {
  [transactionReviewStatus.enum.reviewed]: 'green',
  [transactionReviewStatus.enum.flagged]: 'red',
  [transactionReviewStatus.enum['needs review']]: 'amber',
};

/** The review status in words, for a screen reader and a tooltip. */
export const reviewStatusWords = (transaction: Pick<Transaction, 'review_status'>): string =>
  REVIEW_STATUS_WORDS[transaction.review_status] ?? 'Needs review';

/** Whether the amount is money coming in as income: the one amount shown green, with a plus. */
export const isIncomeAmount = (transaction: Transaction): boolean =>
  transaction.type === transactionType.enum.income && transaction.amount > 0;

/**
 * The periods the quick actions offer: the three latest a transaction can be filed under (not
 * archived, not closed), newest first (the list is oldest first).
 */
export const latestBudgetPeriods = (budgetPeriods: BudgetPeriod[]): BudgetPeriod[] =>
  budgetPeriods.filter((period) => !period.archived_at && !period.closed_at).slice(-3).reverse();

/** A tag's chosen icon, or the plain tag icon. */
export const tagIconComponent = (tag: { icon?: string | null | undefined }): IconComponent =>
  getIconByName(tag.icon || 'Tag')?.component || TagIcon;

/** What a desktop row and a mobile card take: one transaction, and how the table shows it. */
export interface TransactionRowViewProps {
  transaction: Transaction;
  lookups: TransactionRowLookups;
  showCheckboxes: boolean;
  showAccount: boolean;
  showBalance: boolean;
  selected: boolean;
  onSelect?: ((uuid: string) => void) | undefined;
  /** Opens the transaction (the page's onTransactionClick). */
  onEdit: (transaction: Transaction) => void;
  /** Marks it reviewed, or not reviewed again (the review circle). */
  onToggleReviewed: (transaction: Transaction) => void;
  /** Where the row's name leads: the transaction's own page, coming back here. */
  hrefFor: (transaction: { uuid: string }) => string;
  /** The open conversations that link to the transaction, when the page knows them. */
  chatFor: (transaction: Transaction) => TransactionChatMark | null;
  /**
   * Opens the quick-actions sheet for it; `opener` (the button clicked) takes the focus back
   * when it closes. Safari doesn't focus a clicked button, so the focused element won't do.
   * `menu` opens it on one of its lists (the row's Assign button: 'assignUser').
   */
  onOpenActions: (transaction: Transaction, opener?: HTMLElement | null, menu?: 'main' | 'assignUser') => void;
}

/** The open conversations a transaction is linked in, as a row marks them: how many, whether an agent wrote in one, and the latest. */
export interface TransactionChatMark {
  count: number;
  fromAgent: boolean;
  conversationUuid: string;
}

export interface TransactionRowLookups {
  /** The person the transaction is assigned to, if they're in the list. */
  assignedUser: (transaction: Transaction) => User | null;
  /** The name of the transaction's budget period, if it has one in the list. */
  budgetPeriodName: (transaction: Transaction) => string | null;
  /** That period as a row's second line shows it ("Nov 2026"); its name when the list doesn't say its month. */
  budgetPeriodShortName: (transaction: Transaction) => string | null;
  /** The account's name: the one the list sent, else the account's from the list. */
  accountName: (transaction: Transaction) => string | null;
  /** The running balance the server worked out (the account page's), or 0 without one. */
  runningBalance: (transaction: Transaction) => number;
}

/** The lookups a row makes in the ledger's people, periods and accounts. */
export function transactionRowLookups({
  users,
  budgetPeriods,
  accounts,
  showBalance,
}: {
  users: User[];
  budgetPeriods: BudgetPeriod[];
  accounts: Account[];
  showBalance: boolean;
}): TransactionRowLookups {
  return {
    assignedUser: (transaction) =>
      (transaction.assigned_to && users.find((u) => u.id === transaction.assigned_to)) || null,
    budgetPeriodName: (transaction) =>
      (transaction.budget_period_id && budgetPeriods.find((p) => p.id === transaction.budget_period_id)?.name) || null,
    budgetPeriodShortName: (transaction) => {
      if (!transaction.budget_period_id) return null;
      const period = budgetPeriods.find((p) => p.id === transaction.budget_period_id);
      if (!period) return transaction.budget_period_name ?? null;
      return Number.isFinite(period.year) && Number.isFinite(period.month_number) ? formatCalendarMonth(periodKey(period), 'en-US', { month: 'short', year: 'numeric' }) : period.name;
    },
    accountName: (transaction) => {
      if (transaction.account_name) return transaction.account_name;
      if (!transaction.account_id) return null;
      return accounts.find((a) => a.id === transaction.account_id)?.name || null;
    },
    runningBalance: (transaction) => (showBalance ? (transaction.running_account_balance ?? 0) : 0),
  };
}
