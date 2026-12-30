import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Flex, IconButton, Link, Text, VisuallyHidden } from '@radix-ui/themes';
import { Bot, Check, Flag, FolderOpen, Lock, MessageSquare, Split, UserPlus } from 'lucide-react';
import { CATEGORY_PATH_SEPARATOR, type TransactionTag } from '@nuggets/shared';
import type { Transaction, User as UserType } from '../../services/api';
import { chosenColourProps, chosenTintStyle } from '../../utils/textColor';
import { personInitials, personName } from '../../utils/personName';
import { DateUtils } from '../../utils/dateUtils';
import { Money } from '../LedgerMoneyFormat';
import { Dot } from '../StatusDot';
import { SMALL_TEXT, cx } from '../templateStyles';
import { conversationPath } from '../chat/chatDisplay';
import {
  closedPeriodLockWords,
  isFlagged,
  isIncomeAmount,
  isLockedByClosedPeriod,
  isReviewed,
  payeeOf,
  reviewActionWords,
  rowLabel,
  shortDate,
  shortTypeLabel,
  statusDotTone,
  statusLabel,
  tagIconComponent,
  typeLabel,
  type TransactionChatMark,
} from './transactionRows';

/**
 * The transaction table's cells, shared by its desktop rows and its phone rows. Icons carry
 * their words for a screen reader (and a tooltip).
 */

/**
 * The review circle's three looks: an empty ring to review, the accent's tint with a check once
 * reviewed (the button then has no colour of its own, so the accent is the theme's), red when
 * flagged. Important, over the brand's secondary button, which is what a soft button is.
 */
const REVIEW_RING = {
  open: 'shadow-[inset_0_0_0_1.5px_var(--gray-8)]!',
  reviewed: 'bg-[var(--accent-3)]! shadow-[inset_0_0_0_1.5px_var(--accent-9)]! text-[var(--gray-12)]!',
  flagged: 'shadow-[inset_0_0_0_1.5px_var(--red-9)]!',
} as const;

/**
 * The review circle: one click marks the transaction reviewed, another takes it back. It
 * says the review status too (reviewed, flagged, or waiting), in its name and tooltip. On a
 * row a closed budget period locks it only shows the status: disabled, and it says why.
 */
export const ReviewToggle: React.FC<{ transaction: Transaction; onToggle: (transaction: Transaction) => void }> = ({
  transaction,
  onToggle,
}) => {
  const reviewed = isReviewed(transaction);
  const flagged = isFlagged(transaction);
  const words = reviewActionWords(transaction);
  const locked = isLockedByClosedPeriod(transaction);
  return (
    <IconButton
      type="button"
      variant="soft"
      {...(reviewed ? {} : { color: flagged ? ('red' as const) : ('gray' as const) })}
      radius="full"
      size="1"
      title={words}
      aria-label={`${words}: ${rowLabel(transaction)}`}
      aria-pressed={reviewed}
      disabled={locked}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(transaction);
      }}
      className={cx(
        'shrink-0 [--base-button-height:calc(26px*var(--scaling))]',
        reviewed ? REVIEW_RING.reviewed : flagged ? REVIEW_RING.flagged : REVIEW_RING.open,
        locked && 'opacity-60',
      )}
      data-review={reviewed ? 'reviewed' : flagged ? 'flagged' : 'open'}
    >
      {reviewed ? <Check size={14} strokeWidth={3} aria-hidden="true" /> : flagged ? <Flag size={12} aria-hidden="true" /> : null}
    </IconButton>
  );
};

const INITIALS_SIZE = { '1': '24px', '2': '28px' } as const;

/** A person's initials on their colour, in a circle. */
export const PersonInitials: React.FC<{
  user: UserType;
  title?: string | undefined;
  size?: '1' | '2';
  children?: React.ReactNode;
}> = ({ user, title, size = '1', children }) => (
  <Flex
    as="span"
    display="inline-flex"
    align="center"
    justify="center"
    flexShrink="0"
    title={title}
    width={INITIALS_SIZE[size]}
    height={INITIALS_SIZE[size]}
    {...chosenColourProps(user.default_color, 'gray', 'rounded-full text-[11px] font-bold')}
  >
    {children}
  </Flex>
);

