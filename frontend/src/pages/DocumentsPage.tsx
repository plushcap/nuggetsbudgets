import React, { useEffect, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Button, Checkbox, DropdownMenu, Flex, Grid, IconButton, Link, Select, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import { Eye, FolderPlus, GripVertical, MoreHorizontal } from 'lucide-react';
import toast from 'react-hot-toast';
import { DOCUMENT_RECORD_KIND_LABELS, type DocumentLink, type DocumentResponse } from '@nuggets/shared';
import {
  useCreateDocumentFolderMutation,
  useDeleteDocumentFolderMutation,
  useDeleteDocumentMutation,
  useDocumentFoldersQuery,
  useDocumentsQuery,
  useMoveDocumentsMutation,
  useUpdateDocumentFolderMutation,
  useUploadDocumentsMutation,
} from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useUrlParams } from '../hooks/useUrlParams';
import { API_BASE_URL } from '../services/api';
import { formatInstantDate, MEDIUM_DATE } from '../utils/dateUtils';
import { DOCUMENT_DRAG_TYPE, TOP_FOLDER, documentsWords, fileSize, folderTree, uploadedMessage, type FolderPlace } from '../utils/documentFolders';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';
import { logger } from '../utils/logger';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import SectionCard from '../components/SectionCard';
import FilterBar, { FilterField, FilterSearch } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import EmptyState from '../components/EmptyState';
import ConfirmationDialog from '../components/ConfirmationDialog';
import FilePickerButton from '../components/forms/FilePickerButton';
import { eyebrowText } from '../components/Eyebrow';
import FolderTree, { type FolderChoice } from '../components/documents/FolderTree';
import SubfolderRow from '../components/documents/SubfolderRow';
import FolderNameDialog from '../components/documents/FolderNameDialog';
import { cx } from '../components/templateStyles';

const PAGE_SIZE = 50;
/** The upload routes take ten files a request, 5 MB each: a bigger drop goes in batches of ten. */
const BATCH = 10;
const MAX_BYTES = 5 * 1024 * 1024;
const EXTENSIONS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'];
const ALL = 'all';

/** Where a link to a record goes, for the kinds that have a page. */
const recordPath = (link: DocumentLink): string | null => {
  switch (link.kind) {
    case 'transaction':
      return `/transactions/${link.record_uuid}`;
    case 'account':
      return `/accounts/${link.record_uuid}`;
    case 'paycheck':
      return `/paychecks/${link.record_uuid}`;
    case 'w2':
      return `/paychecks/w2s/${link.record_uuid}`;
    case 'stock_grant':
      return `/paychecks/stock-grants/${link.record_uuid}`;
    case 'stock_vest':
      return `/paychecks/stock-vests/${link.record_uuid}`;
    case 'tax_filing':
      return `/paychecks/tax-filings/${link.record_uuid}`;
    case 'loan':
      return `/loans/${link.record_uuid}`;
    case 'goal':
      return `/goals/${link.record_uuid}`;
    case 'budget_item':
      return `/budget-items/${link.record_uuid}/view`;
    default:
      return null;
  }
};

type FolderDialog = { mode: 'new'; parentUuid: string | null } | { mode: 'rename'; folderUuid: string; name: string } | null;

/**
 * Documents: every document uploaded to the ledger (a paystub, a W-2, a receipt, a statement),
 * on any number of records or on none, in folders that nest. Files dropped on the page, or on a
 * folder, are uploaded there, ten at a time; documents dragged onto a folder are filed in it. The
 * folders in the one shown are listed above its documents. The folder shown, the search and the
 * filter live in the address.
 */
