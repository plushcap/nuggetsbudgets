import React from 'react';
import { Dialog, Button, Flex, IconButton, Text, Tabs, Box } from '@radix-ui/themes';
import { Pencil } from 'lucide-react';
import type { BudgetPeriodItem, BudgetItemActivityEntry, BudgetItemAssignedTransaction } from '../services/api';
import { useBudgetItemActivityQuery, useBudgetItemTransactionsQuery } from '../hooks/queries';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { formatCalendarDate, formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { Money } from './LedgerMoneyFormat';
import { formatMoney, budgetEventTransactionType, budgetEventType } from '@nuggets/shared';

interface BudgetItemActivityModalProps {
  isOpen: boolean;
  onClose: () => void;
  budgetPeriodItem?: BudgetPeriodItem;
}

const BudgetItemActivityModal: React.FC<BudgetItemActivityModalProps> = ({
  isOpen,
  onClose,
  budgetPeriodItem
}) => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Only fetch while the modal is open for a given budget period item.
  const enabled = isOpen && !!budgetPeriodItem;
  const activityQuery = useBudgetItemActivityQuery(budgetPeriodItem?.uuid, { enabled });
  const transactionsQuery = useBudgetItemTransactionsQuery(budgetPeriodItem?.uuid, { enabled });
  const budgetTransactions: BudgetItemActivityEntry[] = activityQuery.data ?? EMPTY_LIST;
  const actualTransactions: BudgetItemAssignedTransaction[] = transactionsQuery.data ?? EMPTY_LIST;
  const loading = activityQuery.isLoading || transactionsQuery.isLoading;

  const handleEditTransaction = (transactionUuid: string) => {
    const currentUrl = `/budgets?${searchParams.toString()}`;
    navigate(`/transactions/${transactionUuid}?edit=true&returnTo=${encodeURIComponent(currentUrl)}`);
    onClose();
  };


  // When a budget change was made: an instant, shown as the day and time here.
  const formatDate = (instant: string) =>
    formatInstantDate(instant, 'en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  if (!budgetPeriodItem) return null;

  /** One entry's line: what it is on the left, its amount (and anything to do with it) on the right. */
  const entryRow = (key: React.Key, left: React.ReactNode, right: React.ReactNode) => (
    <Flex key={key} justify="between" align="center" gap="3" py="10px" className="border-b border-[var(--hairline-soft)] last:border-b-0">
      <Flex direction="column" gap="2px" flexGrow="1" flexBasis="0%" minWidth="0px">
        {left}
      </Flex>
      <Flex align="center" gap="2" flexShrink="0">
        {right}
      </Flex>
    </Flex>
  );
  const nothing = (text: string) => (
    <Text as="p" size="2" color="gray" my="3">{text}</Text>
  );

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="600px" maxHeight="90vh">
        <Dialog.Title>Budget item activity</Dialog.Title>

        <Dialog.Description size="2" color="gray" mb="4">
          Activity for {budgetPeriodItem.budget_item_name}
        </Dialog.Description>

        <Tabs.Root defaultValue="budget">
          <Tabs.List>
            <Tabs.Trigger value="budget">Budget activity</Tabs.Trigger>
            <Tabs.Trigger value="transactions">Transactions</Tabs.Trigger>
          </Tabs.List>

          <Box pt="2">
            <Tabs.Content value="budget">
              {loading
                ? nothing('Loading budget activity…')
                : budgetTransactions.length === 0
                  ? nothing('No budget activity for this period')
                  : budgetTransactions.map((transaction) => {
                      const added =
                        transaction.transaction_type === budgetEventTransactionType.enum.move_in ||
                        transaction.transaction_type === budgetEventTransactionType.enum.add;
                      return entryRow(
                        transaction.id,
                        <>
                          <Text size="2" weight="medium">
                            {transaction.type === budgetEventType.enum.transfer ? 'Transfer' : 'Budget update'}
                          </Text>
                          <Text color="gray" className="note-text">{transaction.description}</Text>
                          <Text size="1" color="gray">{formatDate(transaction.created_at)}</Text>
                        </>,
                        <Text size="2" weight="bold" color={added ? 'green' : 'red'} className="tabular-nums">
                          {added ? '+' : '-'}
                          {formatMoney(Math.abs(transaction.amount))}
                        </Text>,
                      );
                    })}
            </Tabs.Content>

            <Tabs.Content value="transactions">
              {loading
                ? nothing('Loading transactions…')
                : actualTransactions.length === 0
                  ? nothing('No transactions for this budget item')
                  : actualTransactions.map((transaction) =>
                      entryRow(
                        transaction.id,
                        <>
                          <Text size="2" weight="medium" className="truncate">{transaction.description}</Text>
                          <Text color="gray" className="note-text">
                            {transaction.account_name} • {formatCalendarDate(transaction.date, undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                          </Text>
                        </>,
                        <>
                          <Text size="2" weight="bold">
                            <Money amount={transaction.amount} tone="negative" />
                          </Text>
                          <IconButton size="1" variant="ghost" color="gray" onClick={() => handleEditTransaction(transaction.uuid)} aria-label="Edit transaction" title="Edit transaction">
                            <Pencil size={14} />
                          </IconButton>
                        </>,
                      ),
                    )}
            </Tabs.Content>
          </Box>
        </Tabs.Root>

        <Flex gap="3" mt="4" justify="end">
          <Dialog.Close>
            <Button size="3" variant="soft" color="gray">
              Close
            </Button>
          </Dialog.Close>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default BudgetItemActivityModal;
