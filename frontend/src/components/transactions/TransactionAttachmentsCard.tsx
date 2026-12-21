import React from 'react';
import type { TransactionWithSplits } from '@nuggets/shared';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { Attachment } from '../../services/api';
import RecordDocumentsCard from '../attachments/RecordDocumentsCard';

/** The files a transaction takes, by extension. */
const ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'];

interface TransactionAttachmentsCardProps {
  transaction: TransactionWithSplits;
  /** Its attachments, which the page asks for alongside the transaction. */
  attachments: Attachment[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
}

/**
 * The side card for a transaction's receipts and documents: filed in Receipts unless another
 * folder is chosen, added from Documents, opened, taken off it or deleted.
 */
export const TransactionAttachmentsCard: React.FC<TransactionAttachmentsCardProps> = ({ transaction, attachments, confirmAsync }) => (
  <RecordDocumentsCard
    kind="transaction"
    recordUuid={transaction.uuid}
    title="Attachments"
    description="Drop a receipt or photo here."
    attachments={attachments}
    allowedExtensions={ALLOWED_EXTENSIONS}
    confirmAsync={confirmAsync}
  />
);
