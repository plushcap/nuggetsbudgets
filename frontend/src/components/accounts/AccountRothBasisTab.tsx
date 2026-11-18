import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Flex, IconButton, Link, Table, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import type { BasisRule } from '@nuggets/shared';
import type { Account } from '../../services/api';
import SectionCard from '../SectionCard';
import StatBand, { Stat } from '../StatBand';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import Notice from '../Notice';
import EmptyState from '../EmptyState';
import PageLoader from '../PageLoader';
import LoadError from '../LoadError';
import StatusDot from '../StatusDot';
import ConfirmationDialog from '../ConfirmationDialog';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { useDeleteBasisEntry, useRetirementBasisQuery, useUpdateBasisEntry } from '../../hooks/queries';
import { useConfirmation } from '../../hooks/useConfirmation';
import { apiErrorMessage } from '../../utils/errors';
import { centsOf } from '../../utils/currency';
import { formatCalendarDate } from '../../utils/dateUtils';
import { BasisRuleDialog, ConversionDialog, OpeningBasisDialog } from './RothBasisDialogs';
import { entryRows, layerRows, nothingRecorded, reviewText, rothSummary, ruleSentence, unusedByPlan, untaggedText, type EntryFilter, type LayerTone } from './rothBasisView';

const LAYER_TONE: Record<LayerTone, 'green' | 'amber' | 'gray'> = { free: 'green', waiting: 'amber', note: 'gray' };
const ENTRIES_ID = 'roth-basis-entries';

interface AccountRothBasisTabProps {
  account: Pick<Account, 'uuid' | 'name' | 'id'>;
  /** The account's balance (the one balance definition), for a mixed account's Roth share; null when unknown. */
  accountBalance?: string | number | null | undefined;
}

/**
 * The account page's Roth basis tab (Roth and mixed accounts): what was put into the Roth money,
 * which comes out before 59½ without tax, as Retirement reads it to tax early withdrawals. The
 * summary (Roth balance, basis, implied earnings, untagged deposits), a notice for deposits to tag
 * and one for a basis above the balance, the layers with their five-year dates, the Roth entries
 * and the tagging rules; the opening basis, a conversion and a rule are added in dialogs. What it
 * shows is worked out in rothBasisView.ts.
 */
