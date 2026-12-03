import React from 'react';
import toast from 'react-hot-toast';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { Attachment } from '../../services/api';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import DocumentsCard, { type DocumentsCardProps } from './DocumentsCard';

/** What a paycheck or a W-2 takes: the document as a PDF, or a photo or scan of it. */
const RECORD_DOCUMENT_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png'];

/** What a record's page gives its documents card. */
export interface RecordDocumentsProps {
  attachments: readonly Attachment[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
  /** The list is still loading. */
  loading?: boolean | undefined;
  /** The list didn't load: the card says so, with a retry. */
  loadError?: DocumentsCardProps['loadError'];
}

interface RecordDocumentsCardProps extends RecordDocumentsProps {
  /** Under the title: what to drop on the card. */
  description: string;
  /** The record's kind in the log lines ("paycheck", "W-2"), and the fields that name it there. */
  noun: string;
  logFields: Record<string, string>;
  /** Uploads the files to the record's own attachments route. */
  upload: (files: File[]) => Promise<unknown>;
  /** Deletes one of them through the attachment routes every attachment shares. */
  remove: (attachmentUuid: string) => Promise<unknown>;
}

/** A record's documents (a paycheck's stub, a W-2): uploaded, opened and deleted, each change toasted. */
const RecordDocumentsCard: React.FC<RecordDocumentsCardProps> = ({ attachments, confirmAsync, loading, loadError, description, noun, logFields, upload, remove }) => {
  const send = async (files: File[]) => {
    try {
      await upload(files);
      toast.success(files.length === 1 ? '1 file uploaded' : `${files.length} files uploaded`);
    } catch (error) {
      logger.error({ err: error, ...logFields }, `Failed to upload ${noun} documents`);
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
      await remove(attachment.uuid);
      toast.success('Document deleted');
    } catch (error) {
      logger.error({ err: error, attachmentUuid: attachment.uuid }, `Failed to delete ${noun} document`);
      toast.error(apiErrorMessage(error, 'Failed to delete the document'));
    }
  };

  return (
    <DocumentsCard
      title="Documents"
      description={description}
      attachments={attachments}
      allowedExtensions={RECORD_DOCUMENT_EXTENSIONS}
      onUpload={send}
      onDelete={(attachment) => void confirmDelete(attachment)}
      loading={loading}
      loadError={loadError}
    />
  );
};

export default RecordDocumentsCard;
