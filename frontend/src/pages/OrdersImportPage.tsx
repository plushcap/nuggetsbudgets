import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Link as InlineLink, Select, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { STORE_ORDERS_IMPORT_MAX, needsTransaction, plural } from '@nuggets/shared';
import { useImportStoreOrdersMutation, useSaveStoreMutation, useStoresQuery } from '../hooks/queries';
import FormActions from '../components/FormActions';
import FormCard from '../components/FormCard';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import Notice from '../components/Notice';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import ProgressBar from '../components/ProgressBar';
import { eyebrowText } from '../components/Eyebrow';
import FilePickerButton from '../components/forms/FilePickerButton';
import StoreOrderTabs from '../components/storeOrders/StoreOrderTabs';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';
import { orderBatches, readOrderFile, type OrderFile } from '../utils/orderFile';

/** The choice that makes the store the file names. */
const NEW_STORE = 'new';

interface Progress {
  sent: number;
  created: number;
  updated: number;
  linked: number;
  toFind: number;
  done: boolean;
  /** Why it stopped, when it did: what was sent before stays saved. */
  problem: string | null;
}

/**
 * Orders brought in from a file: a store's history kept somewhere else. The file is read and
 * checked here, then sent in batches. Each order is saved once by its number, so a file sent
 * again (after a stop halfway, say) changes nothing that is there.
 */