const AccountRothBasisTab: React.FC<AccountRothBasisTabProps> = ({ account, accountBalance = null }) => {
  const query = useRetirementBasisQuery(account.uuid);
  const [dialog, setDialog] = useState<'opening' | 'conversion' | 'rule' | null>(null);
  const [rule, setRule] = useState<BasisRule | null>(null);
  const [filter, setFilter] = useState<EntryFilter>('roth');
  const deleteEntry = useDeleteBasisEntry();
  const updateEntry = useUpdateBasisEntry();
  const { confirmAsync, dialogProps } = useConfirmation();

  if (query.isError) {
    return (
      <LoadError
        title="The Roth basis didn’t load"
        message="This account’s Roth basis didn’t load. Nothing has changed; try again."
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!query.data) return <PageLoader label="Loading the Roth basis..." />;
  const basis = query.data;
  const summary = rothSummary(basis, accountBalance === null ? null : centsOf(accountBalance));
  const todayYear = Number(basis.as_of.slice(0, 4));
  const entries = entryRows(basis, filter);
  const review = reviewText(basis);
  const confirmEntry = async (uuid: string) => {
    try {
      await updateEntry.mutateAsync({ uuid, body: { needs_confirmation: false } });
      toast.success('Confirmed');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not confirm it'));
    }
  };
  const toTag = `/transactions?basisToTag=true&accountId=${account.id}`;
  const openRule = (next: BasisRule | null) => {
    setRule(next);
    setDialog('rule');
  };
  const removeEntry = async (uuids: string[]) => {
    if (!(await confirmAsync({ title: 'Remove this conversion?', message: 'Only what it counts as for tax is removed; no transaction changes.', variant: 'danger', confirmText: 'Remove' }))) return;
    try {
      for (const uuid of uuids) await deleteEntry.mutateAsync(uuid);
      toast.success('Conversion removed');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not remove it'));
    }
  };

  const actions = (
    <Flex gap="2" wrap="wrap">
      <Button variant="outline" color="gray" onClick={() => setDialog('conversion')}>
        Record a conversion
      </Button>
      <Button onClick={() => setDialog('opening')}>Add opening basis</Button>
    </Flex>
  );

  const body = nothingRecorded(basis) ? (
    <EmptyState
      bare
      level={3}
      title="No Roth basis recorded"
      description="Contributions and conversions can come out before 59½ without tax; earnings can’t. Enter an opening basis from your records (a total as of a date, plus conversions by year), then tag deposits as they arrive. Until then Retirement takes the whole Roth balance as contributions, free of tax and the 10% at any age, which understates the tax on an early withdrawal."
      action={
        <Flex gap="2" wrap="wrap" justify="center">
          <Button variant="outline" color="gray" asChild>
            <RouterLink to={toTag}>Tag transactions ({summary.untaggedCount})</RouterLink>
          </Button>
          <Button onClick={() => setDialog('opening')}>Add opening basis</Button>
        </Flex>
      }
    />
  ) : (
    <Flex direction="column" gap="5">
      {unusedByPlan(basis) && (
        <Notice tone="info" title="Retirement doesn’t use these entries yet">
          They cover only the history synced here. Until an opening basis or the first Roth year is set, Retirement takes the whole Roth balance as contributions, free of tax and the 10%. Add the opening basis to have it use them.
        </Notice>
      )}
      <StatBand surface="card" label="Roth basis at a glance">
        <Stat label="Roth balance" value={summary.rothBalanceCents === null ? 'Unavailable' : <Money amount={summary.rothBalanceCents / 100} />} note={summary.rothBalanceNote} />
        <Stat label="Roth basis" value={<Money amount={summary.basisCents / 100} />} note="Contributions + conversions" />
        <Stat
          label="Implied earnings"
          value={summary.impliedEarningsCents === null ? 'Unavailable' : <Money amount={summary.impliedEarningsCents / 100} />}
          note="Balance minus basis"
          {...(summary.impliedEarningsCents !== null && summary.impliedEarningsCents < 0 ? { tone: 'red' as const } : {})}
        />
        <Stat
          label="Untagged"
          value={summary.untaggedCount}
          note={
            summary.untaggedCount === 0 ? (
              'Every deposit and withdrawal is tagged'
            ) : (
              <>
                <Money amount={summary.untaggedCents / 100} /> not yet in the basis
              </>
            )
          }
          {...(summary.untaggedCount > 0 ? { tone: 'amber' as const } : {})}
        />
      </StatBand>

      {summary.untaggedCount > 0 && (
        <Notice
          tone="warn"
          title={`${summary.untaggedCount} ${summary.untaggedCount === 1 ? 'transaction isn’t' : 'transactions aren’t'} tagged`}
          actions={
            <Link asChild size="2" weight="medium" underline="always">
              <RouterLink to={toTag}>Tag them →</RouterLink>
            </Link>
          }
        >
          {untaggedText(basis, (day) => formatCalendarDate(day, undefined, { month: 'short', day: 'numeric' }))} Until they’re tagged they don’t count toward the basis.
        </Notice>
      )}
      {summary.basisOverBalanceCents > 0 && (
        <Notice
          tone="danger"
          title={`The basis is ${ledgerMoney(summary.basisOverBalanceCents / 100)} more than the Roth balance`}
          actions={
            <Link size="2" weight="medium" underline="always" href={`#${ENTRIES_ID}`}>
              Review entries →
            </Link>
          }
        >
          That can happen after a loss, but more often a deposit is counted twice or the balance is out of date. Retirement treats earnings as $0.00 until it’s fixed.
        </Notice>
      )}

      {review && (
        <Notice
          tone="warn"
          title="Entries to review"
          actions={
            <Link size="2" weight="medium" underline="always" href={`#${ENTRIES_ID}`} onClick={() => setFilter('review')}>
              Review →
            </Link>
          }
        >
          {review}
        </Notice>
      )}

      <TableCard title="Layers" minWidth="480px">
        <Table.Body>
          {layerRows(basis, todayYear).map((row) => (
            <TableRow key={row.key} {...(row.earnings ? { className: 'bg-[var(--gray-2)]' } : {})}>
              <Table.RowHeaderCell>
                <Text weight={row.earnings ? 'regular' : 'medium'}>{row.label}</Text>
              </Table.RowHeaderCell>
              <MoneyCell>
                <Money amount={row.cents / 100} />
              </MoneyCell>
              <Table.Cell>
                <StatusDot tone={LAYER_TONE[row.tone]} weight="regular" variant={row.tone === 'note' ? 'plain' : 'status'}>
                  {row.status}
                </StatusDot>
              </Table.Cell>
            </TableRow>
          ))}
        </Table.Body>
      </TableCard>

      <Box id={ENTRIES_ID}>
        <TableCard
          title={filter === 'review' ? 'Entries to review' : 'Entries'}
          {...(filter === 'review'
            ? {
                actions: (
                  <Button size="1" variant="ghost" onClick={() => setFilter('roth')}>
                    Show the Roth entries
                  </Button>
                ),
              }
            : {})}
          {...(entries.length === 0 ? { empty: <EmptyState bare compact level="none" title={filter === 'review' ? 'Nothing to review' : 'No entries yet'} description={filter === 'review' ? 'Every entry fits its transaction and is confirmed.' : 'Tag a deposit, or add the opening basis.'} /> } : {})}
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Kind</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Tax year</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Amount</MoneyHeaderCell>
              <Table.ColumnHeaderCell>From</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {entries.map((row) => (
              <TableRow key={row.key}>
                <Table.Cell>
                  {row.transactionUuid ? (
                    <Link asChild>
                      <RouterLink to={`/transactions/${row.transactionUuid}`}>{formatCalendarDate(row.date)}</RouterLink>
                    </Link>
                  ) : (
                    formatCalendarDate(row.date)
                  )}
                </Table.Cell>
                <Table.Cell>{row.kind}</Table.Cell>
                <Table.Cell>{row.taxYear ?? '—'}</Table.Cell>
                <MoneyCell>
                  <Money amount={row.cents / 100} />
                </MoneyCell>
                <Table.Cell>
                  <Flex gap="2" align="center" wrap="wrap">
                    <Text color="gray">{row.from}</Text>
                    {row.stale && row.transactionUuid && (
                      <Link asChild size="1" color="red">
                        <RouterLink to={`/transactions/${row.transactionUuid}`}>Doesn’t fit its transaction: fix it there</RouterLink>
                      </Link>
                    )}
                  </Flex>
                </Table.Cell>
                <ActionsCell>
                  {row.confirmUuid && (
                    <Button size="1" variant="soft" onClick={() => void confirmEntry(row.confirmUuid ?? '')}>
                      Confirm
                    </Button>
                  )}
                  {row.removableUuids.length > 0 && (
                    <IconButton size="1" variant="ghost" color="gray" aria-label="Remove this conversion" onClick={() => void removeEntry(row.removableUuids)}>
                      <Trash2 size={14} />
                    </IconButton>
                  )}
                </ActionsCell>
              </TableRow>
            ))}
          </Table.Body>
        </TableCard>
      </Box>

      <TableCard
        title="Tagging rules"
        actions={
          <Button size="1" variant="outline" color="gray" onClick={() => openRule(null)}>
            Add rule
          </Button>
        }
        {...(basis.rules.length === 0
          ? {
              empty: (
                <EmptyState
                  bare
                  compact
                  level="none"
                  title="No rules"
                  description={
                    basis.account.workplace
                      ? 'Payroll deposits are split by the plan’s contribution settings. A rule says otherwise for those it matches.'
                      : 'New deposits wait for you to tag them. A rule tags those it matches as they sync.'
                  }
                />
              ),
            }
          : {})}
      >
        <Table.Body>
          {basis.rules.map((r) => {
            const { sentence, detail } = ruleSentence(r);
            return (
              <TableRow key={r.uuid}>
                <Table.Cell>
                  <Text>{sentence}</Text>
                  <Text size="1" color="gray">
                    {' '}
                    · {detail}
                  </Text>
                </Table.Cell>
                <ActionsCell>
                  <Button size="1" variant="ghost" onClick={() => openRule(r)} aria-label={`Edit the rule: ${sentence}`}>
                    Edit
                  </Button>
                </ActionsCell>
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>
    </Flex>
  );

  return (
    <SectionCard title="Roth basis" description="The money put in, which can come out before 59½ without tax. Retirement uses it to tax early withdrawals." aside={actions}>
      {body}
      <OpeningBasisDialog open={dialog === 'opening'} onOpenChange={(open) => setDialog(open ? 'opening' : null)} accountUuid={account.uuid} basis={basis} />
      <ConversionDialog open={dialog === 'conversion'} onOpenChange={(open) => setDialog(open ? 'conversion' : null)} accountUuid={account.uuid} />
      <BasisRuleDialog open={dialog === 'rule'} onOpenChange={(open) => setDialog(open ? 'rule' : null)} accountUuid={account.uuid} rule={rule} />
      <ConfirmationDialog {...dialogProps} />
    </SectionCard>
  );
};

export default AccountRothBasisTab;
