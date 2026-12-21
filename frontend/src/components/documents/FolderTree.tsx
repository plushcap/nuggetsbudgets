import React, { useMemo, useState } from 'react';
import { Badge, Box, Button, DropdownMenu, Flex, IconButton, Text } from '@radix-ui/themes';
import { Folder, FolderOpen, GripVertical, Inbox, Library, MoreHorizontal } from 'lucide-react';
import type { DocumentFolderListResponse } from '@nuggets/shared';
import {
  DOCUMENT_DRAG_TYPE,
  FOLDER_DRAG_TYPE,
  TOP_FOLDER,
  folderDropPlace,
  folderStep,
  folderTree,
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
  /** Files dragged from the computer onto a folder (null: the top). */
  onDropFiles: (files: File[], folderUuid: string | null) => void;
  /** A folder dragged to another place: beside another folder, into one, or to the top. */
  onMoveFolder: (folderUuid: string, place: FolderPlace) => void;
  onNewFolder: (parentUuid: string | null) => void;
  onRename: (folderUuid: string) => void;
  onDelete: (folderUuid: string) => void;
}

/** A folder's indent by its depth. */
const INDENT = ['0', '4', '6', '8', '9'] as const;

/** What a drag carries that a folder takes: documents from the list, a folder of the tree, or files from the computer. */
const carries = (event: React.DragEvent): 'documents' | 'folder' | 'files' | null => {
  const types = Array.from(event.dataTransfer.types);
  if (types.includes(DOCUMENT_DRAG_TYPE)) return 'documents';
  if (types.includes(FOLDER_DRAG_TYPE)) return 'folder';
  if (types.includes('Files')) return 'files';
  return null;
};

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

/**
 * The library's folders as a tree, each a place to drop documents dragged from the list (filed
 * there) or files dragged from the computer (uploaded there); with "All documents" and the top
 * ("Not in a folder") above them, and each folder's menu: a folder in it, move up or down,
 * rename, delete. A folder is dragged by its row: dropped on another folder's top or bottom edge
 * it goes above or below it, on its middle into it, and on "Not in a folder" to the top.
 */
const FolderTree: React.FC<FolderTreeProps> = ({ data, chosen, onChoose, onDropDocuments, onDropFiles, onMoveFolder, onNewFolder, onRename, onDelete }) => {
  const [over, setOver] = useState<{ key: string; zone: FolderDropZone } | null>(null);
  /** The folder being dragged (its uuid can't be read from the drag until the drop). */
  const [dragged, setDragged] = useState<string | null>(null);
  const nodes = useMemo(() => folderTree(data.folders), [data.folders]);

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
        if (dragged !== null && place) onMoveFolder(dragged, place);
        setDragged(null);
      } else if (kind === 'documents') {
        try {
          const uuids = JSON.parse(event.dataTransfer.getData(DOCUMENT_DRAG_TYPE)) as unknown;
          if (Array.isArray(uuids) && uuids.every((uuid) => typeof uuid === 'string')) onDropDocuments(uuids as string[], folderUuid);
        } catch {
          // Not a drag of ours.
        }
      } else {
        onDropFiles(Array.from(event.dataTransfer.files), folderUuid);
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
      {...(folderUuid !== null && key === folderUuid ? dragProps(folderUuid) : {})}
    >
      <li>
        {folderUuid !== null && key === folderUuid && (
          // A grip to drag by: Firefox starts no drag on the row's button, so the grip, not a button, carries it there.
          <Text as="span" color="gray" className="cursor-grab" aria-hidden>
            <GripVertical size={14} />
          </Text>
        )}
        <Box pl={INDENT[Math.min(depth, INDENT.length - 1)] ?? '0'} flexGrow="1" minWidth="0">
          <Button
            {...(chosen === key ? { variant: 'soft' as const } : { variant: 'ghost' as const, color: 'gray' as const })}
            className="w-full justify-start"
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
        </Box>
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
          {nodes.map(({ folder, depth }) => {
            const up = folderStep(nodes, folder.uuid, -1);
            const down = folderStep(nodes, folder.uuid, 1);
            return row(
              folder.uuid,
              folder.name,
              folder.document_count,
              chosen === folder.uuid ? <FolderOpen size={15} aria-hidden /> : <Folder size={15} aria-hidden />,
              depth,
              folder.uuid,
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  <IconButton variant="ghost" color="gray" size="1" aria-label={`${folder.name}: more`}>
                    <MoreHorizontal size={14} />
                  </IconButton>
                </DropdownMenu.Trigger>
                <DropdownMenu.Content>
                  <DropdownMenu.Item onSelect={() => onNewFolder(folder.uuid)}>New folder in it</DropdownMenu.Item>
                  <DropdownMenu.Item disabled={!up} onSelect={() => up && onMoveFolder(folder.uuid, up)}>
                    Move up
                  </DropdownMenu.Item>
                  <DropdownMenu.Item disabled={!down} onSelect={() => down && onMoveFolder(folder.uuid, down)}>
                    Move down
                  </DropdownMenu.Item>
                  {folder.parent_uuid !== null && (
                    <DropdownMenu.Item onSelect={() => onMoveFolder(folder.uuid, { parentUuid: null })}>Move to the top level</DropdownMenu.Item>
                  )}
                  <DropdownMenu.Item onSelect={() => onRename(folder.uuid)}>Rename</DropdownMenu.Item>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item color="red" onSelect={() => onDelete(folder.uuid)}>
                    Delete folder
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Root>,
            );
          })}
        </ul>
      </Flex>
    </nav>
  );
};

export default FolderTree;
