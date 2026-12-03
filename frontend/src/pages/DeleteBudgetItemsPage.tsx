import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { Button, Flex, Text } from '@radix-ui/themes';
import {
  BUDGET_ITEM_DELETE_BLOCKED,
  BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH,
  MAX_BUDGET_ITEMS_PER_DELETE,
  type BudgetItemDeletionReport,
  plural,
  joinNames,
} from '@nuggets/shared';
import {
  useArchiveBudgetItemMutation,
  useBudgetItemDeletionReportQuery,
  useBudgetItemsQuery,
  useDeleteBudgetItemsMutation,
  useRestoreBudgetItemMutation,
} from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import SectionCard from '../components/SectionCard';
import Notice from '../components/Notice';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { eyebrowText } from '../components/Eyebrow';
import DeletionBlockers, { type DeletionFix } from '../components/budget/deletion/DeletionBlockers';
import DeletionWarnings from '../components/budget/deletion/DeletionWarnings';
import TransactionsFixDialog from '../components/budget/deletion/TransactionsFixDialog';
import MoveBalanceDialog from '../components/budget/deletion/MoveBalanceDialog';
import AttachmentsFixDialog from '../components/budget/deletion/AttachmentsFixDialog';
import MoveTransfersDialog from '../components/budget/deletion/MoveTransfersDialog';
import { itemsFromParam, type DeletionItem } from '../components/budget/deletion/deletionParts';
import { apiErrorMessage, errorCode, errorStatus } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';

const SUBTITLE = 'What has to be fixed first, and what goes with it.';

/** A message as a sentence of its own: with its full stop. */
const sentence = (text: string): string => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** The items named, as a title says them: their names (up to three), else how many. */
const itemsTitle = (names: readonly string[]): string => (names.length <= 3 ? joinNames(names) : `${names.length} budget items`);

/** The confirmation's list: the items (when the title only counts them), and what goes with them, summed over them. */
function whatGoes(report: BudgetItemDeletionReport): string[] {
  const sum = (pick: (warnings: DeletionItem['warnings']) => number) => report.items.reduce((total, item) => total + pick(item.warnings), 0);
  const counted = (pick: (warnings: DeletionItem['warnings']) => number, one: string, many: string, after = '') => {
    const total = sum(pick);
    return total > 0 && `${plural(total, one, many)}${after}`;
  };
  const closedLines = sum((w) => w.lines.in_closed_months);
  const parts: (string | false)[] = [
    report.items.length > 3 && `The items: ${joinNames(report.items.map((item) => item.name))}`,
    `${plural(sum((w) => w.lines.count), 'line', 'lines')} on the Budget page${closedLines > 0 ? `, ${closedLines} of them in closed months (empty)` : ''}`,
    counted((w) => w.plans_in_open_months, 'planned amount or starting balance', 'planned amounts and starting balances', ' in open months'),
    report.moves_between_deleted > 0 && `${plural(report.moves_between_deleted, 'budget move', 'budget moves')} between them`,
    counted((w) => w.matching_rules, 'matching rule', 'matching rules'),
    counted((w) => w.bills.occurrences, 'bill due date', 'bill due dates'),
    counted((w) => w.retirement_spending.rows, 'retirement plan spending row', 'retirement plan spending rows'),
    counted((w) => w.tags, 'tag', 'tags'),
    counted((w) => w.notes, 'note', 'notes'),
    counted((w) => w.alerts, 'over-budget alert', 'over-budget alerts'),
    counted((w) => w.merchant_suggestions, 'merchant suggestion', 'merchant suggestions'),
    counted((w) => w.notifications, 'notification', 'notifications'),
  ];
  return parts.filter((part): part is string => part !== false);
}

/** Whether the item still has what a fix's dialog is for (a refreshed report may have taken it away). */
const stillBlocks = (kind: DeletionFix, item: DeletionItem): boolean =>
  kind === 'transactions' ? item.blockers.transactions !== null
    : kind === 'balance' ? item.blockers.envelope !== null
      : kind === 'attachments' ? item.blockers.attachments.length > 0
        : item.blockers.moves.length > 0;

