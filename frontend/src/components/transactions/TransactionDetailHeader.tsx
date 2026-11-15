import React from 'react';
import { Badge, Button } from '@radix-ui/themes';
import { TRANSACTION_STATUS_LABELS, transactionReviewStatus, vocabularyLabel, type TransactionWithSplits } from '@nuggets/shared';
import { eyebrowText } from '../Eyebrow';
import { ledgerMoney } from '../LedgerMoneyFormat';
import PageHeader from '../PageHeader';
import { DateUtils } from '../../utils/dateUtils';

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
}

/** Who the money went to or came from: the merchant, else what the bank or the person wrote. */
const payeeOf = (transaction: TransactionWithSplits): string =>
  transaction.merchant_name || transaction.description || 'Transaction';

/**
 * The page's header: who and how much as the title (its one <h1>), the day, account and status
 * under it, and the record's actions. Mark reviewed is here, not a field to save; while the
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
}) => {
  const reviewed = transaction.review_status === transactionReviewStatus.enum.reviewed;
  return (
    <PageHeader
      eyebrow="Ledger · Transaction"
      title={`${payeeOf(transaction)} · ${ledgerMoney(transaction.amount)}`}
      subtitle={eyebrowText(
        DateUtils.formatForDisplay(transaction.transaction_date),
        transaction.account_name,
        vocabularyLabel(TRANSACTION_STATUS_LABELS, transaction.status),
      )}
      {...(transaction.is_split_parent ? { badge: <Badge color="gray">Split</Badge> } : {})}
      onBack={onBack}
      actions={
        <>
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