const OrdersImportPage: React.FC = () => {
  const { data: stores = EMPTY_LIST } = useStoresQuery();
  const makeStore = useSaveStoreMutation();
  const importOrders = useImportStoreOrdersMutation();
  const [chosen, setChosen] = useState<{ name: string; file: OrderFile | null; problems: string[] } | null>(null);
  const [store, setStore] = useState<string>('');
  const [progress, setProgress] = useState<Progress | null>(null);
  const busy = progress !== null && !progress.done && progress.problem === null;
  const file = chosen?.file ?? null;
  /** The store here that the file names. */
  const storeOf = (orders: OrderFile | null) => stores.find((one) => one.name.toLowerCase() === orders?.store?.toLowerCase());

  const read = async (picked: File) => {
    const { file: orders, problems } = readOrderFile(await picked.text());
    setProgress(null);
    setChosen({ name: picked.name, file: orders, problems: problems ?? [] });
    setStore(storeOf(orders)?.uuid ?? (orders?.store ? NEW_STORE : (stores.length === 1 && stores[0] ? stores[0].uuid : '')));
  };

  const send = async () => {
    if (!file || !store) return;
    let now: Progress = { sent: 0, created: 0, updated: 0, linked: 0, toFind: 0, done: false, problem: null };
    setProgress(now);
    try {
      let storeUuid = store;
      if (store === NEW_STORE) {
        const made = await makeStore.mutateAsync({ uuid: null, fields: { name: file.store ?? '', order_link: file.orderLink ?? '', merchant_uuids: [] } });
        storeUuid = made.uuid;
        setStore(made.uuid);
      }
      for (const batch of orderBatches(file.orders)) {
        const answer = await importOrders.mutateAsync({ storeUuid, orders: batch });
        now = {
          ...now,
          sent: now.sent + batch.length,
          created: now.created + answer.created,
          updated: now.updated + answer.updated,
          linked: now.linked + answer.linked,
          toFind: now.toFind + answer.orders.flatMap((order) => order.charges).filter(needsTransaction).length,
        };
        setProgress(now);
      }
      setProgress({ ...now, done: true });
      toast.success(`${plural(now.sent, 'order', 'orders')} saved`);
    } catch (error) {
      setProgress({ ...now, problem: apiErrorMessage(error, 'The server didn’t take the orders.') });
    }
  };

  return (
    <PageContainer>
      <PageHeader eyebrow={eyebrowText('Ledger', 'Orders')} title="Import orders" subtitle="Bring in a store’s order history from a file. Orders that are here already are kept, and only added to." />
      <PageStack>
        <StoreOrderTabs />
        <FormCard>
          <FormSection title="The file" columns={1}>
            <FormField
              label="Orders file"
              htmlFor="orders-file"
              hint={`A JSON file: { "store": "…", "orders": [ … ] }, each order with its order_number, order_date, person, status_text, total, items and charges. Any number of orders; they are sent ${STORE_ORDERS_IMPORT_MAX} at a time.`}
            >
              <Flex align="center" gap="3" wrap="wrap">
                <FilePickerButton id="orders-file" accept=".json,application/json" size="3" disabled={busy} aria-describedby={fieldHintId('orders-file')} onFiles={([picked]) => picked && void read(picked)}>
                  Choose file
                </FilePickerButton>
                {chosen && <Text size="2">{chosen.name}</Text>}
              </Flex>
            </FormField>
          </FormSection>

          {chosen && !file && (
            <Notice tone="danger" title="This file can’t be brought in">
              {chosen.problems.map((problem) => (
                <Text as="p" key={problem} className="break-words">
                  {problem}
                </Text>
              ))}
            </Notice>
          )}

          {file && (
            <>
              <FormSection title="What it has" columns={1}>
                <KeyValueList>
                  <KeyValueRow label="Orders" value={file.orders.length.toLocaleString()} />
                  <KeyValueRow label="Items" value={file.items.toLocaleString()} />
                  <KeyValueRow label="Charges and refunds" value={file.charges.toLocaleString()} />
                </KeyValueList>
              </FormSection>
              <FormSection title="Where it goes" columns={1}>
                <FormField label="Store" htmlFor="orders-import-store" hint="Its charges are linked to transactions of the store’s merchants, which you set under Stores and cards.">
                  <Select.Root size="3" value={store} onValueChange={setStore} disabled={busy}>
                    <Select.Trigger id="orders-import-store" placeholder="Choose the store" />
                    <Select.Content>
                      {file.store && !storeOf(file) && <Select.Item value={NEW_STORE}>Add “{file.store}”</Select.Item>}
                      {stores.map((one) => (
                        <Select.Item key={one.uuid} value={one.uuid}>
                          {one.name}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>
              </FormSection>
            </>
          )}

          {file && progress && (
            <Flex direction="column" gap="3" aria-live="polite">
              <ProgressBar size="3" tone="gold" value={(progress.sent / file.orders.length) * 100} over={false} label="Orders saved" />
              <KeyValueList>
                <KeyValueRow label="Saved" value={`${progress.sent.toLocaleString()} of ${file.orders.length.toLocaleString()}`} />
                <KeyValueRow label="New" value={progress.created.toLocaleString()} />
                <KeyValueRow label="Here already" value={progress.updated.toLocaleString()} />
                <KeyValueRow label="Charges linked to their transaction" value={progress.linked.toLocaleString()} />
                <KeyValueRow label="Charges still to find" value={progress.toFind.toLocaleString()} />
              </KeyValueList>
              {progress.done && progress.toFind > 0 && (
                <Notice title="Charges still to find">
                  Give the store its merchants and say which account each card is, under{' '}
                  <InlineLink asChild underline="always">
                    <Link to="/orders/stores">Stores and cards</Link>
                  </InlineLink>
                  . The charges are looked for again each time you save one.
                </Notice>
              )}
              {progress.problem && (
                <Notice tone="danger" title="It stopped partway">
                  {progress.problem} What was saved stays. Import the same file again to go on: nothing is saved twice.
                </Notice>
              )}
            </Flex>
          )}

          {file && (
            <FormActions>
              {progress?.done ? (
                <Button asChild size="3">
                  <Link to={progress.toFind > 0 ? `/orders?view=needs_transaction&store=${store}` : `/orders?store=${store}`}>{progress.toFind > 0 ? 'See the charges to find' : 'See the orders'}</Link>
                </Button>
              ) : (
                <Button size="3" type="button" disabled={!store} loading={busy} onClick={() => void send()}>
                  Import {plural(file.orders.length, 'order', 'orders')}
                </Button>
              )}
            </FormActions>
          )}
        </FormCard>
      </PageStack>
    </PageContainer>
  );
};

export default OrdersImportPage;
