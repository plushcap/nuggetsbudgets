import React from 'react';
import type { TransactionWithSplits } from '@nuggets/shared';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import KeyValueList from '../KeyValueList';
import { Money } from '../LedgerMoneyFormat';
import { ImportInformationCard } from './ImportInformationCard';
import { SplitAllocationsCard } from './SplitAllocationsCard';
import RecordDocumentsCard from '../attachments/RecordDocumentsCard';
import TransactionOrderCard from '../storeOrders/TransactionOrderCard';
import { useBalanceImpact } from './useBalanceImpact';
import type { SplitEditor } from './useSplitEditor';

/**
 * What the transaction did to its account: the balance before it, the transaction, and the
 * balance after (the account register's running balance on its row). Nothing when the register
 * doesn't answer for it.
 */
const BalanceImpactCard: React.FC<{ transaction: TransactionWithSplits }> = ({ transaction }) => {
  const impact = useBalanceImpact(transaction);
  if (!impact) return null;
  return (
    <KeyValueList
      title="Balance impact"
      items={[
        { label: `${transaction.account_name ?? 'Account'} before`, value: <Money amount={impact.before} tone="negative" /> },
        { label: 'This transaction', value: <Money amount={transaction.amount} tone="negative" /> },
        { label: 'After', value: <Money amount={impact.after} tone="negative" />, total: true },
      ]}
    />
  );
};

interface TransactionSidebarProps {
  transaction: TransactionWithSplits;
  /** The page's split editor (useSplitEditor). */
  splitEditor: SplitEditor;
  /** One of the page's writes is running. */
  saving: boolean;
  confirmAsync: UseConfirmationReturn['confirmAsync'];
  /** It is filed under a closed budget period: its splits stay as they are. */
  locked?: boolean;
  /** Its fields are being edited: filing it by its order's items would be undone by the save. */
  editing?: boolean;
}

/**
 * The page's side column (below the details and the activity on a phone): what the transaction
 * did to its account's balance, the store order it paid for, its attachments, its splits, and what its import said.
 */
export const TransactionSidebar: React.FC<TransactionSidebarProps> = ({ transaction, splitEditor, saving, confirmAsync, locked = false, editing = false }) => (
  <>
    <BalanceImpactCard transaction={transaction} />
    <TransactionOrderCard transaction={transaction} locked={locked || editing || splitEditor.isEditing || saving} />
    <RecordDocumentsCard kind="transaction" recordUuid={transaction.uuid} confirmAsync={confirmAsync} />
    <SplitAllocationsCard transaction={transaction} editor={splitEditor} saving={saving || locked} />
    {(transaction.is_import || transaction.import_transaction_id || transaction.import_description) && (
      <ImportInformationCard transaction={transaction} />
    )}
  </>
);
