import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Button, Checkbox, DropdownMenu, Flex, Grid, Select, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import { FolderPlus, Library } from 'lucide-react';
import toast from 'react-hot-toast';
import type { DocumentResponse } from '@nuggets/shared';
import {
  useCreateDocumentFolderMutation,
  useDeleteDocumentFolderMutation,
  useDeleteDocumentMutation,
  useDocumentFoldersQuery,
  useDocumentsQuery,
  useMoveDocumentsMutation,
  useUnlinkDocumentMutation,
  useUpdateDocumentFolderMutation,
  useUploadDocumentsMutation,
  useUploadRecordDocumentsMutation,
} from '../../hooks/queries';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { pageParam, useUrlParams } from '../../hooks/useUrlParams';
import type { RecordDocumentKind, UploadFolder } from '../../services/api';
import { TOP_FOLDER, documentsWords, folderTree, foldersInUse, uploadFolderPath, uploadedMessage, type FolderPlace } from '../../utils/documentFolders';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage, errorRequestId, errorStatus } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { PageStack } from '../PageContainer';
import PageLoader from '../PageLoader';
import SectionCard from '../SectionCard';
import FilterBar, { FilterField, FilterSearch } from '../FilterBar';
import Notice from '../Notice';
import TableCard, { ActionsHeaderCell } from '../TableCard';
import SharedPagination from '../SharedPagination';
import EmptyState from '../EmptyState';
import ConfirmationDialog from '../ConfirmationDialog';
import FilePickerButton from '../forms/FilePickerButton';
import AddFromLibraryDialog from '../attachments/AddFromLibraryDialog';
import UploadFolderPicker from '../attachments/UploadFolderPicker';
import DocumentRow from './DocumentRow';
import FolderMenuItems from './FolderMenuItems';
import FolderTree, { type FolderChoice } from './FolderTree';
import SubfolderRow from './SubfolderRow';
import FolderNameDialog from './FolderNameDialog';
import { SMALL_TEXT, cx } from '../templateStyles';

const PAGE_SIZE = 50;
/** The upload routes take ten files a request, 5 MB each: a bigger drop goes in batches of ten. */
const BATCH = 10;
const MAX_BYTES = 5 * 1024 * 1024;
const EXTENSIONS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'];
const ALL = 'all';
/** What a record's browser puts before its params' names in the address, which its page has params of its own in. */
const RECORD_PARAM_PREFIX = 'doc-';

type FolderDialog = { mode: 'new'; parentUuid: string | null } | { mode: 'rename'; folderUuid: string; name: string } | null;

/** Said in place of what didn't load; the page's heading stays, whichever page this is on. */
const NotLoaded: React.FC<{ query: { refetch: () => unknown; isFetching: boolean; error: unknown } }> = ({ query }) => (
  <Notice
    tone="danger"
    title="The documents didn’t load"
    actions={
      <Button size="1" variant="soft" color="gray" onClick={() => void query.refetch()} loading={query.isFetching}>
        Try again
      </Button>
    }
  >
    {/* A refusal (a folder that isn't one in the address) in its own words; else the outage, with what a report quotes. */}
    {(errorStatus(query.error) ?? 500) < 500
      ? apiErrorMessage(query.error, 'The server refused it.')
      : `The server didn’t answer, or failed to. Nothing has changed.${errorRequestId(query.error) ? ` Reference ${errorRequestId(query.error)}` : ''}`}
  </Notice>
);

/**
 * A kind of record whose documents are those linked to it, all in one default folder. A budget item's
 * are its transactions' too, and a tax year's go by the form each file's name says.
 */
type BrowsableKind = Exclude<RecordDocumentKind, 'budget_item' | 'tax_filing'>;
type BrowserParam = 'folder' | 'linked' | 'search' | 'page';

interface DocumentBrowserProps {
  /** A record (an account): only the documents on it, whichever folder each is in. Left out, the whole library. */
  record?: { kind: BrowsableKind; uuid: string };
  /** The page's header, given its actions and the folder shown; left out, the actions stand above the browser. */
  header?: (parts: { actions: React.ReactNode; shownName: string }) => React.ReactNode;
}

