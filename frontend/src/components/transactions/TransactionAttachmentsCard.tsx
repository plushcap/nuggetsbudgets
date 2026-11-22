import React from 'react';
import toast from 'react-hot-toast';
import type { TransactionWithSplits } from '@nuggets/shared';
import { useDeleteAttachmentMutation, useUploadAttachmentsMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { Attachment } from '../../services/api';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import DocumentsCard from '../attachments/DocumentsCard';

/** The files a transaction takes, by extension. */
const ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'];

interface TransactionAttachmentsCardProps {
  transaction: TransactionWithSplits;
  /** Its attachments, which the page asks for alongside the transaction. */
  attachments: Attachment[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
}

/**
 * The side card for a transaction's receipts and documents: listed, uploaded (picked, or
 * dropped on the card), opened and deleted.
 */
export const TransactionAttachmentsCard: React.FC<TransactionAttachmentsCardProps> = ({ transaction, attachments, confirmAsync }) => {
  const uploadAttachmentsMutation = useUploadAttachmentsMutation();
  const deleteAttachmentMutation = useDeleteAttachmentMutation();

  const upload = async (accepted: File[]) => {
    try {
      const formData = new FormData();
      // The transaction first: the server checks it before it writes any file, and refuses a
      // file sent before it.
      formData.append('transaction_id', transaction.id.toString());
      accepted.forEach((file) => formData.append('attachments', file));
      await uploadAttachmentsMutation.mutateAsync({ transactionUuid: transaction.uuid, formData });
      toast.success(accepted.length === 1 ? '1 file uploaded' : `${accepted.length} files uploaded`);
    } catch (error) {
      logger.error({ err: error, uuid: transaction.uuid }, 'Failed to upload attachments');
      toast.error(apiErrorMessage(error, 'Failed to upload attachments'));
    }
  };

  const remove = async (attachmentUuid: string) => {
    const confirmed = await confirmAsync({
      title: 'Delete attachment',
      message: 'Are you sure you want to delete this attachment? This action cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    try {
      await deleteAttachmentMutation.mutateAsync({ transactionUuid: transaction.uuid, attachmentUuid });
      toast.success('Attachment deleted successfully');
    } catch (error) {
      logger.error({ err: error, attachmentId: attachmentUuid }, 'Failed to delete attachment');
      toast.error('Failed to delete attachment');
    }
  };

  return (
    <DocumentsCard
      title="Attachments"
      description="Drop a receipt or photo here."
      attachments={attachments}
      allowedExtensions={ALLOWED_EXTENSIONS}
      onUpload={upload}
      onDelete={(attachment) => void remove(attachment.uuid)}
    />
  );
};
