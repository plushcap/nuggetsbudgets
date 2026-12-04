import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import { LineKey } from './reports/TrendChart';

/** One series in a chart's legend: its name and colour, a square for a bar or an area, else a stroke (dashed when its line is). */
export interface ChartLegendItem {
  label: string;
  color: string;
  dashed?: boolean;
  swatch?: boolean;
}

/**
 * A chart's legend, under it: each series' key and name, in a row that wraps. A screen reader
 * skips it, as it reads the chart's figure (ChartFigure) and its data table instead.
 */
const ChartLegend: React.FC<{ items: readonly ChartLegendItem[] }> = ({ items }) => (
  <Flex gap="4" wrap="wrap" mt="2" aria-hidden="true">
    {items.map((item) => (
      <Flex key={item.label} align="center" gap="2">
        {item.swatch ? (
          <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0">
            <rect width="12" height="12" rx="2" fill={item.color} />
          </svg>
        ) : (
          <LineKey color={item.color} {...(item.dashed ? { dashed: true } : {})} />
        )}
        <Text size="1" color="gray">
          {item.label}
        </Text>
      </Flex>
    ))}
  </Flex>
);

export default ChartLegend;
