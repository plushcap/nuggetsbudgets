import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, DropdownMenu, Flex, IconButton, Select, Table, Text } from '@radix-ui/themes';
import { MoreHorizontal, Pencil } from 'lucide-react';
import { SECURITY_TYPES, SECURITY_TYPE_LABELS, vocabularyLabel, type SecurityType } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import FilterBar, { FilterField, FilterSearch } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';
import { cx } from '../components/templateStyles';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import { useSecuritiesPaginatedQuery } from '../hooks/queries/investments';
import { formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { instantAge } from '../utils/investmentText';
import { oneOf } from '../utils/vocabularyOptions';

const DEFAULT_PAGE_SIZE = 50;
/** The smallest page size the pager offers: a catalog no longer than it has no size to choose. */
const SMALLEST_PAGE = 25;

/** The type filter's choices: every security type (the server's values), or all. */
const TYPE_FILTERS: readonly (SecurityType | 'all')[] = ['all', ...SECURITY_TYPES];

/** Columns a phone's table leaves out; the name and type move under the ticker there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

const SecuritiesPage: React.FC = () => {
  const navigate = useNavigate();
  useHideGlobalSearch();
  const [search, setSearch] = useState('');
  const [type, setType] = useState<SecurityType | 'all'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  // Filter as you type, but only once there are at least 2 characters.
  const effectiveSearch = search.trim().length >= 2 ? search.trim() : '';
  const typed = type !== 'all';

  // The catalog a page at a time, searched and narrowed to a type by the server.
  const paged = useSecuritiesPaginatedQuery({ search: effectiveSearch, page, limit: pageSize, include_inactive: true, ...(typed ? { type } : {}) });
  const total = paged.data?.pagination.total ?? 0;
  const totalPages = paged.data?.pagination.totalPages ?? 1;
  const currentPage = Math.min(page, totalPages);
  const securities = paged.data?.data ?? EMPTY_LIST;
  const filtered = Boolean(effectiveSearch) || typed;

  const onSearchChange = (value: string) => {
    setSearch(value);
    setPage(1);
  };

  const clearFilters = () => {
    setSearch('');
    setType('all');
    setPage(1);
  };

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Investments', 'Securities')}
        title="Securities"
        subtitle="Every instrument Nuggets tracks prices for."
        actions={
          <>
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to="/investments/prices/add">Add price</Link>
            </Button>
            <Button size="3" asChild>
              <Link to="/investments/securities/add">Add security</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        <InvestmentsTabs />

        <FilterBar label="Filter securities">
          <FilterSearch label="Search ticker or name" value={search} onChange={onSearchChange} />
          <FilterField label="Type" htmlFor="security-type-filter">
            <Select.Root
              size="2"
              value={type}
              onValueChange={(value) => {
                setType(oneOf(TYPE_FILTERS, value) ?? 'all');
                setPage(1);
              }}
            >
              <Select.Trigger id="security-type-filter" />
              <Select.Content>
                {TYPE_FILTERS.map((value) => (
                  <Select.Item key={value} value={value}>
                    {value === 'all' ? 'All' : SECURITY_TYPE_LABELS[value]}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
        </FilterBar>

        {paged.isError ? (
          <LoadError
            title="Securities didn't load"
            message="The catalog of securities didn't load. Nothing has changed; try again."
            error={paged.error}
            onRetry={() => void paged.refetch()}
            retrying={paged.isFetching}
          />
        ) : paged.isLoading ? (
          <PageLoader label="Loading securities…" />
        ) : (
          <TableCard
            label="Securities"
            minWidth="0"
            empty={
              securities.length === 0 ? (
                filtered ? (
                  <EmptyState
                    bare
                    title="No securities match"
                    description="Nothing in the catalog matches this search and type."
                    action={
                      <Button variant="soft" color="gray" onClick={clearFilters}>
                        Clear filters
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    bare
                    title="No securities yet"
                    description="Add a stock, a fund or anything else you hold, and Nuggets keeps its prices."
                    action={
                      <Button asChild>
                        <Link to="/investments/securities/add">Add security</Link>
                      </Button>
                    }
                  />
                )
              ) : undefined
            }
            footer={
              total > 0 ? (
                <SharedPagination
                  variant="footer"
                  className={paged.isFetching ? 'opacity-60' : ''}
                  currentPage={currentPage}
                  totalPages={totalPages}
                  totalItems={total}
                  itemsPerPage={pageSize}
                  onPageChange={setPage}
                  {...(total > SMALLEST_PAGE
                    ? {
                        onItemsPerPageChange: (size: number) => {
                          setPageSize(size);
                          setPage(1);
                        },
                      }
                    : {})}
                  itemLabel="securities"
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Ticker</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Name</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Type</Table.ColumnHeaderCell>
                <MoneyHeaderCell>Latest price</MoneyHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Updated</Table.ColumnHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {securities.map((security) => {
                const edit = `/investments/securities/${security.uuid}/edit`;
                const typeLabel = vocabularyLabel(SECURITY_TYPE_LABELS, security.security_type);
                const updated = instantAge(security.last_price_update_at);
                return (
                  <TableRow key={security.uuid} align="center" onClick={rowClick(() => navigate(edit))}>
                    <Table.RowHeaderCell>
                      <Flex direction="column">
                        <Flex align="center" gap="2" wrap="wrap">
                          <Text size="2">
                            <RowLink to={edit}>{security.ticker}</RowLink>
                          </Text>
                          {security.is_pass_through && <Badge color="gray">Fund</Badge>}
                          {!security.is_active && (
                            <Badge color="gray" variant="outline">
                              Inactive
                            </Badge>
                          )}
                        </Flex>
                        {/* A phone's table keeps the ticker and the price: the name, type and age move under the ticker. */}
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {security.name}
                        </Text>
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {typeLabel} · {updated ? `Updated ${updated.toLowerCase()}` : 'No price yet'}
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className={DESKTOP_ONLY}>{security.name}</Table.Cell>
                    <Table.Cell className={cx('whitespace-nowrap', DESKTOP_ONLY)}>{typeLabel}</Table.Cell>
                    <MoneyCell>
                      <Money amount={security.latest_price} />
                    </MoneyCell>
                    <Table.Cell className={cx('whitespace-nowrap', DESKTOP_ONLY)}>
                      {updated ? (
                        <Text size="2" title={formatInstantDate(security.last_price_update_at)}>
                          {updated}
                        </Text>
                      ) : (
                        <Text size="2" color="gray">
                          Never
                        </Text>
                      )}
                    </Table.Cell>
                    <ActionsCell>
                      <IconButton variant="ghost" color="gray" aria-label={`Edit ${security.ticker}`} asChild>
                        <Link to={edit}>
                          <Pencil size={15} aria-hidden="true" />
                        </Link>
                      </IconButton>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton variant="ghost" color="gray" aria-label={`More for ${security.ticker}`}>
                            <MoreHorizontal size={16} aria-hidden="true" />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item asChild>
                            <Link to={edit}>Edit security</Link>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item asChild>
                            <Link to={`/investments/prices/add?security=${security.uuid}`}>Add price</Link>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item asChild>
                            <Link to={`/investments/positions/${security.uuid}`}>Open position</Link>
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    </ActionsCell>
                  </TableRow>
                );
              })}
            </Table.Body>
          </TableCard>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default SecuritiesPage;
