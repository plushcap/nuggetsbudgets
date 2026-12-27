import React, { useMemo, useState } from 'react';
import { Button, Flex, Select, Text } from '@radix-ui/themes';
import { Library } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  useDeleteDocumentMutation,
  useDocumentFoldersQuery,
  useRecordDocumentsQuery,
  useUnlinkDocumentMutation,
  useUploadRecordDocumentsMutation,
} from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { Attachment, RecordDocumentKind } from '../../services/api';
import { folderTree, TOP_FOLDER, uploadedMessage } from '../../utils/documentFolders';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import DocumentsCard from './DocumentsCard';
import AddFromLibraryDialog from './AddFromLibraryDialog';

/** A document as a PDF, or a photo or scan of it. */
const PDF_OR_PICTURE = ['.pdf', '.jpg', '.jpeg', '.png'];
/** Receipts and statements are often spreadsheets or Word files too. */
const ANY_DOCUMENT = [...PDF_OR_PICTURE, '.xls', '.xlsx', '.doc', '.docx'];

/** The picker's value for a default that is no one folder there: one the upload makes, or one each file's name chooses. */
const SERVER_CHOICE = 'default';

/** Each kind's card: its title, what to drop on it, and the extensions it takes (with their dot). */
const CARDS: Record<RecordDocumentKind, { title: string; description: string; extensions: readonly string[] }> = {
  transaction: { title: 'Attachments', description: 'Drop a receipt or photo here.', extensions: ANY_DOCUMENT },
  account: { title: 'Documents', description: 'Drop a statement here.', extensions: ANY_DOCUMENT },
  paycheck: { title: 'Documents', description: 'Drop the paystub here: a PDF, or a photo of it.', extensions: PDF_OR_PICTURE },
  budget_item: {
    title: 'Documents',
    description: 'Drop a receipt or a bill here. Those on this item’s transactions are listed too.',
    extensions: ANY_DOCUMENT,
  },
  loan: { title: 'Documents', description: 'Drop the loan agreement or a statement here.', extensions: ANY_DOCUMENT },
  w2: { title: 'Documents', description: 'Drop the W-2 here: its PDF, or a photo of it.', extensions: PDF_OR_PICTURE },
  stock_grant: { title: 'Documents', description: 'Drop the grant’s statement or agreement here.', extensions: ANY_DOCUMENT },
  stock_vest: { title: 'Documents', description: 'Drop the vest’s confirmation here.', extensions: ANY_DOCUMENT },
  tax_filing: { title: 'Documents', description: 'Drop the return, a 1099 or another tax form here.', extensions: ANY_DOCUMENT },
};

interface RecordDocumentsCardProps {
  /** The kind of record, which names its routes, its default folder and its card's wording. */
  kind: RecordDocumentKind;
  recordUuid: string;
  confirmAsync: UseConfirmationReturn['confirmAsync'];
}

/**
 * The one card a record's page has for its documents (a transaction's receipts, an account's
 * statements, a budget item's receipts with its transactions', a paycheck's stub, a W-2, a loan's agreement): dropped on the card or picked, into a folder of the
 * documents library (the record's default one unless another is chosen), or picked from the
 * library; opened; taken off the record (it stays in the library); or deleted everywhere. Each
 * change is toasted. It reads the record's documents itself; a list that didn't load shows in the
 * card, with a retry, not as a toast.
 */
const RecordDocumentsCard: React.FC<RecordDocumentsCardProps> = (props) => <RecordCard key={`${props.kind}:${props.recordUuid}`} {...props} />;

/** One record's card: keyed by it, so another record's page starts with its own folder choice and list. */
const RecordCard: React.FC<RecordDocumentsCardProps> = ({ kind, recordUuid, confirmAsync }) => {
  const { title, description, extensions } = CARDS[kind];
  const documents = useRecordDocumentsQuery(kind, recordUuid, { meta: { suppressErrorToast: true } });
  const attachments = documents.data?.attachments ?? EMPTY_LIST;
  const upload = useUploadRecordDocumentsMutation();
  const unlink = useUnlinkDocumentMutation();
  const remove = useDeleteDocumentMutation();
  const foldersQuery = useDocumentFoldersQuery({ meta: { suppressErrorToast: true } });
  const tree = useMemo(() => folderTree(foldersQuery.data?.folders ?? []), [foldersQuery.data]);
  const byDefault = documents.data?.upload_folder;
  const newFolder = byDefault?.new_folder_name ?? null;
  // Undefined until someone picks one: the server's default until then, which may be a folder the upload makes.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const serverChooses = newFolder !== null || byDefault?.by_file_name === true;
  const shown = picked ?? (serverChooses ? SERVER_CHOICE : (byDefault?.folder_uuid ?? TOP_FOLDER));

  const send = async (files: File[]) => {
    try {
      const uploaded = await upload.mutateAsync({ kind, uuid: recordUuid, files, folder: picked === undefined || picked === SERVER_CHOICE ? undefined : picked === TOP_FOLDER ? null : picked });
      const already = uploaded.filter((attachment) => attachment.already_in_library).length;
      toast.success(uploadedMessage(uploaded.length - already, already, { kept: 'linked here' }));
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
        allowedExtensions={extensions}
        onUpload={send}
        onUnlink={(attachment) => void confirmUnlink(attachment)}
        onDelete={(attachment) => void confirmDelete(attachment)}
        loading={documents.isLoading}
        loadError={documents.isError && !documents.data ? { onRetry: () => void documents.refetch(), retrying: documents.isFetching } : undefined}
        extraActions={
          <Button variant="soft" color="gray" size="2" onClick={() => setLibraryOpen(true)}>
            <Library size={15} aria-hidden />
            From Documents
          </Button>
        }
        toolbar={
          foldersQuery.data && byDefault ? (
            <Flex align="center" gap="2" pb="2">
              <Text as="label" htmlFor={folderId} size="1" color="gray" className="whitespace-nowrap">
                Uploads go to
              </Text>
              <Select.Root size="1" value={shown} onValueChange={(value) => setPicked(value === SERVER_CHOICE ? undefined : value)}>
                {/* A long folder path is cut to the card's width. */}
                <Flex minWidth="0">
                  <Select.Trigger id={folderId} variant="ghost" className="box-border! max-w-full" />
                </Flex>
                <Select.Content>
                  {serverChooses && (
                    <Select.Item value={SERVER_CHOICE}>
                      {[tree.find((node) => node.folder.uuid === byDefault.folder_uuid)?.path, newFolder].filter(Boolean).join(' › ')}
                      {byDefault.by_file_name ? ', by the form in the file’s name' : ' (new folder)'}
                    </Select.Item>
                  )}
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
        linked={new Set(attachments.filter((attachment) => attachment.on_record).map((attachment) => attachment.uuid))}
      />
    </>
  );
};

export default RecordDocumentsCard;
