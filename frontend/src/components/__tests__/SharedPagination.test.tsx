import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import SharedPagination, { GAP, pageNumbers } from '../SharedPagination';

// Radix Select opens with pointer capture and scrolls its chosen item into view; jsdom has neither.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const pager = (props: Partial<React.ComponentProps<typeof SharedPagination>> = {}) => {
  const onPageChange = vi.fn();
  const view = render(
    <Theme>
      <SharedPagination currentPage={2} totalPages={9} totalItems={171} onPageChange={onPageChange} itemLabel="merchants" {...props} />
    </Theme>,
  );
  return { onPageChange, ...view };
};

const pageButtons = () =>
  within(screen.getByRole('navigation', { name: 'Pagination' }))
    .getAllByRole('button', { name: /^Page \d+$/ })
    .map((button) => button.textContent);

describe('SharedPagination', () => {
  it('says which items the page shows, in the list\'s own word', () => {
    pager();
    expect(screen.getByText('Showing 21 to 40 of 171 merchants')).toBeInTheDocument();
  });

  it('counts with the page size it is given, and stops at the last item', () => {
    pager({ currentPage: 4, totalPages: 4, totalItems: 95, itemsPerPage: 25 });
    expect(screen.getByText('Showing 76 to 95 of 95 merchants')).toBeInTheDocument();
  });

  it('groups the thousands of a long list\'s counts', () => {
    pager({ currentPage: 41, totalPages: 640, totalItems: 15990, itemsPerPage: 25, itemLabel: 'transactions' });
    expect(screen.getByText('Showing 1,001 to 1,025 of 15,990 transactions')).toBeInTheDocument();
  });

  it('shows every page number up to seven pages', () => {
    pager({ currentPage: 2, totalPages: 7 });
    expect(pageButtons()).toEqual(['1', '2', '3', '4', '5', '6', '7']);
  });

  it('beyond that keeps the first and last page in reach, with a gap where numbers are left out', () => {
    pager({ currentPage: 1 });
    expect(pageButtons()).toEqual(['1', '2', '3', '9']);
    expect(screen.getByText('…')).toHaveAttribute('aria-hidden', 'true');
  });

  it.each([
    [1, 640, [1, 2, 3, GAP, 640]],
    [3, 640, [1, 2, 3, 4, GAP, 640]],
    [4, 640, [1, GAP, 3, 4, 5, GAP, 640]],
    [42, 640, [1, GAP, 41, 42, 43, GAP, 640]],
    [637, 640, [1, GAP, 636, 637, 638, GAP, 640]],
    [638, 640, [1, GAP, 637, 638, 639, 640]],
    [640, 640, [1, GAP, 638, 639, 640]],
    [5, 8, [1, GAP, 4, 5, 6, GAP, 8]],
    [1, 1, [1]],
    [1, 0, []],
    // A page outside the list is read as the nearest end.
    [99, 9, [1, GAP, 7, 8, 9]],
  ])('page %i of %i shows %j', (currentPage, totalPages, numbers) => {
    expect(pageNumbers(currentPage, totalPages)).toEqual(numbers);
  });

  it('always includes the current page and its neighbours, the first page and the last', () => {
    for (let total = 1; total <= 40; total += 1) {
      for (let page = 1; page <= total; page += 1) {
        const shown = pageNumbers(page, total);
        for (const wanted of [1, total, page, Math.max(1, page - 1), Math.min(total, page + 1)]) expect(shown, `${page} of ${total}`).toContain(wanted);
        const numbers = shown.filter((entry): entry is number => entry !== GAP);
        expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b));
      }
    }
  });

  it('shows every page when there are fewer than five', () => {
    pager({ currentPage: 2, totalPages: 3, totalItems: 52 });
    expect(pageButtons()).toEqual(['1', '2', '3']);
  });

  it('marks the current page, and only that one', () => {
    pager();
    expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Page 3' })).not.toHaveAttribute('aria-current');
  });

  it('goes to a page, the previous one and the next one', async () => {
    const { onPageChange } = pager({ currentPage: 3 });
    await userEvent.click(screen.getByRole('button', { name: 'Page 9' }));
    await userEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onPageChange.mock.calls).toEqual([[9], [2], [4]]);
  });

  it('has no previous page on the first page and no next page on the last', () => {
    const first = pager({ currentPage: 1 });
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeEnabled();
    first.unmount();
    pager({ currentPage: 9 });
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('is a card of its own by default, and a bare row as a table card\'s footer', () => {
    const card = pager();
    expect(card.container.querySelector('.rt-Card')).not.toBeNull();
    card.unmount();
    const footer = pager({ variant: 'footer' });
    expect(footer.container.querySelector('.rt-Card')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeInTheDocument();
  });

  it('offers no page size unless the list can change it', () => {
    pager();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('Rows per page')).toBeNull();
  });

  it('with a handler shows the page size in a labelled "Rows per page" select', () => {
    pager({ itemsPerPage: 50, onItemsPerPageChange: vi.fn() });
    expect(screen.getByRole('combobox', { name: 'Rows per page' })).toHaveTextContent('50');
  });

  it('reports the page size that is picked, as a number', async () => {
    const onItemsPerPageChange = vi.fn();
    pager({ itemsPerPage: 25, onItemsPerPageChange });
    await userEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['25', '50', '100']);
    await userEvent.click(screen.getByRole('option', { name: '100' }));
    expect(onItemsPerPageChange).toHaveBeenCalledWith(100);
  });

  it('offers the list\'s own page size too when it is not one of the usual ones', async () => {
    pager({ itemsPerPage: 20, onItemsPerPageChange: vi.fn(), pageSizeOptions: [10, 30] });
    await userEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['10', '20', '30']);
  });
});

