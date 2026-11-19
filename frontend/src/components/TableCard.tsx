import React, { useId } from 'react';
import { Box, Card, Flex, Heading, Link, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import { Link as RouterLink, type LinkProps as RouterLinkProps } from 'react-router-dom';
import { CARD_FLUSH, SMALL_TEXT, cx, scaled } from './templateStyles';

interface TableCardProps {
  /** A caps title in a tinted bar above the table ("Transactions"); it names the table. */
  title?: string;
  /** A short note at the right of the title bar ("Last 12 months"). */
  note?: React.ReactNode;
  /**
   * A line under the title. With it the title reads as a title ("Year by year"), not small
   * capitals, on the card's own white with the column headings in spaced sentence case under it:
   * the retirement plan's tables.
   */
  description?: React.ReactNode;
  /** Controls at the right of the title bar (a ghost Button, a small Select). */
  actions?: React.ReactNode;
  /** Between the title bar and the table: `<FilterBar variant="row">`, a bulk-action bar. */
  toolbar?: React.ReactNode;
  /** The card's name when it has no title bar (it is a `section`, named by its title otherwise). */
  label?: string;
  /** Under the table, inside the card: `<SharedPagination variant="footer" … />`, or a total. */
  footer?: React.ReactNode;
  /** Shown in place of the table when there are no rows (an `EmptyState`). */
  empty?: React.ReactNode;
  /**
   * The narrowest the table gets before it scrolls sideways inside the card: 560px unless set,
   * so a phone scrolls a table rather than wrap every cell. Give a table of many columns more.
   */
  minWidth?: string;
  /** `Table.Header` and `Table.Body`, as in any Radix Table. */
  children?: React.ReactNode;
}

/**
 * A table in a card: the hairline card, an optional tinted title bar, the column headings in
 * small spaced caps on the same tint, rows that tint under the pointer (`TableRow`), and a footer
 * for the pagination. It scrolls sideways inside the card rather than widen the page.
 *
 *   <TableCard footer={<SharedPagination variant="footer" … />}>
 *     <Table.Header>
 *       <Table.Row>
 *         <Table.ColumnHeaderCell>Name</Table.ColumnHeaderCell>
 *         <MoneyHeaderCell>Balance</MoneyHeaderCell>
 *         <ActionsHeaderCell />
 *       </Table.Row>
 *     </Table.Header>
 *     <Table.Body>
 *       <TableRow>
 *         <Table.RowHeaderCell><RowLink to="…">Name</RowLink></Table.RowHeaderCell>
 *         <MoneyCell>…</MoneyCell>
 *         <ActionsCell>…</ActionsCell>
 *       </TableRow>
 *     </Table.Body>
 *   </TableCard>
 */
const TableCard: React.FC<TableCardProps> = ({ title, note, description, actions, toolbar, label, footer, empty, minWidth = '560px', children }) => {
  const titleId = useId();
  const titled = description !== undefined;
  const hasBar = Boolean(title || note || actions);
  return (
    <Card asChild className={CARD_FLUSH}>
      <section {...(title ? { 'aria-labelledby': titleId } : label ? { 'aria-label': label } : {})}>
        {hasBar && (
          <Flex
            align="center"
            justify="between"
            gap="3"
            wrap="wrap"
            px={scaled(18)}
            py={scaled(14)}
            className={titled ? 'border-b border-[var(--hairline-soft)]' : 'bg-[var(--surface-subtle)] border-b border-[var(--hairline)]'}
          >
            {title && titled ? (
              <Flex direction="column" gap="1" minWidth="0">
                <Heading as="h2" id={titleId} size="3" weight="bold">
                  {title}
                </Heading>
                <Text as="p" color="gray" className="note-text">
                  {description}
                </Text>
              </Flex>
            ) : (
              title && (
                <Heading as="h2" id={titleId} color="gray" className="caps-label">
                  {title}
                </Heading>
              )
            )}
            {(note || actions) && (
              <Flex align="center" gap="3" ml="auto">
                {note && (
                  <Text color="gray" className={SMALL_TEXT}>
                    {note}
                  </Text>
                )}
                {actions}
              </Flex>
            )}
          </Flex>
        )}
        {toolbar}
        {empty ?? (
          <Table.Root
            variant="ghost"
            size="2"
            className={cx(
              // display.css: on a phone the columns sit 16px apart, not 32px, so the name column keeps the room.
              'table-card',
              titled && 'table-card-titled',
              '[--table-cell-padding:var(--space-3)_var(--space-4)]',
              !titled && '[&_thead]:[--table-row-background-color:var(--surface-subtle)]',
              // The heading row is the design's 36px: 10px above and below its small caps.
              '[&_thead]:[--table-cell-min-height:calc(36px*var(--scaling))] [&_thead]:[--table-cell-padding:calc(10px*var(--scaling))_var(--space-4)]',
              !footer && '[&_tbody>tr:last-child]:[--table-row-box-shadow:none]',
              '[&_table]:min-w-[var(--table-min-width)]',
            )}
            style={{ '--table-min-width': minWidth } as React.CSSProperties}
          >
            {children}
          </Table.Root>
        )}
        {footer && (
          <Box px="4" py={scaled(10)}>
            {footer}
          </Box>
        )}
      </section>
    </Card>
  );
};

export default TableCard;

type RowProps = React.ComponentPropsWithoutRef<typeof Table.Row>;
type CellProps = React.ComponentPropsWithoutRef<typeof Table.Cell>;
type HeaderCellProps = React.ComponentPropsWithoutRef<typeof Table.ColumnHeaderCell>;

/** A body row that tints under the pointer. For a row that opens something, add `onClick={rowClick(go)}` and put a link in its name cell. */
export const TableRow: React.FC<RowProps> = ({ className, ...props }) => <Table.Row {...props} className={cx('row-hover', className)} />;

/** The heading of a money (or any figure) column: right-aligned, over `MoneyCell`s. */
export const MoneyHeaderCell: React.FC<HeaderCellProps> = (props) => <Table.ColumnHeaderCell justify="end" {...props} />;

/** A money cell: right-aligned, semibold, on one line. Put `<LedgerMoneyFormat>` in it. */
export const MoneyCell: React.FC<CellProps> = ({ className, ...props }) => (
  <Table.Cell justify="end" {...props} className={cx('font-semibold whitespace-nowrap', className)} />
);

/** The heading of the row-actions column: narrow, named "Actions" for a screen reader only. */
export const ActionsHeaderCell: React.FC<{ label?: string; className?: string }> = ({ label = 'Actions', className }) => (
  <Table.ColumnHeaderCell justify="end" width="1%" {...(className ? { className } : {})}>
    <VisuallyHidden>{label}</VisuallyHidden>
  </Table.ColumnHeaderCell>
);

/** A row's actions: ghost gray IconButtons (edit) and a `DropdownMenu` trigger (more), right-aligned on one line. */
export const ActionsCell: React.FC<CellProps> = ({ children, className, ...props }) => (
  <Table.Cell justify="end" {...props} className={cx('whitespace-nowrap', className)}>
    <Flex align="center" justify="end" gap="1">
      {children}
    </Flex>
  </Table.Cell>
);

/**
 * The link in a row's name cell, which opens the row's page: semibold ink with a quiet underline,
 * in both appearances (a name is not a call to action: the theme's own link is gold on navy).
 * It is how the keyboard opens a row; `rowClick` on the row does the same for the mouse.
 */
export const RowLink: React.FC<RouterLinkProps> = ({ children, ...props }) => (
  <Link asChild weight="medium" underline="always" color="gray" highContrast className="decoration-[var(--gray-7)] decoration-1 underline-offset-[3px]">
    <RouterLink {...props}>{children}</RouterLink>
  </Link>
);
