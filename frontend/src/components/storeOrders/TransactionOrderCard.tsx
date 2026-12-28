import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Button, Flex, Text } from '@radix-ui/themes';
import { itemPriceCents, type TransactionWithSplits } from '@nuggets/shared';
import { useTransactionOrderQuery } from '../../hooks/queries';
import { centsToAmount } from '../../utils/currency';
import DividedList from '../chat/DividedList';
import { Money } from '../LedgerMoneyFormat';
import SectionCard from '../SectionCard';
import { OrderStatusBadge, itemName } from './orderDisplay';
import SplitByItemsDialog, { type LinkedCharge } from './SplitByItemsDialog';

/** The items a side card lists before it only counts them. */
const SHOWN = 6;

/**
 * The store order behind a transaction, in its page's side column: what was bought, a link to the
 * order, and splitting the transaction by its items. Nothing for a transaction with no order.
 */
const TransactionOrderCard: React.FC<{ transaction: TransactionWithSplits; locked: boolean }> = ({ transaction, locked }) => {
  const { data } = useTransactionOrderQuery(transaction.uuid);
  const [splitting, setSplitting] = useState<LinkedCharge | null>(null);
  const order = data?.order;
  if (!order) return null;
  const charge = order.charges.find((one): one is LinkedCharge => one.uuid === data.charge_uuid && one.transaction !== null);
  const more = order.items.length - SHOWN;
  return (
    <SectionCard
      label={`${order.store.name} order`}
      aside={<OrderStatusBadge order={order} />}
      footer={
        <Flex gap="2" wrap="wrap">
          <Button asChild size="2" variant="soft" color="gray">
            <RouterLink to={`/orders/${order.uuid}`}>Open order</RouterLink>
          </Button>
          {charge && order.items.length > 1 && (
            <Button size="2" variant="soft" color="gray" disabled={locked} onClick={() => setSplitting(charge)}>
              Split by items
            </Button>
          )}
        </Flex>
      }
    >
      <Flex direction="column" px="20px" py="2">
        {order.items.length === 0 ? (
          <Text as="p" size="2" color="gray" className="py-2">
            Order {order.order_number}. Its items aren’t saved yet.
          </Text>
        ) : (
          <DividedList>
            {order.items.slice(0, SHOWN).map((item) => {
              const cents = itemPriceCents(item);
              return (
                <Flex asChild key={item.uuid} justify="between" gap="3" py="2">
                  <li>
                    <Text size="2" className="line-clamp-2 break-words">
                      {itemName(item)}
                    </Text>
                    {cents !== null && (
                      <Text size="2" weight="medium" className="shrink-0">
                        <Money amount={centsToAmount(cents)} />
                      </Text>
                    )}
                  </li>
                </Flex>
              );
            })}
          </DividedList>
        )}
        {more > 0 && (
          <Text as="p" color="gray" className="note-text">
            and {more} more
          </Text>
        )}
      </Flex>
      <SplitByItemsDialog order={order} charge={splitting} onClose={() => setSplitting(null)} />
    </SectionCard>
  );
};

export default TransactionOrderCard;
