import React, { useState } from 'react';
import { Button, Flex, Table, Text } from '@radix-ui/themes';
import { Folder } from 'lucide-react';
import { DOCUMENT_DRAG_TYPE, droppedDocuments, type FolderNode } from '../../utils/documentFolders';
import { TableRow } from '../TableCard';
import { cx } from '../templateStyles';

interface SubfolderRowProps {
  node: FolderNode;
  onOpen: () => void;
  /** Documents dragged from the list onto it. */
  onDropDocuments: (documentUuids: string[]) => void;
  /** Files dragged from the computer onto it. */
  onDropFiles: (files: File[]) => void;
}

/** A folder in the one shown, above its documents: opened by its name, and a place to drop documents or files. */
const SubfolderRow: React.FC<SubfolderRowProps> = ({ node, onOpen, onDropDocuments, onDropFiles }) => {
  const [over, setOver] = useState(false);
  const { folder, total } = node;
  return (
    <TableRow
      align="center"
      className={cx(over && 'outline-2 outline-dashed -outline-offset-2 outline-[var(--accent-9)]')}
      onDragOver={(event) => {
        const types = Array.from(event.dataTransfer.types);
        if (!types.includes(DOCUMENT_DRAG_TYPE) && !types.includes('Files')) return;
        // The page sees the drag is taken, and doesn't upload to the folder shown as well.
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const files = Array.from(event.dataTransfer.files);
        if (files.length > 0) {
          onDropFiles(files);
          return;
        }
        const uuids = droppedDocuments(event);
        if (uuids.length > 0) onDropDocuments(uuids);
      }}
    >
      <Table.Cell />
      <Table.RowHeaderCell colSpan={4}>
        <Flex align="center" justify="between" gap="3">
          <Button variant="ghost" color="gray" highContrast onClick={onOpen}>
            <Folder size={16} aria-hidden />
            <Text truncate>{folder.name}</Text>
          </Button>
          <Text size="1" color="gray" className="whitespace-nowrap">
            {total === 1 ? '1 document' : `${total} documents`}
          </Text>
        </Flex>
      </Table.RowHeaderCell>
    </TableRow>
  );
};

export default SubfolderRow;
