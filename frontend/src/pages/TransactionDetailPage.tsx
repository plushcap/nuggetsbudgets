import React, { useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Button, Link } from '@radix-ui/themes';
import { useQueryClient } from '@tanstack/react-query';
import type { TransactionWithSplits } from '@nuggets/shared';
import {
  useTransactionQuery,
  useTransactionTagsQuery,
  useBudgetItemsQuery,
  useBudgetPeriodsQuery,
  useMerchantsQuery,
  useUsersQuery,
  useTagsQuery,
  useTransactionAttachmentsQuery,
  useDeleteTransactionMutation,
  useTransactionNeighboursQuery,
  transactionKeys,
} from '../hooks/queries';
import { getTransaction } from '../services/api';
import { returnToPageOf, transactionListContextFor } from '../utils/transactionListContext';
import { useConfirmation, type UseConfirmationReturn } from '../hooks/useConfirmation';
import PageLoader from '../components/PageLoader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import LoadError from '../components/LoadError';
import ConfirmationDialog from '../components/ConfirmationDialog';
import DetailLayout from '../components/DetailLayout';
import TaxSourceCard from '../components/transactions/TaxSourceCard';
import { ledgerMoney } from '../components/LedgerMoneyFormat';
import RecordActivity from '../components/RecordActivity';
import RecordNotifyBanner from '../components/RecordNotifyBanner';
import { TransactionDetailHeader, type TransactionNeighbourLinks } from '../components/transactions/TransactionDetailHeader';
import { TransactionInfoCard } from '../components/transactions/TransactionInfoCard';
import { isTransferSide } from '../components/transactions/SplitAllocationsCard';
import { SplitEditorDialog } from '../components/transactions/SplitEditor';
import { TransactionSidebar } from '../components/transactions/TransactionSidebar';
import { useSplitEditor } from '../components/transactions/useSplitEditor';
import { useTransactionEditor, type TransactionEditor } from '../components/transactions/useTransactionEditor';
import type { Attachment, BudgetItem, BudgetPeriod, MerchantLite, User } from '../services/api';
import type { Tag } from '../components/TagSelector';
import { DateUtils } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import { sameOriginPath } from '../utils/safeUrls';
import { closedPeriodAmong, isPeriodClosed, periodKey } from '../utils/budgetPeriods';
import Notice from '../components/Notice';
import { pairWord } from '../utils/vocabularyOptions';

