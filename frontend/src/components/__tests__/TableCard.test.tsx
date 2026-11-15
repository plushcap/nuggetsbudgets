import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IconButton, Table, Theme } from '@radix-ui/themes';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../TableCard';

const table = (props: Partial<React.ComponentProps<typeof TableCard>> = {}) =>
  render(
    <MemoryRouter>
      <Theme>
        <TableCard {...props}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Balance</MoneyHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            <TableRow className="own-class">
              <Table.RowHeaderCell>
                <RowLink to="/accounts/abc">Everyday checking</RowLink>
              </Table.RowHeaderCell>
              <MoneyCell>$10.00</MoneyCell>
              <ActionsCell>
                <IconButton aria-label="Edit Everyday checking">e</IconButton>
              </ActionsCell>
            </TableRow>
          </Table.Body>
        </TableCard>
      </Theme>
    </MemoryRouter>,
  );

describe('TableCard', () => {
  it('is a card holding a table, with no padding of its own', () => {
    const { container } = table();
    const card = container.querySelector('.rt-Card')!;
    expect(card).toHaveClass('[--card-padding:0px]');
    expect(within(card as HTMLElement).getByRole('table')).toBeInTheDocument();
  });

  it('with a title is a region named by its caps heading, with the note and actions beside it', () => {
    table({ title: 'Institutions', note: '3 of 41', actions: <button type="button">Export</button> });
    const region = screen.getByRole('region', { name: 'Institutions' });
    const heading = within(region).getByRole('heading', { level: 2, name: 'Institutions' });
    expect(heading).toHaveClass('caps-label');
    expect(within(region).getByText('3 of 41')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });

  it('without a title takes its name from `label`, and has no title bar', () => {
    table({ label: 'Sync runs' });
    expect(screen.getByRole('region', { name: 'Sync runs' })).toBeInTheDocument();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('puts the footer inside the card, after the table', () => {
    const { container } = table({ footer: <p>Showing 1 to 1 of 1</p> });
    const card = container.querySelector('.rt-Card')!;
    const footer = within(card as HTMLElement).getByText('Showing 1 to 1 of 1');
    expect(screen.getByRole('table').compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('puts a toolbar between the title bar and the table', () => {
    table({ title: 'Transactions', toolbar: <div data-testid="toolbar">filters</div> });
    const toolbar = screen.getByTestId('toolbar');
    const heading = screen.getByRole('heading', { name: 'Transactions' });
    expect(heading.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toolbar.compareDocumentPosition(screen.getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Transactions' })).toContainElement(toolbar);
  });

  it('shows the empty state in place of the table', () => {
    table({ title: 'Institutions', empty: <p>No institutions yet</p> });
    expect(screen.getByText('No institutions yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('region', { name: 'Institutions' })).toBeInTheDocument();
  });

  it('keeps the table 560px wide at least, or as wide as it is told, and scrolls inside the card', () => {
    const narrow = table();
    expect((narrow.container.querySelector('.rt-TableRoot') as HTMLElement).style.getPropertyValue('--table-min-width')).toBe('560px');
    narrow.unmount();
    const wide = table({ minWidth: '900px' });
    expect((wide.container.querySelector('.rt-TableRoot') as HTMLElement).style.getPropertyValue('--table-min-width')).toBe('900px');
  });

  it('drops the last row\'s rule when nothing follows the table, and keeps it above a footer', () => {
    const bare = table();
    expect(bare.container.querySelector('.rt-TableRoot')!.className).toContain('[&_tbody>tr:last-child]:[--table-row-box-shadow:none]');
    bare.unmount();
    const withFooter = table({ footer: <p>Total</p> });
    expect(withFooter.container.querySelector('.rt-TableRoot')!.className).not.toContain('tr:last-child');
  });
});

describe('the table parts', () => {
  it('tints a body row under the pointer, keeping the row\'s own class', () => {
    table();
    const row = screen.getByRole('row', { name: /Everyday checking/ });
    expect(row).toHaveClass('row-hover', 'own-class');
  });

  it('right-aligns a money column, heading and cells, and keeps a figure on one line', () => {
    table();
    expect(screen.getByRole('columnheader', { name: 'Balance' })).toHaveClass('rt-r-ta-right');
    const cell = screen.getByRole('cell', { name: '$10.00' });
    expect(cell).toHaveClass('rt-r-ta-right', 'whitespace-nowrap', 'font-semibold');
  });

  it('names the actions column for a screen reader only', () => {
    table();
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();
  });

  it('keeps a row\'s actions together at the right', () => {
    table();
    const cell = screen.getByRole('button', { name: 'Edit Everyday checking' }).closest('td')!;
    expect(cell).toHaveClass('rt-r-ta-right', 'whitespace-nowrap');
  });

  it('makes the row\'s name a real link to its page', () => {
    table();
    expect(screen.getByRole('link', { name: 'Everyday checking' })).toHaveAttribute('href', '/accounts/abc');
  });
});
