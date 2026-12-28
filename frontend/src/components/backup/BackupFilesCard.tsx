import React from 'react';
import { Badge, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { Download, MoreHorizontal, ShieldCheck } from 'lucide-react';
import type { BackupFile } from '@nuggets/shared';
import type { BackupRun } from '../../services/api';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import EmptyState from '../EmptyState';
import NuggetSpinner from '../NuggetSpinner';
import SectionCard from '../SectionCard';
import SharedPagination from '../SharedPagination';
import StatusDot from '../StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../TableCard';
import { SMALL_TEXT, cx } from '../templateStyles';
import { PHONE, RUN_KINDS, VerifiedStatus, shownInstant } from './BackupRunsCard';

/** A backup as the list shows it: whether OneDrive has it is unknown (undefined) until OneDrive answers for it. */
export type ListedBackup = Omit<BackupFile, 'onedriveUploaded'> & { onedriveUploaded?: boolean | undefined };

/** How many backups the list shows at a time (and asks OneDrive about at a time). */
export const BACKUPS_PAGE_SIZE = 5;

interface BackupFilesCardProps {
  backups: readonly ListedBackup[];
  /** The list is being fetched (the first time, or again after a backup was made or deleted). */
  loading: boolean;
  /** The page shown, from 0. */
  page: number;
  onPage: (page: number) => void;
  /** Each file's line in the record of runs: its kind and its last verify. */
  runByFile: ReadonlyMap<string | null, BackupRun>;
  /** OneDrive, once it has answered: uploads are offered only while it is connected. */
  oneDrive: { configured: boolean; connected: boolean } | null;
  /** OneDrive is being asked which of these files it has. */
  oneDriveChecking: boolean;
  /** The size in bytes of each file S3 has a copy of, once it has answered. */
  s3Sizes: ReadonlyMap<string, number> | undefined;
  /** S3 is connected, but couldn't be asked what it has. */
  s3Unchecked: boolean;
  /** The files being uploaded to OneDrive now. */
  uploading: ReadonlySet<string>;
  /** A verify or a restore is running: neither can start. */
  busy: boolean;
  onVerify: (backup: ListedBackup) => void;
  onRestore: (backup: ListedBackup) => void;
  onDownload: (fileName: string) => void;
  onDelete: (fileName: string) => void;
  onUpload: (fileName: string) => void;
}

/**
 * The backup files on this server, newest first, five at a time: when each was made, its size,
 * what made it, whether it has been verified, and whether OneDrive or S3 has a copy. A row verifies
 * or downloads its file from its buttons; uploading it to OneDrive, restoring it and deleting it
 * are in its menu, the two that replace or remove data in red.
 */
const BackupFilesCard: React.FC<BackupFilesCardProps> = ({
  backups,
  loading,
  page,
  onPage,
  runByFile,
  oneDrive,
  oneDriveChecking,
  s3Sizes,
  s3Unchecked,
  uploading,
  busy,
  onVerify,
  onRestore,
  onDownload,
  onDelete,
  onUpload,
}) => {
  // A phone gets the backups as a list of rows, each with its actions in reach; a table there
  // would scroll sideways and hide them.
  const phone = useMediaQuery(PHONE);
  const shown = backups.slice(page * BACKUPS_PAGE_SIZE, (page + 1) * BACKUPS_PAGE_SIZE);
  const connected = Boolean(oneDrive?.configured && oneDrive.connected);
  const count = backups.length > 0 ? `${backups.length} ${backups.length === 1 ? 'backup' : 'backups'}` : undefined;

  const empty = loading ? (
    <Flex align="center" justify="center" gap="3" py="8">
      <NuggetSpinner size={24} />
      <Text color="gray" className="caps-label">
        Loading backups…
      </Text>
    </Flex>
  ) : backups.length === 0 ? (
    <EmptyState bare compact title="No backups yet" description="The first one appears here once it is made, by hand below or on the schedule." />
  ) : undefined;

  const pager =
    !loading && backups.length > BACKUPS_PAGE_SIZE ? (
      <SharedPagination
        variant="footer"
        currentPage={page + 1}
        totalPages={Math.ceil(backups.length / BACKUPS_PAGE_SIZE)}
        totalItems={backups.length}
        itemsPerPage={BACKUPS_PAGE_SIZE}
        onPageChange={(next) => onPage(next - 1)}
        itemLabel="backups"
      />
    ) : undefined;

  /** What made the file, and whether it is an older .enc one. */
  const kindOf = (backup: ListedBackup) => {
    const run = runByFile.get(backup.fileName);
    return (
      <Flex gap="1" wrap="wrap">
        {run && <Badge color="gray">{RUN_KINDS[run.trigger]}</Badge>}
        {backup.format === 'legacy' && <Badge color="gray">Older .enc</Badge>}
        {!run && backup.format !== 'legacy' && (
          <Text color="gray" className={SMALL_TEXT}>
            —
          </Text>
        )}
      </Flex>
    );
  };

  /** Whether S3 has the whole file, by its name and size there: nothing until S3 answers. */
  const s3StatusOf = (backup: ListedBackup) => {
    const size = s3Sizes?.get(backup.fileName);
    const [tone, text] =
      s3Sizes === undefined
        ? (['amber', s3Unchecked ? 'S3 couldn’t be checked' : null] as const)
        : size === undefined
          ? (['gray', 'Not in S3 yet'] as const)
          : size === backup.size
            ? (['green', 'Copied to S3'] as const)
            : (['red', 'The copy in S3 is a different size'] as const);
    return (
      text && (
        <StatusDot tone={tone} variant="plain">
          {text}
        </StatusDot>
      )
    );
  };

  /** The file's last verify, and its cloud copies. */
  const statusOf = (backup: ListedBackup) => (
    <Flex direction="column" gap="1" align="start">
      <VerifiedStatus run={runByFile.get(backup.fileName)} />
      {oneDriveChecking ? (
        <Flex align="center" gap="1">
          <NuggetSpinner size={12} />
          <Text color="gray" className={SMALL_TEXT}>
            Checking OneDrive status...
          </Text>
        </Flex>
      ) : uploading.has(backup.fileName) ? (
        <Flex align="center" gap="1">
          <NuggetSpinner size={12} />
          <Text color="gray" className={SMALL_TEXT}>
            Uploading to OneDrive...
          </Text>
        </Flex>
      ) : backup.onedriveUploaded ? (
        <StatusDot tone="green" variant="plain">
          Synced to OneDrive
        </StatusDot>
      ) : null}
      {s3StatusOf(backup)}
    </Flex>
  );

  /** Verify and download as buttons; upload, restore and delete in the menu. */
  const actionsOf = (backup: ListedBackup) => (
    <>
      <IconButton variant="ghost" color="gray" title="Verify" aria-label="Verify this backup" disabled={busy} onClick={() => onVerify(backup)}>
        <ShieldCheck size={16} />
      </IconButton>
      <IconButton variant="ghost" color="gray" title="Download" aria-label="Download backup" onClick={() => onDownload(backup.fileName)}>
        <Download size={16} />
      </IconButton>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <IconButton variant="ghost" color="gray" aria-label={`More for ${backup.fileName}`}>
            <MoreHorizontal size={16} />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          {/* Offered only while OneDrive is connected and doesn't have the file yet. */}
          {connected && !backup.onedriveUploaded && (
            <DropdownMenu.Item disabled={uploading.has(backup.fileName) || oneDriveChecking} onSelect={() => onUpload(backup.fileName)}>
              Upload to OneDrive
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item disabled={busy} onSelect={() => onVerify(backup)}>
            Verify
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => onDownload(backup.fileName)}>Download</DropdownMenu.Item>
          <DropdownMenu.Separator />
          <DropdownMenu.Item color="red" disabled={busy} onSelect={() => onRestore(backup)}>
            Restore…
          </DropdownMenu.Item>
          <DropdownMenu.Item color="red" onSelect={() => onDelete(backup.fileName)}>
            Delete…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </>
  );

  if (phone) {
    return (
      <SectionCard
        label="On this server"
        aside={count && <Text color="gray" className={SMALL_TEXT}>{count}</Text>}
        footer={pager}
      >
        {empty ?? (
          <Flex direction="column" role="list" aria-label="Backups on this server">
            {shown.map((backup) => (
              <Flex key={backup.fileName} role="listitem" direction="column" gap="2" px="4" py="3" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                <Flex justify="between" align="start" gap="2">
                  <Flex direction="column" gap="1" minWidth="0">
                    <Text size="2" weight="medium">
                      {shownInstant(backup.created)}
                    </Text>
                    <Text color="gray" className={cx(SMALL_TEXT, 'break-all')}>
                      {backup.fileName}
                    </Text>
                  </Flex>
                  <Flex align="center" gap="3" flexShrink="0" pt="1">
                    {actionsOf(backup)}
                  </Flex>
                </Flex>
                <Flex align="center" gap="2" wrap="wrap">
                  <Text color="gray" className={SMALL_TEXT}>
                    {backup.sizeFormatted}
                  </Text>
                  {kindOf(backup)}
                </Flex>
                {statusOf(backup)}
              </Flex>
            ))}
          </Flex>
        )}
      </SectionCard>
    );
  }

  return (
    <TableCard label="Backups on this server" minWidth="720px" empty={empty} footer={pager}>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Created</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Size</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Kind</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
          <ActionsHeaderCell />
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {shown.map((backup) => (
          <TableRow key={backup.fileName}>
            <Table.RowHeaderCell>
              <Flex direction="column" gap="1" minWidth="0">
                <Text weight="medium" className="whitespace-nowrap">
                  {shownInstant(backup.created)}
                </Text>
                <Text color="gray" weight="regular" className={cx(SMALL_TEXT, 'whitespace-nowrap')}>
                  {backup.fileName}
                </Text>
              </Flex>
            </Table.RowHeaderCell>
            <Table.Cell className="whitespace-nowrap">{backup.sizeFormatted}</Table.Cell>
            <Table.Cell>{kindOf(backup)}</Table.Cell>
            <Table.Cell>{statusOf(backup)}</Table.Cell>
            <ActionsCell>{actionsOf(backup)}</ActionsCell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

export default BackupFilesCard;