const DocumentsPage: React.FC = () => {
  const { params, set: setParams, page } = useUrlParams({ replace: true });
  const folderParam = params.get('folder');
  const chosen: FolderChoice = folderParam ?? ALL;
  const linkedParam = params.get('linked');
  const linked = linkedParam === 'true' ? true : linkedParam === 'false' ? false : undefined;
  const [search, setSearch] = useState(params.get('search') ?? '');
  const settledSearch = useDebouncedValue(search.trim(), 300);

  const foldersQuery = useDocumentFoldersQuery();
  const listQuery = useDocumentsQuery({
    page,
    limit: PAGE_SIZE,
    folder: chosen === ALL ? undefined : chosen,
    search: settledSearch || undefined,
    linked,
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
  const pathOf = useMemo(() => new Map(tree.map((node) => [node.folder.uuid, node.path])), [tree]);

  const upload = useUploadDocumentsMutation();
  const move = useMoveDocumentsMutation();
  const remove = useDeleteDocumentMutation();
  const createFolder = useCreateDocumentFolderMutation();
  const updateFolder = useUpdateDocumentFolderMutation();
  const deleteFolder = useDeleteDocumentFolderMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [folderDialog, setFolderDialog] = useState<FolderDialog>(null);
  const [uploading, setUploading] = useState(false);
  const [dropping, setDropping] = useState(false);

  /** Where an upload on the page goes: the folder shown, or the top. */
  const shownFolder: string | null = chosen === ALL || chosen === TOP_FOLDER ? null : chosen;
  const folderLabel = (uuid: string | null) => (uuid === null ? 'Documents' : (pathOf.get(uuid) ?? 'the folder'));

  const sendFiles = async (files: readonly File[], folderUuid: string | null) => {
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
        const uploaded = await upload.mutateAsync({ files: batch, folder: folderUuid });
        already += uploaded.filter((document) => document.already_in_library).length;
        done += batch.length;
        toast.loading(`Sent ${done} of ${accepted.length}…`, { id: progress });
      }
      toast.success(uploadedMessage(done, already, { where: ` to ${folderLabel(folderUuid)}` }), { id: progress });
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
      setSelected(new Set());
    } catch (error) {
      logger.error({ err: error, count: documentUuids.length }, 'Failed to move documents');
      toast.error(apiErrorMessage(error, 'Failed to move the documents'));
    }
  };

  const deleteDocuments = async (targets: readonly DocumentResponse[]) => {
    const linkedCount = targets.filter((document) => document.links.length > 0).length;
    const confirmed = await confirmAsync({
      title: targets.length === 1 ? 'Delete document' : `Delete ${targets.length} documents`,
      message:
        (targets.length === 1 ? `Delete “${targets[0]?.name}”?` : `Delete these ${targets.length} documents?`) +
        (linkedCount > 0 ? ' They come off every record they are on.' : '') +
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
      }
      toast.success(deleted === 1 ? 'Document deleted' : `${deleted} documents deleted`);
      setSelected(new Set());
    } catch (error) {
      logger.error({ err: error, deleted }, 'Failed to delete documents');
      toast.error(apiErrorMessage(error, 'Failed to delete the documents'));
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
      if (chosen === folderUuid) setParams({ folder: null, page: null });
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
        setParams({ folder: folder.uuid, page: null });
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

  const toggle = (uuid: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(uuid);
      else next.delete(uuid);
      return next;
    });
  const allShownSelected = documents.length > 0 && documents.every((document) => selected.has(document.uuid));
  const selectedDocuments = documents.filter((document) => selected.has(document.uuid));

  if (foldersQuery.isError && !foldersQuery.data) {
    return (
      <LoadError
        title="Documents didn't load"
        message="The server didn't answer, or failed to. Nothing has changed; try again."
        error={foldersQuery.error}
        onRetry={() => void foldersQuery.refetch()}
        retrying={foldersQuery.isFetching}
      />
    );
  }

  const choose = (choice: FolderChoice) => {
    setSelected(new Set());
    setParams({ folder: choice === ALL ? null : choice, page: null });
  };
  const shownName = chosen === ALL ? 'All documents' : chosen === TOP_FOLDER ? 'Not in a folder' : (pathOf.get(chosen) ?? 'Folder');
  const filtered = settledSearch !== '' || linked !== undefined;
  /** The folders in the one shown, above its first page of documents; a search or a filter is of documents alone. */
  const subfolders = filtered || page > 1 || shownFolder === null ? [] : tree.filter((node) => node.folder.parent_uuid === shownFolder);

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', shownName)}
        title="Documents"
        subtitle="Every document uploaded: paystubs, W-2s, receipts, statements. Drop files anywhere here, or on a folder; drag documents onto a folder to file them."
        actions={
          <Flex gap="2" wrap="wrap">
            <Button size="3" variant="soft" color="gray" onClick={() => setFolderDialog({ mode: 'new', parentUuid: shownFolder })}>
              <FolderPlus size={16} aria-hidden />
              New folder
            </Button>
            <FilePickerButton accept={EXTENSIONS.join(',')} multiple onFiles={(files) => void sendFiles(files, shownFolder)} loading={uploading} disabled={uploading} size="3" variant="solid">
              Upload
            </FilePickerButton>
          </Flex>
        }
      />
      {!foldersQuery.data ? (
        <PageLoader label="Loading documents…" />
      ) : (
        <Grid columns={{ initial: '1', md: '280px 1fr' }} gap="4" align="start">
          <SectionCard label="Folders" padded>
            <FolderTree
              data={foldersQuery.data}
              chosen={chosen}
              onChoose={choose}
              onDropDocuments={(uuids, folderUuid) => void fileDocuments(uuids, folderUuid)}
              onDropFiles={(files, folderUuid) => void sendFiles(files, folderUuid)}
              onMoveFolder={(folderUuid, place) => void moveFolder(folderUuid, place)}
              onNewFolder={(parentUuid) => setFolderDialog({ mode: 'new', parentUuid })}
              onRename={(folderUuid) =>
                setFolderDialog({ mode: 'rename', folderUuid, name: foldersQuery.data?.folders.find((f) => f.uuid === folderUuid)?.name ?? '' })
              }
              onDelete={(folderUuid) => void removeFolder(folderUuid)}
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
              if (!taken) void sendFiles(Array.from(event.dataTransfer.files), shownFolder);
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
                    setParams({ search: value.trim() || null, page: null });
                  }}
                />
                <FilterField label="Show" htmlFor="documents-linked-filter">
                  <Select.Root
                    size="2"
                    value={linked === undefined ? ALL : String(linked)}
                    onValueChange={(value) => setParams({ linked: value === ALL ? null : value, page: null })}
                  >
                    <Select.Trigger id="documents-linked-filter" />
                    <Select.Content>
                      <Select.Item value={ALL}>Every document</Select.Item>
                      <Select.Item value="false">Not on a record yet</Select.Item>
                      <Select.Item value="true">On a record</Select.Item>
                    </Select.Content>
                  </Select.Root>
                </FilterField>
              </FilterBar>

              {selected.size > 0 && (
                <Flex align="center" gap="3" wrap="wrap" role="toolbar" aria-label="Selected documents">
                  <Text size="2" weight="medium">
                    {selected.size} selected
                  </Text>
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      <Button size="2" variant="soft">
                        Move to…
                      </Button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content>
                      <DropdownMenu.Item onSelect={() => void fileDocuments([...selected], null)}>Documents (no folder)</DropdownMenu.Item>
                      {tree.map((node) => (
                        <DropdownMenu.Item key={node.folder.uuid} onSelect={() => void fileDocuments([...selected], node.folder.uuid)}>
                          {node.path}
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                  <Button size="2" variant="soft" color="red" onClick={() => void deleteDocuments(selectedDocuments)}>
                    Delete
                  </Button>
                  <Button size="2" variant="ghost" color="gray" onClick={() => setSelected(new Set())}>
                    Clear selection
                  </Button>
                </Flex>
              )}

              {listQuery.isLoading ? (
                <PageLoader label="Loading documents…" />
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
                        onPageChange={(next) => setParams({ page: next === 1 ? null : String(next) })}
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
                          onCheckedChange={(on) => setSelected(on === true ? new Set(documents.map((document) => document.uuid)) : new Set())}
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
                    {documents.map((document) => {
                      const view = () => window.open(`${API_BASE_URL}/attachments/file/${encodeURIComponent(document.uuid)}`, '_blank', 'noopener');
                      return (
                        <TableRow
                          key={document.uuid}
                          align="center"
                          draggable
                          onDragStart={(event) => {
                            const uuids = selected.has(document.uuid) ? [...selected] : [document.uuid];
                            event.dataTransfer.setData(DOCUMENT_DRAG_TYPE, JSON.stringify(uuids));
                            event.dataTransfer.effectAllowed = 'move';
                          }}
                          className="cursor-grab"
                        >
                          <Table.Cell>
                            <Flex align="center" gap="1">
                              <GripVertical size={14} aria-hidden className="text-[var(--gray-9)] max-sm:hidden" />
                              <Checkbox checked={selected.has(document.uuid)} onCheckedChange={(on) => toggle(document.uuid, on === true)} aria-label={`Select ${document.name}`} />
                            </Flex>
                          </Table.Cell>
                          <Table.RowHeaderCell>
                            <Flex direction="column" gap="1" minWidth="0">
                              <Text size="2" weight="medium" truncate>
                                {document.name}
                              </Text>
                              <Text size="1" color="gray">
                                {eyebrowText(document.file_extension?.toUpperCase(), document.file_size ? fileSize(document.file_size) : null)}
                              </Text>
                              {document.links.length > 0 ? (
                                <Flex gap="1" wrap="wrap">
                                  {document.links.map((link) => {
                                    const to = recordPath(link);
                                    const text = `${DOCUMENT_RECORD_KIND_LABELS[link.kind]}: ${link.label}`;
                                    return (
                                      <Badge key={`${link.kind}:${link.record_uuid}`} variant="soft" color="gray">
                                        {to ? (
                                          <Link asChild size="1">
                                            <RouterLink to={to}>{text}</RouterLink>
                                          </Link>
                                        ) : (
                                          text
                                        )}
                                      </Badge>
                                    );
                                  })}
                                </Flex>
                              ) : (
                                <Text size="1" color="amber">
                                  Not on a record yet
                                </Text>
                              )}
                            </Flex>
                          </Table.RowHeaderCell>
                          <Table.Cell className="max-md:hidden">
                            <Text size="2" color="gray">
                              {document.folder_uuid ? (pathOf.get(document.folder_uuid) ?? '') : '—'}
                            </Text>
                          </Table.Cell>
                          <Table.Cell className="max-sm:hidden">
                            <Text size="2" color="gray" className="whitespace-nowrap">
                              {formatInstantDate(document.created_at, 'en-US', MEDIUM_DATE)}
                            </Text>
                          </Table.Cell>
                          <ActionsCell>
                            <Flex gap="3" align="center" justify="end">
                              <IconButton variant="ghost" color="gray" onClick={view} aria-label={`View ${document.name}`}>
                                <Eye size={15} />
                              </IconButton>
                              <DropdownMenu.Root>
                                <DropdownMenu.Trigger>
                                  <IconButton variant="ghost" color="gray" aria-label={`${document.name}: more`}>
                                    <MoreHorizontal size={15} />
                                  </IconButton>
                                </DropdownMenu.Trigger>
                                <DropdownMenu.Content>
                                  <DropdownMenu.Sub>
                                    <DropdownMenu.SubTrigger>Move to</DropdownMenu.SubTrigger>
                                    <DropdownMenu.SubContent>
                                      <DropdownMenu.Item onSelect={() => void fileDocuments([document.uuid], null)}>Documents (no folder)</DropdownMenu.Item>
                                      {tree.map((node) => (
                                        <DropdownMenu.Item key={node.folder.uuid} onSelect={() => void fileDocuments([document.uuid], node.folder.uuid)}>
                                          {node.path}
                                        </DropdownMenu.Item>
                                      ))}
                                    </DropdownMenu.SubContent>
                                  </DropdownMenu.Sub>
                                  <DropdownMenu.Separator />
                                  <DropdownMenu.Item color="red" onSelect={() => void deleteDocuments([document])}>
                                    Delete
                                  </DropdownMenu.Item>
                                </DropdownMenu.Content>
                              </DropdownMenu.Root>
                            </Flex>
                          </ActionsCell>
                        </TableRow>
                      );
                    })}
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
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default DocumentsPage;
