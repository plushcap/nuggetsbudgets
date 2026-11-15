import React, { useState } from 'react';
import { Box, Flex, IconButton, Text } from '@radix-ui/themes';
import { Eye, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import type { TransactionWithSplits } from '@nuggets/shared';
import { useDeleteAttachmentMutation, useUploadAttachmentsMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import { API_BASE_URL, type Attachment } from '../../services/api';
import { formatInstantDate } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { eyebrowText } from '../Eyebrow';
import FilePickerButton from '../forms/FilePickerButton';
import LinkCard from '../LinkCard';
import { cx } from '../templateStyles';

/** The files a transaction takes, by extension, and how large. */
const ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'];
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** A file's size in KB, or in MB from 1 MB up. */
const fileSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;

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
  const [uploading, setUploading] = useState(false);

  const upload = async (files: readonly File[]) => {
    if (!files.length) return;
    // Only the files that pass these checks are sent, and only they are counted.
    const accepted = Array.from(files).filter((file) => {
      const extension = '.' + file.name.split('.').pop()?.toLowerCase();
      if (!ALLOWED_EXTENSIONS.includes(extension)) {
        toast.error(`File type ${extension} not allowed`);
        return false;
      }
      if (file.size > MAX_FILE_BYTES) {
        toast.error(`${file.name} is larger than 5 MB`);
        return false;
      }
      return true;
    });
    if (accepted.length === 0) return;

    setUploading(true);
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
    } finally {
      setUploading(false);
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

  const [dragging, setDragging] = useState(false);
  // Only files are taken: dragged text or a link has none.
  const carriesFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes('Files');

  return (
    <Box
      className={cx('rounded-[var(--radius-3)]', dragging && 'outline-2 outline-dashed outline-offset-2 outline-[var(--accent-9)]')}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        // Without this the browser opens the dropped file in place of the page.
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        // Leaving for something inside the card isn't leaving it.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setDragging(false);
        void upload(Array.from(event.dataTransfer.files));
      }}
      data-drop-target=""
    >
      <LinkCard
        title="Attachments"
        description="Drop a receipt or photo here."
        metric={attachments.length === 0 ? 'No files yet' : attachments.length === 1 ? '1 file' : `${attachments.length} files`}
        actions={
          <FilePickerButton
            accept={ALLOWED_EXTENSIONS.join(',')}
            multiple
            onFiles={(files) => void upload(files)}
            disabled={uploading}
            loading={uploading}
            variant="soft"
            color="gray"
            size="2"
          >
            Upload
          </FilePickerButton>
        }
      >
        {attachments.length > 0 && (
          <Flex asChild direction="column">
            <ul aria-label="Attachments">
              {attachments.map((attachment) => {
                const name = attachment.name || attachment.original_filename;
                return (
                  <Flex asChild key={attachment.uuid} align="center" justify="between" gap="2" py="2" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                    <li>
                      <Flex direction="column" minWidth="0">
                        <Text as="div" size="2" weight="medium" truncate>
                          {name}
                        </Text>
                        <Text as="div" color="gray" className="note-text">
                          {eyebrowText(
                            attachment.file_extension?.toUpperCase(),
                            formatInstantDate(attachment.date_uploaded, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                            attachment.file_size ? fileSize(attachment.file_size) : null,
                          )}
                        </Text>
                      </Flex>
                      <Flex align="center" gap="3" flexShrink="0" pr="1">
                        <IconButton
                          variant="ghost"
                          color="gray"
                          onClick={() => window.open(`${API_BASE_URL}/attachments/file/${encodeURIComponent(attachment.uuid)}`, '_blank', 'noopener')}
                          aria-label={`View ${name}`}
                        >
                          <Eye size={15} />
                        </IconButton>
                        <IconButton variant="ghost" color="gray" onClick={() => void remove(attachment.uuid)} aria-label={`Delete ${name}`}>
                          <Trash2 size={15} />
                        </IconButton>
                      </Flex>
                    </li>
                  </Flex>
                );
              })}
            </ul>
          </Flex>
        )}
      </LinkCard>
    </Box>
  );
};
