import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button, Table, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { itemPriceCents, type StoreOrder } from '@nuggets/shared';
import { useDeleteStoreOrderMutation, useStoreOrderQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import ConfirmationDialog from '../components/ConfirmationDialog';
import DetailLayout from '../components/DetailLayout';
import EmptyState from '../components/EmptyState';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import LoadError from '../components/LoadError';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import TableCard, { MoneyCell, MoneyHeaderCell } from '../components/TableCard';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import OrderChargesCard from '../components/storeOrders/OrderChargesCard';
import { OrderStatusBadge, itemName } from '../components/storeOrders/orderDisplay';
import { formatInstantDate, mediumDate, MEDIUM_DATE } from '../utils/dateUtils';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { websiteHref } from '../utils/safeUrls';

/** The products of an order, each with its price before tax and the budget item it went under. */
const OrderItems: React.FC<{ order: StoreOrder }> = ({ order }) => (
  <TableCard
    title="Items"
    minWidth="0"
    empty={order.items.length === 0 ? <EmptyState bare compact title="No items yet" description="What this order was for hasn’t been saved. The next import that has its items adds them." /> : undefined}
  >
    <Table.Header>
      <Table.Row>
        <Table.ColumnHeaderCell>Item</Table.ColumnHeaderCell>
        <Table.ColumnHeaderCell className="max-sm:hidden">Budget item</Table.ColumnHeaderCell>
        <MoneyHeaderCell>Price</MoneyHeaderCell>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {order.items.map((item) => {
        const cents = itemPriceCents(item);
        const budget = item.budget_item?.name ?? (item.suggested_budget_item ? `${item.suggested_budget_item.name}, last time` : null);
        return (
          <Table.Row key={item.uuid} align="center">
            <Table.RowHeaderCell className="break-words">
              {itemName(item)}
              {budget && (
                <Text as="p" color="gray" weight="regular" className="note-text sm:hidden">
                  {budget}
                </Text>
              )}
            </Table.RowHeaderCell>
            <Table.Cell className="max-sm:hidden">
              <Text {...(item.budget_item ? {} : { color: 'gray' as const })}>{budget ?? '—'}</Text>
            </Table.Cell>
            <MoneyCell>{cents === null ? '—' : <Money amount={cents / 100} />}</MoneyCell>
          </Table.Row>
        );
      })}
    </Table.Body>
  </TableCard>
);

/** The order's facts, beside its items. */
const OrderFacts: React.FC<{ order: StoreOrder }> = ({ order }) => (
  <KeyValueList title="The order">
    <KeyValueRow label="Store" value={order.store.name} />
    {order.order_date && <KeyValueRow label="Ordered" value={mediumDate(order.order_date)} />}
    {order.person && <KeyValueRow label="By" value={order.person.name} />}
    {order.status_text && <KeyValueRow label="The store says" value={order.status_text} />}
    {order.ship_to && <KeyValueRow label="Ship to" value={order.ship_to} />}
    {order.total !== null && <KeyValueRow label="Total" value={<Money amount={order.total} />} />}
    {order.current_total !== null && order.current_total !== order.total && <KeyValueRow label="Total now" value={<Money amount={order.current_total} />} />}
    <KeyValueRow label="Last saved" value={formatInstantDate(order.updated_at, undefined, MEDIUM_DATE)} />
  </KeyValueList>
);

/** One order: its items, what the store charged for it with the bank's transactions, and its facts. */
const OrderPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const query = useStoreOrderQuery(uuid);
  const remove = useDeleteStoreOrderMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const order = query.data;

  if (!order && query.isError && ![400, 404].includes(errorStatus(query.error) ?? 0)) {
    return (
      <LoadError
        title="Couldn’t load this order"
        message="The server didn’t answer, or failed to. Try again in a moment."
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!order) {
    return (
      <PageContainer>
        {query.isError ? (
          <PageHeader eyebrow={eyebrowText('Ledger', 'Orders')} title="Order not found" subtitle="It doesn’t exist, or has been deleted." backPath="/orders" backLabel="Back to orders" />
        ) : (
          <PageLoader label="Loading the order…" />
        )}
      </PageContainer>
    );
  }

  const link = websiteHref(order.link);
  const deleteOrder = async () => {
    const confirmed = await confirmAsync({
      title: 'Delete order',
      message: `Order ${order.order_number} goes, with its items and charges. The transactions stay as they are. An import that has the order brings it back.`,
      confirmText: 'Delete order',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(order.uuid);
      toast.success('Order deleted');
      navigate('/orders', { replace: true });
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t delete the order'));
    }
  };

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Orders', order.store.name)}
        title={`Order ${order.order_number}`}
        badge={<OrderStatusBadge order={order} />}
        backPath="/orders"
        backLabel="Back to orders"
        actions={
          <>
            <Button size="3" variant="soft" color="gray" loading={remove.isPending} onClick={() => void deleteOrder()}>
              Delete
            </Button>
            {link && (
              <Button asChild size="3">
                <a href={link} target="_blank" rel="noopener noreferrer">
                  Open at {order.store.name}
                </a>
              </Button>
            )}
          </>
        }
      />
      <DetailLayout side={<OrderFacts order={order} />}>
        <OrderItems order={order} />
        <OrderChargesCard order={order} confirmAsync={confirmAsync} />
      </DetailLayout>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default OrderPage;