/** Who the transaction is assigned to: their initials, named in full for a screen reader; a dash for nobody. */
export const Assignee: React.FC<{ user: UserType | null }> = ({ user }) =>
  user ? (
    <PersonInitials user={user} title={personName(user)} size="2">
      <span aria-hidden="true">{personInitials(user)}</span>
      <VisuallyHidden>Assigned to {personName(user)}</VisuallyHidden>
    </PersonInitials>
  ) : (
    <Flex
      as="span"
      display="inline-flex"
      align="center"
      justify="center"
      flexShrink="0"
      width={INITIALS_SIZE['2']}
      height={INITIALS_SIZE['2']}
      title="Unassigned"
      className="rounded-full bg-[var(--gray-4)] text-[var(--gray-11)]"
    >
      <span aria-hidden="true">—</span>
      <VisuallyHidden>Unassigned</VisuallyHidden>
    </Flex>
  );

/** The transaction's type as the gray pill (8px at its sides, as the design's), a long one by its short word (its label in the tooltip). */
export const TypeBadge: React.FC<{ type: Transaction['type'] }> = ({ type }) => (
  <Badge color="gray" variant="soft" size="1" title={typeLabel(type)} className="px-[calc(8px*var(--scaling))]!">
    {shortTypeLabel(type)}
  </Badge>
);

/**
 * The transaction's budget item, and under it the budget period it counts in. A split
 * parent's items are on its splits, so it has none of its own: it says "Split" rather than
 * "Uncategorized".
 */
export const BudgetItemLabel: React.FC<{ transaction: Transaction; periodName: string | null; inline?: boolean }> = ({
  transaction,
  periodName,
  inline = false,
}) => {
  const item = transaction.is_split_parent ? (
    <Flex as="span" display="inline-flex" align="center" gap="1">
      <Split size={13} aria-hidden="true" />
      Split
    </Flex>
  ) : (
    transaction.budget_item_name || 'Uncategorized'
  );
  const muted = !transaction.is_split_parent && !transaction.budget_item_name;
  if (inline) {
    return (
      <Text as="span" truncate {...(muted ? { color: 'gray' as const } : {})} className={SMALL_TEXT}>
        {item}
        {periodName && <Text color="gray"> · {periodName}</Text>}
      </Text>
    );
  }
  return (
    <Flex direction="column" minWidth="0">
      <Text as="span" size="2" truncate {...(muted ? { color: 'gray' as const } : {})}>
        {item}
      </Text>
      {periodName && (
        <Text as="span" size="1" color="gray" truncate>
          {periodName}
        </Text>
      )}
    </Flex>
  );
};

/**
 * The transaction's category (a person's, a rule's or its budget item's), by its path: on a
 * desktop row its own name over the categories above it; on a phone row (`inline`) the whole
 * path after a folder. Nothing for none, or for a split parent (its splits have theirs).
 */
export const CategoryLabel: React.FC<{ transaction: Transaction; inline?: boolean }> = ({ transaction, inline = false }) => {
  const path = transaction.is_split_parent ? null : (transaction.category_name ?? null);
  if (!path) return inline ? null : <EmptyMark />;
  const names = path.split(CATEGORY_PATH_SEPARATOR);
  const own = names[names.length - 1] ?? path;
  const above = names.slice(0, -1).join(CATEGORY_PATH_SEPARATOR);
  if (inline) {
    return (
      <Flex as="span" display="inline-flex" align="center" gap="1" minWidth="0">
        <FolderOpen aria-hidden size={12} className="shrink-0 text-[var(--gray-10)]" />
        <Text as="span" color="gray" truncate className={SMALL_TEXT}>
          <VisuallyHidden>Category: </VisuallyHidden>
          {path}
        </Text>
      </Flex>
    );
  }
  return (
    <Flex direction="column" minWidth="0" title={path}>
      <Text as="span" size="2" truncate>
        {own}
      </Text>
      {above && (
        <Text as="span" size="1" color="gray" truncate>
          {above}
        </Text>
      )}
    </Flex>
  );
};

