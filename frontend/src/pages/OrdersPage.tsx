import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Flex, Select, Table, Text } from '@radix-ui/themes';
import { STORE_ORDER_STATUSES, STORE_ORDER_STATUS_LABELS, STORE_ORDER_VIEWS, type StoreOrder, type StoreOrderView } from '@nuggets/shared';
import { useHouseholdPeopleQuery, useStoreOrdersQuery, useStoresQuery } from '../hooks/queries';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { usePageInRange } from '../hooks/usePageInRange';
import { useUrlParams } from '../hooks/useUrlParams';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import FilterBar, { FilterChoice, FilterField, FilterSearch } from '../components/FilterBar';
import RadixDatePicker from '../components/RadixDatePicker';
import SharedPagination from '../components/SharedPagination';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';
import { cx } from '../components/templateStyles';
import StoreOrderTabs from '../components/storeOrders/StoreOrderTabs';
import { ChargesState, OrderStatusBadge, orderTitle } from '../components/storeOrders/orderDisplay';
import { calendarDatePart, mediumDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { uuidParam } from '../utils/uuidParam';

const PAGE_SIZE = 50;
const ALL = 'all';
/** Columns a phone's table leaves out; the date and the charges move under the order there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

const VIEW_LABELS: Record<StoreOrderView, string> = { all: 'All', needs_transaction: 'Charges to find', no_items: 'No items yet' };
const VIEWS = STORE_ORDER_VIEWS.map((value) => ({ value, label: VIEW_LABELS[value] }));

/** What the order came to, or what the store says it comes to now (after a refund or a cancelled item). */
const orderTotal = (order: StoreOrder): number | null => order.current_total ?? order.total;

/** A line under the order's name: its store, number and who placed it. */
const orderNote = (order: StoreOrder): string => [order.store.name, order.order_number, order.person?.name].filter(Boolean).join(' · ');

const OrderRow: React.FC<{ order: StoreOrder; onOpen: () => void }> = ({ order, onOpen }) => {
  const total = orderTotal(order);
  return (
    <TableRow align="center" onClick={rowClick(onOpen)}>
      <Table.RowHeaderCell>
        <Flex direction="column" gap="1" minWidth="0">
          <Text size="2" className="line-clamp-2 break-words">
            <RowLink to={`/orders/${order.uuid}`}>{orderTitle(order)}</RowLink>
          </Text>
          <Text color="gray" weight="regular" className="note-text break-words">
            {orderNote(order)}
          </Text>
          <Text weight="regular" className={cx('note-text', PHONE_ONLY)}>
            <Flex as="span" gap="2" wrap="wrap">
              {order.order_date && <Text color="gray">{mediumDate(order.order_date)}</Text>}
              <ChargesState charges={order.charges} />
            </Flex>
          </Text>
        </Flex>
      </Table.RowHeaderCell>
      <Table.Cell className={cx(DESKTOP_ONLY, 'whitespace-nowrap')}>{order.order_date ? mediumDate(order.order_date) : '—'}</Table.Cell>
      <Table.Cell className={DESKTOP_ONLY}>
        <OrderStatusBadge order={order} />
      </Table.Cell>
      <Table.Cell className={DESKTOP_ONLY}>
        <ChargesState charges={order.charges} />
      </Table.Cell>
      <MoneyCell>{total === null ? '—' : <Money amount={total} />}</MoneyCell>
    </TableRow>
  );
};

/**
 * Orders: what was bought at the household's stores, newest first, and whether each order's
 * charges have their transactions. The filters, the search (an order's number or a product) and
 * the page live in the address.
 */
const OrdersPage: React.FC = () => {
  const navigate = useNavigate();
  const { params, set, clear, page } = useUrlParams({ replace: true });
  const store = uuidParam(params, 'store');
  const person = uuidParam(params, 'person');
  const status = STORE_ORDER_STATUSES.find((value) => value === params.get('status'));
  const view = STORE_ORDER_VIEWS.find((value) => value === params.get('view')) ?? 'all';
  const from = calendarDatePart(params.get('from')) ?? undefined;
  const to = calendarDatePart(params.get('to')) ?? undefined;
  const search = (params.get('search') ?? '').slice(0, 200);
  const filtered = [store, person, status, from, to].some((value) => value !== undefined) || search !== '' || view !== 'all';

  // The box answers at once; the address, and with it the list, follows once the typing pauses.
  const [typed, setTyped] = useState(search);
  const settled = useDebouncedValue(typed.trim(), 300);
  useEffect(() => {
    if (settled === typed.trim() && settled !== search) set({ search: settled, page: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the typing moves the address
  }, [settled]);
  const clearFilters = () => {
    setTyped('');
    clear();
  };

  const { data: stores = EMPTY_LIST } = useStoresQuery();
  const { data: peopleData } = useHouseholdPeopleQuery();
  const people = peopleData?.people ?? EMPTY_LIST;
  const query = useStoreOrdersQuery({ page, limit: PAGE_SIZE, store, person, status, date_from: from, date_to: to, search: search || undefined, view });
  const { data } = query;
  const setPage = useCallback((next: number) => set({ page: next === 1 ? null : String(next) }), [set]);
  usePageInRange(page, data && !query.isPlaceholderData ? Math.ceil(data.total / data.limit) : undefined, setPage);

  if (query.isError && !data) {
    return (
      <LoadError
        title="Orders didn’t load"
        message="The server didn’t answer, or failed to. Nothing has changed; try again."
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  const orders = data?.orders ?? EMPTY_LIST;
  const pick = (name: string) => (value: string) => set({ [name]: value === ALL ? null : value, page: null });

  return (
    <PageContainer>
      <PageHeader eyebrow={eyebrowText('Ledger', 'Orders')} title="Orders" subtitle="What was bought at each store, and the transactions that paid for it." />
      <PageStack>
        <StoreOrderTabs />

        <FilterBar
          label="Filter orders"
          {...(filtered
            ? {
                actions: (
                  <Button size="2" variant="ghost" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ),
              }
            : {})}
        >
          <FilterSearch label="Search products and order numbers" value={typed} onChange={(value) => setTyped(value.slice(0, 200))} />
          <FilterChoice label="Show" value={view} onValueChange={(value) => set({ view: value === 'all' ? null : value, page: null })} options={VIEWS} />
          <FilterField label="Store" htmlFor="orders-store-filter">
            <Select.Root size="2" value={store ?? ALL} onValueChange={pick('store')}>
              <Select.Trigger id="orders-store-filter" />
              <Select.Content>
                <Select.Item value={ALL}>All stores</Select.Item>
                {stores.map((one) => (
                  <Select.Item key={one.uuid} value={one.uuid}>
                    {one.name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          <FilterField label="Person" htmlFor="orders-person-filter">
            <Select.Root size="2" value={person ?? ALL} onValueChange={pick('person')}>
              <Select.Trigger id="orders-person-filter" />
              <Select.Content>
                <Select.Item value={ALL}>Everyone</Select.Item>
                {people.map((one) => (
                  <Select.Item key={one.uuid} value={one.uuid}>
                    {one.name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          <FilterField label="Status" htmlFor="orders-status-filter">
            <Select.Root size="2" value={status ?? ALL} onValueChange={pick('status')}>
              <Select.Trigger id="orders-status-filter" />
              <Select.Content>
                <Select.Item value={ALL}>Any status</Select.Item>
                {STORE_ORDER_STATUSES.map((value) => (
                  <Select.Item key={value} value={value}>
                    {STORE_ORDER_STATUS_LABELS[value]}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          <FilterField label="From" htmlFor="orders-from">
            <RadixDatePicker id="orders-from" aria-label="From" size="2" value={from ?? ''} onChange={(day) => set({ from: day, page: null })} whileInvalid="keep" clearable latest={to} />
          </FilterField>
          <FilterField label="To" htmlFor="orders-to">
            <RadixDatePicker id="orders-to" aria-label="To" size="2" value={to ?? ''} onChange={(day) => set({ to: day, page: null })} whileInvalid="keep" clearable earliest={from} />
          </FilterField>
        </FilterBar>

        {data === undefined ? (
          <PageLoader label="Loading orders…" />
        ) : (
          <TableCard
            label="Orders"
            minWidth="0"
            empty={
              orders.length > 0 ? undefined : filtered ? (
                <EmptyState
                  bare
                  title="No orders match"
                  description="Nothing saved matches this search and these filters."
                  action={
                    <Button variant="soft" color="gray" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  bare
                  title="No orders yet"
                  description="An agent can read a store’s order history and save it here, or bring in a file of orders."
                  action={
                    <Button asChild>
                      <Link to="/orders/import">Import a file</Link>
                    </Button>
                  }
                />
              )
            }
            footer={
              data.total > data.limit ? (
                <SharedPagination
                  variant="footer"
                  className={query.isFetching ? 'opacity-60' : ''}
                  currentPage={data.page}
                  totalPages={Math.max(1, Math.ceil(data.total / data.limit))}
                  totalItems={data.total}
                  itemsPerPage={data.limit}
                  onPageChange={setPage}
                  itemLabel="orders"
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Order</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Ordered</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Status</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Transactions</Table.ColumnHeaderCell>
                <MoneyHeaderCell>Total</MoneyHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {orders.map((order) => (
                <OrderRow key={order.uuid} order={order} onOpen={() => navigate(`/orders/${order.uuid}`)} />
              ))}
            </Table.Body>
          </TableCard>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default OrdersPage;
