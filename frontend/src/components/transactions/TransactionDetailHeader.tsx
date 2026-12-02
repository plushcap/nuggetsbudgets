import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Badge, Button, Flex, IconButton } from '@radix-ui/themes';
import { TRANSACTION_STATUS_LABELS, transactionReviewStatus, vocabularyLabel, type TransactionWithSplits } from '@nuggets/shared';
import { eyebrowText } from '../Eyebrow';
import { ledgerMoney } from '../LedgerMoneyFormat';
import PageHeader from '../PageHeader';
import { DateUtils } from '../../utils/dateUtils';
import { useAccountNumbers } from '../../hooks/useAccountNumbers';
import { withAccountNumber } from '../../utils/accountNumber';

/** Where the arrows lead: the pages of the transactions before and after this one in its list; null at an end, or until they are known. */
export interface TransactionNeighbourLinks {
  previous: string | null;
  next: string | null;
}

/** One arrow: a link to the neighbour's page, or a disabled button where the list ends. */
const NeighbourArrow: React.FC<{ to: string | null; label: string; children: React.ReactNode }> = ({ to, label, children }) =>
  to === null ? (
    <IconButton size="3" variant="soft" color="gray" disabled aria-label={label}>
      {children}
    </IconButton>
  ) : (
    <IconButton asChild size="3" variant="soft" color="gray" aria-label={label} title={label}>
      <RouterLink to={to}>{children}</RouterLink>
    </IconButton>
  );

interface TransactionDetailHeaderProps {
  transaction: TransactionWithSplits;
  isEditing: boolean;
  saving: boolean;
  onBack: () => void;
  onToggleApproval: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** Start splitting it; left out for a transaction that is split already or can't be (a side of a transfer). */
  onSplit?: (() => void) | undefined;
  /** It is filed under a closed budget period: its review status and the transaction itself stay (no Mark reviewed, no Delete). */
  locked?: boolean;
  /** Previous and next in the list the page was opened from; no arrows without a list. */
  neighbours?: TransactionNeighbourLinks | undefined;
}

/** Who the money went to or came from: the merchant, else what the bank or the person wrote. */
const payeeOf = (transaction: TransactionWithSplits): string =>
  transaction.merchant_name || transaction.description || 'Transaction';

/**
 * The page's header: who and how much as the title (its one <h1>), the day, account and status
 * under it, and the record's actions, led by the arrows to the previous and the next
 * transaction of the list it was opened from. Mark reviewed is here, not a field to save; while the
 * fields are edited, Delete, Cancel and Save changes are with the form, and Split stays.
 */
export const TransactionDetailHeader: React.FC<TransactionDetailHeaderProps> = ({
  transaction,
  isEditing,
  saving,
  onBack,
  onToggleApproval,
  onEdit,
  onDelete,
  onSplit,
  locked = false,
  neighbours,
}) => {
  const reviewed = transaction.review_status === transactionReviewStatus.enum.reviewed;
  const numbers = useAccountNumbers();
  return (
    <PageHeader
      eyebrow="Ledger · Transaction"
      title={`${payeeOf(transaction)} · ${ledgerMoney(transaction.amount)}`}
      subtitle={eyebrowText(
        DateUtils.formatForDisplay(transaction.transaction_date),
        transaction.account_name && withAccountNumber(transaction.account_name, numbers.get(transaction.account_uuid ?? '')),
        vocabularyLabel(TRANSACTION_STATUS_LABELS, transaction.status),
      )}
      {...(transaction.is_split_parent ? { badge: <Badge color="gray">Split</Badge> } : {})}
      onBack={onBack}
      actions={
        <>
          {neighbours && (
            <Flex asChild gap="1">
              <nav aria-label="Transactions in the list">
                <NeighbourArrow to={neighbours.previous} label="Previous transaction">
                  <ChevronLeft size={18} aria-hidden="true" />
                </NeighbourArrow>
                <NeighbourArrow to={neighbours.next} label="Next transaction">
                  <ChevronRight size={18} aria-hidden="true" />
                </NeighbourArrow>
              </nav>
            </Flex>
          )}
          {locked ? null : reviewed ? (
            <Button size="3" variant="soft" color="gray" onClick={onToggleApproval} disabled={saving}>
              Mark not reviewed
            </Button>
          ) : (
            <Button size="3" variant="soft" color="gold" onClick={onToggleApproval} disabled={saving}>
              Mark reviewed
            </Button>
          )}
          {onSplit && (
            <Button size="3" variant="soft" color="gray" onClick={onSplit} disabled={saving}>
              Split
            </Button>
          )}
          {!isEditing && (
            <>
              {!locked && (
                <Button size="3" variant="soft" color="gray" onClick={onDelete} disabled={saving}>
                  Delete
                </Button>
              )}
              <Button size="3" onClick={onEdit}>
                Edit
              </Button>
            </>
          )}
        </>
      }
    />
  );
};
