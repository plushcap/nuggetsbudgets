import React, { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Box, Button, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { Ellipsis } from 'lucide-react';
import toast from 'react-hot-toast';
import { needsTransaction, type StoreOrder, type StoreOrderCharge, type StoreOrderChargeUpdateBody } from '@nuggets/shared';
import { useDeleteChargeMutation, useUpdateChargeMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import { mediumDate } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import EmptyState from '../EmptyState';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import StatusDot from '../StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink } from '../TableCard';
import LinkChargeDialog from './LinkChargeDialog';
import SplitByItemsDialog, { type LinkedCharge } from './SplitByItemsDialog';
import { transactionName, transactionPath } from './orderDisplay';

const isLinked = (charge: StoreOrderCharge): charge is LinkedCharge => charge.transaction !== null;

/** What the bank's side of a charge is: its transaction, that it was paid elsewhere, or that it is still to be found. */
const ChargeTransaction: React.FC<{ charge: StoreOrderCharge }> = ({ charge }) => {
  const { pathname, search } = useLocation();
  if (!isLinked(charge)) {
    return charge.paid_elsewhere ? <StatusDot tone="gray">Paid elsewhere</StatusDot> : <StatusDot tone="amber">No transaction yet</StatusDot>;
  }
  const { transaction } = charge;
  return (
    <Flex direction="column" gap="1">
      <Text size="2">
        <RowLink to={transactionPath(transaction.uuid, `${pathname}${search}`)}>{transactionName(transaction)}</RowLink>
      </Text>
      <Text color="gray" className="note-text">
        {[mediumDate(transaction.transaction_date), transaction.account_name, transaction.is_split_parent ? 'Split' : transaction.budget_item?.name].filter(Boolean).join(' · ')}
      </Text>
    </Flex>
  );
};

/** What the store charged and gave back for an order, each beside the transaction it was at the bank. */
const OrderChargesCard: React.FC<{ order: StoreOrder; confirmAsync: UseConfirmationReturn['confirmAsync'] }> = ({ order, confirmAsync }) => {
  const update = useUpdateChargeMutation();
  const remove = useDeleteChargeMutation();
  const [linking, setLinking] = useState<StoreOrderCharge | null>(null);
  const [splitting, setSplitting] = useState<LinkedCharge | null>(null);
  // One item alone is no split: its transaction is filed on its own page.
  const splittable = (charge: StoreOrderCharge): charge is LinkedCharge => isLinked(charge) && order.items.length > 1;
  const saving = update.isPending || remove.isPending;

  const change = async (charge: StoreOrderCharge, body: StoreOrderChargeUpdateBody, done: string) => {
    try {
      const after = await update.mutateAsync({ uuid: charge.uuid, change: body });
      const now = after.charges.find((one) => one.uuid === charge.uuid);
      // The card's own answer still says so: this charge's alone doesn't undo it.
      if (body.paid_elsewhere === false && now?.paid_elsewhere) toast(`The card ending ${charge.card_ending ?? ''} is marked as not kept here. Change that under Stores and cards.`);
      else toast.success(done);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the charge'));
    }
  };

  const deleteCharge = async (charge: StoreOrderCharge) => {
    const confirmed = await confirmAsync({
      title: 'Delete charge',
      message: `The ${ledgerMoney(charge.amount)} of ${mediumDate(charge.charge_date)} goes from this order. ${charge.transaction ? 'Its transaction stays as it is.' : 'An import that has it brings it back.'}`,
      confirmText: 'Delete charge',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(charge.uuid);
      toast.success('Charge deleted');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t delete the charge'));
    }
  };

  return (
    <>
      <TableCard
        title="Charges and refunds"
        minWidth="0"
        empty={order.charges.length === 0 ? <EmptyState bare compact title="No charges yet" description="The store hasn’t charged for this order, or its charges haven’t been saved." /> : undefined}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="max-sm:hidden">Transaction</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Amount</MoneyHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {order.charges.map((charge) => (
            <Table.Row key={charge.uuid} align="center">
              <Table.RowHeaderCell className="sm:whitespace-nowrap">
                {mediumDate(charge.charge_date)}
                <Text as="p" color="gray" weight="regular" className="note-text">
                  {[charge.payment_method ?? (charge.card_ending && `Card ending ${charge.card_ending}`), charge.pending && 'Pending'].filter(Boolean).join(' · ')}
                </Text>
                <Box mt="2" className="font-normal sm:hidden">
                  <ChargeTransaction charge={charge} />
                </Box>
              </Table.RowHeaderCell>
              <Table.Cell className="max-sm:hidden">
                <ChargeTransaction charge={charge} />
              </Table.Cell>
              <MoneyCell>
                <Money amount={charge.amount} tone="negative" />
              </MoneyCell>
              <ActionsCell>
                {splittable(charge) && (
                  <Button size="2" variant="soft" color="gray" className="max-sm:hidden" onClick={() => setSplitting(charge)}>
                    Split by items
                  </Button>
                )}
                {needsTransaction(charge) && (
                  <Button size="2" variant="soft" color="gray" className="max-sm:hidden" onClick={() => setLinking(charge)}>
                    Find it
                  </Button>
                )}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    <IconButton size="2" variant="ghost" color="gray" disabled={saving} aria-label={`More for the charge of ${mediumDate(charge.charge_date)}`}>
                      <Ellipsis size={16} aria-hidden="true" />
                    </IconButton>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    {splittable(charge) && (
                      <DropdownMenu.Item className="sm:hidden" onSelect={() => setSplitting(charge)}>
                        Split by items
                      </DropdownMenu.Item>
                    )}
                    {needsTransaction(charge) && (
                      <DropdownMenu.Item className="sm:hidden" onSelect={() => setLinking(charge)}>
                        Find its transaction
                      </DropdownMenu.Item>
                    )}
                    {isLinked(charge) ? (
                      <DropdownMenu.Item onSelect={() => void change(charge, { transaction_uuid: null }, 'Transaction unlinked')}>Unlink transaction</DropdownMenu.Item>
                    ) : charge.paid_elsewhere ? (
                      <DropdownMenu.Item onSelect={() => void change(charge, { paid_elsewhere: false }, 'Its transaction is looked for again')}>Paid from an account here</DropdownMenu.Item>
                    ) : (
                      <DropdownMenu.Item onSelect={() => void change(charge, { paid_elsewhere: true }, 'Marked as paid elsewhere')}>Paid elsewhere</DropdownMenu.Item>
                    )}
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item color="red" onSelect={() => void deleteCharge(charge)}>
                      Delete charge
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              </ActionsCell>
            </Table.Row>
          ))}
        </Table.Body>
      </TableCard>
      <LinkChargeDialog charge={linking} onClose={() => setLinking(null)} />
      <SplitByItemsDialog order={order} charge={splitting} onClose={() => setSplitting(null)} />
    </>
  );
};

export default OrderChargesCard;