interface TransactionRecordProps {
  transaction: TransactionWithSplits;
  editor: TransactionEditor;
  budgetItems: BudgetItem[];
  budgetPeriods: BudgetPeriod[];
  merchants: MerchantLite[];
  users: User[];
  tags: Tag[];
  attachments: Attachment[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
  onBack: () => void;
  onDelete: () => void;
  /** The pages of the transactions before and after it in the list it was opened from; left out when it wasn't opened from one. */
  neighbours?: TransactionNeighbourLinks | undefined;
}

/**
 * The closed budget period the transaction, or one of its splits, is filed under, or null. The
 * server keeps such a transaction as it is until an admin reopens the period; the page shows
 * it locked, and why.
 */
const closedPeriodOf = (transaction: TransactionWithSplits, budgetPeriods: BudgetPeriod[]): BudgetPeriod | null =>
  closedPeriodAmong(budgetPeriods, [
    transaction.budget_period_id,
    ...(transaction.split_children ?? []).map((split) => split.budget_period_id),
  ]);

/**
 * The record once it has loaded: the header with its actions, then two columns: the details
 * and the activity thread, beside what it did to the balance, its attachments, its splits and
 * what its import said. Splits are edited in a dialog the header's Split (or the card's Edit
 * splits) opens.
 */
const TransactionRecord: React.FC<TransactionRecordProps> = ({
  transaction,
  editor,
  budgetItems,
  budgetPeriods,
  merchants,
  users,
  tags,
  attachments,
  confirmAsync,
  onBack,
  onDelete,
  neighbours,
}) => {
  const splitEditor = useSplitEditor({ transaction, confirmAsync, whileSaving: editor.whileSaving });
  // A side of a transfer isn't split (the server refuses it), and one split already is edited
  // from its card.
  // The server's word comes first: it also locks a side of a transfer by the other side's
  // period, and a split by its parent's, which the row's own periods don't show.
  const closedName = transaction.closed_period_name ?? closedPeriodOf(transaction, budgetPeriods)?.name ?? null;
  const closedPeriod = closedName === null ? null : (budgetPeriods.find((period) => isPeriodClosed(period) && period.name === closedName) ?? null);
  const locked = closedName !== null;
  const canStartSplit = !locked && !transaction.is_split_parent && !isTransferSide(transaction);

  return (
    <>
      <TransactionDetailHeader
        transaction={transaction}
        isEditing={editor.isEditing}
        saving={editor.saving}
        onBack={onBack}
        onToggleApproval={() => void editor.toggleApproval()}
        onEdit={editor.startEditing}
        onDelete={onDelete}
        onSplit={canStartSplit ? splitEditor.start : undefined}
        locked={locked}
        neighbours={neighbours}
      />

      <PageStack>
        {/* Agent notify banner (open questions/flags) for this transaction */}
        <RecordNotifyBanner subjectType="transaction" subjectUuid={transaction.uuid} />

        {closedName !== null && (
          <Notice
            tone="info"
            title={`${closedName} is closed`}
            actions={
              closedPeriod ? (
                <Link asChild size="2" weight="medium" underline="always">
                  <RouterLink to={`/close-out?period=${periodKey(closedPeriod)}`}>Open close-out</RouterLink>
                </Link>
              ) : undefined
            }
          >
            This transaction, a split of it or the other side of its {pairWord(transaction.type)} is filed under a closed budget period, so its amount, date,
            budget and review status stay as they are. Its notes, tags, attachments and assignee can still change. An admin of this ledger
            can reopen {closedName} from Close-out.
          </Notice>
        )}

        <DetailLayout
          side={
            <>
              {/* A retirement account's transaction: which money it is (nothing for another account's). */}
              <TaxSourceCard transactionUuid={transaction.uuid} />
              <TransactionSidebar
                transaction={transaction}
                attachments={attachments}
                splitEditor={splitEditor}
                saving={editor.saving}
                confirmAsync={confirmAsync}
                locked={locked}
              />
            </>
          }
        >
          <TransactionInfoCard
            transaction={transaction}
            editor={editor}
            budgetItems={budgetItems}
            budgetPeriods={budgetPeriods}
            merchants={merchants}
            users={users}
            tags={tags}
            onDelete={onDelete}
            lockedBy={closedName ?? undefined}
          />
          {/* Agent & human activity / reasoning log for this transaction */}
          <RecordActivity subjectType="transaction" subjectUuid={transaction.uuid} />
        </DetailLayout>
      </PageStack>

      <SplitEditorDialog
        resplit={transaction.is_split_parent}
        editor={splitEditor}
        amount={transaction.amount}
        budgetItems={budgetItems}
        tags={tags}
        saving={editor.saving}
      />
    </>
  );
};

/** A uuid, as the `split` parameter must be to be read. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One transaction: who and how much in the header, with Mark reviewed, Split, Delete and Edit;
 * its details (shown, or edited with each field saving on its own: useTransactionEditor) and
 * the activity on it; and beside them its balance impact, attachments, splits and import. A
 * split's own page is its parent's.
 */
const TransactionDetailPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  // Each transaction is a page of its own: stepping to the next one leaves this one as any
  // other way out does (a field's save still waiting runs, what was typed and not saved goes),
  // and the next starts clean.
  return <TransactionDetail key={uuid} uuid={uuid} />;
};

