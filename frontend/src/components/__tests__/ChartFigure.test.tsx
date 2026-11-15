import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChartFigure, { figureColumns } from '../ChartFigure';
import { Money } from '../LedgerMoneyFormat';

const rows = [
  ['Oct', '$120.00', '+9.4%', 'Up'],
  ['Nov', '($30.50)', '-2.0%', 'Down'],
];

const figure = (props: Partial<React.ComponentProps<typeof ChartFigure>> = {}) =>
  render(
    <ChartFigure title="Net worth over time" summary="Up over 12 months." columns={['Month', 'Net worth', 'Change', 'Direction']} rows={rows} {...props}>
      <svg data-testid="chart" />
    </ChartFigure>,
  );

describe('figureColumns', () => {
  it('finds the columns after the first whose cells are all figures', () => {
    expect(figureColumns(rows)).toEqual([1, 2]);
  });

  it('reads money, parenthesised negatives, percentages, counts, compact amounts and numbers as figures', () => {
    expect(figureColumns([['a', '$1,234.56', '($12.50)', '+9.4%', '12', '1.2K', 7, '−3', '1.234,50 €']])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('does not take dates or words for figures', () => {
    expect(figureColumns([['a', '2026-11-14', 'Up', 'Nov 14', '14 Nov 2026']])).toEqual([]);
  });

  it('never sets the first column right, and skips a column with any cell that is not a figure', () => {
    expect(figureColumns([['1', '$2.00'], ['2', 'n/a']])).toEqual([]);
    expect(figureColumns([['1', '$2.00'], ['2', '$3.00']])).toEqual([1]);
  });

  it('lets an empty cell or a dash stand in a figure column, but not make one', () => {
    expect(figureColumns([['a', '$2.00', '—'], ['b', '—', ''], ['c', null, undefined]])).toEqual([1]);
  });

  it('takes a <Money> for a figure', () => {
    expect(figureColumns([['a', <Money key="m" amount={-4} />, <span key="s">$4.00</span>]])).toEqual([1]);
  });

  it('copes with rows of different lengths, and with none', () => {
    expect(figureColumns([['a'], ['b', '$1.00']])).toEqual([1]);
    expect(figureColumns([])).toEqual([]);
  });
});

describe('ChartFigure', () => {
  it('reads the chart as one image named by its title and described by its summary', () => {
    figure();
    const image = screen.getByRole('img', { name: 'Net worth over time' });
    expect(image).toHaveAccessibleDescription('Up over 12 months.');
    expect(within(image).getByTestId('chart')).toBeInTheDocument();
    expect(screen.getByText('Up over 12 months.')).toHaveClass('note-text');
    expect(document.querySelector('figure figcaption')).not.toBeNull();
  });

  it('keeps the numbers behind "Show data", and shows them as a table when it is opened', async () => {
    figure();
    const toggle = screen.getByRole('button', { name: 'Show data' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide data' })).toHaveAttribute('aria-expanded', 'true');
    const table = screen.getByRole('table', { name: 'Net worth over time' });
    expect(table.closest(`#${CSS.escape(toggle.getAttribute('aria-controls')!)}`)).not.toBeNull();
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Month', 'Net worth', 'Change', 'Direction']);
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Oct', 'Nov']);
    expect(within(table).getByRole('cell', { name: '($30.50)' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide data' }));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('sets the figure columns flush right, headings included, in tabular figures', async () => {
    figure();
    await userEvent.click(screen.getByRole('button', { name: 'Show data' }));
    const table = screen.getByRole('table');
    expect(table.closest('.rt-TableRoot')).toHaveClass('tabular-nums');
    const right = (cell: HTMLElement) => /rt-r-ta-right/.test(cell.className);
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map(right)).toEqual([false, true, true, false]);
    expect(right(within(table).getByRole('cell', { name: '($30.50)' }))).toBe(true);
    expect(right(within(table).getByRole('cell', { name: 'Down' }))).toBe(false);
    expect(right(within(table).getByRole('rowheader', { name: 'Nov' }))).toBe(false);
  });

  it('sets the columns it is told to instead', async () => {
    figure({ numericColumns: [3] });
    await userEvent.click(screen.getByRole('button', { name: 'Show data' }));
    const right = (cell: HTMLElement) => /rt-r-ta-right/.test(cell.className);
    expect(screen.getAllByRole('columnheader').map(right)).toEqual([false, false, false, true]);
  });

  it('shows <Money> cells as the ledger shows money, negatives in parentheses', async () => {
    figure({ columns: ['Month', 'Change'], rows: [['Nov', <Money key="m" amount={-30.5} tone="negative" />]] });
    await userEvent.click(screen.getByRole('button', { name: 'Show data' }));
    const amount = screen.getByText('($30.50)');
    expect(amount).toHaveClass('tabular-nums', 'text-[var(--red-11)]');
    expect(/rt-r-ta-right/.test(amount.closest('td')!.className)).toBe(true);
  });

  it('offers no data table when there are no rows', () => {
    figure({ rows: [] });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Net worth over time' })).toBeInTheDocument();
  });

  it('is bare by default, for a page that has it in a card already', () => {
    figure();
    expect(document.querySelector('.rt-Card')).toBeNull();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('as a card sits in a SectionCard headed by its title, with the note on the right', async () => {
    figure({ card: true, note: 'Month-end balance' });
    const card = screen.getByRole('region', { name: 'Net worth over time' });
    expect(card).toHaveClass('rt-Card');
    expect(within(card).getByRole('heading', { level: 2, name: 'Net worth over time' })).toHaveClass('caps-label');
    expect(within(card).getByText('Month-end balance')).toHaveClass('note-text');
    expect(within(card).getByRole('img', { name: 'Net worth over time' })).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Show data' }));
    expect(within(card).getByRole('table')).toBeInTheDocument();
  });
});
