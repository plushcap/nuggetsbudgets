import React, { useEffect, useMemo, useState } from 'react';
import { Badge, Button, DropdownMenu, Flex, IconButton, Text } from '@radix-ui/themes';
import { ChevronRight, Folder, FolderOpen, GripVertical, Inbox, Library, MoreHorizontal } from 'lucide-react';
import type { DocumentFolderListResponse } from '@nuggets/shared';
import {
  FOLDER_DRAG_TYPE,
  TOP_FOLDER,
  carries,
  droppedDocuments,
  foldersAbove,
  folderDropPlace,
  folderStep,
  folderTree,
  openNodes,
  type FolderDropZone,
  type FolderPlace,
} from '../../utils/documentFolders';
import { cx } from '../templateStyles';

/** Which documents the page lists: every one, the top's, or one folder's. */
export type FolderChoice = 'all' | typeof TOP_FOLDER | string;

interface FolderTreeProps {
  data: DocumentFolderListResponse;
  chosen: FolderChoice;
  onChoose: (choice: FolderChoice) => void;
  /** Documents dragged from the list onto a folder (null: the top). */
  onDropDocuments: (documentUuids: string[], folderUuid: string | null) => void;
  /** Files dragged from the computer onto a folder (null: the top; undefined: "All documents"). */
  onDropFiles: (files: File[], folderUuid: string | null | undefined) => void;
  /** Arranging the folders: each has a grip to drag it by and a menu. Left out, they are only opened and dropped on. */
  arrange?: FolderArranging | undefined;
}

interface FolderArranging {
  /** A folder dragged to another place: beside another folder, into one, or to the top. */
  onMoveFolder: (folderUuid: string, place: FolderPlace) => void;
  onNewFolder: (parentUuid: string | null) => void;
  onRename: (folderUuid: string) => void;
  onDelete: (folderUuid: string) => void;
}

/** A folder's indent by its depth. */
const INDENT = ['0', '4', '6', '8', '9'] as const;

/** Where on a row the pointer is: its top third is above it, its bottom third below, the rest into it. */
const zoneOf = (event: React.DragEvent): FolderDropZone => {
  const box = event.currentTarget.getBoundingClientRect();
  const at = box.height > 0 ? (event.clientY - box.top) / box.height : 0.5;
  return at < 0.3 ? 'before' : at > 0.7 ? 'after' : 'into';
};

/** The line or outline that shows where a drop lands. */
const DROP_MARK: Record<FolderDropZone, string> = {
  before: 'shadow-[inset_0_2px_0_var(--accent-9)]',
  into: 'outline-2 outline-dashed outline-[var(--accent-9)]',
  after: 'shadow-[inset_0_-2px_0_var(--accent-9)]',
};

/** How long a drag rests on a closed folder before it opens. */
const OPEN_AFTER_MS = 700;

/**
 * The library's folders as a tree, each closed until its caret opens it (or a folder in it is the
 * one shown, or a drag rests on it), each a place to drop documents dragged from the list (filed
 * there) or files dragged from the computer (uploaded there); with "All documents" and the top
 * ("Not in a folder") above them, and each folder's menu: a folder in it, move up or down,
 * rename, delete. A folder is dragged by its row: dropped on another folder's top or bottom edge
 * it goes above or below it, on its middle into it, and on "Not in a folder" to the top. A folder's
 * count is every document in it, those in its folders included.
 */