/**
 * The documents explorer: folders on the left, closed until opened, and on the right the folder
 * shown, its folders above its documents. Files dropped on it, or on a folder, are uploaded there,
 * ten at a time; documents dragged onto a folder are filed in it. The folder shown, the search and
 * the filter live in the address.
 *
 * The Documents page shows the whole library with it, and arranges the folders there. A record's
 * page shows the documents linked to the record, by their links and never by the record's own
 * folder: the folders with none of them are left out, an upload is linked to the record (and goes
 * in its default folder unless one is open), and a document can be taken off it. The folders are
 * everyone's, so they are arranged on the Documents page alone.
 */
const DocumentBrowser: React.FC<DocumentBrowserProps> = (props) => <Browser key={props.record?.uuid} {...props} />;

/** One record's browser, or the library's: keyed by it, so another record's page starts with its own search and choices. */
const Browser: React.FC<DocumentBrowserProps> = ({ record, header }) => {
  const { params, set: setUrlParams } = useUrlParams({ replace: true });
  const prefix = record ? RECORD_PARAM_PREFIX : '';
  const param = (name: BrowserParam) => params.get(`${prefix}${name}`);
  const setParams = useCallback(
    (changes: Partial<Record<BrowserParam, string | null>>) =>
      setUrlParams(Object.fromEntries(Object.entries(changes).map(([name, value]) => [`${prefix}${name}`, value]))),
    [setUrlParams, prefix],
  );
  const page = pageParam(param('page'));
  const chosen: FolderChoice = param('folder') ?? ALL;
  const linkedParam = record ? null : param('linked');
  const linked = linkedParam === 'true' ? true : linkedParam === 'false' ? false : undefined;
  const [search, setSearch] = useState(param('search') ?? '');
  const settledSearch = useDebouncedValue(search.trim(), 300);

  const foldersQuery = useDocumentFoldersQuery({ record });
  const listQuery = useDocumentsQuery({
    page,
    limit: PAGE_SIZE,
    folder: chosen === ALL ? undefined : chosen,
    search: settledSearch || undefined,
    linked,
    kind: record?.kind,
    record: record?.uuid,
  });
  const pagination = listQuery.data;
  // The last documents of the last page moved or deleted: show the page before it, not an empty one.
  const lastPage = pagination ? Math.max(1, Math.ceil(pagination.total / pagination.limit)) : page;
  const pastEnd = pagination?.page === page && page > lastPage;
  useEffect(() => {
    if (pastEnd) setParams({ page: lastPage === 1 ? null : String(lastPage) });
  }, [pastEnd, lastPage, setParams]);
  const documents: readonly DocumentResponse[] = listQuery.data?.documents ?? EMPTY_LIST;
  const tree = useMemo(() => folderTree(foldersQuery.data?.folders ?? []), [foldersQuery.data]);
  // A record's own: the folders its documents are in. The menus still offer every folder.
  const shownNodes = record ? foldersInUse(tree, chosen) : tree;
  const pathOf = useMemo(() => new Map(tree.map((node) => [node.folder.uuid, node.path])), [tree]);

  const upload = useUploadDocumentsMutation();
  const uploadToRecord = useUploadRecordDocumentsMutation();
  const unlink = useUnlinkDocumentMutation();
  const move = useMoveDocumentsMutation();
  const remove = useDeleteDocumentMutation();
  const createFolder = useCreateDocumentFolderMutation();
  const updateFolder = useUpdateDocumentFolderMutation();
  const deleteFolder = useDeleteDocumentFolderMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [folderDialog, setFolderDialog] = useState<FolderDialog>(null);
  const [uploading, setUploading] = useState(false);
  /** Another folder picked for a record's uploads, until another folder is shown. */
  const [picked, setPicked] = useState<{ folder: UploadFolder } | undefined>(undefined);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [dropping, setDropping] = useState(false);

  const shownFolder: string | null = chosen === ALL || chosen === TOP_FOLDER ? null : chosen;
  /** Where an upload that names no folder goes: a record's default one (undefined), or the top. */
  const defaultFolder: UploadFolder = record ? undefined : null;
  const uploadFolder = picked ? picked.folder : chosen === ALL ? defaultFolder : shownFolder;
  const recordFolder = foldersQuery.data?.upload_folder;
  const folderLabel = (uuid: UploadFolder) => {
    if (uuid === undefined) return recordFolder ? uploadFolderPath(recordFolder, tree) : 'the record’s folder';
    return uuid === null ? 'Documents' : (pathOf.get(uuid) ?? 'the folder');
  };

  const sendFiles = async (files: readonly File[], folder: UploadFolder) => {
    // Named before the upload, which may make it.
    const where = ` to ${folderLabel(folder)}`;
    const accepted = files.filter((file) => {
      const extension = '.' + (file.name.split('.').pop() ?? '').toLowerCase();
      if (!EXTENSIONS.includes(extension)) {
        toast.error(`${file.name}: file type ${extension} not allowed`);
        return false;
      }
      if (file.size > MAX_BYTES) {
        toast.error(`${file.name} is larger than 5 MB`);
        return false;
      }
      return true;
    });
    if (accepted.length === 0) return;
    setUploading(true);
    const progress = toast.loading(`Uploading ${accepted.length} ${accepted.length === 1 ? 'file' : 'files'}…`);
    let done = 0;
    let already = 0;
    try {
      for (let start = 0; start < accepted.length; start += BATCH) {
        const batch = accepted.slice(start, start + BATCH);
        const uploaded = record
          ? await uploadToRecord.mutateAsync({ kind: record.kind, uuid: record.uuid, files: batch, folder })
          : await upload.mutateAsync({ files: batch, folder });
        already += uploaded.filter((document) => document.already_in_library).length;
        done += batch.length;
        toast.loading(`Sent ${done} of ${accepted.length}…`, { id: progress });
      }
      toast.success(uploadedMessage(done, already, { where, ...(record && { kept: 'linked here' }) }), { id: progress });
    } catch (error) {
      logger.error({ err: error, uploaded: done, of: accepted.length }, 'Failed to upload documents');
      toast.error(`${apiErrorMessage(error, 'An upload failed')}${done > 0 ? ` (${done} of ${accepted.length} were uploaded)` : ''}`, { id: progress });
    } finally {
      setUploading(false);
    }
  };

  const fileDocuments = async (documentUuids: readonly string[], folderUuid: string | null) => {
    try {
      const { moved } = await move.mutateAsync({ documentUuids, folderUuid });
      toast.success(`${documentsWords(moved)} moved to ${folderLabel(folderUuid)}`);
      setTicked(new Set());
    } catch (error) {
      logger.error({ err: error, count: documentUuids.length }, 'Failed to move documents');
      toast.error(apiErrorMessage(error, 'Failed to move the documents'));
    }
  };

  /** Takes the documents off the record; they stay in the library. */
  const unlinkDocuments = async (targets: readonly DocumentResponse[]) => {
    if (!record) return;
    const one = targets.length === 1;
    const confirmed = await confirmAsync({
      title: 'Remove from this record',
      message: `Remove ${one ? `“${targets[0]?.name}”` : `these ${targets.length} documents`} from this record? ${one ? 'It stays in Documents, and on anything else it is on.' : 'They stay in Documents, and on anything else they are on.'}`,
      confirmText: 'Remove',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    let removed = 0;
    try {
      for (const document of targets) {
        await unlink.mutateAsync({ uuid: document.uuid, recordUuid: record.uuid });
        removed += 1;
        toggle(document.uuid, false);
      }
      toast.success(one ? 'Removed from this record' : `${removed} documents removed from this record`);
    } catch (error) {
      logger.error({ err: error, removed, of: targets.length }, 'Failed to remove documents from a record');
      toast.error(`${apiErrorMessage(error, 'Failed to remove the documents')}${removed > 0 ? ` (${removed} of ${targets.length} were removed)` : ''}`);
    }
  };

  const deleteDocuments = async (targets: readonly DocumentResponse[]) => {
    const linkedCount = targets.filter((document) => document.links.length > 0).length;
    const confirmed = await confirmAsync({
      title: targets.length === 1 ? 'Delete document' : `Delete ${targets.length} documents`,
      message:
        (targets.length === 1 ? `Delete “${targets[0]?.name}”?` : `Delete these ${targets.length} documents?`) +
        (linkedCount > 0 ? (targets.length === 1 ? ' It comes off every record it is on.' : ' They come off every record they are on.') : '') +
        " This can't be undone.",
      variant: 'danger',
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    let deleted = 0;
    try {
      for (const document of targets) {
        await remove.mutateAsync(document.uuid);
        deleted += 1;
        toggle(document.uuid, false);
      }
      toast.success(deleted === 1 ? 'Document deleted' : `${deleted} documents deleted`);
    } catch (error) {
      logger.error({ err: error, deleted }, 'Failed to delete documents');
      toast.error(`${apiErrorMessage(error, 'Failed to delete the documents')}${deleted > 0 ? ` (${deleted} of ${targets.length} were deleted)` : ''}`);
    }
  };

  /** A folder dragged (or moved from its menu) to another place; the tree shows the new order once saved. */
  const moveFolder = async (folderUuid: string, place: FolderPlace) => {
    try {
      await updateFolder.mutateAsync({
        uuid: folderUuid,
        body: { parent_uuid: place.parentUuid, ...(place.position === undefined ? {} : { position: place.position }) },
      });
    } catch (error) {
      logger.error({ err: error, folderUuid }, 'Failed to move a document folder');
      toast.error(apiErrorMessage(error, 'Failed to move the folder'));
    }
  };

  const removeFolder = async (folderUuid: string) => {
    const folder = foldersQuery.data?.folders.find((f) => f.uuid === folderUuid);
    if (!folder) return;
    const confirmed = await confirmAsync({
      title: 'Delete folder',
      message: `Delete “${folder.name}”? Its documents and folders move up into ${folder.parent_uuid ? `“${pathOf.get(folder.parent_uuid) ?? ''}”` : 'Documents'}; no document is deleted.`,
      variant: 'danger',
      confirmText: 'Delete folder',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await deleteFolder.mutateAsync(folderUuid);
      if (chosen === folderUuid) show({ folder: null, page: null });
      toast.success('Folder deleted');
    } catch (error) {
      logger.error({ err: error, folderUuid }, 'Failed to delete a document folder');
      toast.error(apiErrorMessage(error, 'Failed to delete the folder'));
    }
  };

  const saveFolder = async (name: string) => {
    if (!folderDialog) return;
    try {
      if (folderDialog.mode === 'new') {
        const folder = await createFolder.mutateAsync({ name, parent_uuid: folderDialog.parentUuid });
        show({ folder: folder.uuid, page: null });
        toast.success('Folder created');
      } else {
        await updateFolder.mutateAsync({ uuid: folderDialog.folderUuid, body: { name } });
        toast.success('Folder renamed');
      }
      setFolderDialog(null);
    } catch (error) {
      logger.error({ err: error }, 'Failed to save a document folder');
      toast.error(apiErrorMessage(error, 'Failed to save the folder'));
    }
  };

  /** Shows other documents, with none of them selected. */
  const show = (changes: Partial<Record<BrowserParam, string | null>>) => {
    setTicked(new Set());
    setParams(changes);
  };
  const toggle = (uuid: string, on: boolean) =>
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(uuid);
      else next.delete(uuid);
      return next;
    });
  // Only what is listed counts as selected: a row ticked while another list loaded may be gone from it.
  const selected = documents.filter((document) => ticked.has(document.uuid));
  const selectedUuids = selected.map((document) => document.uuid);
  const allShownSelected = documents.length > 0 && selected.length === documents.length;

  const choose = (choice: FolderChoice) => {
    setPicked(undefined);
    show({ folder: choice === ALL ? null : choice, page: null });
  };
  const shownName = chosen === ALL ? 'All documents' : chosen === TOP_FOLDER ? 'Not in a folder' : (pathOf.get(chosen) ?? 'Folder');
  const filtered = settledSearch !== '' || linked !== undefined;
  /** The folders in the one shown, above its first page of documents; a search or a filter is of documents alone. */
  const subfolders = filtered || page > 1 || shownFolder === null ? [] : shownNodes.filter((node) => node.folder.parent_uuid === shownFolder);

  const actions = (
    <Flex gap="2" wrap="wrap">
      {record ? (
        <Button size="3" variant="soft" color="gray" onClick={() => setLibraryOpen(true)}>
          <Library size={16} aria-hidden />
          From Documents
        </Button>
      ) : (
        <Button size="3" variant="soft" color="gray" onClick={() => setFolderDialog({ mode: 'new', parentUuid: shownFolder })}>
          <FolderPlus size={16} aria-hidden />
          New folder
        </Button>
      )}
      <FilePickerButton accept={EXTENSIONS.join(',')} multiple onFiles={(files) => void sendFiles(files, uploadFolder)} loading={uploading} disabled={uploading} size="3" variant="solid">
        Upload
      </FilePickerButton>
    </Flex>
  );

  return (
    <>
      {header ? (
        header({ actions, shownName })
      ) : (
        <Flex align="center" justify="between" gap="3" wrap="wrap" mb="4">
          <Flex direction="column" gap="1" minWidth="0">
            <Text as="p" color="gray" className={SMALL_TEXT}>
              Every document on this record, in the folder it is filed in. Drop files here, or on a folder; drag documents onto a folder to file them.
            </Text>
            {recordFolder && <UploadFolderPicker value={uploadFolder} onChange={(folder) => setPicked({ folder })} byDefault={recordFolder} tree={tree} />}
          </Flex>
          {actions}
        </Flex>
      )}
      {foldersQuery.isError && !foldersQuery.data ? (
        <NotLoaded query={foldersQuery} />
      ) : !foldersQuery.data ? (
        <PageLoader label="Loading documents…" />
      ) : (
        <Grid columns={{ initial: '1', md: '280px 1fr' }} gap="4" align="start">
          <SectionCard label="Folders" padded>
            <FolderTree
              data={{ ...foldersQuery.data, folders: shownNodes.map((node) => node.folder) }}
              chosen={chosen}
              onChoose={choose}
              onDropDocuments={(uuids, folderUuid) => void fileDocuments(uuids, folderUuid)}
              onDropFiles={(files, folderUuid) => void sendFiles(files, folderUuid === undefined ? defaultFolder : folderUuid)}
              arrange={
                record
                  ? undefined
                  : {
                      onMoveFolder: (folderUuid, place) => void moveFolder(folderUuid, place),
                      onNewFolder: (parentUuid) => setFolderDialog({ mode: 'new', parentUuid }),
                      onRename: (folderUuid) =>
                        setFolderDialog({ mode: 'rename', folderUuid, name: foldersQuery.data?.folders.find((f) => f.uuid === folderUuid)?.name ?? '' }),
                      onDelete: (folderUuid) => void removeFolder(folderUuid),
                    }
              }
            />
          </SectionCard>

          <Box
            minWidth="0"
            className={cx('rounded-[var(--radius-3)]', dropping && 'outline-2 outline-dashed outline-offset-2 outline-[var(--accent-9)]')}
            onDragOver={(event) => {
              if (!Array.from(event.dataTransfer.types).includes('Files')) return;
              // Over a folder's row, the files go in that folder.
              const taken = event.isDefaultPrevented();
              event.preventDefault();
              setDropping(!taken);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
            }}
            onDrop={(event) => {
              if (!Array.from(event.dataTransfer.types).includes('Files')) return;
              const taken = event.isDefaultPrevented();
              event.preventDefault();
              setDropping(false);
              if (!taken) void sendFiles(Array.from(event.dataTransfer.files), uploadFolder);
            }}
            data-drop-target=""
          >
            <PageStack>
              <FilterBar label="Filter documents">
                <FilterSearch
                  label="Search by name"
                  value={search}
                  onChange={(value) => {
                    setSearch(value);
                    show({ search: value.trim() || null, page: null });
                  }}
                />
                {!record && (
                  <FilterField label="Show" htmlFor="documents-linked-filter">
                    <Select.Root
                      size="2"
                      value={linked === undefined ? ALL : String(linked)}
                      onValueChange={(value) => show({ linked: value === ALL ? null : value, page: null })}
                    >
                      <Select.Trigger id="documents-linked-filter" />
                      <Select.Content>
                        <Select.Item value={ALL}>Every document</Select.Item>
                        <Select.Item value="false">Not on a record yet</Select.Item>
                        <Select.Item value="true">On a record</Select.Item>
                      </Select.Content>
                    </Select.Root>
                  </FilterField>
                )}
              </FilterBar>

              {selected.length > 0 && (
                <Flex align="center" gap="3" wrap="wrap" role="toolbar" aria-label="Selected documents">
                  <Text size="2" weight="medium">
                    {selected.length} selected
                  </Text>
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      <Button size="2" variant="soft">
                        Move to…
                      </Button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content>
                      <FolderMenuItems tree={tree} onPick={(folderUuid) => void fileDocuments(selectedUuids, folderUuid)} />
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                  {record && (
                    <Button size="2" variant="soft" color="gray" onClick={() => void unlinkDocuments(selected)}>
                      Remove from this record
                    </Button>
                  )}
                  <Button size="2" variant="soft" color="red" onClick={() => void deleteDocuments(selected)}>
                    Delete
                  </Button>
                  <Button size="2" variant="ghost" color="gray" onClick={() => setTicked(new Set())}>
                    Clear selection
                  </Button>
                </Flex>
              )}

              {listQuery.isLoading ? (
                <PageLoader label="Loading documents…" />
              ) : listQuery.isError && !listQuery.data ? (
                <NotLoaded query={listQuery} />
              ) : (
                <TableCard
                  label={shownName}
                  minWidth="0"
                  empty={
                    documents.length === 0 && subfolders.length === 0 ? (
                      <EmptyState
                        bare
                        title={filtered ? 'No documents match' : 'No documents here yet'}
                        description={
                          filtered
                            ? 'Nothing here matches this search and filter.'
                            : record
                              ? 'Drop files here, use Upload, or add one from Documents.'
                              : 'Drop files here, or use Upload: years of paystubs at once if you like. Then link each to its record here, or have an agent do it.'
                        }
                      />
                    ) : undefined
                  }
                  footer={
                    pagination && pagination.total > pagination.limit ? (
                      <SharedPagination
                        variant="footer"
                        className={listQuery.isFetching ? 'opacity-60' : ''}
                        currentPage={pagination.page}
                        totalPages={Math.max(1, Math.ceil(pagination.total / pagination.limit))}
                        totalItems={pagination.total}
                        itemsPerPage={pagination.limit}
                        onPageChange={(next) => show({ page: next === 1 ? null : String(next) })}
                        itemLabel="documents"
                      />
                    ) : undefined
                  }
                >
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeaderCell width="1%">
                        <Checkbox
                          checked={allShownSelected}
                          disabled={documents.length === 0}
                          onCheckedChange={(on) => setTicked(on === true ? new Set(documents.map((document) => document.uuid)) : new Set())}
                          aria-label="Select every document shown"
                        />
                      </Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell className="max-md:hidden">Folder</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell className="max-sm:hidden">Uploaded</Table.ColumnHeaderCell>
                      <ActionsHeaderCell />
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {subfolders.map((node) => (
                      <SubfolderRow
                        key={node.folder.uuid}
                        node={node}
                        onOpen={() => choose(node.folder.uuid)}
                        onDropDocuments={(uuids) => void fileDocuments(uuids, node.folder.uuid)}
                        onDropFiles={(files) => void sendFiles(files, node.folder.uuid)}
                      />
                    ))}
                    {documents.map((document) => (
                      <DocumentRow
                        key={document.uuid}
                        document={document}
                        folderPath={document.folder_uuid ? (pathOf.get(document.folder_uuid) ?? '') : '—'}
                        tree={tree}
                        recordUuid={record?.uuid}
                        selected={ticked.has(document.uuid)}
                        onSelect={(on) => toggle(document.uuid, on)}
                        dragged={() => (ticked.has(document.uuid) ? selectedUuids : [document.uuid])}
                        onMove={(folderUuid) => void fileDocuments([document.uuid], folderUuid)}
                        onUnlink={record ? () => void unlinkDocuments([document]) : undefined}
                        onDelete={() => void deleteDocuments([document])}
                      />
                    ))}
                  </Table.Body>
                </TableCard>
              )}
              <VisuallyHidden aria-live="polite">{uploading ? 'Uploading documents' : ''}</VisuallyHidden>
            </PageStack>
          </Box>
        </Grid>
      )}
      <FolderNameDialog
        open={folderDialog !== null}
        onOpenChange={(open) => !open && setFolderDialog(null)}
        title={folderDialog?.mode === 'rename' ? 'Rename folder' : folderDialog?.parentUuid ? `New folder in ${pathOf.get(folderDialog.parentUuid) ?? ''}` : 'New folder'}
        initialName={folderDialog?.mode === 'rename' ? folderDialog.name : ''}
        confirmText={folderDialog?.mode === 'rename' ? 'Rename' : 'Create folder'}
        onSave={saveFolder}
      />
      {record && <AddFromLibraryDialog open={libraryOpen} onOpenChange={setLibraryOpen} kind={record.kind} recordUuid={record.uuid} />}
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default DocumentBrowser;
