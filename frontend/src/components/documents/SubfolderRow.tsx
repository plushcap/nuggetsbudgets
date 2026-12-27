import React, { useState } from 'react';
import { Button, Flex, Table, Text } from '@radix-ui/themes';
import { Folder } from 'lucide-react';
import { carries, documentsWords, droppedDocuments, type FolderNode } from '../../utils/documentFolders';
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
        const kind = carries(event);
        if (kind !== 'documents' && kind !== 'files') return;
        // The page sees the drag is taken, and doesn't upload to the folder shown as well.
        event.preventDefault();
        event.dataTransfer.dropEffect = kind === 'files' ? 'copy' : 'move';
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        const kind = carries(event);
        if (kind !== 'documents' && kind !== 'files') return;
        event.preventDefault();
        setOver(false);
        if (kind === 'files') {
          onDropFiles(Array.from(event.dataTransfer.files));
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
            {documentsWords(total)}
          </Text>
        </Flex>
      </Table.RowHeaderCell>
    </TableRow>
  );
};

export default SubfolderRow;
