import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Link as TextLink, Select, Table, Text } from '@radix-ui/themes';
import type { LookThroughBucket } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import FilterBar, { FilterField } from '../components/FilterBar';
import SectionCard from '../components/SectionCard';
import AllocationBar, { type AllocationSegment } from '../components/AllocationBar';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import Notice from '../components/Notice';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import type { BarTone } from '../components/displayTones';
import { percentText, sumCents } from '../components/investments/reportFigures';
import { useLookthroughQuery } from '../hooks/queries/investments';
import { centsToAmount } from '../utils/currency';

/** The ways to cut the portfolio: the dimension the API takes, its name, and what its table calls a row. */
const DIMENSIONS = [
  { value: 'asset_class', label: 'Asset class', column: 'Class' },
  { value: 'sector', label: 'Sector', column: 'Sector' },
  { value: 'region', label: 'Region', column: 'Region' },
  { value: 'country', label: 'Country', column: 'Country' },
  { value: 'market_cap', label: 'Market cap', column: 'Market cap' },
  { value: 'style', label: 'Style', column: 'Style' },
  { value: 'credit_quality', label: 'Credit quality', column: 'Credit quality' },
  { value: 'rate_sensitivity', label: 'Rate sensitivity', column: 'Rate sensitivity' },
] as const;
type Dimension = (typeof DIMENSIONS)[number];
const DEFAULT_DIMENSION: Dimension = DIMENSIONS[0];

/** The bucket the API puts a fund in when it has no composition for the dimension. */
const UNKNOWN = 'unknown';
const UNKNOWN_LABEL = 'Unclassified';
const bucketLabel = (bucket: LookThroughBucket) => (bucket.dimensionValue === UNKNOWN ? UNKNOWN_LABEL : bucket.dimensionValue);
/** A share the API rounded to hundredths, as the bar's legend writes one: "58.2%". */
const shareText = (percentage: number) => `${percentage.toFixed(1)}%`;

// The bar's fills, in the order the design gives them. `muted` is kept for what isn't
// classified whenever there is any, so the gray segment always means the same thing.
const TONES: readonly BarTone[] = ['ink', 'gold', 'blue', 'muted', 'plum', 'green'];
const TONES_BESIDE_UNKNOWN: readonly BarTone[] = ['ink', 'gold', 'blue', 'plum', 'green'];

/**
 * The bar's segments: the largest buckets each in a colour of their own, the smaller ones
 * past what the palette can tell apart as one ("Smaller ones"), and what isn't classified last.
 * The table under the bar lists every bucket.
 */
function barSegments(buckets: readonly LookThroughBucket[]): AllocationSegment[] {
  const unknown = buckets.find((bucket) => bucket.dimensionValue === UNKNOWN);
  const known = buckets.filter((bucket) => bucket.dimensionValue !== UNKNOWN).sort((a, b) => b.amount - a.amount);
  const tones = unknown ? TONES_BESIDE_UNKNOWN : TONES;
  const own = known.length > tones.length ? known.slice(0, tones.length - 1) : known;
  const rest = known.slice(own.length);
  const tone = (at: number): BarTone => tones[at] ?? 'muted';
  return [
    ...own.map((bucket, at) => ({ label: bucket.dimensionValue, amount: bucket.amount, tone: tone(at) })),
    ...(rest.length > 0 ? [{ label: `Smaller ones (${rest.length})`, amount: centsToAmount(sumCents(rest.map((bucket) => bucket.amount))), tone: tone(own.length) }] : []),
    ...(unknown ? [{ label: UNKNOWN_LABEL, amount: unknown.amount, tone: 'muted' as const }] : []),
  ];
}