/** The 22px square a tag, a note or an action sits in, in the tags column. */
const CHIP = 'rounded-[var(--radius-2)]';
const CHIP_SIZE = '22px';
const CHIP_BUTTON = 'shrink-0 [--base-button-height:calc(22px*var(--scaling))]';

/** The transaction's tags as their icons on a tint of their colours, named for a screen reader. */
export const TagIcons: React.FC<{ tags: TransactionTag[] | null | undefined }> = ({ tags }) => (
  <>
    {(tags ?? []).map((tag, index) => {
      const IconComponent = tagIconComponent(tag);
      return (
        <Flex
          as="span"
          display="inline-flex"
          key={tag.id}
          align="center"
          justify="center"
          flexShrink="0"
          width={CHIP_SIZE}
          height={CHIP_SIZE}
          title={tag.name}
          className={cx(CHIP, !tag.color && 'bg-[var(--accent-3)] text-[var(--accent-11)]')}
          style={chosenTintStyle(tag.color)}
        >
          <IconComponent size={14} aria-hidden="true" />
          <VisuallyHidden>{index > 0 ? `, ${tag.name}` : tag.name}</VisuallyHidden>
        </Flex>
      );
    })}
  </>
);

/** The open conversations about the transaction: a link to the latest one. */
export const ChatChip: React.FC<{ transaction: Transaction; chat: TransactionChatMark }> = ({ transaction, chat }) => {
  const words = `${chat.count === 1 ? 'An open conversation' : `${chat.count} open conversations`}${chat.fromAgent ? ' with an agent' : ''}`;
  return (
    <IconButton asChild variant="soft" color="amber" size="1" className={CHIP_BUTTON}>
      <RouterLink to={conversationPath(chat.conversationUuid)} title={words} aria-label={`${words} about ${rowLabel(transaction)}`}>
        {chat.fromAgent ? <Bot size={14} aria-hidden="true" /> : <MessageSquare size={14} aria-hidden="true" />}
      </RouterLink>
    </IconButton>
  );
};

/**
 * A closed budget period locks the row: a small padlock, with the reason in its tooltip and
 * for a screen reader. `label` adds the word "Closed" (the phone rows, where it stands in for
 * "Mark reviewed"). Nothing for a row that isn't locked.
 */
export const LockMark: React.FC<{ transaction: Transaction; label?: boolean }> = ({ transaction, label = false }) => {
  const words = closedPeriodLockWords(transaction);
  if (words === null) return null;
  return (
    <Flex
      as="span"
      display="inline-flex"
      align="center"
      justify="center"
      gap="1"
      flexShrink="0"
      title={words}
      {...(label ? { px: '2' } : { width: CHIP_SIZE })}
      height={CHIP_SIZE}
      className={cx(CHIP, 'bg-[var(--gray-3)] text-[var(--gray-11)]')}
      data-locked=""
    >
      <Lock size={13} aria-hidden="true" />
      {label && (
        <Text as="span" aria-hidden="true" className={SMALL_TEXT}>
          Closed
        </Text>
      )}
      <VisuallyHidden>{words}</VisuallyHidden>
    </Flex>
  );
};

/** Nobody has this one yet: the button that opens "Assign to". */
export const AssignChip: React.FC<{ transaction: Transaction; onAssign: (opener: HTMLElement) => void }> = ({ transaction, onAssign }) => (
  <IconButton
    type="button"
    variant="soft"
    color="blue"
    size="1"
    title="Assign to a family member"
    aria-label={`Assign ${rowLabel(transaction)} to a family member`}
    aria-haspopup="dialog"
    onClick={(event) => {
      event.stopPropagation();
      onAssign(event.currentTarget);
    }}
    className={CHIP_BUTTON}
  >
    <UserPlus size={14} aria-hidden="true" />
  </IconButton>
);

