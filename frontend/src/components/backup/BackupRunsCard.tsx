import React from 'react';
import { Flex, Table, Text } from '@radix-ui/themes';
import { backupRunOutcome, backupVerifyOutcome } from '@nuggets/shared';
import type { BackupRun } from '../../services/api';
import { useBackupRunsQuery } from '../../hooks/queries';
import { formatInstantDate } from '../../utils/dateUtils';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import EmptyState from '../EmptyState';
import Notice from '../Notice';
import SectionCard from '../SectionCard';
import StatusDot, { type StatusTone } from '../StatusDot';
import TableCard, { TableRow } from '../TableCard';
import { SMALL_TEXT, cx } from '../templateStyles';

/** Under Radix's `sm` breakpoint: a phone, where a table gives way to a list of rows. */
export const PHONE = '(max-width: 767px)';

/** What started a run, as the record says it. */
const TRIGGERS: Record<BackupRun['trigger'], string> = {
  manual: 'Started on this page',
  scheduled: 'Automatic',
  'before-deletion': 'Before deleting transactions',
};

/** What started a run, as one word for a table's Kind column. */
export const RUN_KINDS: Record<BackupRun['trigger'], string> = {
  manual: 'Manual',
  scheduled: 'Automatic',
  'before-deletion': 'Before a deletion',
};

/** A file's size, for people. */
function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

