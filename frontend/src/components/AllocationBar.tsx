import React from 'react';
import { Box, Flex, Grid, Text } from '@radix-ui/themes';
import { ledgerMoney } from './LedgerMoneyFormat';
import { toCents } from '../utils/currency';
import { BAR_FILL, BAR_SERIES, PALE_EDGE, SWATCH_EDGE, classes, type BarTone } from './displayTones';

export interface AllocationSegment {
  /** What the share is ("Spending", "Envelopes", "Retirement"). */
  label: string;
  /**
   * Its amount, as formatMoney reads one: a number of the ledger's currency (3310.4, not
   * cents) or the API's NUMERIC text. Below zero (or not a number) it takes no room on the bar;
   * the legend still shows it.
   */
  amount: number | string;
  /** Its fill. Without one, segments take ink, gold, blue, muted, plum and green in turn. */
  tone?: BarTone;
  /** The amount as the legend shows it, when it isn't money (shares, a count). Default: the ledger's money format. */
  display?: React.ReactNode;
  /** The share as the `stats` legend shows it, when the page has it worked out ("61.8%"). Default: its share of the bar. */
  percent?: string;
}

export interface AllocationBarProps {
  /** The shares, in the order they are drawn. */
  segments: readonly AllocationSegment[];
  /** A line above the bar, on the left: what is being divided ("Where November's $x of income has gone so far"). */
  heading?: React.ReactNode;
  /** The same line's right end: a verdict or a hint ("Plan: assign $x less to balance it"). */
  aside?: React.ReactNode;
  /**
   * `inline` (the default): the legend runs in a row under the bar, each share with its amount.
   * `list`: one share per line, its amount and percentage on the right (a report's card).
   * `stats`: a column per share, its percentage large with its amount under it (an account's or a
   *   portfolio's allocation).
   * `none`: the bar alone.
   */
  legend?: 'inline' | 'list' | 'stats' | 'none';
  /** Show each share's percentage of the total beside its amount. Default: only in the `list` legend. */
  showPercent?: boolean;
  /** The bar's height: `1` 12px (the default), `2` 14px. */
  size?: '1' | '2';
  /** What the bar shows, for a screen reader, before its shares ("Where income has gone"). */
  label?: string;
  className?: string;
}

const amountOf = (amount: number | string): number => {
  const value = typeof amount === 'number' ? amount : Number.parseFloat(amount);
  return Number.isFinite(value) ? value : 0;
};

/** A share of the total as "36.2%"; a share under 0.05% of something is "0.0%". */
const percentText = (share: number): string => `${(share * 100).toFixed(1)}%`;

/**
 * Each segment's share of the bar (0 to 1): its amount over the sum of the amounts above zero.
 * Worked out in whole cents, so the shares of a total that came to nothing are all 0.
 */
export function allocationShares(segments: readonly Pick<AllocationSegment, 'amount'>[]): number[] {
  const cents = segments.map((segment) => Math.max(0, toCents(amountOf(segment.amount))));
  const total = cents.reduce((sum, value) => sum + value, 0);
  return cents.map((value) => (total > 0 ? value / total : 0));
}

const HEIGHT = { '1': '12px', '2': '14px' } as const;

/**
 * How a whole divides: where a month's income has gone (spending, envelopes, left this month),
 * a portfolio by account type, a goal's balance by account. One bar in segments and a
 * legend under it. The colours are the surface's (display.css): on paper the first share is
 * navy ink, on a NavySurface it is white, so the same bar works in the navy band and on a card.
 */
