import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Checkbox, DropdownMenu, Flex, IconButton, Link, Table, Text } from '@radix-ui/themes';
import { Eye, GripVertical, MoreHorizontal } from 'lucide-react';
import { DOCUMENT_RECORD_KIND_LABELS, type DocumentLink, type DocumentResponse } from '@nuggets/shared';
import { API_BASE_URL } from '../../services/api';
import { formatInstantDate, MEDIUM_DATE } from '../../utils/dateUtils';
import { DOCUMENT_DRAG_TYPE, fileSize, type FolderNode } from '../../utils/documentFolders';
import { eyebrowText } from '../Eyebrow';
import { ActionsCell, TableRow } from '../TableCard';
import FolderMenuItems from './FolderMenuItems';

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

interface DocumentRowProps {
  document: DocumentResponse;
  /** Its folder's path. */
  folderPath: string;
  /** Every folder it can move to. */
  tree: readonly FolderNode[];
  /** The record whose documents are listed: its own link isn't repeated on each row. */
  recordUuid?: string | undefined;
  selected: boolean;
  onSelect: (on: boolean) => void;
  /** The documents a drag of this row carries: it, or every one selected with it. */
  dragged: () => readonly string[];
  onMove: (folderUuid: string | null) => void;
  /** Takes it off the record whose documents are listed. */
  onUnlink?: (() => void) | undefined;
  onDelete: () => void;
}

/** A document in the explorer's list: dragged onto a folder to file it, opened, moved, taken off the record, deleted. */
const DocumentRow: React.FC<DocumentRowProps> = ({ document, folderPath, tree, recordUuid, selected, onSelect, dragged, onMove, onUnlink, onDelete }) => {
  const view = () => window.open(`${API_BASE_URL}/attachments/file/${encodeURIComponent(document.uuid)}`, '_blank', 'noopener');
  const links = document.links.filter((link) => link.record_uuid !== recordUuid);
  return (
    <TableRow
      align="center"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DOCUMENT_DRAG_TYPE, JSON.stringify(dragged()));
        event.dataTransfer.effectAllowed = 'move';
      }}
      className="cursor-grab"
    >
      <Table.Cell>
        <Flex align="center" gap="1">
          <GripVertical size={14} aria-hidden className="text-[var(--gray-9)] max-sm:hidden" />
          <Checkbox checked={selected} onCheckedChange={(on) => onSelect(on === true)} aria-label={`Select ${document.name}`} />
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
          {links.length > 0 ? (
            <Flex gap="1" wrap="wrap">
              {links.map((link) => {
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
            document.links.length === 0 && (
              <Text size="1" color="amber">
                Not on a record yet
              </Text>
            )
          )}
        </Flex>
      </Table.RowHeaderCell>
      <Table.Cell className="max-md:hidden">
        <Text size="2" color="gray">
          {folderPath}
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
                  <FolderMenuItems tree={tree} onPick={onMove} />
                </DropdownMenu.SubContent>
              </DropdownMenu.Sub>
              {onUnlink && <DropdownMenu.Item onSelect={onUnlink}>Remove from this record</DropdownMenu.Item>}
              <DropdownMenu.Separator />
              <DropdownMenu.Item color="red" onSelect={onDelete}>
                Delete
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </Flex>
      </ActionsCell>
    </TableRow>
  );
};

export default DocumentRow;
