import React, { useEffect, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Button } from '@radix-ui/themes';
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
} from '../hooks/queries';
import { useConfirmation, type UseConfirmationReturn } from '../hooks/useConfirmation';
import PageLoader from '../components/PageLoader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import LoadError from '../components/LoadError';
import ConfirmationDialog from '../components/ConfirmationDialog';
import DetailLayout from '../components/DetailLayout';
import { ledgerMoney } from '../components/LedgerMoneyFormat';
import RecordActivity from '../components/RecordActivity';
import RecordNotifyBanner from '../components/RecordNotifyBanner';
import { TransactionDetailHeader } from '../components/transactions/TransactionDetailHeader';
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
}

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
}) => {
  const splitEditor = useSplitEditor({ transaction, confirmAsync, whileSaving: editor.whileSaving });
  // A side of a transfer isn't split (the server refuses it), and one split already is edited
  // from its card.
  const canStartSplit = !transaction.is_split_parent && !isTransferSide(transaction);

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
      />

      <PageStack>
        {/* Agent notify banner (open questions/flags) for this transaction */}
        <RecordNotifyBanner subjectType="transaction" subjectUuid={transaction.uuid} />

        <DetailLayout
          side={
            <TransactionSidebar
              transaction={transaction}
              attachments={attachments}
              splitEditor={splitEditor}
              saving={editor.saving}
              confirmAsync={confirmAsync}
            />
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

/**
 * One transaction: who and how much in the header, with Mark reviewed, Split, Delete and Edit;
 * its details (shown, or edited with each field saving on its own: useTransactionEditor) and
 * the activity on it; and beside them its balance impact, attachments, splits and import. A
 * split's own page is its parent's.
 */
const TransactionDetailPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const startInEditMode = searchParams.get('edit') === 'true';
  // Where Back, Save Changes and Cancel lead: the page it was opened from, a path on this app
  // (searchParams has decoded it once, which is all it was encoded).
  const returnTo = sameOriginPath(searchParams.get('returnTo')) ?? '/transactions';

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

  const editor = useTransactionEditor({ uuid, transaction, transactionTags: txTags, returnTo });
  const { confirmAsync, dialogProps } = useConfirmation();

  // A split is edited on its parent's page, which takes the split's place in the history, so
  // Back doesn't land on the split and come straight back. returnTo goes along encoded.
  useEffect(() => {
    if (!transaction?.parent_transaction_id || !transaction.parent_transaction_uuid) return;
    logger.info({ parentTransactionUuid: transaction.parent_transaction_uuid }, 'Child transaction detected, redirecting to parent');
    const params = new URLSearchParams(startInEditMode ? { edit: 'true' } : {});
    params.set('returnTo', returnTo);
    navigate(`/transactions/${encodeURIComponent(transaction.parent_transaction_uuid)}?${params}`, { replace: true });
  }, [transaction, navigate, startInEditMode, returnTo]);

  const handleDelete = async () => {
    if (!transaction) return;
    const confirmed = await confirmAsync({
      title: 'Delete transaction',
      message: `Are you sure you want to delete this transaction?\n\nAmount: ${ledgerMoney(transaction.amount)}\nDate: ${DateUtils.formatForDisplay(transaction.transaction_date)}\n\n${transaction.transfer_transaction_id ? 'This is one side of a transfer, so its other side is deleted too.\n\n' : ''}This action cannot be undone.`,
      variant: 'danger',
      confirmText: 'Delete transaction',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    await editor.whileSaving(async () => {
      try {
        await deleteTransactionMutation.mutateAsync(transaction.uuid);
        toast.success('Transaction deleted successfully');
        navigate(returnTo);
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
            <Button size="3" onClick={() => navigate(returnTo)}>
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
        onBack={() => navigate(returnTo)}
        onDelete={() => void handleDelete()}
      />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default TransactionDetailPage;
