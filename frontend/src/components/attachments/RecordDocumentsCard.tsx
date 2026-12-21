import React, { useMemo, useState } from 'react';
import { Button, Flex, Select, Text } from '@radix-ui/themes';
import { Library } from 'lucide-react';
import toast from 'react-hot-toast';
import { DOCUMENT_DEFAULT_FOLDER_KEYS } from '@nuggets/shared';
import { useDeleteDocumentMutation, useDocumentFoldersQuery, useUnlinkDocumentMutation, useUploadRecordDocumentsMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { Attachment, RecordDocumentKind } from '../../services/api';
import { folderByKey, folderTree, TOP_FOLDER } from '../../utils/documentFolders';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import DocumentsCard, { type DocumentsCardProps } from './DocumentsCard';
import AddFromLibraryDialog from './AddFromLibraryDialog';

/** What a record takes by default: the document as a PDF, or a photo or scan of it. */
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
  /** The kind of record, which names its routes and its default folder. */
  kind: RecordDocumentKind;
  recordUuid: string;
  /** The card's title: "Documents" unless the page says otherwise. */
  title?: string;
  /** Under the title: what to drop on the card. */
  description: string;
  /** The extensions it takes, with their dot: a PDF or a picture unless the page says otherwise. */
  allowedExtensions?: readonly string[];
}

/**
 * The one card a record's page has for its documents (a transaction's receipts, an account's
 * statements, a paycheck's stub, a W-2): dropped on the card or picked, into a folder of the
 * documents library (the record's kind's folder unless another is chosen), or picked from the
 * library; opened; taken off the record (it stays in the library); or deleted everywhere. Each
 * change is toasted.
 */
const RecordDocumentsCard: React.FC<RecordDocumentsCardProps> = ({
  kind,
  recordUuid,
  attachments,
  confirmAsync,
  loading,
  loadError,
  title = 'Documents',
  description,
  allowedExtensions = RECORD_DOCUMENT_EXTENSIONS,
}) => {
  const upload = useUploadRecordDocumentsMutation();
  const unlink = useUnlinkDocumentMutation();
  const remove = useDeleteDocumentMutation();
  const foldersQuery = useDocumentFoldersQuery({ meta: { suppressErrorToast: true } });
  const tree = useMemo(() => folderTree(foldersQuery.data?.folders ?? []), [foldersQuery.data]);
  const defaultFolder = folderByKey(foldersQuery.data?.folders ?? [], DOCUMENT_DEFAULT_FOLDER_KEYS[kind]);
  // Undefined until someone picks one: the server's default (the kind's folder) until then.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const shown = picked ?? defaultFolder?.uuid ?? TOP_FOLDER;

  const send = async (files: File[]) => {
    try {
      await upload.mutateAsync({ kind, uuid: recordUuid, files, folder: picked === undefined ? undefined : picked === TOP_FOLDER ? null : picked });
      toast.success(files.length === 1 ? '1 file uploaded' : `${files.length} files uploaded`);
    } catch (error) {
      logger.error({ err: error, kind, recordUuid }, 'Failed to upload documents');
      toast.error(apiErrorMessage(error, 'Failed to upload the documents'));
    }
  };

  const nameOf = (attachment: Attachment) => attachment.name || attachment.original_filename;

  const confirmUnlink = async (attachment: Attachment) => {
    const confirmed = await confirmAsync({
      title: 'Remove from this record',
      message: `Remove “${nameOf(attachment)}” from this record? It stays in Documents, and on anything else it is on.`,
      confirmText: 'Remove',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await unlink.mutateAsync({ uuid: attachment.uuid, recordUuid });
      toast.success('Removed from this record');
    } catch (error) {
      logger.error({ err: error, attachmentUuid: attachment.uuid }, 'Failed to remove a document from its record');
      toast.error(apiErrorMessage(error, 'Failed to remove the document'));
    }
  };

  const confirmDelete = async (attachment: Attachment) => {
    const confirmed = await confirmAsync({
      title: 'Delete document',
      message: `Delete “${nameOf(attachment)}” from Documents, and from every record it is on? This can't be undone.`,
      variant: 'danger',
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(attachment.uuid);
      toast.success('Document deleted');
    } catch (error) {
      logger.error({ err: error, attachmentUuid: attachment.uuid }, 'Failed to delete a document');
      toast.error(apiErrorMessage(error, 'Failed to delete the document'));
    }
  };

  const folderId = `documents-folder-${kind}-${recordUuid}`;
  return (
    <>
      <DocumentsCard
        title={title}
        description={description}
        attachments={attachments}
        allowedExtensions={allowedExtensions}
        onUpload={send}
        onUnlink={(attachment) => void confirmUnlink(attachment)}
        onDelete={(attachment) => void confirmDelete(attachment)}
        loading={loading}
        loadError={loadError}
        extraActions={
          <Button variant="soft" color="gray" size="2" onClick={() => setLibraryOpen(true)}>
            <Library size={15} aria-hidden />
            From Documents
          </Button>
        }
        toolbar={
          foldersQuery.data ? (
            <Flex align="center" gap="2" pb="2">
              <Text as="label" htmlFor={folderId} size="1" color="gray" className="whitespace-nowrap">
                Uploads go to
              </Text>
              <Select.Root size="1" value={shown} onValueChange={setPicked}>
                <Select.Trigger id={folderId} variant="ghost" />
                <Select.Content>
                  <Select.Item value={TOP_FOLDER}>Documents (no folder)</Select.Item>
                  {tree.map((node) => (
                    <Select.Item key={node.folder.uuid} value={node.folder.uuid}>
                      {node.path}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </Flex>
          ) : undefined
        }
      />
      <AddFromLibraryDialog
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
        kind={kind}
        recordUuid={recordUuid}
        linked={new Set(attachments.map((attachment) => attachment.uuid))}
      />
    </>
  );
};

export default RecordDocumentsCard;
