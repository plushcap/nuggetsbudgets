import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, DropdownMenu } from '@radix-ui/themes';
import type { Account } from '../../services/api';

interface TransactionPageActionsProps {
  /** The ledger's accounts: a transaction is added to one of them. */
  accounts: Account[];
  /** The account the list is filtered to, if any: "Add transaction" then goes straight to it. */
  accountId?: number | null | undefined;
  /** Where the transfer page goes back to. */
  from: string;
}

/**
 * The Transactions and Tasks pages' actions: Transfer, and Add transaction, which asks which
 * account it is for (a transaction is entered on its account) unless the list is already
 * filtered to one.
 */
const TransactionPageActions: React.FC<TransactionPageActionsProps> = ({ accounts, accountId, from }) => {
  const navigate = useNavigate();
  const open = accounts.filter((account) => !account.close_account);
  const filteredTo = accountId ? open.find((account) => account.id === accountId) : undefined;
  const addTo = (account: Account) => navigate(`/accounts/${account.uuid}/add-transaction`);
  return (
    <>
      <Button size="3" variant="soft" color="gray" onClick={() => navigate('/transfertransaction', { state: { from } })}>
        Transfer
      </Button>
      {filteredTo || open.length === 0 ? (
        <Button size="3" onClick={() => (filteredTo ? addTo(filteredTo) : navigate('/accounts'))}>
          Add transaction
        </Button>
      ) : (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            <Button size="3">Add transaction</Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <DropdownMenu.Label>Add to account</DropdownMenu.Label>
            {open.map((account) => (
              <DropdownMenu.Item key={account.id} onSelect={() => addTo(account)}>
                {account.name}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      )}
    </>
  );
};

export default TransactionPageActions;