const TransactionDetail: React.FC<{ uuid: string | undefined }> = ({ uuid }) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const startInEditMode = searchParams.get('edit') === 'true';
  // The page it was opened from, a path on this app (searchParams has decoded it once, which
  // is all it was encoded): the list the arrows step through, and where Back leads.
  const openedFrom = sameOriginPath(searchParams.get('returnTo'));
  const returnTo = openedFrom ?? '/transactions';
  // The list it was opened from, when that page recorded one: its filters, which place this
  // transaction's neighbours. Read once: the list is the one left to come here.
  const [list] = useState(() => transactionListContextFor(openedFrom));
  // Opened as one of its splits (a tag's list holds splits, not their parents): the arrows step
  // from that split's place in the list.
  const [placeUuid] = useState(() => {
    const split = searchParams.get('split');
    return split && UUID.test(split) ? split : uuid;
  });
  const neighboursQuery = useTransactionNeighboursQuery(placeUuid, list, { meta: { suppressErrorToast: true } });
  // Where Back, Save Changes and Cancel lead: that page, at the page of it that holds this
  // transaction (stepped to from another page, or the row that took its place), for a list
  // that keeps its page in its address; as it was opened otherwise.
  const backTo = returnToPageOf(returnTo, list?.pageSize ?? null, neighboursQuery.data?.position);

  // Data (query-owned)
  const transactionQuery = useTransactionQuery(uuid);
  const { data: transactionData, isLoading: loading } = transactionQuery;
  // A failure the server didn't call "no such transaction" (a 500, a restart) is shown as
  // one, with a retry, not as "doesn't exist".
  const loadFailed = transactionQuery.isError && ![400, 404].includes(errorStatus(transactionQuery.error) ?? 0);
  const transaction = transactionData ?? null;
  const { data: budgetItems = [] } = useBudgetItemsQuery();
  const { data: budgetPeriods = [] } = useBudgetPeriodsQuery();
  const { data: merchants = [] } = useMerchantsQuery({ lite: true });
  const { data: users = [] } = useUsersQuery();
  const { data: tags = [] } = useTagsQuery();
  const { data: txTags = EMPTY_LIST } = useTransactionTagsQuery(uuid);
  const { data: attachmentsResponse } = useTransactionAttachmentsQuery(uuid);
  const attachments = useMemo(() => {
    const a = Array.isArray(attachmentsResponse) ? attachmentsResponse : attachmentsResponse?.attachments;
    return Array.isArray(a) ? a : [];
  }, [attachmentsResponse]);
  const deleteTransactionMutation = useDeleteTransactionMutation();

  const editor = useTransactionEditor({ uuid, transaction, transactionTags: txTags, returnTo: backTo });
  const { confirmAsync, dialogProps } = useConfirmation();

  // Previous and next: the rows above and below this one in that list, wherever its pages
  // fall, and still its neighbours once this transaction has left the list (reviewed, in a
  // list of what needs review). They keep the list to go back to (the address it was opened
  // from, which names the list), and the page's mode: someone editing one after another stays
  // editing. No keyboard shortcut: the page specification names none.
  const neighbourHref = (neighbour: string | null | undefined): string | null => {
    if (!neighbour) return null;
    const params = new URLSearchParams(editor.isEditing ? { edit: 'true' } : {});
    params.set('returnTo', returnTo);
    return `/transactions/${encodeURIComponent(neighbour)}?${params}`;
  };
  const neighbours: TransactionNeighbourLinks | undefined =
    list === null
      ? undefined
      : { previous: neighbourHref(neighboursQuery.data?.previous), next: neighbourHref(neighboursQuery.data?.next) };
  // The next one is likely the next page asked for: have it ready (quietly: it isn't a page yet).
  const nextUuid = neighboursQuery.data?.next ?? null;
  useEffect(() => {
    if (nextUuid) void queryClient.prefetchQuery({ queryKey: transactionKeys.detail(nextUuid), queryFn: () => getTransaction(nextUuid), meta: { suppressErrorToast: true } });
  }, [nextUuid, queryClient]);

  // A split is edited on its parent's page, which takes the split's place in the history, so
  // Back doesn't land on the split and come straight back. returnTo goes along encoded.
  useEffect(() => {
    if (!transaction?.parent_transaction_id || !transaction.parent_transaction_uuid) return;
    logger.info({ parentTransactionUuid: transaction.parent_transaction_uuid }, 'Child transaction detected, redirecting to parent');
    const params = new URLSearchParams(startInEditMode ? { edit: 'true' } : {});
    params.set('returnTo', returnTo);
    // The split it was opened as: its place, not its parent's, is the one the arrows step from
    // in a list of splits (a tag's).
    params.set('split', transaction.uuid);
    navigate(`/transactions/${encodeURIComponent(transaction.parent_transaction_uuid)}?${params}`, { replace: true });
  }, [transaction, navigate, startInEditMode, returnTo]);

  const handleDelete = async () => {
    if (!transaction) return;
    const confirmed = await confirmAsync({
      title: 'Delete transaction',
      message: `Are you sure you want to delete this transaction?\n\nAmount: ${ledgerMoney(transaction.amount)}\nDate: ${DateUtils.formatForDisplay(transaction.transaction_date)}\n\n${transaction.transfer_transaction_id ? `This is one side of a ${pairWord(transaction.type)}, so its other side is deleted too.\n\n` : ''}This action cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete transaction',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    await editor.whileSaving(async () => {
      try {
        await deleteTransactionMutation.mutateAsync(transaction.uuid);
        toast.success('Transaction deleted successfully');
        navigate(backTo);
      } catch (error) {
        logger.error({ err: error, uuid }, 'Failed to delete transaction');
        toast.error('Failed to delete transaction');
      }
    });
  };

  if (loading) {
    return (
      <PageContainer>
        <PageLoader label="Loading transaction details…" />
      </PageContainer>
    );
  }

  if (!transaction && loadFailed) {
    return (
      <LoadError
        title="Couldn't load this transaction"
        message="The server didn't answer, or failed to. Try again in a moment."
        error={transactionQuery.error}
        onRetry={() => void transactionQuery.refetch()}
        retrying={transactionQuery.isFetching}
      />
    );
  }

  if (!transaction) {
    return (
      <PageContainer>
        <PageHeader
          eyebrow="Ledger · Transaction"
          title="Transaction not found"
          subtitle="The transaction you're looking for doesn't exist or may have been deleted."
          actions={
            <Button size="3" onClick={() => navigate(backTo)}>
              Go back
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <TransactionRecord
        transaction={transaction}
        editor={editor}
        budgetItems={budgetItems}
        budgetPeriods={budgetPeriods}
        merchants={merchants}
        users={users}
        tags={tags}
        attachments={attachments}
        confirmAsync={confirmAsync}
        onBack={() => navigate(backTo)}
        onDelete={() => void handleDelete()}
        neighbours={neighbours}
      />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default TransactionDetailPage;
