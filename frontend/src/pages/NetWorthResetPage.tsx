import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Button, Link } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { logger } from '../utils/logger';
import { clearNetWorthSnapshots, rebuildNetWorthHistory, type NetWorthRebuildResult } from '../services/api';
import { useConfirmation } from '../hooks/useConfirmation';
import ConfirmationDialog from '../components/ConfirmationDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import Notice from '../components/Notice';
import StepList, { type Step } from '../components/StepList';
import { MEDIUM_DATE, formatCalendarDate } from '../utils/dateUtils';
import PageContainer, { PageStack } from '../components/PageContainer';

/** Where a rebuild stands: not started, on one of its two requests, finished, or stopped by an error. */
type Phase = 'idle' | 'clearing' | 'rebuilding' | 'done' | 'failed';

const count = (n: number, one: string, many: string): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** How many snapshots DELETE /net-worth/clear says it removed, when its answer says. */
const removedCount = (answer: unknown): number | null => {
  const value = (answer as { deleted_count?: unknown } | null)?.deleted_count;
  return typeof value === 'number' ? value : null;
};

/** What a finished rebuild made: "365 daily snapshots, 52 weekly aggregates, 12 monthly aggregates from … to …". */
const rebuiltSummary = (result: NetWorthRebuildResult): string => {
  const made = [];
  if (result.snapshots_created) made.push(count(result.snapshots_created, 'daily snapshot', 'daily snapshots'));
  if (result.weekly_aggregates) made.push(count(result.weekly_aggregates, 'weekly aggregate', 'weekly aggregates'));
  if (result.monthly_aggregates) made.push(count(result.monthly_aggregates, 'monthly aggregate', 'monthly aggregates'));
  const range =
    result.earliest_date && result.latest_date
      ? `, from ${formatCalendarDate(result.earliest_date, 'en-US', MEDIUM_DATE)} to ${formatCalendarDate(result.latest_date, 'en-US', MEDIUM_DATE)}`
      : '';
  return made.length > 0 ? `Created ${made.join(', ')}${range}.` : `No snapshots were created${range}.`;
};

const NetWorthResetPage: React.FC = () => {
  const { confirmAsync, dialogProps } = useConfirmation();
  const [phase, setPhase] = useState<Phase>('idle');
  // The request a failed rebuild stopped on.
  const [failedAt, setFailedAt] = useState<'clearing' | 'rebuilding' | null>(null);
  const [removed, setRemoved] = useState<number | null>(null);
  const [result, setResult] = useState<NetWorthRebuildResult | null>(null);
  const running = phase === 'clearing' || phase === 'rebuilding';

  const handleRebuild = async () => {
    const confirmed = await confirmAsync({
      title: 'Rebuild net worth history',
      message:
        "This deletes every net worth snapshot in this ledger and recalculates the history from your transactions. It can't be undone, and it changes no transactions.",
      variant: 'warning',
      confirmText: 'Rebuild net worth',
      cancelText: 'Cancel',
      details: [
        'Every existing net worth snapshot is deleted (daily, weekly and monthly)',
        'Each day is recalculated from your first transaction to today',
        'It may take several minutes on a long history',
        'The net worth chart may show different values afterwards',
      ],
    });

    if (!confirmed) return;

    setFailedAt(null);
    setRemoved(null);
    setResult(null);
    let at: 'clearing' | 'rebuilding' = 'clearing';
    try {
      // Step 1: clear the existing snapshots.
      setPhase('clearing');
      setRemoved(removedCount(await clearNetWorthSnapshots()));

      // Step 2: rebuild the history.
      at = 'rebuilding';
      setPhase('rebuilding');
      setResult(await rebuildNetWorthHistory());

      // Step 3: the person checks what it made.
      setPhase('done');
      toast.success('Net worth history was rebuilt');
    } catch (error) {
      logger.error({ err: error }, 'Net worth rebuild failed');
      setFailedAt(at);
      setPhase('failed');
      toast.error('Failed to rebuild net worth history');
    }
  };

  const reached = (step: 'clearing' | 'rebuilding'): boolean => phase === step || (phase === 'failed' && failedAt === step);
  const cleared = phase === 'rebuilding' || phase === 'done' || (phase === 'failed' && failedAt === 'rebuilding');
  const steps: Step[] = [
    {
      title: 'Clear snapshots',
      status: cleared ? 'done' : reached('clearing') ? 'current' : 'todo',
      ...(cleared && removed !== null
        ? { note: `${removed.toLocaleString()} removed` }
        : phase === 'clearing'
          ? { note: 'Deleting…' }
          : phase === 'failed' && failedAt === 'clearing'
            ? { note: "Didn't finish" }
            : {}),
    },
    {
      title: 'Rebuild history',
      status: phase === 'done' ? 'done' : reached('rebuilding') ? 'current' : 'todo',
      ...(phase === 'done' && result
        ? { note: count(result.total_days, 'day', 'days') }
        : phase === 'rebuilding'
          ? { note: 'Recalculating every day…' }
          : phase === 'failed' && failedAt === 'rebuilding'
            ? { note: "Didn't finish" }
            : {}),
    },
    {
      title: 'Check results',
      status: phase === 'done' ? 'current' : 'todo',
      ...(phase === 'done'
        ? {
            note: (
              <Link asChild>
                <RouterLink to="/reports/networth">Open the net worth report</RouterLink>
              </Link>
            ),
          }
        : {}),
    },
  ];

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · This ledger"
        title="Net worth rebuild"
        subtitle="Recalculate net worth history from your transactions."
      />

      <PageStack>
        <Notice tone="warn" title="When to use this">
          Use this after importing old transactions or fixing balances, or when the net worth chart looks wrong or
          won&apos;t load. It deletes and rebuilds every snapshot; it changes no transactions.
        </Notice>

        <StepList label="Rebuild steps" steps={steps} />

        {phase === 'done' && result && <Notice tone="success" title="Rebuilt">{rebuiltSummary(result)}</Notice>}
        {phase === 'done' && result?.warning && (
          <Notice tone="warn" title="The weekly and monthly figures weren't finished">
            The daily snapshots were created, but aggregating them partly failed. Run the rebuild again to retry.
          </Notice>
        )}
        {phase === 'failed' && (
          <Notice tone="danger" title="The rebuild didn't finish">
            {failedAt === 'rebuilding'
              ? 'The old snapshots were deleted, but the history was not rebuilt. Run it again.'
              : "The snapshots weren't cleared, so nothing was rebuilt. Try again."}
          </Notice>
        )}

        <SettingsSection
          title="Rebuild"
          description="Deletes every net worth snapshot (daily, weekly and monthly), then recalculates each day from this ledger's first transaction to today and aggregates the weeks and months again. A long history can take several minutes."
          actions={
            <Button size="3" onClick={() => void handleRebuild()} disabled={running} loading={running}>
              Rebuild net worth history
            </Button>
          }
        />
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default NetWorthResetPage;