/**
 * The pagination footer's "Rows per page" picker: offered only with its sizes and a
 * handler, and a new size moves to the page that holds the first row shown before.
 */
const SIZES = [25, 50, 100, 200] as const;

const renderFooter = (props: { currentPage: number; itemsPerPage: number; totalItems: number; withPicker?: boolean }) => {
  const onPageChange = vi.fn();
  const onItemsPerPageChange = vi.fn();
  render(
    <Theme>
      <SharedPagination
        currentPage={props.currentPage}
        totalPages={Math.ceil(props.totalItems / props.itemsPerPage)}
        totalItems={props.totalItems}
        itemsPerPage={props.itemsPerPage}
        onPageChange={onPageChange}
        itemLabel="transactions"
        {...(props.withPicker === false ? {} : { pageSizeOptions: SIZES, onItemsPerPageChange })}
      />
    </Theme>,
  );
  return { onPageChange, onItemsPerPageChange };
};

const choose = async (size: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: 'Rows per page' }));
  await user.click(await screen.findByRole('option', { name: size }));
};

describe('SharedPagination rows per page', () => {
  it('has no picker without sizes to offer', () => {
    renderFooter({ currentPage: 1, itemsPerPage: 20, totalItems: 90, withPicker: false });
    expect(screen.queryByRole('combobox', { name: 'Rows per page' })).not.toBeInTheDocument();
  });

  it('shows the size in use, and offers each size', async () => {
    renderFooter({ currentPage: 1, itemsPerPage: 50, totalItems: 300 });
    const picker = screen.getByRole('combobox', { name: 'Rows per page' });
    expect(picker).toHaveTextContent('50');
    await userEvent.setup().click(picker);
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['25', '50', '100', '200']);
  });

  it.each([
    // [page, size, new size, page holding the first row shown]
    [5, 25, '200', 1], // row 101 of 25s is on page 1 of 200s
    [2, 100, '25', 5], // row 101 of 100s is on page 5 of 25s
    [4, 50, '100', 2], // row 151 is on page 2 of 100s
    [3, 200, '50', 9], // row 401 is on page 9 of 50s
    [1, 25, '100', 1],
  ])('on page %i of %i, choosing %s moves to page %i', async (page, size, chosen, expected) => {
    const { onPageChange, onItemsPerPageChange } = renderFooter({ currentPage: page, itemsPerPage: size, totalItems: 1000 });
    await choose(chosen);
    expect(onPageChange).toHaveBeenCalledWith(expected);
    expect(onItemsPerPageChange).toHaveBeenCalledWith(Number(chosen));
  });

  it('changes nothing when the size in use is chosen again', async () => {
    const { onPageChange, onItemsPerPageChange } = renderFooter({ currentPage: 3, itemsPerPage: 50, totalItems: 1000 });
    await choose('50');
    expect(onPageChange).not.toHaveBeenCalled();
    expect(onItemsPerPageChange).not.toHaveBeenCalled();
  });
});
