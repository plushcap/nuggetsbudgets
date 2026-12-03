import React from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Flex, Link as TextLink, Table, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { rowsToCsv, joinNames } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import Notice from '../components/Notice';
import { rowClick } from '../components/StretchedLink';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { cx } from '../components/templateStyles';
import { percentText, DESKTOP_ONLY, PHONE_ONLY } from '../components/investments/reportFigures';
import { useHoldingsQuery, useUnderlyingExposureQuery } from '../hooks/queries/investments';
import { centsOf, centsToAmount } from '../utils/currency';
import { EMPTY_LIST } from '../utils/emptyList';
import { logger } from '../utils/logger';
import { saveBlob } from '../utils/saveBlob';

// Funds can resolve to tens of thousands of securities (already sorted by exposure, largest
// first): the table shows them a page at a time, the top 25 first.
const PAGE_SIZE = 25;
// A security past this share of the portfolio is called out, as Planning's concentration check flags one.
const CONCENTRATION_THRESHOLD_PCT = 10;

/** The page the address names (`?page=`), kept within the pages there are. */
function pageOf(param: string | null, totalPages: number): number {
  const page = Number(param);
  return Number.isInteger(page) && page >= 1 ? Math.min(page, Math.max(totalPages, 1)) : 1;
}

/**
 * Holdings-level look-through: every position resolved down to the
 * individual underlying securities ("all the way to stocks"), so the same stock
 * held directly and inside funds is aggregated into one true exposure figure.
 */