const FolderTree: React.FC<FolderTreeProps> = ({ data, chosen, onChoose, onDropDocuments, onDropFiles, arrange }) => {
  const [over, setOver] = useState<{ key: string; zone: FolderDropZone } | null>(null);
  /** The folder being dragged (its uuid can't be read from the drag until the drop). */
  const [dragged, setDragged] = useState<string | null>(null);
  const nodes = useMemo(() => folderTree(data.folders), [data.folders]);
  const parents = useMemo(() => new Set(data.folders.map((folder) => folder.parent_uuid)), [data.folders]);
  const above = foldersAbove(nodes, chosen);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(above));
  const openAll = (uuids: readonly string[]) => setOpen((current) => (uuids.every((uuid) => current.has(uuid)) ? current : new Set([...current, ...uuids])));
  // The folder shown is in sight, also when it was opened from the list or has moved; its folders above can be closed again.
  const shownPath = [chosen, ...above].join();
  const [openedFor, setOpenedFor] = useState(shownPath);
  if (openedFor !== shownPath) {
    setOpenedFor(shownPath);
    openAll(above);
  }
  const toggle = (uuid: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(uuid)) next.add(uuid);
      return next;
    });
  const restingOn = over?.zone === 'into' && parents.has(over.key) && !open.has(over.key) ? over.key : null;
  useEffect(() => {
    if (restingOn === null) return undefined;
    const timer = setTimeout(() => openAll([restingOn]), OPEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [restingOn]);
  /** Moves a folder, and opens the one it goes in, so it doesn't vanish into a closed one. */
  const moveTo = (uuid: string, place: FolderPlace) => {
    if (place.parentUuid !== null) openAll([place.parentUuid]);
    arrange?.onMoveFolder(uuid, place);
  };

  /** Where the dragged folder would go, dropped on `key` at `zone`; null where it can't. */
  const placeFor = (key: string, zone: FolderDropZone): FolderPlace | null => {
    if (dragged === null || key === 'all') return null;
    if (key === TOP_FOLDER) return nodes.find((node) => node.folder.uuid === dragged)?.folder.parent_uuid === null ? null : { parentUuid: null };
    return folderDropPlace(nodes, dragged, key, zone);
  };

  const dropProps = (key: string, folderUuid: string | null) => ({
    onDragOver: (event: React.DragEvent) => {
      const kind = carries(event);
      if (!kind) return;
      const zone = kind === 'folder' && folderUuid !== null ? zoneOf(event) : 'into';
      if (kind === 'folder' && !placeFor(key, zone)) {
        setOver((current) => (current?.key === key ? null : current));
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = kind === 'files' ? 'copy' : 'move';
      setOver((current) => (current?.key === key && current.zone === zone ? current : { key, zone }));
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((current) => (current?.key === key ? null : current));
    },
    onDrop: (event: React.DragEvent) => {
      const kind = carries(event);
      if (!kind) return;
      event.preventDefault();
      setOver(null);
      if (kind === 'folder') {
        const place = placeFor(key, folderUuid !== null ? zoneOf(event) : 'into');
        if (dragged !== null && place) moveTo(dragged, place);
        setDragged(null);
      } else if (kind === 'documents') {
        const uuids = droppedDocuments(event);
        if (uuids.length > 0) onDropDocuments(uuids, folderUuid);
      } else {
        onDropFiles(Array.from(event.dataTransfer.files), key === 'all' ? undefined : folderUuid);
      }
    },
  });

  /** A folder's row can be dragged to another place. */
  const dragProps = (folderUuid: string) => ({
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.setData(FOLDER_DRAG_TYPE, folderUuid);
      event.dataTransfer.effectAllowed = 'move';
      setDragged(folderUuid);
    },
    onDragEnd: () => {
      setDragged(null);
      setOver(null);
    },
  });

  const row = (key: string, label: string, count: number, icon: React.ReactNode, depth: number, folderUuid: string | null, menu?: React.ReactNode) => (
    <Flex
      asChild
      key={key}
      align="center"
      gap="1"
      className={cx('rounded-[var(--radius-2)]', over?.key === key && DROP_MARK[over.zone], dragged === key && 'opacity-50')}
      {...dropProps(key, folderUuid)}
      {...(arrange && folderUuid !== null ? dragProps(folderUuid) : {})}
    >
      <li>
        {arrange && folderUuid !== null && (
          // A grip to drag by: Firefox starts no drag on the row's button, so the grip, not a button, carries it there.
          <Text as="span" color="gray" className="cursor-grab" aria-hidden>
            <GripVertical size={14} />
          </Text>
        )}
        <Flex align="center" pl={INDENT[Math.min(depth, INDENT.length - 1)] ?? '0'} flexGrow="1" minWidth="0">
          {folderUuid !== null && (
            <Flex align="center" justify="center" width="18px" flexShrink="0">
              {parents.has(folderUuid) && (
                <IconButton variant="ghost" color="gray" size="1" onClick={() => toggle(folderUuid)} aria-expanded={open.has(folderUuid)} aria-label={`Folders in ${label}`}>
                  <ChevronRight size={14} aria-hidden className={cx('transition-transform', open.has(folderUuid) && 'rotate-90')} />
                </IconButton>
              )}
            </Flex>
          )}
          <Button
            {...(chosen === key ? { variant: 'soft' as const } : { variant: 'ghost' as const, color: 'gray' as const })}
            className="min-w-0 flex-1 justify-start"
            onClick={() => onChoose(key)}
            aria-current={chosen === key ? 'true' : undefined}
          >
            {icon}
            <Text truncate align="left" className="flex-1">
              {label}
            </Text>
            <Badge color="gray" variant="soft" radius="full">
              {count}
            </Badge>
          </Button>
        </Flex>
        {menu}
      </li>
    </Flex>
  );

  return (
    <nav aria-label="Folders">
      <Flex asChild direction="column" gap="1">
        <ul>
          {row('all', 'All documents', data.total, <Library size={15} aria-hidden />, 0, null)}
          {row(TOP_FOLDER, 'Not in a folder', data.unfiled, <Inbox size={15} aria-hidden />, 0, null)}
          {openNodes(nodes, open).map(({ folder, depth, total }) => {
            const up = arrange && folderStep(nodes, folder.uuid, -1);
            const down = arrange && folderStep(nodes, folder.uuid, 1);
            return row(
              folder.uuid,
              folder.name,
              total,
              chosen === folder.uuid ? <FolderOpen size={15} aria-hidden /> : <Folder size={15} aria-hidden />,
              depth,
              folder.uuid,
              arrange && (
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    <IconButton variant="ghost" color="gray" size="1" aria-label={`${folder.name}: more`}>
                      <MoreHorizontal size={14} />
                    </IconButton>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content>
                    <DropdownMenu.Item onSelect={() => arrange.onNewFolder(folder.uuid)}>New folder in it</DropdownMenu.Item>
                    <DropdownMenu.Item disabled={!up} onSelect={() => up && moveTo(folder.uuid, up)}>
                      Move up
                    </DropdownMenu.Item>
                    <DropdownMenu.Item disabled={!down} onSelect={() => down && moveTo(folder.uuid, down)}>
                      Move down
                    </DropdownMenu.Item>
                    {folder.parent_uuid !== null && (
                      <DropdownMenu.Item onSelect={() => moveTo(folder.uuid, { parentUuid: null })}>Move to the top level</DropdownMenu.Item>
                    )}
                    <DropdownMenu.Item onSelect={() => arrange.onRename(folder.uuid)}>Rename</DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item color="red" onSelect={() => arrange.onDelete(folder.uuid)}>
                      Delete folder
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              ),
            );
          })}
        </ul>
      </Flex>
    </nav>
  );
};

export default FolderTree;
