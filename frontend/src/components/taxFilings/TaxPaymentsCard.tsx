import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, IconButton, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import type { TaxPaymentAnswer } from '@nuggets/shared';
import { useDeleteTaxPaymentMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import { mediumDate } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import { JURISDICTION_NAMES, PAYMENT_KIND_NAMES } from '../../utils/taxFilings';
import EmptyState from '../EmptyState';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import TaxPaymentDialog from './TaxPaymentDialog';

interface TaxPaymentsCardProps {
  filingUuid: string;
  today: string;
  payments: readonly TaxPaymentAnswer[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
}

/** Money sent to the tax offices for the year outside pay's withholding, and refunds, each with its transaction. */
const TaxPaymentsCard: React.FC<TaxPaymentsCardProps> = ({ filingUuid, today, payments, confirmAsync }) => {
  // The payment stays while the dialog closes, so its words don't change on the way out.
  const [dialog, setDialog] = useState<{ open: boolean; payment: TaxPaymentAnswer | null }>({ open: false, payment: null });
  const remove = useDeleteTaxPaymentMutation();

  const requestDelete = async (payment: TaxPaymentAnswer) => {
    const confirmed = await confirmAsync({
      title: 'Remove payment',
      message: `Remove the ${ledgerMoney(payment.amount)} of ${mediumDate(payment.paid_on)} from this year?${payment.transaction ? ' Its transaction stays.' : ''}`,
      confirmText: 'Remove',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync({ uuid: filingUuid, paymentUuid: payment.uuid });
      toast.success('Payment removed');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t remove the payment'));
    }
  };

  return (
    <>
      <TableCard
        title="Payments and refunds"
        minWidth="0"
        actions={
          <Button size="1" variant="soft" onClick={() => setDialog({ open: true, payment: null })}>
            Add
          </Button>
        }
        empty={payments.length === 0 ? <EmptyState bare title="No payments yet" description="Add what you sent the IRS or your state yourself, and any refund. Tax withheld from pay is counted already." /> : undefined}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Amount</MoneyHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {payments.map((payment) => (
            <TableRow key={payment.uuid} align="center">
              <Table.RowHeaderCell>
                <Flex direction="column">
                  {payment.transaction ? (
                    <TextLink asChild>
                      <Link to={`/transactions/${payment.transaction.uuid}`}>{mediumDate(payment.paid_on)}</Link>
                    </TextLink>
                  ) : (
                    <Text>{mediumDate(payment.paid_on)}</Text>
                  )}
                  <Text as="span" color="gray" weight="regular" className="note-text">
                    {`${JURISDICTION_NAMES[payment.jurisdiction]} · ${PAYMENT_KIND_NAMES[payment.kind]}`}
                  </Text>
                </Flex>
              </Table.RowHeaderCell>
              <MoneyCell>
                <Money amount={payment.amount} />
              </MoneyCell>
              <ActionsCell>
                <IconButton size="1" variant="ghost" color="gray" aria-label={`Edit the payment of ${mediumDate(payment.paid_on)}`} onClick={() => setDialog({ open: true, payment })}>
                  <Pencil size={14} />
                </IconButton>
                <IconButton size="1" variant="ghost" color="gray" aria-label={`Remove the payment of ${mediumDate(payment.paid_on)}`} onClick={() => void requestDelete(payment)}>
                  <Trash2 size={14} />
                </IconButton>
              </ActionsCell>
            </TableRow>
          ))}
        </Table.Body>
      </TableCard>
      <TaxPaymentDialog filingUuid={filingUuid} today={today} payment={dialog.payment} open={dialog.open} onOpenChange={(open) => setDialog((was) => ({ ...was, open }))} />
    </>
  );
};

export default TaxPaymentsCard;