const InvestmentExposurePage: React.FC = () => {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const exposureQuery = useUnderlyingExposureQuery();
  const holdingsQuery = useHoldingsQuery();
  const data = exposureQuery.data;
  const holdings = holdingsQuery.data ?? EMPTY_LIST;
  const isLoading = exposureQuery.isLoading || holdingsQuery.isLoading;
  const failed = [exposureQuery, holdingsQuery].find((query) => query.isError);

  if (failed) {
    return (
      <PageContainer>
        <LoadError
          title="Stock exposure didn't load"
          message="The portfolio's look-through to individual securities didn't load. Nothing has changed; try again."
          error={failed.error}
          onRetry={() => {
            void exposureQuery.refetch();
            void holdingsQuery.refetch();
          }}
          retrying={exposureQuery.isFetching || holdingsQuery.isFetching}
        />
      </PageContainer>
    );
  }

  // What each security is worth held directly, in whole cents, over every account that holds it.
  const heldCents = new Map<string, number>();
  for (const holding of holdings) {
    heldCents.set(holding.security_uuid, (heldCents.get(holding.security_uuid) ?? 0) + centsOf(holding.market_value));
  }
  // A security's exposure, split: what is held directly (a direct holding counts whole towards
  // its own exposure, so never more than the exposure itself) and the rest, which came through funds.
  const rows = (data?.exposures ?? EMPTY_LIST).map((exposure) => {
    const totalCents = centsOf(exposure.amount);
    const held = exposure.security_uuid ? heldCents.get(exposure.security_uuid) : undefined;
    const directCents = Math.min(Math.max(held ?? 0, 0), totalCents);
    return {
      ...exposure,
      isHeld: held !== undefined,
      direct: centsToAmount(directCents),
      throughFunds: centsToAmount(totalCents - directCents),
    };
  });

  const totalPages = Math.ceil(rows.length / PAGE_SIZE);
  const page = pageOf(params.get('page'), totalPages);
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const goToPage = (next: number) => {
    const nextParams = new URLSearchParams(params);
    if (next <= 1) nextParams.delete('page');
    else nextParams.set('page', String(next));
    setParams(nextParams);
  };

  const concentrated = rows.filter((row) => row.percentage > CONCENTRATION_THRESHOLD_PCT);
  const unknownPct = data && data.total_value > 0 ? (data.unknown_value / data.total_value) * 100 : 0;
  // What resolved to securities: the total less the unknown, in whole cents, as the
  // API rounds its exposures to add up to the total.
  const resolvedValue = data ? centsToAmount(centsOf(data.total_value) - centsOf(data.unknown_value)) : 0;

  // Every security, not the page on screen: built here from the figures already loaded.
  const exportCsv = () => {
    try {
      const csv = rowsToCsv(
        rows.map((row) => ({
          ticker: row.ticker,
          name: row.name ?? '',
          direct: row.direct.toFixed(2),
          through_funds: row.throughFunds.toFixed(2),
          total: row.amount.toFixed(2),
          percent_of_portfolio: row.percentage.toFixed(2),
        })),
        ['ticker', 'name', 'direct', 'through_funds', 'total', 'percent_of_portfolio'],
      );
      saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'stock-exposure.csv');
    } catch (err) {
      logger.error({ err }, 'CSV export failed');
      toast.error('Export failed');
    }
  };

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Investments · Exposure"
        title="Stock exposure"
        subtitle="How much of each company you own, directly and through funds."
        actions={
          rows.length > 0 ? (
            <Button size="3" variant="soft" color="gray" onClick={exportCsv}>
              Export CSV
            </Button>
          ) : undefined
        }
      />
      <PageStack>
        <InvestmentsTabs />
        {isLoading ? (
          <PageLoader label="Resolving holdings…" />
        ) : !data || rows.length === 0 ? (
          <EmptyState
            title="No resolved underlying exposure yet"
            description="Add holdings, then populate each fund's underlying securities (your AI agent can do this via MCP) to see through to individual stocks."
          />
        ) : (
          <>
            {concentrated.length > 0 && (
              <Notice tone="warn" title="Concentration">
                {concentrated.length === 1
                  ? `${concentrated[0]?.name ?? concentrated[0]?.ticker} is ${percentText(concentrated[0]?.percentage ?? 0)} of your portfolio once fund holdings are included.`
                  : `${joinNames(concentrated.map((row) => `${row.name ?? row.ticker} (${percentText(row.percentage)})`))} are each more than ${CONCENTRATION_THRESHOLD_PCT}% of your portfolio once fund holdings are included.`}
              </Notice>
            )}
            {data.unknown_value > 0 && (
              <Notice tone="info" title="Not everything could be resolved">
                {ledgerMoney(data.unknown_value)} ({percentText(unknownPct)}) could not be resolved to individual securities — funds with no
                underlying-holdings data, unallocated cash, or composition residuals. Populate those funds&apos; holdings to reduce it.{' '}
                <TextLink asChild weight="medium" underline="always">
                  <Link to="/investments/freshness">Open data health</Link>
                </TextLink>
              </Notice>
            )}
            <TableCard
              label="Exposure by security"
              minWidth="0"
              footer={
                <Flex direction="column" gap="2">
                  <Flex direction="column" gap="1">
                    {/* What resolved but isn't listed, so the table, this and the unknown add up to the total. */}
                    {data.below_a_cent.securities > 0 && (
                      <Text as="p" color="gray" className="note-text">
                        And {data.below_a_cent.securities} {data.below_a_cent.securities === 1 ? 'security' : 'securities'} worth less
                        than a cent each, not listed: {ledgerMoney(data.below_a_cent.amount)} ({percentText(data.below_a_cent.percentage)}) in all.
                      </Text>
                    )}
                    <Text as="p" color="gray" weight="medium" className="note-text">
                      {`Total resolved: ${ledgerMoney(resolvedValue)} of ${ledgerMoney(data.total_value)}`}
                    </Text>
                  </Flex>
                  {totalPages > 1 && (
                    <SharedPagination
                      variant="footer"
                      currentPage={page}
                      totalPages={totalPages}
                      totalItems={rows.length}
                      itemsPerPage={PAGE_SIZE}
                      onPageChange={goToPage}
                      itemLabel="securities"
                    />
                  )}
                </Flex>
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Direct</MoneyHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Through funds</MoneyHeaderCell>
                  <MoneyHeaderCell>Total</MoneyHeaderCell>
                  <MoneyHeaderCell>% of portfolio</MoneyHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {pageRows.map((row) => {
                  // A position has its own page only when the security is held directly.
                  const position = row.isHeld && row.security_uuid ? `/investments/positions/${row.security_uuid}` : null;
                  return (
                    <TableRow
                      key={row.security_uuid ?? row.ticker}
                      align="center"
                      {...(position ? { onClick: rowClick(() => navigate(position)) } : {})}
                    >
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          {position ? (
                            <Text size="2">
                              <RowLink to={position}>{row.ticker}</RowLink>
                            </Text>
                          ) : (
                            <Text size="2" weight="medium">
                              {row.ticker}
                            </Text>
                          )}
                          {row.name && (
                            <Text color="gray" className="note-text">
                              {row.name}
                            </Text>
                          )}
                        </Flex>
                      </Table.RowHeaderCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Money amount={row.direct > 0 ? row.direct : null} />
                      </MoneyCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Money amount={row.throughFunds > 0 ? row.throughFunds : null} />
                      </MoneyCell>
                      <MoneyCell>
                        <Flex direction="column" align="end">
                          <Money amount={row.amount} />
                          {/* A phone's table leaves the two columns out: which of them it is goes under the total. */}
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            {row.direct > 0 && row.throughFunds > 0 ? (
                              <>
                                <Money amount={row.direct} /> direct
                              </>
                            ) : row.direct > 0 ? (
                              'Direct'
                            ) : (
                              'Through funds'
                            )}
                          </Text>
                        </Flex>
                      </MoneyCell>
                      <MoneyCell>
                        <Text weight={row.percentage > CONCENTRATION_THRESHOLD_PCT ? 'bold' : 'regular'}>{percentText(row.percentage)}</Text>
                      </MoneyCell>
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentExposurePage;
