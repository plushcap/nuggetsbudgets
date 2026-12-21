import React from 'react';
import { useRecordDocumentsQuery } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import { EMPTY_LIST } from '../../utils/emptyList';
import RecordDocumentsCard from '../attachments/RecordDocumentsCard';

/** Statements are often spreadsheets too. */
const ACCOUNT_DOCUMENT_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png', '.xls', '.xlsx', '.doc', '.docx'];

/** An account's documents (its statements), filed in Bank Statements unless another folder is chosen. */
const AccountDocumentsCard: React.FC<{ accountUuid: string; confirmAsync: UseConfirmationReturn['confirmAsync'] }> = ({ accountUuid, confirmAsync }) => {
  const query = useRecordDocumentsQuery('account', accountUuid, { meta: { suppressErrorToast: true } });
  return (
    <RecordDocumentsCard
      kind="account"
      recordUuid={accountUuid}
      description="Drop a statement here."
      attachments={query.data?.attachments ?? EMPTY_LIST}
      allowedExtensions={ACCOUNT_DOCUMENT_EXTENSIONS}
      confirmAsync={confirmAsync}
      loading={query.isLoading}
      loadError={query.isError && !query.data ? { onRetry: () => void query.refetch(), retrying: query.isFetching } : undefined}
    />
  );
};

export default AccountDocumentsCard;
