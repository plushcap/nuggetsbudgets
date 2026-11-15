import React, { useId } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Card, Button, IconButton, Flex, Select, Text } from '@radix-ui/themes';
import { SMALL_TEXT } from './templateStyles';

export interface SharedPaginationProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  itemsPerPage?: number;
  onPageChange: (page: number) => void;
  itemLabel?: string; // e.g., "transactions", "accounts", "items"
  className?: string;
  /**
   * `card` (the default) draws it as a card of its own, under a grid of cards. `footer` draws
   * the bare row, for a `TableCard`'s footer, which already has the card around it.
   */
  variant?: 'card' | 'footer';
  /**
   * With `onItemsPerPageChange`: the page sizes offered in a "Rows per page" select at the right
   * (25, 50 and 100 unless given). Leave the handler out for a list with one page size.
   */
  pageSizeOptions?: readonly number[];
  /** Called with the size chosen, after `onPageChange` moves to the page holding the first row shown. */
  onItemsPerPageChange?: (itemsPerPage: number) => void;
}

/** A count with its thousands grouped ("15,990"). */
const count = (value: number): string => value.toLocaleString();

/** A gap between page numbers, drawn as an ellipsis. */
export const GAP = 'gap' as const;

/**
 * The page numbers to show: all of them up to seven; beyond that the first, the last and the
 * current page with its neighbours, with a gap where numbers are left out (1 2 3 … 640;
 * 1 … 41 42 43 … 640). Near either end the run is three numbers, so the row keeps its width.
 */
export const pageNumbers = (currentPage: number, totalPages: number): (number | typeof GAP)[] => {
  const run = (from: number, to: number): number[] => Array.from({ length: Math.max(to - from + 1, 0) }, (_, index) => from + index);
  if (totalPages <= 7) return run(1, totalPages);
  const current = Math.min(Math.max(currentPage, 1), totalPages);
  if (current <= 3) return [...run(1, Math.max(3, current + 1)), GAP, totalPages];
  if (current >= totalPages - 2) return [1, GAP, ...run(Math.min(totalPages - 2, current - 1), totalPages)];
  return [1, GAP, current - 1, current, current + 1, GAP, totalPages];
};

/**
 * The pager under a list: "Showing 21 to 40 of 96 merchants" at the left, and at the right the
 * previous and next arrows around the page numbers, the current one in the primary fill
 * (`aria-current="page"`), with the first and last page always in reach. A list that lets people
 * choose its page size gets a "Rows per page" select at the far right; a new size opens the page
 * that holds the first row shown before. The parts stack on a phone.
 */
const SharedPagination: React.FC<SharedPaginationProps> = ({
  currentPage,
  totalPages,
  totalItems,
  itemsPerPage = 20,
  onPageChange,
  itemLabel = 'items',
  className = '',
  variant = 'card',
  pageSizeOptions = [25, 50, 100],
  onItemsPerPageChange,
}) => {
  const sizeId = useId();
  const startItem = Math.min((currentPage - 1) * itemsPerPage + 1, totalItems);
  const endItem = Math.min(currentPage * itemsPerPage, totalItems);
  const sizes = pageSizeOptions.includes(itemsPerPage) ? pageSizeOptions : [...pageSizeOptions, itemsPerPage].sort((a, b) => a - b);

  // A new size: the page that holds the first row shown now, so the rows in view stay in view.
  const changePageSize = (value: string) => {
    const size = Number(value);
    if (!onItemsPerPageChange || !Number.isInteger(size) || size < 1 || size === itemsPerPage) return;
    onPageChange(Math.floor(((currentPage - 1) * itemsPerPage) / size) + 1);
    onItemsPerPageChange(size);
  };

  const row = (
    <Flex direction={{ initial: 'column', sm: 'row' }} align="center" justify="between" gap="3" wrap="wrap">
      <Text color="gray" className={SMALL_TEXT}>
        Showing {count(startItem)} to {count(endItem)} of {count(totalItems)} {itemLabel}
      </Text>

      <Flex asChild align="center" gap="1">
        <nav aria-label="Pagination">
          <IconButton
            variant="soft"
            color="gray"
            size="2"
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage <= 1}
            aria-label="Previous page"
          >
            <ChevronLeft size={16} />
          </IconButton>

          {pageNumbers(currentPage, totalPages).map((pageNum, index) => {
            if (pageNum === GAP) {
              return (
                <Text key={`gap-${index}`} color="gray" aria-hidden="true" className="px-1">
                  …
                </Text>
              );
            }
            const current = pageNum === currentPage;
            return (
              <Button
                key={pageNum}
                {...(current ? { variant: 'solid' as const } : { variant: 'soft' as const, color: 'gray' as const })}
                size="2"
                onClick={() => onPageChange(pageNum)}
                aria-label={`Page ${pageNum}`}
                {...(current ? { 'aria-current': 'page' as const } : {})}
                className="min-w-[var(--space-6)] px-2"
              >
                {pageNum}
              </Button>
            );
          })}

          <IconButton
            variant="soft"
            color="gray"
            size="2"
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage >= totalPages}
            aria-label="Next page"
          >
            <ChevronRight size={16} />
          </IconButton>
        </nav>
      </Flex>

      {onItemsPerPageChange && (
        <Flex align="center" gap="2">
          <Text as="label" htmlFor={sizeId} color="gray" className={SMALL_TEXT}>
            Rows per page
          </Text>
          <Select.Root value={String(itemsPerPage)} onValueChange={changePageSize}>
            <Select.Trigger id={sizeId} />
            <Select.Content>
              {sizes.map((size) => (
                <Select.Item key={size} value={String(size)}>
                  {size}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Flex>
      )}
    </Flex>
  );

  if (variant === 'footer') return className ? <div className={className}>{row}</div> : row;
  return <Card className={className}>{row}</Card>;
};

export default SharedPagination;
