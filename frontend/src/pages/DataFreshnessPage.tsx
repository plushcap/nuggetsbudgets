import React from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Link as TextLink, Table, Text } from '@radix-ui/themes';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import Notice from '../components/Notice';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import StatusDot from '../components/StatusDot';
import CopyableCode from '../components/CopyableCode';
import { Money } from '../components/LedgerMoneyFormat';
import { cx } from '../components/templateStyles';
import { useDataFreshnessQuery } from '../hooks/queries/investments';
import { ageInDays, refreshPrompt } from '../utils/investmentText';

/** "1 security", "3 securities". */
const counted = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Stale (there is data, but it is old) or missing (there never was any), in words. */
const Status: React.FC<{ missing: boolean }> = ({ missing }) =>
  missing ? <StatusDot tone="red">Missing</StatusDot> : <StatusDot tone="amber">Stale</StatusDot>;

/** Columns a phone's table leaves out, and the line under the ticker that stands in for them. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

const editPath = (uuid: string): string => `/investments/securities/${uuid}/edit`;

const DataFreshnessPage: React.FC = () => {
  const { data, isLoading, isError, error, refetch, isFetching } = useDataFreshnessQuery();

  const totalStale = data ? data.summary.stale_price_count + data.summary.stale_composition_count + data.summary.missing_expense_ratio_count : 0;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Investments', 'Data health')}
        title="Data health"
        subtitle="Prices, fund holdings and expense ratios that are stale or missing."
      />
      <PageStack>
        <InvestmentsTabs />

        {isError ? (
          <LoadError
            title="Data health didn't load"
            message="The check of prices and fund data didn't load. Nothing has changed; try again."
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
          />
        ) : isLoading || !data ? (
          <PageLoader label="Checking prices and fund data…" />
        ) : totalStale === 0 ? (
          <EmptyState
            title="Everything is up to date"
            description="Every price, fund composition and expense ratio is current. When one goes stale it is listed here, with a prompt for your agent."
          />
        ) : (
          <>
            <Notice title="Fix with your agent">
              Ask your Nuggets agent to refresh these. The prompt below lists exactly what’s stale.
            </Notice>

            {data.stale_prices.length > 0 && (
              <TableCard title="Prices" note={counted(data.summary.stale_price_count, 'security', 'securities')} minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Holding value</MoneyHeaderCell>
                    <MoneyHeaderCell className={DESKTOP_ONLY}>Age</MoneyHeaderCell>
                    <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                    {/* A phone leaves this column out. */}
                    <ActionsHeaderCell className={DESKTOP_ONLY} />
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.stale_prices.map((price) => {
                    const addPrice = `/investments/prices/add?security=${price.security_uuid}`;
                    return (
                      <TableRow key={price.security_uuid} align="center">
                        <Table.RowHeaderCell>
                          <Flex direction="column">
                            <Text size="2">
                              {/* A holding opens its position; a security nobody holds has none, so it opens the security. */}
                              <RowLink to={price.is_held ? `/investments/positions/${price.security_uuid}` : editPath(price.security_uuid)}>{price.ticker}</RowLink>
                            </Text>
                            {/* A phone's table drops the age and the action columns: both move under the ticker. */}
                            <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                              {price.price_age_days === null ? 'No price yet' : price.price_age_days <= 0 ? 'Priced today' : `${ageInDays(price.price_age_days)} old`}
                            </Text>
                            <Text weight="regular" className={cx('note-text', PHONE_ONLY)}>
                              <TextLink asChild underline="always">
                                <Link to={addPrice}>Add price</Link>
                              </TextLink>
                            </Text>
                          </Flex>
                        </Table.RowHeaderCell>
                        <MoneyCell>
                          {!price.is_held ? (
                            <Text color="gray" weight="regular">
                              Not held
                            </Text>
                          ) : price.never_recorded ? (
                            // Held, but with no price at all: its value can't be worked out.
                            '—'
                          ) : (
                            <Money amount={price.market_value} />
                          )}
                        </MoneyCell>
                        <Table.Cell justify="end" className={cx('whitespace-nowrap', DESKTOP_ONLY)}>
                          {ageInDays(price.price_age_days)}
                        </Table.Cell>
                        <Table.Cell>
                          <Status missing={price.never_recorded} />
                        </Table.Cell>
                        <ActionsCell className={DESKTOP_ONLY}>
                          <Button size="2" variant="ghost" asChild>
                            <Link to={addPrice} aria-label={`Add a price for ${price.ticker}`}>
                              Add price
                            </Link>
                          </Button>
                        </ActionsCell>
                      </TableRow>
                    );
                  })}
                </Table.Body>
              </TableCard>
            )}

            {data.stale_compositions.length > 0 && (
              <TableCard title="Fund composition" note={counted(data.summary.stale_composition_count, 'fund', 'funds')} minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Fund</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Holdings age</MoneyHeaderCell>
                    <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                    {/* A phone leaves this column out. */}
                    <ActionsHeaderCell className={DESKTOP_ONLY} />
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.stale_compositions.map((fund) => (
                    <TableRow key={fund.security_uuid} align="center">
                      <Table.RowHeaderCell>
                        <Text size="2">
                          <RowLink to={editPath(fund.security_uuid)}>{fund.ticker}</RowLink>
                        </Text>
                      </Table.RowHeaderCell>
                      <Table.Cell justify="end" className="whitespace-nowrap">
                        {ageInDays(fund.composition_age_days)}
                      </Table.Cell>
                      <Table.Cell>
                        <Status missing={fund.never_recorded} />
                      </Table.Cell>
                      {/* The fund's own link opens the same page, so a phone's table leaves this column out. */}
                      <ActionsCell className={DESKTOP_ONLY}>
                        <Button size="2" variant="ghost" asChild>
                          <Link to={editPath(fund.security_uuid)} aria-label={`Edit the composition of ${fund.ticker}`}>
                            Edit composition
                          </Link>
                        </Button>
                      </ActionsCell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}

            {data.missing_expense_ratios.length > 0 && (
              <TableCard title="Expense ratios" note={counted(data.summary.missing_expense_ratio_count, 'fund', 'funds')} minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Fund</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.missing_expense_ratios.map((fund) => (
                    <TableRow key={fund.security_uuid} align="center">
                      <Table.RowHeaderCell>
                        <Text size="2">
                          <RowLink to={editPath(fund.security_uuid)}>{fund.ticker}</RowLink>
                        </Text>
                      </Table.RowHeaderCell>
                      <Table.Cell>
                        <Status missing />
                      </Table.Cell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}

            <CopyableCode title="Refresh prompt" description="Paste it to your AI agent, connected to Nuggets over MCP." code={refreshPrompt(data)} />
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default DataFreshnessPage;
