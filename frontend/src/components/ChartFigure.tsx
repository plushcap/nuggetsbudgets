import React, { isValidElement, useId, useMemo, useState } from 'react';
import { Box, Button, Flex, Link, Table, Text } from '@radix-ui/themes';
import { ChevronDown, Table as TableIcon } from 'lucide-react';
import SectionCard from './SectionCard';
import { Money } from './LedgerMoneyFormat';
import './display.css';

export interface ChartFigureProps {
  /** What the chart shows ("Net worth over time"). */
  title: string;
  /** The point of it in a sentence ("Up from $41,200 to $48,900 over 12 months."). */
  summary: string;
  /** The data table's column headings. */
  columns: string[];
  /**
   * The data, as the person would read it: formatted values, one array per row. Money goes
   * through `<Money>` or `ledgerMoney` (LedgerMoneyFormat), so a negative amount is in
   * parentheses, as everywhere else.
   */
  rows: React.ReactNode[][];
  /** The chart. */
  children: React.ReactNode;
  /**
   * Draw the figure as its own card: the title in small capitals as the card's header, `note`
   * on its right, the chart in the padded body. Without it the figure is bare, for a page that
   * has it in a card of its own already.
   */
  card?: boolean;
  /** With `card`: the header's right end, a legend in words ("Navy = net worth, gold dashed = assets"). */
  note?: React.ReactNode;
  /**
   * With `card`: a line under the title, which then reads as a title ("Total savings"), not small
   * capitals, and Show data moves to the header's right end as a link (the retirement plan's charts).
   */
  description?: React.ReactNode;
  /**
   * Which columns of the data table are figures, set flush right (0 is the first column).
   * Default: each column after the first whose every cell reads as a number: money, a
   * percentage, a count, or a `<Money>`.
   */
  numericColumns?: readonly number[];
}

/** Text that is a figure: "$1,234.56", "($12.50)", "+9.4%", "1.2K", "12"; not a date ("2026-11-14") or words. */
const FIGURE_TEXT = /^[(+\-−]?\s*\p{Sc}?\s*\d[\d.,\s]*\s*(?:[KMBT%]|\p{Sc})?\)?$/u;

/** Whether a cell is a figure, isn't one, or doesn't say (empty, a dash for "no value"). */
const cellIsFigure = (cell: React.ReactNode): boolean | null => {
  if (cell === null || cell === undefined || cell === false || cell === '') return null;
  if (typeof cell === 'number') return true;
  if (typeof cell === 'string') {
    const text = cell.trim();
    if (text === '' || text === '—' || text === '-') return null;
    return FIGURE_TEXT.test(text);
  }
  return isValidElement(cell) && cell.type === Money;
};

/** The columns after the first whose cells are all figures (and at least one is). */
export function figureColumns(rows: readonly React.ReactNode[][]): number[] {
  const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const found: number[] = [];
  for (let column = 1; column < width; column++) {
    const cells = rows.map((row) => cellIsFigure(row[column]));
    if (cells.some((is) => is === true) && !cells.some((is) => is === false)) found.push(column);
  }
  return found;
}

/**
 * A chart with a text alternative: a screen reader reads the chart as one image,
 * named by its title and described by the summary shown under it, and anyone can open
 * the numbers it draws as a table ("Show data"), which also serves people who can't tell
 * its colours apart.
 *
 * `card` puts it in a SectionCard, as the redesigned reports and detail pages show a chart.
 */
const ChartFigure: React.FC<ChartFigureProps> = ({ title, summary, columns, rows, children, card = false, note, numericColumns, description }) => {
  const [showData, setShowData] = useState(false);
  const baseId = useId();
  const tableId = `${baseId}-data`;
  const summaryId = `${baseId}-summary`;
  const flushRight = useMemo(() => new Set(numericColumns ?? figureColumns(rows)), [numericColumns, rows]);
  const numeric = (column: number) => flushRight.has(column);
  const titled = card && description !== undefined;
  const toggle = rows.length > 0 && (
    <Button
      type="button"
      size="1"
      variant="ghost"
      color="gray"
      aria-expanded={showData}
      aria-controls={tableId}
      onClick={() => setShowData((shown) => !shown)}
    >
      <TableIcon aria-hidden size={12} />
      {showData ? 'Hide data' : 'Show data'}
      <ChevronDown aria-hidden size={12} className={`transition-transform ${showData ? 'rotate-180' : ''}`} />
    </Button>
  );
  const headerToggle = rows.length > 0 && (
    <Link asChild size="2" weight="bold" underline="always" highContrast color="gray">
      <button type="button" aria-expanded={showData} aria-controls={tableId} onClick={() => setShowData((shown) => !shown)} className="cursor-pointer whitespace-nowrap">
        {showData ? 'Hide data' : 'Show data'}
      </button>
    </Link>
  );
  const figure = (
    <Box asChild m="0">
      <figure>
        <Box role="img" aria-label={title} aria-describedby={summaryId}>
          {children}
        </Box>
        <Flex asChild justify="between" align="start" gap="3" wrap="wrap" mt="3">
          <figcaption>
            <Text id={summaryId} color="gray" className="note-text">
              {summary}
            </Text>
            {!titled && toggle}
          </figcaption>
        </Flex>
        <Box id={tableId} hidden={!showData} mt="3">
          {showData && (
            <Table.Root size="1" variant="surface" className="tabular-nums">
              <caption className="sr-only">{title}</caption>
              <Table.Header>
                <Table.Row>
                  {columns.map((column, at) => (
                    // By place: two columns may share a name (a ledger may call a paycheck group "Take-home").
                    <Table.ColumnHeaderCell key={at} {...(numeric(at) ? { justify: 'end' as const } : {})}>
                      {column}
                    </Table.ColumnHeaderCell>
                  ))}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((row, i) => (
                  <Table.Row key={i}>
                    {row.map((cell, j) =>
                      j === 0 ? (
                        <Table.RowHeaderCell key={j} {...(numeric(j) ? { justify: 'end' as const } : {})}>
                          {cell}
                        </Table.RowHeaderCell>
                      ) : (
                        <Table.Cell key={j} {...(numeric(j) ? { justify: 'end' as const } : {})}>
                          {cell}
                        </Table.Cell>
                      ),
                    )}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          )}
        </Box>
      </figure>
    </Box>
  );
  if (!card) return figure;
  if (titled) {
    return (
      <SectionCard
        title={title}
        description={description}
        padded
        aside={
          <Flex align="center" gap="3">
            {note && (
              <Text color="gray" className="note-text">
                {note}
              </Text>
            )}
            {headerToggle}
          </Flex>
        }
      >
        {figure}
      </SectionCard>
    );
  }
  return (
    <SectionCard
      label={title}
      flush
      padded
      {...(note ? { aside: <Text color="gray" className="note-text">{note}</Text> } : {})}
    >
      {figure}
    </SectionCard>
  );
};

export default ChartFigure;
