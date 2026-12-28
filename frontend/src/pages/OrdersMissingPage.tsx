import React, { useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button, Select, Table, Text } from '@radix-ui/themes';
import { useStoresQuery, useTransactionsWithoutOrderQuery } from '../hooks/queries';
import { usePageInRange } from '../hooks/usePageInRange';
import { useUrlParams } from '../hooks/useUrlParams';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import FilterBar, { FilterField } from '../components/FilterBar';
import SharedPagination from '../components/SharedPagination';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import StoreOrderTabs from '../components/storeOrders/StoreOrderTabs';
import { transactionName, transactionPath } from '../components/storeOrders/orderDisplay';
import { mediumDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { uuidParam } from '../utils/uuidParam';

const PAGE_SIZE = 50;
const ALL = 'all';

/** The transactions of the stores' merchants that no order explains, newest first: what is still to be looked up. */
const OrdersMissingPage: React.FC = () => {
  const { pathname, search } = useLocation();
  const { params, set, page } = useUrlParams({ replace: true });
  const store = uuidParam(params, 'store');
  const { data: stores } = useStoresQuery();
  const query = useTransactionsWithoutOrderQuery({ store, page, limit: PAGE_SIZE });
  const { data } = query;
  const setPage = useCallback((next: number) => set({ page: next === 1 ? null : String(next) }), [set]);
  usePageInRange(page, data && !query.isPlaceholderData ? Math.ceil(data.total / data.limit) : undefined, setPage);

  if (query.isError && !data) {
    return (
      <LoadError
        title="The transactions didn’t load"
        message="The server didn’t answer, or failed to. Nothing has changed; try again."
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  const transactions = data?.transactions ?? EMPTY_LIST;
  const withMerchants = (stores ?? EMPTY_LIST).some((one) => one.merchants.length > 0);

  return (
    <PageContainer>
      <PageHeader eyebrow={eyebrowText('Ledger', 'Orders')} title="Transactions without an order" subtitle="Paid to one of your stores, with no order saved that explains them." />
      <PageStack>
        <StoreOrderTabs />
        <FilterBar label="Filter transactions">
          <FilterField label="Store" htmlFor="missing-store-filter">
            <Select.Root size="2" value={store ?? ALL} onValueChange={(value) => set({ store: value === ALL ? null : value, page: null })}>
              <Select.Trigger id="missing-store-filter" />
              <Select.Content>
                <Select.Item value={ALL}>All stores</Select.Item>
                {(stores ?? EMPTY_LIST).map((one) => (
                  <Select.Item key={one.uuid} value={one.uuid}>
                    {one.name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
        </FilterBar>
        {data === undefined || stores === undefined ? (
          <PageLoader label="Loading transactions…" />
        ) : (
          <TableCard
            label="Transactions without an order"
            minWidth="0"
            empty={
              transactions.length > 0 ? undefined : withMerchants ? (
                <EmptyState bare title="Every transaction has its order" description="Nothing paid to these stores is waiting for one." />
              ) : (
                <EmptyState
                  bare
                  title="No store has a merchant yet"
                  description="Say which merchants a store’s charges come in under, and its transactions with no order are listed here."
                  action={
                    <Button asChild>
                      <Link to="/orders/stores">Stores and cards</Link>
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
                  itemLabel="transactions"
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Transaction</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="max-sm:hidden">Account</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="max-sm:hidden">Budget item</Table.ColumnHeaderCell>
                <MoneyHeaderCell>Amount</MoneyHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {transactions.map((transaction) => (
                <TableRow key={transaction.uuid} align="center">
                  <Table.RowHeaderCell>
                    <RowLink to={transactionPath(transaction.uuid, `${pathname}${search}`)} aria-label={`${transactionName(transaction)}, ${mediumDate(transaction.transaction_date)}`}>
                      {transactionName(transaction)}
                    </RowLink>
                    <Text as="p" color="gray" weight="regular" className="note-text">
                      {mediumDate(transaction.transaction_date)}
                    </Text>
                  </Table.RowHeaderCell>
                  <Table.Cell className="max-sm:hidden">{transaction.account_name}</Table.Cell>
                  <Table.Cell className="max-sm:hidden">{transaction.is_split_parent ? 'Split' : (transaction.budget_item?.name ?? '—')}</Table.Cell>
                  <MoneyCell>
                    <Money amount={transaction.amount} tone="negative" />
                  </MoneyCell>
                </TableRow>
              ))}
            </Table.Body>
          </TableCard>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default OrdersMissingPage;