const AllocationBar: React.FC<AllocationBarProps> = ({ segments, heading, aside, legend = 'inline', showPercent, size = '1', label, className }) => {
  const shares = allocationShares(segments);
  const tones = segments.map((segment, at) => segment.tone ?? BAR_SERIES[at % BAR_SERIES.length] ?? 'ink');
  const withPercent = showPercent ?? legend === 'list';
  const money = (segment: AllocationSegment) => segment.display ?? ledgerMoney(segment.amount);
  const spoken = segments
    .map((segment, at) => `${segment.label} ${percentText(shares[at] ?? 0)}`)
    .join(', ');
  const swatch = (at: number) => (
    <Box
      as="span"
      display="inline-block"
      flexShrink="0"
      width="10px"
      height="10px"
      aria-hidden="true"
      className={classes(BAR_FILL[tones[at] ?? 'ink'], tones[at] === 'muted' && SWATCH_EDGE, tones[at] === 'pale' && PALE_EDGE)}
    />
  );

  return (
    <Flex direction="column" gap={legend === 'list' ? '3' : '10px'} className={className}>
      {(heading || aside) && (
        <Flex justify="between" gap="3" wrap="wrap" className="note-text">
          {heading ? (
            <Text as="span" className="text-[var(--gray-11)] [&_strong]:font-semibold [&_strong]:text-[var(--gray-12)]">
              {heading}
            </Text>
          ) : (
            <span />
          )}
          {aside && (
            <Text as="span" weight="medium" className="text-[var(--accent-11)]">
              {aside}
            </Text>
          )}
        </Flex>
      )}

      <Flex
        role="img"
        aria-label={label ? `${label}: ${spoken}` : spoken}
        height={HEIGHT[size]}
        overflow="hidden"
        className="rounded-[2px] bg-[var(--bar-track)]"
      >
        {segments.map((segment, at) => (
          <Box
            key={`${segment.label}-${at}`}
            height="100%"
            flexShrink="0"
            data-tone={tones[at]}
            className={BAR_FILL[tones[at] ?? 'ink']}
            style={{ width: `${(shares[at] ?? 0) * 100}%` }}
          />
        ))}
      </Flex>

      {legend === 'inline' && (
        <Flex asChild wrap="wrap" gapX="5" gapY="2" m="0" p="0">
          <ul className="note-text legend-text list-none">
            {segments.map((segment, at) => (
              <Flex asChild key={`${segment.label}-${at}`} align="center" gap="2">
                <li>
                  {swatch(at)}
                  <span>
                    {segment.label} <span className="tabular-nums">{money(segment)}</span>
                    {withPercent && <> · {percentText(shares[at] ?? 0)}</>}
                  </span>
                </li>
              </Flex>
            ))}
          </ul>
        </Flex>
      )}

      {legend === 'stats' && (
        <Grid asChild columns={{ initial: '2', sm: String(Math.max(1, segments.length)) }} gapX="5" gapY="3" m="0" p="0">
          <ul className="list-none">
            {segments.map((segment, at) => (
              <Flex asChild key={`${segment.label}-${at}`} direction="column" gap="1" minWidth="0">
                <li>
                  <Flex as="span" align="center" gap="2">
                    {swatch(at)}
                    <Text as="span" size="2">
                      {segment.label}
                    </Text>
                  </Flex>
                  <Text as="span" size="5" weight="bold" className="tabular-nums">
                    {segment.percent ?? percentText(shares[at] ?? 0)}
                  </Text>
                  <Text as="span" size="2" color="gray" className="tabular-nums">
                    {money(segment)}
                  </Text>
                </li>
              </Flex>
            ))}
          </ul>
        </Grid>
      )}

      {legend === 'list' && (
        <Flex asChild direction="column" gap="2" m="0" p="0">
          <ul className="list-none">
            {segments.map((segment, at) => (
              <Flex asChild key={`${segment.label}-${at}`} justify="between" align="center" gap="3">
                <li>
                  <Flex as="span" align="center" gap="2" minWidth="0">
                    {swatch(at)}
                    <Text as="span" size="2">
                      {segment.label}
                    </Text>
                  </Flex>
                  <Text as="span" size="2" className="whitespace-nowrap">
                    <Text weight="bold" className="tabular-nums">
                      {money(segment)}
                    </Text>
                    {withPercent && <Text color="gray"> · {percentText(shares[at] ?? 0)}</Text>}
                  </Text>
                </li>
              </Flex>
            ))}
          </ul>
        </Flex>
      )}
    </Flex>
  );
};

export default AllocationBar;