/**
 * A row's date: the month and day (the year too, for another year's), with the whole date in
 * its tooltip and for a screen reader.
 */
export const RowDate: React.FC<{ date: string }> = ({ date }) => (
  <Text as="span" title={DateUtils.formatDateUS(date)}>
    <span aria-hidden="true">{shortDate(date)}</span>
    <VisuallyHidden>{DateUtils.formatDateUS(date)}</VisuallyHidden>
  </Text>
);

/** A dash for a cell with nothing in it. */
export const EmptyMark: React.FC = () => (
  <Text as="span" aria-hidden="true" className="text-[var(--gray-8)]">
    —
  </Text>
);

/**
 * The transaction's tags by name, each with its icon on a tint of its colour, as the table's
 * tag squares are (the phone rows).
 */
export const TagBadges: React.FC<{ tags: TransactionTag[] }> = ({ tags }) => (
  <>
    {tags.map((tag) => {
      const IconComponent = tagIconComponent(tag);
      return (
        <Badge key={tag.id} variant="soft" size="1" style={chosenTintStyle(tag.color)}>
          <IconComponent size={12} aria-hidden="true" />
          {tag.name}
        </Badge>
      );
    })}
  </>
);

/** The bank's status as a dot and its label: green once cleared or reconciled, amber while pending. */
export const StatusBadge: React.FC<{ status: Transaction['status'] }> = ({ status }) => (
  <Flex as="span" display="inline-flex" align="center" gap="6px" data-status-tone={statusDotTone(status)}>
    <Dot tone={statusDotTone(status)} />
    <Text as="span" className={cx(SMALL_TEXT, 'whitespace-nowrap')}>
      {statusLabel(status)}
    </Text>
  </Flex>
);

/**
 * The amount, pre-signed: money out in red parentheses, income in green with a plus, anything
 * else coming in (a transfer's other side, an adjustment) in ink.
 */
export const AmountText: React.FC<{ transaction: Transaction; className?: string }> = ({ transaction, className }) => {
  const income = isIncomeAmount(transaction);
  return (
    <Money
      amount={transaction.amount}
      tone={income ? 'signed' : 'negative'}
      {...(income ? { plusSign: true } : {})}
      {...(className ? { className } : {})}
    />
  );
};

/**
 * The payee as the row's name: a link to the transaction's page, in ink on paper and on navy
 * alike (gray 12), underlined under the pointer. A name too long for its column is cut short,
 * and whole in its tooltip.
 */
export const PayeeLink: React.FC<{ transaction: Transaction; to: string }> = ({ transaction, to }) => {
  const payee = payeeOf(transaction) || 'No description';
  return (
    <Link asChild size="2" weight="medium" color="gray" highContrast underline="hover" truncate className="decoration-[var(--gray-8)] underline-offset-[3px]">
      <RouterLink to={to} title={payee}>
        {payee}
      </RouterLink>
    </Link>
  );
};

/**
 * On a split's part listed as a row of its own (Tasks), the charge it is a part of, a link to it:
 * "Part of Amazon, $74.48". Nothing on any other row.
 */
export const SplitOfLink: React.FC<{ transaction: Transaction; hrefFor: (transaction: { uuid: string }) => string }> = ({ transaction, hrefFor }) => {
  const parent = transaction.split_of;
  if (!parent) return null;
  return (
    <Text as="span" color="gray" truncate className={SMALL_TEXT}>
      Part of{' '}
      <Link asChild color="gray" underline="always">
        <RouterLink to={hrefFor(parent)}>
          {payeeOf(parent) || 'a split transaction'}, <Money amount={Math.abs(parent.amount)} />
        </RouterLink>
      </Link>
    </Text>
  );
};