const InvestmentAllocationPage: React.FC = () => {
  const [params, setParams] = useSearchParams();
  // The dimension is in the address (`?dimension=sector`), so a view can be linked to.
  const dimension = DIMENSIONS.find((option) => option.value === params.get('dimension')) ?? DEFAULT_DIMENSION;
  const chooseDimension = (next: string) => {
    const nextParams = new URLSearchParams(params);
    if (next === DEFAULT_DIMENSION.value) nextParams.delete('dimension');
    else nextParams.set('dimension', next);
    setParams(nextParams, { replace: true });
  };
  const allocationQuery = useLookthroughQuery(dimension.value);
  const data = allocationQuery.data;

  if (allocationQuery.isError) {
    return (
      <PageContainer>
        <LoadError
          title="Allocation didn't load"
          message="The portfolio's look-through allocation didn't load. Nothing has changed; try again."
          error={allocationQuery.error}
          onRetry={() => void allocationQuery.refetch()}
          retrying={allocationQuery.isFetching}
        />
      </PageContainer>
    );
  }

  const buckets = data?.buckets ?? [];
  const classified = buckets.some((bucket) => bucket.dimensionValue !== UNKNOWN && bucket.amount > 0);
  const unknownShare = data && data.totalValue > 0 ? (data.unknownValue / data.totalValue) * 100 : 0;
  const dataHealth = (
    <TextLink asChild weight="medium" underline="always">
      <Link to="/investments/freshness">Open data health</Link>
    </TextLink>
  );

  return (
    <PageContainer>
      <PageHeader eyebrow="Investments · Allocation" title="Look-through allocation" subtitle="Where your money actually is, through every fund." />
      <PageStack>
        <InvestmentsTabs />
        <FilterBar label="Report options">
          <FilterField label="View by" htmlFor="allocation-dimension">
            <Select.Root size="2" value={dimension.value} onValueChange={chooseDimension}>
              <Select.Trigger id="allocation-dimension" />
              <Select.Content>
                {DIMENSIONS.map((option) => (
                  <Select.Item key={option.value} value={option.value}>
                    {option.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
        </FilterBar>
        {allocationQuery.isLoading ? (
          <PageLoader label="Computing allocation…" />
        ) : !data || buckets.length === 0 ? (
          <EmptyState title="No allocation data for this view yet" description="Record holdings to see how the portfolio divides." />
        ) : !classified ? (
          <EmptyState
            title={`Nothing is classified by ${dimension.label.toLowerCase()} yet`}
            description={`${ledgerMoney(data.unknownValue)} is in holdings and funds without composition data for this view. Your AI agent can add it over MCP.`}
            action={
              <Button asChild variant="soft" color="gray">
                <Link to="/investments/freshness">Open data health</Link>
              </Button>
            }
          />
        ) : (
          <>
            {data.unknownValue > 0 && (
              <Notice tone="warn" title="Some fund data is missing">
                {ledgerMoney(data.unknownValue)} ({shareText(unknownShare)}) is in funds without composition data for this view, so it shows as
                unclassified. Refresh it via your AI agent (MCP) to resolve this. {dataHealth}
              </Notice>
            )}
            <SectionCard
              label={dimension.label}
              flush
              padded
              aside={
                <Text color="gray" className="note-text">
                  Direct holdings plus fund pass-through
                </Text>
              }
            >
              <AllocationBar legend="list" size="2" label={dimension.label} segments={barSegments(buckets)} />
            </SectionCard>
            <TableCard
              label={`Allocation by ${dimension.label.toLowerCase()}`}
              minWidth="0"
              footer={
                <Text as="p" color="gray" weight="medium" className="note-text">
                  {`Total: ${ledgerMoney(data.totalValue)}`}
                </Text>
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>{dimension.column}</Table.ColumnHeaderCell>
                  <MoneyHeaderCell>Value</MoneyHeaderCell>
                  <MoneyHeaderCell>% of portfolio</MoneyHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {buckets.map((bucket) => (
                  <TableRow key={bucket.dimensionValue}>
                    <Table.RowHeaderCell>{bucketLabel(bucket)}</Table.RowHeaderCell>
                    <MoneyCell>
                      <Money amount={bucket.amount} />
                    </MoneyCell>
                    <MoneyCell>{percentText(bucket.percentage)}</MoneyCell>
                  </TableRow>
                ))}
              </Table.Body>
            </TableCard>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentAllocationPage;
