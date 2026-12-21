import React, { useState } from 'react';
import { Badge, Box, Button, DropdownMenu, Flex, IconButton, Text } from '@radix-ui/themes';
import { Folder, FolderOpen, Inbox, Library, MoreHorizontal } from 'lucide-react';
import type { DocumentFolderListResponse } from '@nuggets/shared';
import { DOCUMENT_DRAG_TYPE, TOP_FOLDER, folderTree } from '../../utils/documentFolders';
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
  onNewFolder: (parentUuid: string | null) => void;
  onRename: (folderUuid: string) => void;
  onDelete: (folderUuid: string) => void;
}

/** A folder's indent by its depth. */
const INDENT = ['0', '4', '6', '8', '9'] as const;

/** What a drag carries that a folder takes: documents from the list, or files from the computer. */
const carries = (event: React.DragEvent): 'documents' | 'files' | null => {
  const types = Array.from(event.dataTransfer.types);
  if (types.includes(DOCUMENT_DRAG_TYPE)) return 'documents';
  if (types.includes('Files')) return 'files';
  return null;
};

/**
 * The library's folders as a tree, each a place to drop documents dragged from the list (filed
 * there) or files dragged from the computer (uploaded there); with "All documents" and the top
 * ("Not in a folder") above them, and each folder's menu: a folder in it, rename, delete.
 */
const FolderTree: React.FC<FolderTreeProps> = ({ data, chosen, onChoose, onDropDocuments, onDropFiles, onNewFolder, onRename, onDelete }) => {
  const [over, setOver] = useState<string | null>(null);
  const nodes = folderTree(data.folders);

  const dropProps = (key: string, folderUuid: string | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!carries(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = carries(event) === 'documents' ? 'move' : 'copy';
      setOver(key);
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((current) => (current === key ? null : current));
    },
    onDrop: (event: React.DragEvent) => {
      const kind = carries(event);
      if (!kind) return;
      event.preventDefault();
      setOver(null);
      if (kind === 'documents') {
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

  const row = (key: string, label: string, count: number, icon: React.ReactNode, depth: number, folderUuid: string | null, menu?: React.ReactNode) => (
    <Flex
      asChild
      key={key}
      align="center"
      gap="1"
      className={cx('rounded-[var(--radius-2)]', over === key && 'outline-2 outline-dashed outline-[var(--accent-9)]')}
      {...dropProps(key, folderUuid)}
    >
      <li>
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
          {nodes.map(({ folder, depth }) =>
            row(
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
                  <DropdownMenu.Item onSelect={() => onRename(folder.uuid)}>Rename</DropdownMenu.Item>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item color="red" onSelect={() => onDelete(folder.uuid)}>
                    Delete folder
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Root>,
            ),
          )}
        </ul>
      </Flex>
    </nav>
  );
};

export default FolderTree;
