import React from 'react';
import toast from 'react-hot-toast';
import { useDeleteW2AttachmentMutation, useUploadW2AttachmentsMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { Attachment } from '../../services/api';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import DocumentsCard, { type DocumentsCardProps } from '../attachments/DocumentsCard';
import { PAYCHECK_DOCUMENT_EXTENSIONS } from '../paychecks/PaycheckDocumentsCard';

interface W2DocumentsCardProps {
  w2Uuid: string;
  attachments: readonly Attachment[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
  /** The list is still loading. */
  loading?: boolean | undefined;
  /** The list didn't load: the card says so, with a retry. */
  loadError?: DocumentsCardProps['loadError'];
}

/**
 * A W-2's documents (the form itself, as a PDF or a photo of it): uploaded to POST
 * /w2s/:uuid/attachments, opened and deleted through the attachment routes, as a paycheck's are.
 */
const W2DocumentsCard: React.FC<W2DocumentsCardProps> = ({ w2Uuid, attachments, confirmAsync, loading, loadError }) => {
  const upload = useUploadW2AttachmentsMutation();
  const remove = useDeleteW2AttachmentMutation();

  const send = async (files: File[]) => {
    try {
      await upload.mutateAsync({ uuid: w2Uuid, files });
      toast.success(files.length === 1 ? '1 file uploaded' : `${files.length} files uploaded`);
    } catch (error) {
      logger.error({ err: error, w2Uuid }, 'Failed to upload W-2 documents');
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
      logger.error({ err: error, attachmentUuid: attachment.uuid }, 'Failed to delete W-2 document');
      toast.error(apiErrorMessage(error, 'Failed to delete the document'));
    }
  };

  return (
    <DocumentsCard
      title="Documents"
      description="Drop the W-2 here: its PDF, or a photo of it."
      attachments={attachments}
      allowedExtensions={PAYCHECK_DOCUMENT_EXTENSIONS}
      onUpload={send}
      onDelete={(attachment) => void confirmDelete(attachment)}
      loading={loading}
      loadError={loadError}
    />
  );
};

export default W2DocumentsCard;