/**
 * Deleting budget items, one or several (`/budget-items/delete?items=<uuid>,<uuid>`), history and
 * all. Three lists: the items safe to delete, the ones that need fixing first (each thing in the
 * way, with its fix: any member may run one), and what goes with them. The final Delete is a
 * ledger admin's, and runs only while nothing blocks it; the server checks again as it deletes.
 */
const DeleteBudgetItemsPage: React.FC = () => {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const uuids = useMemo(() => itemsFromParam(params.get('items')), [params]);
  const reportQuery = useBudgetItemDeletionReportQuery(uuids);
  const { data: budgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const remove = useDeleteBudgetItemsMutation();
  const archive = useArchiveBudgetItemMutation();
  const restore = useRestoreBudgetItemMutation();
  const confirmation = useConfirmation();
  const [fix, setFix] = useState<{ kind: DeletionFix; uuid: string } | null>(null);
  // The delete's own check found a closed month whose figures would have moved: nothing was deleted.
  const [guardFailure, setGuardFailure] = useState<string | null>(null);

  // A fix's dialog is open while its item still has what it fixes: once a refreshed report
  // shows that gone (fixed meanwhile, elsewhere), it closes rather than say something false.
  const fixedItem = fix ? reportQuery.data?.items.find((item) => item.uuid === fix.uuid) : undefined;
  const fixing = fix && fixedItem && stillBlocks(fix.kind, fixedItem) ? fixedItem : null;
  if (fix && reportQuery.data && !reportQuery.isPlaceholderData && !fixing) setFix(null);

  // The items the address names: the next list is made from them, never from the report on
  // screen, which may still be the previous one while the next loads.
  const setItems = (next: readonly string[]) => setParams({ items: next.join(',') }, { replace: true });
  const refresh = () => void reportQuery.refetch();
  // After a refused fix: the report as the server has it now, for the dialog to work its change out again.
  const refetchReport = async () => (await reportQuery.refetch()).data;
  const back = () => navigate(-1);

  if (uuids.length === 0) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Planning" title="Delete budget items" onBack={back} />
        <EmptyState
          title="No budget items chosen"
          description="Open a budget item and choose Delete, or select several on the Budget page."
          action={<Button asChild variant="soft" color="gray"><Link to="/budgets">Go to the budget</Link></Button>}
        />
      </PageContainer>
    );
  }

  const report = reportQuery.data;
  // A 404, on the first load or a refresh: an item has gone (deleted or merged by someone else).
  const gone = reportQuery.isError && errorStatus(reportQuery.error) === 404;
  if (!report || gone) {
    if (reportQuery.isError) {
      if (gone) {
        return (
          <PageContainer>
            <PageHeader eyebrow="Planning" title="Budget item not found" onBack={back} />
            <EmptyState
              title={uuids.length === 1 ? 'This budget item isn’t in this ledger' : 'One of these budget items isn’t in this ledger'}
              description="It may have been deleted or merged meanwhile."
              action={<Button asChild variant="soft" color="gray"><Link to="/budgets">Go to the budget</Link></Button>}
            />
          </PageContainer>
        );
      }
      return (
        <LoadError
          title="Couldn’t load what deleting takes"
          message="The report on these budget items didn’t load. Try again in a moment."
          error={reportQuery.error}
          onRetry={refresh}
          retrying={reportQuery.isFetching}
        />
      );
    }
    return (
      <PageContainer>
        <PageLoader label="Working out what deleting takes…" />
      </PageContainer>
    );
  }

  const names = report.items.map((item) => item.name);
  const several = report.items.length > 1;
  const safe = report.items.filter((item) => item.safe);
  const blockedCount = report.items.length - safe.length;
  // The items the report on screen is about (the delete sends these: it runs only once the
  // report is the address's own).
  const inDelete = report.items.map((item) => item.uuid);
  // Never a fix's target: an item being deleted, as the address names them or the report on screen does.
  const excluded = [...new Set([...uuids, ...inDelete])];
  const idOf = (uuid: string) => budgetItems.find((item) => item.uuid === uuid)?.id;
  // A refresh that failed leaves the last report on screen, which may be out of date.
  const refreshFailed = reportQuery.isError;
  // Delete runs on a report that is the address's own and fresh: not the previous one while the
  // next loads, not a cached one while it is asked for again, not one a refresh failed to renew.
  const ready = report.can_delete && !reportQuery.isPlaceholderData && !reportQuery.isFetching && !refreshFailed;

  const addItem = (uuid: string) => {
    if (uuids.includes(uuid) || uuids.length >= MAX_BUDGET_ITEMS_PER_DELETE) return;
    setItems([...uuids, uuid]);
  };
  // An item may be left out while another stays: counted on the address, so two quick clicks
  // (the report not caught up yet) never leave it naming none.
  const mayLeaveOut = (uuid: string) => uuids.length > 1 && uuids.includes(uuid);
  const leaveOut = (uuid: string) => {
    const next = uuids.filter((one) => one !== uuid);
    if (next.length > 0 && next.length < uuids.length) setItems(next);
  };

  const askDelete = async () => {
    const sure = await confirmation.confirmAsync({
      title: `Delete ${itemsTitle(names)} for good?`,
      message: `This can’t be undone, and nothing in the ledger will name ${several ? 'them' : 'it'} afterwards. Account balances and closed months’ figures don’t change. Going with ${several ? 'them' : 'it'}:`,
      details: whatGoes(report),
      confirmText: several ? `Delete ${report.items.length} budget items` : 'Delete',
      variant: 'danger',
    });
    if (!sure) return;
    setGuardFailure(null);
    try {
      const answer = await remove.mutateAsync(inDelete);
      toast.success(`${itemsTitle(answer.deleted.map((item) => item.name))} deleted`);
      navigate('/budgets');
    } catch (error) {
      const code = errorCode(error);
      if (code === BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH) {
        setGuardFailure(apiErrorMessage(error, 'Something else went wrong, and nothing was deleted.'));
      } else {
        toast.error(apiErrorMessage(error, 'Couldn’t delete them. Nothing was deleted.'));
      }
      // Something blocks it again (filed, moved or closed while the page was open): the fresh report shows what.
      if (code === BUDGET_ITEM_DELETE_BLOCKED || code === BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH) refresh();
    }
  };

  const askArchive = async (item: DeletionItem) => {
    const sure = await confirmation.confirmAsync({
      title: `Archive ${item.name} instead?`,
      message: 'It leaves the Budget page, new periods and the budget-item pickers, and keeps its history, so closed months stay as they are. You can restore it later.',
      confirmText: 'Archive',
      variant: 'warning',
    });
    if (!sure) return;
    try {
      await archive.mutateAsync(item.uuid);
      toast.success(`${item.name} archived`);
      if (mayLeaveOut(item.uuid)) leaveOut(item.uuid);
      else if (!uuids.some((one) => one !== item.uuid)) navigate('/budgets');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t archive it. Nothing was changed.'));
    }
  };

  const status = report.can_delete
    ? report.may_delete
      ? `Nothing blocks the delete. Read what goes with ${several ? 'them' : 'it'}, then Delete.`
      : 'Nothing blocks the delete. A ledger admin makes the final delete: send one this page.'
    : `${several ? `${blockedCount} of the ${report.items.length} items ${blockedCount === 1 ? 'needs' : 'need'}` : 'It needs'} fixing first. ${
      report.may_delete ? 'Once nothing blocks the delete, Delete is ready.' : 'You can make every fix here; a ledger admin makes the final delete.'
    }`;

  const askRestore = async (item: DeletionItem) => {
    const sure = await confirmation.confirmAsync({
      title: `Restore ${item.name}?`,
      message: 'An archived envelope’s money can’t be moved. Restored, it is back on the Budget page and in the pickers, and its balance can be moved; then it can be deleted.',
      confirmText: 'Restore',
      variant: 'info',
    });
    if (!sure) return;
    try {
      await restore.mutateAsync(item.uuid);
      toast.success(`${item.name} restored`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t restore it. Nothing was changed.'));
    }
  };

  const dialogProps = fixing ? { item: fixing, excluded, onClose: () => setFix(null), onRefused: refetchReport } : null;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Planning', several ? 'Budget items' : 'Budget item')}
        title={`Delete ${itemsTitle(names)}`}
        subtitle={SUBTITLE}
        onBack={back}
        {...(report.may_delete
          ? {
              actions: (
                <Button size="3" color="red" disabled={!ready || remove.isPending} loading={remove.isPending} onClick={() => void askDelete()}>
                  {several ? `Delete ${report.items.length} items…` : 'Delete…'}
                </Button>
              ),
            }
          : {})}
      />
      <PageStack>
        {guardFailure && (
          <Notice tone="danger" title="Nothing was deleted">
            {guardFailure}
          </Notice>
        )}
        {refreshFailed && (
          <Notice
            tone="danger"
            title="This report couldn’t be refreshed"
            actions={<Button size="1" variant="soft" color="gray" loading={reportQuery.isFetching} onClick={refresh}>Try again</Button>}
          >
            <Text as="span" className="block">{sentence(apiErrorMessage(reportQuery.error, 'The server didn’t answer'))}</Text>
            <Text as="span" className="block">
              What it shows may be out of date{report.may_delete ? ', so Delete waits for a fresh one' : ''}.
            </Text>
          </Notice>
        )}
        <Notice tone={report.can_delete ? 'success' : 'warn'}>{status}</Notice>

        {safe.length > 0 && (
          <SectionCard label="Safe to delete" description={blockedCount > 0 ? 'Nothing keeps these from being deleted.' : undefined}>
            <Flex asChild direction="column">
              <ul aria-label="Safe to delete">
                {safe.map((item) => (
                  <Flex asChild key={item.uuid} justify="between" align="center" gap="3" wrap="wrap" px="20px" py="14px" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                    <li>
                      <Flex direction="column" minWidth="0">
                        <Text size="2" weight="medium">{item.name}{item.archived ? ' (archived)' : ''}</Text>
                        <Text color="gray" className="note-text">Nothing blocks it.</Text>
                      </Flex>
                      {mayLeaveOut(item.uuid) && (
                        <Button size="1" variant="ghost" color="gray" onClick={() => leaveOut(item.uuid)}>
                          Leave out of this delete
                        </Button>
                      )}
                    </li>
                  </Flex>
                ))}
              </ul>
            </Flex>
          </SectionCard>
        )}

        <DeletionBlockers
          report={report}
          idOf={idOf}
          inDelete={excluded}
          canAddItems={uuids.length < MAX_BUDGET_ITEMS_PER_DELETE}
          onFix={(kind, item) => setFix({ kind, uuid: item.uuid })}
          onAddItem={addItem}
          onRemoveItem={leaveOut}
          canLeaveOut={mayLeaveOut}
          onArchive={(item) => void askArchive(item)}
          onRestore={(item) => void askRestore(item)}
        />

        <DeletionWarnings report={report} />
      </PageStack>

      {dialogProps && fix?.kind === 'transactions' && <TransactionsFixDialog {...dialogProps} />}
      {dialogProps && fix?.kind === 'balance' && <MoveBalanceDialog {...dialogProps} />}
      {dialogProps && fix?.kind === 'attachments' && <AttachmentsFixDialog {...dialogProps} />}
      {dialogProps && fix?.kind === 'moves' && <MoveTransfersDialog {...dialogProps} />}
      <ConfirmationDialog {...confirmation.dialogProps} />
    </PageContainer>
  );
};

export default DeleteBudgetItemsPage;
