import React from 'react';
import { DropdownMenu } from '@radix-ui/themes';
import type { FolderNode } from '../../utils/documentFolders';

interface FolderMenuItemsProps {
  tree: readonly FolderNode[];
  /** The folder picked (null: the library's top). */
  onPick: (folderUuid: string | null) => void;
}

/** A menu's items for where documents move to: the library's top, and every folder by its path. */
const FolderMenuItems: React.FC<FolderMenuItemsProps> = ({ tree, onPick }) => (
  <>
    <DropdownMenu.Item onSelect={() => onPick(null)}>Documents (no folder)</DropdownMenu.Item>
    {tree.map((node) => (
      <DropdownMenu.Item key={node.folder.uuid} onSelect={() => onPick(node.folder.uuid)}>
        {node.path}
      </DropdownMenu.Item>
    ))}
  </>
);

export default FolderMenuItems;
