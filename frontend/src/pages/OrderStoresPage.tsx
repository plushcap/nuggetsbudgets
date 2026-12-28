import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Table, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { plural, type Store } from '@nuggets/shared';
import { useDeleteStoreMutation, useStoresQuery } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import ConfirmationDialog from '../components/ConfirmationDialog';
import EmptyState from '../components/EmptyState';
import LoadError from '../components/LoadError';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import TableCard, { ActionsCell, ActionsHeaderCell, RowLink } from '../components/TableCard';
import { eyebrowText } from '../components/Eyebrow';
import PaymentCardsCard from '../components/storeOrders/PaymentCardsCard';
import StoreDialog from '../components/storeOrders/StoreDialog';
import StoreOrderTabs from '../components/storeOrders/StoreOrderTabs';
import { apiErrorMessage } from '../utils/errors';

/** The stores, each with the merchants its charges come in under, and the cards they were paid with. */
const OrderStoresPage: React.FC = () => {
  const { data: stores, isError, error, refetch, isFetching } = useStoresQuery();
  const remove = useDeleteStoreMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  // The dialog keeps its store while it closes, so its title doesn't change on the way out.
  const [editing, setEditing] = useState<{ store: Store | null; open: boolean }>({ store: null, open: false });

  if (isError && !stores) {
    return (
      <LoadError
        title="Stores didn’t load"
        message="The server didn’t answer, or failed to. Nothing has changed; try again."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }

  const deleteStore = async (store: Store) => {
    const confirmed = await confirmAsync({ title: 'Delete store', message: `${store.name} goes. Its merchants and their transactions stay.`, confirmText: 'Delete store', variant: 'danger' });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(store.uuid);
      toast.success('Store deleted');
    } catch (failure) {
      toast.error(apiErrorMessage(failure, 'Couldn’t delete the store'));
    }
  };

  const add = () => setEditing({ store: null, open: true });
  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Orders')}
        title="Stores and cards"
        subtitle="Where you order from, and which account each card is: how a charge finds its transaction."
        actions={
          <Button size="3" onClick={add}>
            Add store
          </Button>
        }
      />
      <PageStack>
        <StoreOrderTabs />
        {!stores ? (
          <PageLoader label="Loading stores…" />
        ) : (
          <TableCard
            title="Stores"
            minWidth="0"
            empty={
              stores.length === 0 ? (
                <EmptyState bare compact title="No stores yet" description="Add a store you order from, or let an agent add it with its first orders." action={<Button onClick={add}>Add store</Button>} />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Store</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Merchants</Table.ColumnHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {stores.map((store) => (
                <Table.Row key={store.uuid} align="center">
                  <Table.RowHeaderCell>
                    <RowLink to={`/orders?store=${store.uuid}`}>{store.name}</RowLink>
                    <Text as="p" color="gray" weight="regular" className="note-text">
                      {plural(store.order_count, 'order', 'orders')}
                    </Text>
                  </Table.RowHeaderCell>
                  <Table.Cell>
                    {store.merchants.length === 0 ? (
                      <Text color="gray">None yet, so no charge is linked by itself</Text>
                    ) : (
                      <Flex gap="1" wrap="wrap">
                        {store.merchants.map((merchant, index) => (
                          <Text key={merchant.uuid}>
                            <Link to={`/merchants/${merchant.uuid}`}>{merchant.name}</Link>
                            {index < store.merchants.length - 1 && ','}
                          </Text>
                        ))}
                      </Flex>
                    )}
                  </Table.Cell>
                  <ActionsCell>
                    <Button size="2" variant="soft" color="gray" aria-label={`Edit ${store.name}`} onClick={() => setEditing({ store, open: true })}>
                      Edit
                    </Button>
                    {store.order_count === 0 && (
                      <Button size="2" variant="soft" color="red" aria-label={`Delete ${store.name}`} disabled={remove.isPending} onClick={() => void deleteStore(store)}>
                        Delete
                      </Button>
                    )}
                  </ActionsCell>
                </Table.Row>
              ))}
            </Table.Body>
          </TableCard>
        )}
        <PaymentCardsCard />
      </PageStack>
      <StoreDialog key={editing.store?.uuid ?? 'new'} store={editing.store} open={editing.open} onOpenChange={(open) => setEditing((current) => ({ ...current, open }))} />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default OrderStoresPage;
