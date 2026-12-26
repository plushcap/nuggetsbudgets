import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Box, Button, Flex, IconButton, Link as TextLink, Text } from '@radix-ui/themes';
import { Eye, Trash2, Unlink } from 'lucide-react';
import toast from 'react-hot-toast';
import { API_BASE_URL, type Attachment, type RecordAttachment } from '../../services/api';
import { formatInstantDate, MEDIUM_DATE, mediumDate } from '../../utils/dateUtils';
import { eyebrowText } from '../Eyebrow';
import FilePickerButton from '../forms/FilePickerButton';
import LinkCard from '../LinkCard';
import Notice from '../Notice';
import { cx } from '../templateStyles';
import { fileSize } from '../../utils/documentFolders';

/** The largest file the attachment routes take (ATTACHMENT_UPLOAD_LIMITS). */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** The files listed before "Show all". */
const FIRST_SHOWN = 10;


export interface DocumentsCardProps {
  /** The card's title ("Attachments", "Documents"). */
  title: string;
  /** The line under it ("Drop a receipt or photo here."). */
  description: string;
  /** The record's files, newest first. One only on the record's transactions is opened here, and changed there. */
  attachments: readonly RecordAttachment[];
  /** The extensions it takes, with their dot (".pdf"). */
  allowedExtensions: readonly string[];
  /** Sends the files that passed the checks; the card shows it is uploading until it settles. */
  onUpload: (files: File[]) => Promise<void>;
  /** Asks to delete one (the caller confirms it). */
  onDelete: (attachment: Attachment) => void;
  /** Asks to take one off the record, leaving it in the library (the caller confirms it). */
  onUnlink?: ((attachment: Attachment) => void) | undefined;
  /** Above the list: where an upload goes (a folder picker). */
  toolbar?: React.ReactNode;
  /** Beside the Upload button ("Add from library"). */
  extraActions?: React.ReactNode;
  /** The list is still loading: it says so, not "No files yet". */
  loading?: boolean | undefined;
  /** The list didn't load: the card says so, with a retry, never "No files yet". */
  loadError?: { onRetry: () => void; retrying: boolean } | undefined;
}

/**
 * A side card for a record's files (a transaction's receipts, a paycheck's stub): listed,
 * uploaded (picked, or dropped on the card), opened and deleted. A file of another type, or
 * larger than the routes take, is refused here with a toast, and the others go.
 */
const DocumentsCard: React.FC<DocumentsCardProps> = ({
  title,
  description,
  attachments,
  allowedExtensions,
  onUpload,
  onDelete,
  onUnlink,
  toolbar,
  extraActions,
  loading = false,
  loadError,
}) => {
  const [uploading, setUploading] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? attachments : attachments.slice(0, FIRST_SHOWN);
  const location = useLocation();
  const returnTo = encodeURIComponent(location.pathname + location.search);

  const upload = async (files: readonly File[]) => {
    if (!files.length) return;
    // Only the files that pass these checks are sent, and only they are counted.
    const accepted = Array.from(files).filter((file) => {
      const extension = '.' + file.name.split('.').pop()?.toLowerCase();
      if (!allowedExtensions.includes(extension)) {
        toast.error(`File type ${extension} not allowed`);
        return false;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toast.error(`${file.name} is larger than 5 MB`);
        return false;
      }
      return true;
    });
    if (accepted.length === 0) return;
    setUploading(true);
    try {
      await onUpload(accepted);
    } finally {
      setUploading(false);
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
        title={title}
        description={description}
        metric={
          loadError ? 'Unavailable' : loading ? 'Loading…' : attachments.length === 0 ? 'No files yet' : attachments.length === 1 ? '1 file' : `${attachments.length} files`
        }
        actions={
          <Flex gap="2" wrap="wrap" justify="end">
            {extraActions}
            <FilePickerButton
              accept={allowedExtensions.join(',')}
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
          </Flex>
        }
      >
        {toolbar}
        {loadError && (
          <Notice
            tone="danger"
            title={`The ${title.toLowerCase()} didn’t load`}
            actions={
              <Button size="1" variant="soft" color="gray" onClick={loadError.onRetry} loading={loadError.retrying}>
                Try again
              </Button>
            }
          >
            The server didn’t answer, or failed to. Nothing has changed.
          </Notice>
        )}
        {!loadError && attachments.length > 0 && (
          <Flex asChild direction="column">
            <ul aria-label={title}>
              {shown.map((attachment) => {
                const name = attachment.name || attachment.original_filename;
                const { on_record: here, transactions } = attachment;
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
                            attachment.day ? mediumDate(attachment.day) : formatInstantDate(attachment.date_uploaded, 'en-US', MEDIUM_DATE),
                            attachment.file_size ? fileSize(attachment.file_size) : null,
                          )}
                        </Text>
                        {transactions.length > 0 && (
                          <Text as="div" color="gray" className="note-text">
                            On{' '}
                            {transactions.map((transaction, i) => (
                              <React.Fragment key={transaction.uuid}>
                                {i > 0 && ', '}
                                <TextLink asChild underline="always">
                                  <Link to={`/transactions/${transaction.uuid}?returnTo=${returnTo}`}>
                                    {transaction.name ?? 'Transaction'}, {mediumDate(transaction.transaction_date)}
                                  </Link>
                                </TextLink>
                              </React.Fragment>
                            ))}
                          </Text>
                        )}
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
                        {onUnlink && here && (
                          <IconButton variant="ghost" color="gray" onClick={() => onUnlink(attachment)} aria-label={`Remove ${name} from this record`} title="Remove from this record">
                            <Unlink size={15} />
                          </IconButton>
                        )}
                        {here && (
                          <IconButton variant="ghost" color="gray" onClick={() => onDelete(attachment)} aria-label={`Delete ${name}`} title="Delete">
                            <Trash2 size={15} />
                          </IconButton>
                        )}
                      </Flex>
                    </li>
                  </Flex>
                );
              })}
            </ul>
          </Flex>
        )}
        {!loadError && attachments.length > FIRST_SHOWN && (
          <Flex>
            <Button size="1" variant="ghost" color="gray" onClick={() => setShowAll((all) => !all)} aria-expanded={showAll}>
              {showAll ? `Show the first ${FIRST_SHOWN}` : `Show all ${attachments.length}`}
            </Button>
          </Flex>
        )}
      </LinkCard>
    </Box>
  );
};

export default DocumentsCard;
