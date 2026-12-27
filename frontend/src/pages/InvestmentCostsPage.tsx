import React from 'react';
import { Link } from 'react-router-dom';
import { Flex, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { REPORT_FEE_TYPE_LABELS, vocabularyLabel, counted, joinNames } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import StatBand, { Stat } from '../components/StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import Notice from '../components/Notice';
import { Money } from '../components/LedgerMoneyFormat';
import { cx } from '../components/templateStyles';
import { percentText, DESKTOP_ONLY, PHONE_ONLY } from '../components/investments/reportFigures';
import { useCostOfOwnershipQuery, useDataFreshnessQuery, useFeesSummaryQuery } from '../hooks/queries/investments';
import { centsOf, sumCents } from '../utils/currency';
import { EMPTY_LIST } from '../utils/emptyList';

const InvestmentCostsPage: React.FC = () => {
  const { data: coo, isLoading, isError, error, refetch, isFetching } = useCostOfOwnershipQuery();
  const { data: fees } = useFeesSummaryQuery();
  const { data: freshness } = useDataFreshnessQuery();

  if (isError) {
    return (
      <PageContainer>
        <LoadError
          title="The cost of ownership didn't load"
          message="The fees and fund costs of your holdings didn't load. Nothing has changed; try again."
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </PageContainer>
    );
  }

  // The costliest to hold first: by the effective rate, then by the larger cost.
  const holdings = [...(coo?.per_holding ?? EMPTY_LIST)].sort((a, b) => b.effectiveCostPct - a.effectiveCostPct || b.totalCost - a.totalCost);
  // The total cost as a share of what the holdings are worth, as each row's own rate is worked out.
  const valueCents = sumCents(holdings.map((holding) => holding.average_holding_value));
  const effectivePct = coo && valueCents > 0 ? (centsOf(coo.total_cost) / valueCents) * 100 : null;
  // Held funds with no expense ratio on record: their drag counts as nothing until one is recorded.
  const heldTickers = new Set(holdings.map((holding) => holding.ticker));
  const missingRatios = (freshness?.missing_expense_ratios ?? EMPTY_LIST).map((fund) => fund.ticker).filter((ticker) => heldTickers.has(ticker));
  const feeTypes = fees?.by_type ?? EMPTY_LIST;
  const feeAccounts = fees?.by_account ?? EMPTY_LIST;

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Investments · Costs"
        title="Cost of ownership"
        subtitle="Fees you paid plus the estimated drag of fund expense ratios."
      />
      <PageStack>
        <InvestmentsTabs />
        {isLoading || !coo ? (
          <PageLoader label="Computing costs…" />
        ) : (
          <>
            <StatBand label="Cost of ownership">
              <Stat
                lead
                label="Total cost"
                value={<Money amount={coo.total_cost} />}
                note={
                  effectivePct == null
                    ? 'Recorded fees plus a year of estimated fund drag'
                    : `${percentText(effectivePct)} of the holdings' value today`
                }
              />
              <Stat
                label="Explicit fees"
                value={<Money amount={coo.total_explicit_fees} />}
                note={
                  centsOf(coo.account_level_fees) !== 0 ? (
                    <>
                      All recorded fees · <Money amount={coo.account_level_fees} /> account-level
                    </>
                  ) : (
                    'All recorded fees'
                  )
                }
              />
              <Stat
                label="Fund drag (est.)"
                labelTone="gold"
                tone="gold"
                value={<Money amount={coo.total_imputed_drag} />}
                note="A year at today's value"
              />
            </StatBand>

            {missingRatios.length > 0 && (
              <Notice tone="warn" title={`${counted(missingRatios.length, 'fund has', 'funds have')} no expense ratio`}>
                {joinNames(missingRatios)} {missingRatios.length === 1 ? 'counts' : 'count'} as no drag until one is recorded, so the estimate runs low.{' '}
                <TextLink asChild weight="medium" underline="always">
                  <Link to="/investments/freshness">Open data health</Link>
                </TextLink>
              </Notice>
            )}

            <TableCard
              title="By holding"
              note="Value and drag are estimates"
              minWidth="0"
              empty={
                holdings.length === 0 ? (
                  <EmptyState bare compact level={3} title="No priced holdings" description="A holding shows here once it has shares and a price." />
                ) : undefined
              }
              footer={
                <Text as="p" color="gray" className="note-text">
                  {coo.note}
                </Text>
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Avg value (est.)</MoneyHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Fees</MoneyHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Est. drag</MoneyHeaderCell>
                  <MoneyHeaderCell>Total</MoneyHeaderCell>
                  <MoneyHeaderCell>Effective</MoneyHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {holdings.map((holding) => (
                  <TableRow key={holding.security_id} align="center">
                    <Table.RowHeaderCell>
                      <Flex direction="column">
                        <Text weight="medium">{holding.ticker}</Text>
                        {/* A phone's table keeps three columns: the value and what makes up the total move under the name. */}
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          Value <Money amount={holding.average_holding_value} />
                        </Text>
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          Fees <Money amount={holding.explicitFees} /> · drag <Money amount={holding.imputedDrag} />
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <MoneyCell className={DESKTOP_ONLY}>
                      <Money amount={holding.average_holding_value} />
                    </MoneyCell>
                    <MoneyCell className={DESKTOP_ONLY}>
                      <Money amount={holding.explicitFees} />
                    </MoneyCell>
                    <MoneyCell className={DESKTOP_ONLY}>
                      <Money amount={holding.imputedDrag} />
                    </MoneyCell>
                    <MoneyCell>
                      <Money amount={holding.totalCost} />
                    </MoneyCell>
                    <MoneyCell>{percentText(holding.effectiveCostPct)}</MoneyCell>
                  </TableRow>
                ))}
              </Table.Body>
            </TableCard>

            {feeTypes.length > 0 && (
              <TableCard title="Fees by type" note={<Money amount={fees?.total ?? 0} />} minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Type</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Count</MoneyHeaderCell>
                    <MoneyHeaderCell>Total</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {feeTypes.map((fee) => (
                    <TableRow key={fee.fee_type} align="center">
                      <Table.RowHeaderCell>{vocabularyLabel(REPORT_FEE_TYPE_LABELS, fee.fee_type)}</Table.RowHeaderCell>
                      <Table.Cell justify="end">{fee.count}</Table.Cell>
                      <MoneyCell>
                        <Money amount={fee.total} />
                      </MoneyCell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}

            {feeAccounts.length > 0 && (
              <TableCard title="Fees by account" note={<TextLink asChild underline="always"><Link to="/investments/activity-report">Open the activity report</Link></TextLink>} minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Account</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Count</MoneyHeaderCell>
                    <MoneyHeaderCell>Total</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {feeAccounts.map((account) => (
                    <TableRow key={account.account_uuid} align="center">
                      <Table.RowHeaderCell>{account.account_name}</Table.RowHeaderCell>
                      <Table.Cell justify="end">{account.count}</Table.Cell>
                      <MoneyCell>
                        <Money amount={account.total} />
                      </MoneyCell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentCostsPage;