/** An instant, its day and time in this browser's zone and way of writing them. */
export const shownInstant = (instant: string) =>
  formatInstantDate(instant, undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * An instant as the summary band says it: "Today 3:00 AM", "Tomorrow 3:00 AM", "Nov 12, 3:00 AM",
 * with the year only when it isn't this one.
 */
export function shortInstant(instant: string): string {
  const then = new Date(instant);
  if (Number.isNaN(then.getTime())) return instant;
  const now = new Date();
  const time = then.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const dayFromNow = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).toDateString();
  if (then.toDateString() === dayFromNow(0)) return `Today ${time}`;
  if (then.toDateString() === dayFromNow(1)) return `Tomorrow ${time}`;
  if (then.toDateString() === dayFromNow(-1)) return `Yesterday ${time}`;
  const day = formatInstantDate(instant, undefined, {
    month: 'short',
    day: 'numeric',
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${day}, ${time}`;
}

type Verify = Pick<BackupRun, 'verifiedAt' | 'verifiedBy' | 'verifyOutcome' | 'passedVerifyAt'>;

/**
 * When a backup was last verified, and how it went: the word ("Verified", "Verify failed",
 * "Never verified") and the detail under it, when and by whom, with "(last passed …)" after
 * a failure. Who, when the record says (the restore command's, or someone since deleted,
 * names no one).
 */
export function verifyWords(run: Verify): { word: string; detail: string | null } {
  if (!run.verifiedAt) return { word: 'Never verified', detail: null };
  const by = run.verifiedBy ? ` by ${run.verifiedBy}` : '';
  if (run.verifyOutcome === backupVerifyOutcome.enum.passed) return { word: 'Verified', detail: `${shownInstant(run.verifiedAt)}${by}` };
  const lastPassed = run.passedVerifyAt ? ` (last passed ${shownInstant(run.passedVerifyAt)})` : '';
  return { word: 'Verify failed', detail: `${shownInstant(run.verifiedAt)}${by}${lastPassed}` };
}

/** A verify's colour: green once it passed, red when the last one failed, gray while there is none. */
export const verifyTone = (run: Verify): StatusTone =>
  !run.verifiedAt ? 'gray' : run.verifyOutcome === backupVerifyOutcome.enum.failed ? 'red' : 'green';

/**
 * A backup's last verify as a status: a dot and the word ("Verified", "Verify failed", "Never
 * verified"), and under it when, by whom and, after a failure, when it last passed. `run` is
 * its line in the record; a file the record doesn't have says so (a verify is recorded on the
 * run that made the file).
 */
export const VerifiedStatus: React.FC<{ run: Verify | undefined }> = ({ run }) => {
  if (!run) return <StatusDot tone="gray">Not in the record</StatusDot>;
  const { word, detail } = verifyWords(run);
  return (
    <Flex direction="column" gap="1" align="start">
      <StatusDot tone={verifyTone(run)}>{word}</StatusDot>
      {detail && (
        <Text color="gray" className={SMALL_TEXT}>
          {detail}
        </Text>
      )}
    </Flex>
  );
};

/**
 * The record of backups: every run this server made or tried, failures too, with when each
 * was last verified; and a notice when no backup has passed a verify for 90 days.
 */
const BackupRunsCard: React.FC = () => {
  const runsQuery = useBackupRunsQuery();
  const runs = runsQuery.data?.runs ?? [];
  // A phone gets the runs as a list: the table's five columns don't fit one.
  const phone = useMediaQuery(PHONE);
  const empty = runsQuery.isError ? (
    <EmptyState bare compact level="none" title="The record of backups couldn’t be loaded." />
  ) : runs.length === 0 ? (
    <EmptyState bare compact level="none" title={runsQuery.isLoading ? 'Loading…' : 'No backup has run yet.'} />
  ) : undefined;

  const outcomeOf = (run: BackupRun) => {
    const succeeded = run.outcome === backupRunOutcome.enum.succeeded;
    return <StatusDot tone={succeeded ? 'green' : 'red'}>{succeeded ? 'Succeeded' : 'Failed'}</StatusDot>;
  };
  const startedByOf = (run: BackupRun) => (
    <Text color="gray" className={SMALL_TEXT}>
      {TRIGGERS[run.trigger]}
      {run.startedBy ? ` by ${run.startedBy}` : ''}
    </Text>
  );
  /** The file it made, or why it made none. */
  const fileOf = (run: BackupRun) => (
    <Flex direction="column" gap="1" minWidth="0">
      {run.fileName && (
        <Text color="gray" className={cx(SMALL_TEXT, 'break-all')}>
          {run.fileName}
          {run.fileSize !== null ? ` · ${sizeOf(run.fileSize)}` : ''}
        </Text>
      )}
      {run.message && (
        <Text color="red" className={SMALL_TEXT}>
          {run.message}
        </Text>
      )}
    </Flex>
  );
  /** A backup that was made: its last verify, and why that failed when it did. */
  const verifyOf = (run: BackupRun) =>
    run.outcome === backupRunOutcome.enum.succeeded && (
      <Flex direction="column" gap="1">
        <VerifiedStatus run={run} />
        {run.verifyOutcome === backupVerifyOutcome.enum.failed && run.verifyMessage && (
          <Text color="red" className={SMALL_TEXT}>
            {run.verifyMessage}
          </Text>
        )}
      </Flex>
    );

  return (
    <>
      {runsQuery.data?.verifyOverdue && (
        <Notice tone="warn" title="No verified backup in 90 days">
          No backup has been verified in the last 90 days. Verify one to be sure it restores: it is restored into a
          scratch database and checked, and nothing is changed.
        </Notice>
      )}
      {phone ? (
        <SectionCard label="Backup runs" description="Every backup this server made or tried, failures too">
          {empty ?? (
            <Flex direction="column" role="list" aria-label="Backup runs">
              {runs.map((run) => (
                <Flex key={run.uuid} role="listitem" direction="column" gap="2" px="4" py="3" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                  <Flex justify="between" align="center" gap="2" wrap="wrap">
                    <Text size="2" weight="medium">
                      {shownInstant(run.startedAt)}
                    </Text>
                    {outcomeOf(run)}
                  </Flex>
                  {startedByOf(run)}
                  {fileOf(run)}
                  {verifyOf(run)}
                </Flex>
              ))}
            </Flex>
          )}
        </SectionCard>
      ) : (
        <TableCard title="Backup runs" note="Every backup this server made or tried, failures too" minWidth="720px" empty={empty}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Started</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Outcome</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Kind</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>File</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Last verify</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {runs.map((run) => (
              <TableRow key={run.uuid}>
                <Table.RowHeaderCell className="whitespace-nowrap">{shownInstant(run.startedAt)}</Table.RowHeaderCell>
                <Table.Cell>{outcomeOf(run)}</Table.Cell>
                <Table.Cell>{startedByOf(run)}</Table.Cell>
                <Table.Cell>{fileOf(run)}</Table.Cell>
                <Table.Cell>{verifyOf(run)}</Table.Cell>
              </TableRow>
            ))}
          </Table.Body>
        </TableCard>
      )}
    </>
  );
};

export default BackupRunsCard;
