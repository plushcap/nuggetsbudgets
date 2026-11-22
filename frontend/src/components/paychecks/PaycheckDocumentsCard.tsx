import React from 'react';
import toast from 'react-hot-toast';
import { useDeletePaycheckAttachmentMutation, useUploadPaycheckAttachmentsMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { Attachment } from '../../services/api';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import DocumentsCard, { type DocumentsCardProps } from '../attachments/DocumentsCard';

/** What a paycheck takes: the stub as a PDF, or a photo or scan of it. */
export const PAYCHECK_DOCUMENT_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'];

interface PaycheckDocumentsCardProps {
  paycheckUuid: string;
  attachments: readonly Attachment[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
  /** The list is still loading. */
  loading?: boolean | undefined;
  /** The list didn't load: the card says so, with a retry. */
  loadError?: DocumentsCardProps['loadError'];
}

/** A paycheck's documents (its stub): uploaded to POST /paychecks/:uuid/attachments, opened and deleted through the attachment routes. */
const PaycheckDocumentsCard: React.FC<PaycheckDocumentsCardProps> = ({ paycheckUuid, attachments, confirmAsync, loading, loadError }) => {
  const upload = useUploadPaycheckAttachmentsMutation();
  const remove = useDeletePaycheckAttachmentMutation();

  const send = async (files: File[]) => {
    try {
      await upload.mutateAsync({ uuid: paycheckUuid, files });
      toast.success(files.length === 1 ? '1 file uploaded' : `${files.length} files uploaded`);
    } catch (error) {
      logger.error({ err: error, paycheckUuid }, 'Failed to upload paycheck documents');
      toast.error(apiErrorMessage(error, 'Failed to upload the documents'));
    }
  };

  const confirmDelete = async (attachment: Attachment) => {
    const confirmed = await confirmAsync({
      title: 'Delete document',
      message: `Delete “${attachment.name || attachment.original_filename}”? This can't be undone.`,
      variant: 'danger',
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(attachment.uuid);
      toast.success('Document deleted');
    } catch (error) {
      logger.error({ err: error, attachmentUuid: attachment.uuid }, 'Failed to delete paycheck document');
      toast.error(apiErrorMessage(error, 'Failed to delete the document'));
    }
  };

  return (
    <DocumentsCard
      title="Documents"
      description="Drop the paystub here: a PDF, or a photo of it."
      attachments={attachments}
      allowedExtensions={PAYCHECK_DOCUMENT_EXTENSIONS}
      onUpload={send}
      onDelete={(attachment) => void confirmDelete(attachment)}
      loading={loading}
      loadError={loadError}
    />
  );
};

export default PaycheckDocumentsCard;
