import React from 'react';
import { Box, Flex, Table, Text } from '@radix-ui/themes';
import { dataQuality, type DataQuality, type TaxLot } from '@nuggets/shared';
import { Money } from '../LedgerMoneyFormat';
import StatusDot from '../StatusDot';
import { centsToAmount } from '../../utils/currency';
import { formatCalendarDate } from '../../utils/dateUtils';
import { isLongTermOn } from '../../utils/investmentText';
import { cx } from '../templateStyles';

/** A lot's data quality in words (tax_lots.data_quality). */
const QUALITY_WORDS: Record<DataQuality, string> = {
  complete: 'Complete',
  imputed_date: 'Date estimated',
  imputed_basis: 'Basis estimated',
  aggregate_only: 'Several buys in one',
  unknown_provenance: 'Source unknown',
};

const qualityWords = (quality: string): string =>
  Object.prototype.hasOwnProperty.call(QUALITY_WORDS, quality) ? QUALITY_WORDS[quality as DataQuality] : quality;

/** A share count as it is held: up to six decimals, thousands grouped. */
export const sharesText = (shares: number): string => shares.toLocaleString(undefined, { maximumFractionDigits: 6 });

const dayText = (day: string) => formatCalendarDate(day, undefined, { month: 'short', day: 'numeric', year: 'numeric' });

interface LotRow {
  lot: TaxLot;
  term: string;
  valueCents: number | null;
  gainCents: number | null;
}

/** A lot's figures: its value and gain at the latest price (none without one), and its term. */
function rowOf(lot: TaxLot, price: number | null): LotRow {
  const longTerm = isLongTermOn(lot.holding_period_start);
  const valueCents = price === null ? null : Math.round(lot.shares_remaining * price * 100);
  return {
    lot,
    term: longTerm === null ? '—' : longTerm ? 'Long' : 'Short',
    valueCents,
    gainCents: valueCents === null ? null : valueCents - Math.round(lot.total_cost_basis * 100),
  };
}

interface LotsTableProps {
  /** The lots to show, in order (the caller picks and pages them). */
  lots: readonly TaxLot[];
  /** The security's latest price: each lot's value and gain; null without one. */
  price: number | null;
  /** `dense` inside an account's holding (13px, tight, a gray header); `comfortable` on the position page. */
  density: 'dense' | 'comfortable';
  /** The table's name, for a screen reader ("Lots of VTI in Brokerage"). */
  label: string;
}

const COLUMNS = ['Acquired', 'Shares', 'Cost/share', 'Total cost', 'Value', 'Gain', 'Term', 'Data'] as const;
const NUMERIC = new Set(['Shares', 'Cost/share', 'Total cost', 'Value', 'Gain']);

/**
 * A security's lots: when each was acquired, its shares, cost per share and total cost, its value
 * and gain at the latest price, its term and its data quality in words. The one lots table: dense
 * inside an account's holding, comfortable on the position page. On a phone it is a list.
 */
const LotsTable: React.FC<LotsTableProps> = ({ lots, price, density, label }) => {
  const rows = lots.map((lot) => rowOf(lot, price));
  const dense = density === 'dense';
  const gain = (cents: number | null) => (cents === null ? '—' : <Money amount={centsToAmount(cents)} tone="signed" plusSign />);
  const quality = (q: string) => (
    <StatusDot tone={q === dataQuality.enum.complete ? 'gray' : 'amber'} variant="plain">
      {qualityWords(q)}
    </StatusDot>
  );
  return (
    <>
      <Box className={cx('max-sm:hidden', dense && 'rounded-[var(--radius-3)] border border-[var(--gray-5)] overflow-hidden')}>
        <Table.Root size="1" variant="ghost" className={cx('tabular-nums', dense ? 'text-[13px] [&_thead]:bg-[var(--gray-2)]' : '[--table-cell-padding:var(--space-3)_var(--space-4)]')}>
          <caption className="sr-only">{label}</caption>
          <Table.Header>
            <Table.Row>
              {COLUMNS.map((column) => (
                <Table.ColumnHeaderCell key={column} justify={NUMERIC.has(column) ? 'end' : 'start'} className="whitespace-nowrap">
                  {column}
                </Table.ColumnHeaderCell>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map(({ lot, term, valueCents, gainCents }) => (
              <Table.Row key={lot.uuid}>
                <Table.RowHeaderCell className="whitespace-nowrap font-normal">{dayText(lot.acquisition_date)}</Table.RowHeaderCell>
                <Table.Cell justify="end">{sharesText(lot.shares_remaining)}</Table.Cell>
                <Table.Cell justify="end">
                  <Money amount={lot.cost_basis_per_share} />
                </Table.Cell>
                <Table.Cell justify="end">
                  <Money amount={lot.total_cost_basis} />
                </Table.Cell>
                <Table.Cell justify="end">{valueCents === null ? '—' : <Money amount={centsToAmount(valueCents)} />}</Table.Cell>
                <Table.Cell justify="end" className="font-semibold">
                  {gain(gainCents)}
                </Table.Cell>
                <Table.Cell>{term}</Table.Cell>
                <Table.Cell className="whitespace-nowrap">{quality(lot.data_quality)}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Box>
      <Flex asChild direction="column" m="0" p="0" className="sm:hidden">
        <ul aria-label={label} className="list-none">
          {rows.map(({ lot, term, valueCents, gainCents }) => (
            <Flex asChild key={lot.uuid} direction="column" gap="1" py="2" className="border-b border-[var(--gray-4)] tabular-nums">
              <li>
                <Flex justify="between" gap="3">
                  <Text size="2" weight="bold">
                    {dayText(lot.acquisition_date)} · {term}
                  </Text>
                  <Text size="2" weight="bold">
                    {gain(gainCents)}
                  </Text>
                </Flex>
                <Flex justify="between" gap="3">
                  <Text size="1" color="gray">
                    {sharesText(lot.shares_remaining)} sh at <Money amount={lot.cost_basis_per_share} />
                  </Text>
                  <Text size="1" color="gray">
                    {valueCents === null ? '—' : <Money amount={centsToAmount(valueCents)} />}
                  </Text>
                </Flex>
                {lot.data_quality !== dataQuality.enum.complete && <Text size="1">{quality(lot.data_quality)}</Text>}
              </li>
            </Flex>
          ))}
        </ul>
      </Flex>
    </>
  );
};

export default LotsTable;
