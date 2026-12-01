import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { QueryClientProvider } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { makeTestQueryClient } from '../../test/renderWithProviders';
import { apiErrorFrom } from '../../services/api/base';
import TagsPage from '../TagsPage';
import { TYPE_AHEAD_MS } from '../../components/tags/TagTree';

vi.mock('react-hot-toast', () => {
  const toast = { success: vi.fn(), error: vi.fn() };
  return { default: toast, toast };
});

/**
 * Arriving with ?edit=<uuid> (the tag page's "Edit tag") opens that tag's edit
 * dialog once the tags load, and drops the param so closing doesn't reopen it.
 */
const tagsState = vi.hoisted(() => ({ data: undefined as unknown[] | undefined }));
const updateTag = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
// The period shown and the tags' figures for it: none unless a test sets them.
const periodsState = vi.hoisted(() => ({ data: [] as unknown[] }));
const summariesState = vi.hoisted(() => ({ data: undefined as unknown[] | undefined, isError: false, query: vi.fn() }));
const groceries = {
  id: 5,
  uuid: 'tag-5',
  name: 'Groceries',
  color: '#2563eb',
  icon: 'Tag',
  description: 'food',
  parent_id: null,
  level: 0,
  sort_order: 0,
  is_active: true,
  hierarchy_path: 'Groceries',
};

vi.mock('../../hooks/queries', async (importOriginal) => {
  const noop = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    ...(await importOriginal<typeof import('../../hooks/queries')>()),
    useTagsQuery: () => ({ data: tagsState.data, isLoading: tagsState.data === undefined }),
    useTagSummariesQuery: (range: unknown) => {
      summariesState.query(range);
      return { data: summariesState.data, isError: summariesState.isError };
    },
    useBudgetPeriodsQuery: () => ({ data: periodsState.data, isPending: false }),
    useGeneralSettingsQuery: () => ({ data: undefined, isPending: false }),
    useCreateTagMutation: noop,
    useUpdateTagMutation: () => ({ mutateAsync: updateTag.mutateAsync, isPending: false }),
    useDeleteTagMutation: noop,
    useUpdateTagReportRootMutation: noop,
  };
});

let location = '';
let pathname = '';
const LocationProbe = () => {
  const { search, pathname: path } = useLocation();
  useEffect(() => {
    location = search;
    pathname = path;
  }, [search, path]);
  return null;
};

const page = (route: string) => (
  <QueryClientProvider client={makeTestQueryClient()}>
    <Theme>
      <MemoryRouter initialEntries={[route]}>
        <TagsPage />
        <LocationProbe />
      </MemoryRouter>
    </Theme>
  </QueryClientProvider>
);

describe('TagsPage ?edit=', () => {
  beforeEach(() => {
    tagsState.data = undefined;
    location = '';
    sessionStorage.clear();
  });

  it("opens the tag's edit dialog once the tags load, and drops the param", async () => {
    const { rerender } = render(page('/tags?edit=tag-5&view=tree'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    tagsState.data = [groceries];
    rerender(page('/tags?edit=tag-5&view=tree'));
    const dialog = await screen.findByRole('dialog', { name: 'Edit tag' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByDisplayValue('Groceries')).toBeInTheDocument();
    await waitFor(() => expect(location).toBe('?view=tree'));

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('leaves a param that names no tag alone', async () => {
    tagsState.data = [groceries];
    render(page('/tags?edit=nope'));
    await waitFor(() => expect(location).toBe('?edit=nope'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

/**
 * Tags go four levels deep, levels 0 to 3: a tag at level 3 takes no sub-tag, and
 * isn't offered as a parent. The page offered tags down to level 4, which the server
 * refused.
 */
describe('TagsPage depth', () => {
  const at = (id: number, name: string, level: number) => ({
    ...groceries, id, uuid: `tag-${id}`, name, level, hierarchy_path: name,
  });

  beforeEach(() => {
    sessionStorage.clear();
    tagsState.data = [at(6, 'Third level', 2), at(7, 'Fourth level', 3)];
  });

  const actionsOf = async (name: string) => {
    const row = (await screen.findByText(name)).closest('li') as HTMLElement;
    return within(row).getByRole('button', { name: /^More for / });
  };

  it('offers a sub-tag on a tag at level 2, not on one at level 3', async () => {
    render(page('/tags?view=tree'));

    await userEvent.click(await actionsOf('Third level'));
    expect(await screen.findByRole('menuitem', { name: /add sub-tag/i })).not.toHaveAttribute('data-disabled');
    await userEvent.keyboard('{Escape}');

    await userEvent.click(await actionsOf('Fourth level'));
    expect(await screen.findByRole('menuitem', { name: /add sub-tag/i })).toHaveAttribute('data-disabled');
  });

  it('offers no tag at level 3 as a parent to move to', async () => {
    // Radix Select uses pointer capture, which jsdom lacks.
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });
    tagsState.data = [...(tagsState.data ?? []), at(8, 'Loose', 0)];
    render(page('/tags?view=tree'));

    await userEvent.click(await actionsOf('Loose'));
    await userEvent.click(await screen.findByRole('menuitem', { name: /move to/i }));
    const dialog = await screen.findByRole('dialog', { name: /move/i });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Parent tag' }));
    expect(await screen.findByRole('option', { name: 'Third level' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Fourth level' })).not.toBeInTheDocument();
  });
});

/**
 * A move the server refuses (a subtree past level 3, a report root under a parent;
 * the tags may have changed since the page loaded them) shows its reason, by drag and drop,
 * the Move dialog or the Edit dialog: the page said "Failed to move tag".
 */
describe('TagsPage refused move', () => {
  const at = (id: number, name: string, level: number, parentId: number | null = null) => ({
    ...groceries, id, uuid: `tag-${id}`, name, level, parent_id: parentId, hierarchy_path: name,
  });
  const reason = 'Cannot move tag: maximum hierarchy depth of 4 levels exceeded';

  beforeEach(() => {
    sessionStorage.clear();
    vi.mocked(toast.error).mockClear();
    updateTag.mutateAsync.mockReset();
    updateTag.mutateAsync.mockRejectedValue(
      apiErrorFrom(new Response(null, { status: 400 }), { error: 'Maximum depth exceeded', message: reason, code: 'BAD_REQUEST' })
    );
    tagsState.data = [at(6, 'Third level', 2), at(8, 'Loose', 0)];
  });

  const rowOf = async (name: string) => (await screen.findByText(name)).closest('li') as HTMLElement;

  it("shows the server's reason for a refused Move", async () => {
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });
    render(page('/tags?view=tree'));

    await userEvent.click(within(await rowOf('Loose')).getByRole('button', { name: /^More for / }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /move to/i }));
    const dialog = await screen.findByRole('dialog', { name: /move/i });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Parent tag' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Third level' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move tag' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(updateTag.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tag-8', data: expect.objectContaining({ parent_id: 6 }) }));
  });

  it("shows the server's reason for a parent refused in the edit dialog", async () => {
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });
    render(page('/tags?edit=tag-8'));

    const dialog = await screen.findByRole('dialog', { name: 'Edit tag' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Parent tag' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Third level' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(screen.getByRole('dialog', { name: 'Edit tag' })).toBeInTheDocument();
  });

  it("shows the server's reason for a refused drag", async () => {
    render(page('/tags?view=tree'));
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };

    fireEvent.dragStart(await rowOf('Loose'), { dataTransfer });
    fireEvent.drop(await rowOf('Third level'), { dataTransfer });

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(updateTag.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tag-8', data: expect.objectContaining({ parent_id: 6 }) }));
  });
});

/**
 * The Move and Edit dialogs offer only the parents the server takes: not the tag or
 * a tag below it, nor one where the tags below it would pass level 3, and none for a report
 * root, which stays at the top. They offered any tag above level 3 (the Edit dialog the
 * tag's own children too), which the server then refused.
 */
describe('TagsPage parents offered for a move', () => {
  const at = (id: number, name: string, level: number, parentId: number | null = null, isReportRoot = false) => ({
    ...groceries, id, uuid: `tag-${id}`, name, level, parent_id: parentId, hierarchy_path: name, is_report_root: isReportRoot,
  });

  beforeEach(() => {
    sessionStorage.clear();
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });
    tagsState.data = [
      at(10, 'Top', 0),
      at(11, 'Second', 1, 10),
      at(12, 'Third', 2, 11),
      at(13, 'Fourth', 3, 12),
      at(20, 'Subtree', 0),
      at(21, 'Subtree child', 1, 20),
      at(30, 'Namespace', 0, null, true),
    ];
  });

  const rowOf = async (name: string) => (await screen.findByText(name)).closest('li') as HTMLElement;
  const offered = async (dialog: HTMLElement) => {
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Parent tag' }));
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    await userEvent.keyboard('{Escape}');
    return options;
  };
  const moveDialogFor = async (name: string) => {
    await userEvent.click(within(await rowOf(name)).getByRole('button', { name: /^More for / }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /move to/i }));
    return screen.findByRole('dialog', { name: /move/i });
  };

  it('offers a tag with a tag below it only parents at level 1 or above, never its own', async () => {
    render(page('/tags?view=tree'));
    expect(await offered(await moveDialogFor('Subtree'))).toEqual(['None (top level)', 'Top', 'Second', 'Namespace']);
  });

  it('offers the same in the Edit dialog, without the tag below it', async () => {
    render(page('/tags?edit=tag-20'));
    expect(await offered(await screen.findByRole('dialog', { name: 'Edit tag' }))).toEqual(['None (top level)', 'Top', 'Second', 'Namespace']);
  });

  it('offers a report root no parent', async () => {
    render(page('/tags?view=tree'));
    expect(await offered(await moveDialogFor('Namespace'))).toEqual(['None (top level)']);
  });

  // The top is a move too: the server refuses it when four levels of tags or more are below
  // the tag (an older install's). Such a tag is offered only where it is.
  it('offers no move to the top to a tag with four levels below it', async () => {
    tagsState.data = [
      ...(tagsState.data ?? []),
      at(40, 'Deep 1', 1, 10),
      at(41, 'Deep 2', 2, 40),
      at(42, 'Deep 3', 3, 41),
      at(43, 'Deep 4', 4, 42),
      at(44, 'Deep 5', 5, 43),
    ];
    sessionStorage.setItem('tags-expanded', JSON.stringify([10, 40]));
    render(page('/tags?view=tree'));
    expect(await offered(await moveDialogFor('Deep 1'))).toEqual(['Top']);
    await userEvent.keyboard('{Escape}');
    // With three below it, the top is offered.
    expect(await offered(await moveDialogFor('Deep 2'))).toEqual(['None (top level)', 'Deep 1']);
  });

  it('offers no move to the top in the Edit dialog either', async () => {
    tagsState.data = [...(tagsState.data ?? []), at(40, 'Deep 1', 1, 10), at(41, 'Deep 2', 2, 40), at(42, 'Deep 3', 3, 41), at(43, 'Deep 4', 4, 42), at(44, 'Deep 5', 5, 43)];
    render(page('/tags?edit=tag-40'));
    expect(await offered(await screen.findByRole('dialog', { name: 'Edit tag' }))).toEqual(['Top']);
  });

  // An older install may hold a tag past level 3: it may stay where it is.
  it('keeps offering the parent a tag has, however deep', async () => {
    tagsState.data = [...(tagsState.data ?? []), at(14, 'Fifth', 4, 13)];
    render(page('/tags?edit=tag-14'));
    expect(await offered(await screen.findByRole('dialog', { name: 'Edit tag' }))).toEqual([
      'None (top level)', 'Top', 'Second', 'Third', 'Fourth', 'Subtree', 'Subtree child', 'Namespace',
    ]);
  });
});

/**
 * The tree: each tag under its parent, the figures of the period shown beside it, and the
 * filter bar's search, status and chips.
 */
describe('TagsPage tree', () => {
  const at = (id: number, name: string, parentId: number | null = null, more: Record<string, unknown> = {}) => ({
    ...groceries, id, uuid: `tag-${id}`, name, level: parentId === null ? 0 : 1, parent_id: parentId, hierarchy_path: name,
    transaction_count: 0, budget_item_count: 0, ...more,
  });
  const summary = (id: number, count: number, total: number) => ({
    tag_id: id, tag_name: '', tag_uuid: `tag-${id}`, hierarchy_path: null,
    transaction_count: count, total_amount: total, income_amount: 0, expense_amount: total,
  });
  const rowOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement;
  const shown = () => screen.getAllByRole('treeitem').map((row) => within(row).getAllByRole('link')[0]?.textContent);

  beforeEach(() => {
    sessionStorage.clear();
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });
    updateTag.mutateAsync.mockReset();
    updateTag.mutateAsync.mockResolvedValue({});
    summariesState.query.mockClear();
    summariesState.data = undefined;
    summariesState.isError = false;
    periodsState.data = [];
    tagsState.data = [
      at(1, 'Spending', null, { is_report_root: true }),
      at(2, 'Food', 1, { transaction_count: 4 }),
      at(3, 'Fun', 1),
      at(4, 'Trips', null, { budget_item_count: 1 }),
      at(5, 'Old', null, { is_active: false }),
      at(6, 'Loose', null),
    ];
  });

  it('opens the top level on a first visit, each tag under its parent, with a link to its page', async () => {
    render(page('/tags'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tags' })).toBeInTheDocument();
    // Inactive tags are left out until asked for.
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fun', 'Trips']);
    expect(screen.getByRole('link', { name: 'Food' })).toHaveAttribute('href', '/tags/tag-2');
    expect(within(rowOf('Spending')).getByText('Report namespace')).toBeInTheDocument();
    expect(within(rowOf('Loose')).queryByText('Report namespace')).not.toBeInTheDocument();
  });

  it('closes and opens a branch, and every branch at once', async () => {
    render(page('/tags'));
    await userEvent.click(await screen.findByRole('button', { name: 'Collapse Spending' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Trips']);
    expect(JSON.parse(sessionStorage.getItem('tags-expanded') ?? 'null')).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fun', 'Trips']);
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Trips']);
  });

  it("shows each tag's count and amount for the period the header shows", async () => {
    periodsState.data = [{ id: 1, uuid: 'period-1', name: 'March 2020', month: 'March', year: 2020, month_number: 3, start_date: '2020-03-01', end_date: '2020-03-31' }];
    summariesState.data = [summary(1, 3, -45.5), summary(2, 2, -40), summary(3, 1, -5.5), summary(4, 0, 0)];
    render(page('/tags'));

    await screen.findByText('Spending');
    expect(summariesState.query).toHaveBeenLastCalledWith({ start_date: '2020-03-01', end_date: '2020-03-31' });
    expect(screen.getByText('Mar 2020')).toBeInTheDocument();
    expect(within(rowOf('Spending')).getByText('($45.50)')).toBeInTheDocument();
    expect(within(rowOf('Food')).getByText('($40.00)')).toBeInTheDocument();
    expect(within(rowOf('Food')).getByText('2 transactions')).toBeInTheDocument();
    // A tag nothing in the period carries shows no amount, not $0.00.
    expect(within(rowOf('Trips')).getByText('—')).toBeInTheDocument();
    expect(within(rowOf('Trips')).queryByText('$0.00')).not.toBeInTheDocument();
  });

  it('shows all-time figures in a ledger with no periods', async () => {
    summariesState.data = [summary(2, 9, -90)];
    render(page('/tags'));
    await screen.findByText('Spending');
    expect(summariesState.query).toHaveBeenLastCalledWith(undefined);
    expect(screen.getByText('All time')).toBeInTheDocument();
    expect(within(rowOf('Food')).getByText('($90.00)')).toBeInTheDocument();
  });

  it("falls back to each tag's own transaction count when the figures don't load", async () => {
    summariesState.isError = true;
    render(page('/tags'));
    await screen.findByText('Spending');
    expect(screen.getByText('Transactions')).toBeInTheDocument();
    expect(screen.queryByText('Amount')).not.toBeInTheDocument();
    expect(within(rowOf('Food')).getByText('4')).toBeInTheDocument();
  });

  it('searches by name, keeping the tags above a match', async () => {
    sessionStorage.setItem('tags-expanded', '[]');
    render(page('/tags'));
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Search tags' }), 'fo');
    // Its branch is shown open, whatever was collapsed.
    expect(shown()).toEqual(['Spending', 'Food']);

    await userEvent.clear(screen.getByRole('searchbox', { name: 'Search tags' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search tags' }), 'zzz');
    expect(screen.getByText('No tags match')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Trips']);
  });

  it('shows the namespaces, or the tags nothing carries', async () => {
    render(page('/tags'));
    await userEvent.click(await screen.findByRole('button', { name: 'Namespaces' }));
    expect(shown()).toEqual(['Spending', 'Food', 'Fun']);

    // Food tags transactions and Trips a budget item; Spending stays above the unused Fun.
    await userEvent.click(screen.getByRole('button', { name: 'Unused' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Fun']);

    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fun', 'Trips']);
  });

  it('shows inactive tags when asked', async () => {
    render(page('/tags'));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Show' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Inactive' }));
    expect(shown()).toEqual(['Old']);
    expect(within(rowOf('Old')).getByText('Inactive')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('combobox', { name: 'Show' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Any status' }));
    expect(shown()).toEqual(['Loose', 'Old', 'Spending', 'Food', 'Fun', 'Trips']);
  });

  it('moves a tag dropped on the column headings to the top level', async () => {
    render(page('/tags'));
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    await screen.findByText('Food');

    fireEvent.dragStart(rowOf('Food'), { dataTransfer });
    fireEvent.drop(screen.getByText(/Drop here to move “Food” to the top level/), { dataTransfer });

    await waitFor(() =>
      expect(updateTag.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tag-2', data: expect.objectContaining({ parent_id: null }) })),
    );
    // What is sent is the tag, not the tree's copy of it.
    expect(updateTag.mutateAsync.mock.calls[0][0].data).not.toHaveProperty('children');
  });

  it('opens the branch a tag is dropped into, so the tag stays in view', async () => {
    render(page('/tags'));
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    await userEvent.click(await screen.findByRole('button', { name: 'Collapse Spending' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Trips']);

    fireEvent.dragStart(rowOf('Loose'), { dataTransfer });
    fireEvent.drop(rowOf('Spending'), { dataTransfer });

    await waitFor(() =>
      expect(updateTag.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tag-6', data: expect.objectContaining({ parent_id: 1 }) })),
    );
    await waitFor(() => expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fun', 'Trips']));
    expect(JSON.parse(sessionStorage.getItem('tags-expanded') ?? 'null')).toEqual([1]);
  });

  it('sends nothing for a tag dropped where it already is', async () => {
    render(page('/tags'));
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    await screen.findByText('Food');

    fireEvent.dragStart(rowOf('Food'), { dataTransfer });
    fireEvent.drop(rowOf('Spending'), { dataTransfer });
    fireEvent.dragStart(rowOf('Loose'), { dataTransfer });
    fireEvent.drop(screen.getByText(/Drop here to move “Loose” to the top level/), { dataTransfer });

    expect(updateTag.mutateAsync).not.toHaveBeenCalled();
  });

  it('offers no Delete for a tag whose sub-tags the filter leaves out', async () => {
    tagsState.data = [at(1, 'Spending', null, { child_count: 1 }), at(2, 'Old child', 1, { is_active: false })];
    render(page('/tags'));
    await userEvent.click(await screen.findByRole('button', { name: 'More for Spending' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete…' })).toHaveAttribute('data-disabled');
  });

  it('refuses a tag dropped on a tag below it, and sends nothing', async () => {
    vi.mocked(toast.error).mockClear();
    render(page('/tags'));
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    await screen.findByText('Food');

    fireEvent.dragStart(rowOf('Spending'), { dataTransfer });
    fireEvent.drop(rowOf('Food'), { dataTransfer });

    expect(toast.error).toHaveBeenCalledWith('Cannot move tag to its own descendant');
    expect(updateTag.mutateAsync).not.toHaveBeenCalled();
  });

  it('opens the Move dialog from the row, and deactivates a tag from its menu', async () => {
    render(page('/tags'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move Food' }));
    expect(await screen.findByRole('dialog', { name: 'Move “Food”' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('button', { name: 'More for Food' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Deactivate' }));
    await waitFor(() =>
      expect(updateTag.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tag-2', data: expect.objectContaining({ is_active: false }) })),
    );
  });

  it('says so when there are no tags, and offers the first', async () => {
    tagsState.data = [];
    render(page('/tags'));
    expect(await screen.findByText('No tags yet')).toBeInTheDocument();
    // Nothing to drag yet: the note on organizing tags waits for the first tag.
    expect(screen.queryByText('Organizing tags')).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'New tag' })[1]);
    expect(await screen.findByRole('dialog', { name: 'New tag' })).toBeInTheDocument();
  });
});

/**
 * The tree with a keyboard (the WAI-ARIA tree pattern): one tab stop, the arrow keys, Home
 * and End, typed letters, Enter to open a tag and Shift+M to move it.
 */
describe('TagsPage tree keyboard', () => {
  const at = (id: number, name: string, parentId: number | null = null, more: Record<string, unknown> = {}) => ({
    ...groceries, id, uuid: `tag-${id}`, name, level: parentId === null ? 0 : 1, parent_id: parentId, hierarchy_path: name,
    transaction_count: 0, budget_item_count: 0, ...more,
  });
  const tree = () => screen.getByRole('tree', { name: 'Tags' });
  const item = (name: string) => within(tree()).getByRole('treeitem', { name });
  const shown = () => within(tree()).getAllByRole('treeitem').map((row) => row.querySelector('a')?.textContent);
  /** The name of the row that has the keyboard, or what else has it. */
  const focused = () => {
    const active = document.activeElement as HTMLElement;
    return active.getAttribute('role') === 'treeitem' ? active.querySelector('a')?.textContent : `(${active.tagName.toLowerCase()} ${active.getAttribute('aria-label') ?? ''})`;
  };
  /** The tree's tab stops, by what they are. */
  const tabStops = () =>
    Array.from(tree().querySelectorAll<HTMLElement>('[tabindex="0"], a:not([tabindex]), button:not([tabindex])')).map(
      (el) => (el.getAttribute('role') === 'treeitem' ? `row ${el.querySelector('a')?.textContent}` : (el.getAttribute('aria-label') ?? el.textContent)),
    );
  const open = async (route = '/tags') => {
    const view = render(page(route));
    await screen.findByRole('tree', { name: 'Tags' });
    return view;
  };

  beforeEach(() => {
    sessionStorage.clear();
    pathname = '';
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
    updateTag.mutateAsync.mockReset();
    updateTag.mutateAsync.mockResolvedValue({});
    summariesState.data = undefined;
    summariesState.isError = false;
    periodsState.data = [];
    // Loose · Spending (Food (Fresh), Fun) · Trips
    tagsState.data = [
      at(1, 'Spending', null, { is_report_root: true }),
      at(2, 'Food', 1, { transaction_count: 4 }),
      at(7, 'Fresh', 2, { level: 2 }),
      at(3, 'Fun', 1),
      at(4, 'Trips', null),
      at(6, 'Loose', null),
    ];
  });

  it('is a tree: each row a tree item named by its tag, with its level, its place among its siblings, and whether it is open', async () => {
    // Without the period's figures a row shows the tag's own count.
    summariesState.isError = true;
    await open();
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fun', 'Trips']);

    const spending = item('Spending');
    expect(spending).toHaveAttribute('aria-level', '1');
    expect(spending).toHaveAttribute('aria-posinset', '2');
    expect(spending).toHaveAttribute('aria-setsize', '3');
    expect(spending).toHaveAttribute('aria-expanded', 'true');

    const food = item('Food');
    expect(food).toHaveAttribute('aria-level', '2');
    expect(food).toHaveAttribute('aria-posinset', '1');
    expect(food).toHaveAttribute('aria-setsize', '2');
    // A closed branch says so; a tag with none under it says nothing of opening.
    expect(food).toHaveAttribute('aria-expanded', 'false');
    expect(item('Fun')).not.toHaveAttribute('aria-expanded');
    expect(item('Loose')).not.toHaveAttribute('aria-expanded');
    // Its figures describe it.
    expect(food).toHaveAccessibleDescription('4');
  });

  it('has one tab stop among the rows: the row last used, then that row’s own Move and More buttons', async () => {
    const user = userEvent.setup();
    await open();
    // The first row until another is used.
    expect(tabStops()).toEqual(['row Loose', 'Move Loose', 'More for Loose']);
    expect(item('Loose')).toHaveAttribute('aria-selected', 'true');
    expect(item('Spending')).toHaveAttribute('aria-selected', 'false');

    item('Loose').focus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(focused()).toBe('Food');
    expect(tabStops()).toEqual(['row Food', 'Move Food', 'More for Food']);
    expect(item('Food')).toHaveAttribute('aria-selected', 'true');
    expect(item('Loose')).toHaveAttribute('aria-selected', 'false');

    // Tab goes on to the row's buttons, then out of the tree.
    await user.tab();
    expect(screen.getByRole('button', { name: 'Move Food' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'More for Food' })).toHaveFocus();
    await user.tab();
    expect(tree().contains(document.activeElement)).toBe(false);
    // And back in at the same row.
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'More for Food' })).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(focused()).toBe('Food');
  });

  it('a row whose button is used becomes the tab stop', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Move Trips' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(tabStops()).toEqual(['row Trips', 'Move Trips', 'More for Trips']);
  });

  it('Down and Up move through the rows shown and stop at the ends; Home and End go to the first and last', async () => {
    const user = userEvent.setup();
    await open();
    item('Loose').focus();
    await user.keyboard('{ArrowUp}');
    expect(focused()).toBe('Loose');
    await user.keyboard('{ArrowDown}');
    expect(focused()).toBe('Spending');
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(focused()).toBe('Trips');
    await user.keyboard('{ArrowDown}');
    expect(focused()).toBe('Trips');
    await user.keyboard('{ArrowUp}');
    expect(focused()).toBe('Fun');
    await user.keyboard('{Home}');
    expect(focused()).toBe('Loose');
    await user.keyboard('{End}');
    expect(focused()).toBe('Trips');
  });

  it('Right opens a closed branch, then steps to its first tag; on a tag with none it stays', async () => {
    const user = userEvent.setup();
    await open();
    item('Food').focus();
    await user.keyboard('{ArrowRight}');
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fresh', 'Fun', 'Trips']);
    expect(item('Food')).toHaveAttribute('aria-expanded', 'true');
    expect(focused()).toBe('Food');
    expect(JSON.parse(sessionStorage.getItem('tags-expanded') ?? 'null')).toEqual([1, 2]);

    await user.keyboard('{ArrowRight}');
    expect(focused()).toBe('Fresh');
    expect(item('Fresh')).toHaveAttribute('aria-level', '3');
    await user.keyboard('{ArrowRight}');
    expect(focused()).toBe('Fresh');
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fresh', 'Fun', 'Trips']);
  });

  it('Left closes an open branch; on a closed one or a tag with none it goes to the tag above; at the top it stays', async () => {
    const user = userEvent.setup();
    await open();
    item('Fun').focus();
    await user.keyboard('{ArrowLeft}');
    expect(focused()).toBe('Spending');
    // Food is closed: Left goes up from it too.
    item('Food').focus();
    await user.keyboard('{ArrowLeft}');
    expect(focused()).toBe('Spending');

    await user.keyboard('{ArrowLeft}');
    expect(shown()).toEqual(['Loose', 'Spending', 'Trips']);
    expect(item('Spending')).toHaveAttribute('aria-expanded', 'false');
    expect(focused()).toBe('Spending');
    expect(JSON.parse(sessionStorage.getItem('tags-expanded') ?? 'null')).toEqual([]);

    await user.keyboard('{ArrowLeft}');
    expect(focused()).toBe('Spending');
    expect(shown()).toEqual(['Loose', 'Spending', 'Trips']);
  });

  it('while a search holds every branch open, Left goes up and closes nothing', async () => {
    const user = userEvent.setup();
    await open();
    await user.type(screen.getByRole('searchbox', { name: 'Search tags' }), 'fresh');
    await waitFor(() => expect(shown()).toEqual(['Spending', 'Food', 'Fresh']));
    item('Fresh').focus();
    await user.keyboard('{ArrowLeft}');
    expect(focused()).toBe('Food');
    await user.keyboard('{ArrowLeft}');
    expect(focused()).toBe('Spending');
    await user.keyboard('{ArrowLeft}');
    expect(shown()).toEqual(['Spending', 'Food', 'Fresh']);
    expect(sessionStorage.getItem('tags-expanded')).toBeNull();
  });

  it('Enter opens the tag’s page', async () => {
    const user = userEvent.setup();
    await open();
    item('Food').focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(pathname).toBe('/tags/tag-2'));
  });

  it('typed letters go to the next tag whose name starts with them', async () => {
    const user = userEvent.setup();
    await open();
    // The tree times typed letters by their key events' clock (Date.now in jsdom). A pause moves that
    // clock past TYPE_AHEAD_MS, and letters typed together share a moment: a real wait was cut short on
    // a busy machine (a timer counts from the start of its turn), and a 650 ms pause came out under 600.
    vi.useFakeTimers({ toFake: ['Date'] });
    const pause = () => vi.advanceTimersByTime(TYPE_AHEAD_MS + 1);
    try {
      item('Loose').focus();
      await user.keyboard('t');
      expect(focused()).toBe('Trips');
      // The same letter again, after a pause, goes on to the next match, around the end.
      pause();
      await user.keyboard('f');
      expect(focused()).toBe('Food');
      pause();
      await user.keyboard('f');
      expect(focused()).toBe('Fun');
      // Letters typed together are one name; within the pause, still one.
      pause();
      await user.keyboard('s');
      vi.advanceTimersByTime(TYPE_AHEAD_MS);
      await user.keyboard('p');
      expect(focused()).toBe('Spending');
      // No tag starts with it: the row stays. A plain m is a letter, not the Move key.
      pause();
      await user.keyboard('m');
      expect(focused()).toBe('Spending');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Shift+M opens the row’s Move dialog, and closing it gives the keyboard back to the row', async () => {
    const user = userEvent.setup();
    await open();
    item('Food').focus();
    await user.keyboard('{Shift>}M{/Shift}');
    expect(await screen.findByRole('dialog', { name: 'Move “Food”' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(focused()).toBe('Food'));
    expect(updateTag.mutateAsync).not.toHaveBeenCalled();
  });

  it('a tag moved with Shift+M keeps the keyboard, also once the tree has redrawn it in its new place', async () => {
    const user = userEvent.setup();
    const view = await open();
    item('Fun').focus();
    await user.keyboard('{Shift>}M{/Shift}');
    const dialog = await screen.findByRole('dialog', { name: 'Move “Fun”' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Parent tag' }));
    await user.click(await screen.findByRole('option', { name: 'Trips' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move tag' }));

    await waitFor(() => expect(updateTag.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'tag-3', data: expect.objectContaining({ parent_id: 4 }) })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(focused()).toBe('Fun'));

    // The tag list answers again: the tag is under its new parent, whose branch was opened.
    tagsState.data = (tagsState.data as ReturnType<typeof at>[]).map((tag) => (tag.id === 3 ? { ...tag, parent_id: 4 } : tag));
    view.rerender(page('/tags'));
    await waitFor(() => expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Trips', 'Fun']));
    expect(focused()).toBe('Fun');
    expect(item('Fun')).toHaveAttribute('aria-level', '2');
  });

  it('a tag moved under a folded branch hands the keyboard to the nearest tag above it that shows', async () => {
    const user = userEvent.setup();
    const view = await open();
    // Spending is closed, so Food (and a tag moved under it) is out of sight.
    item('Spending').focus();
    await user.keyboard('{ArrowLeft}');
    item('Trips').focus();
    await user.keyboard('{Shift>}M{/Shift}');
    const dialog = await screen.findByRole('dialog', { name: 'Move “Trips”' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Parent tag' }));
    await user.click(await screen.findByRole('option', { name: 'Food' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move tag' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    tagsState.data = (tagsState.data as ReturnType<typeof at>[]).map((tag) => (tag.id === 4 ? { ...tag, parent_id: 2, level: 2 } : tag));
    view.rerender(page('/tags'));
    await waitFor(() => expect(shown()).toEqual(['Loose', 'Spending']));
    expect(focused()).toBe('Spending');
  });

  it.each([
    ['Ctrl', '{Control>}{ArrowDown}{End}M{/Control}'],
    ['Meta', '{Meta>}{ArrowDown}{End}M{/Meta}'],
    ['Alt', '{Alt>}{ArrowDown}{End}M{/Alt}'],
  ])('leaves a key held with %s alone', async (_name, keys) => {
    const user = userEvent.setup();
    await open();
    item('Loose').focus();
    await user.keyboard(keys);
    expect(focused()).toBe('Loose');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('typing in the search box moves nothing and opens no dialog', async () => {
    const user = userEvent.setup();
    await open();
    const search = screen.getByRole('searchbox', { name: 'Search tags' });
    await user.click(search);
    await user.keyboard('{Shift>}M{/Shift}{ArrowDown}{Enter}');
    expect(search).toHaveFocus();
    expect(search).toHaveValue('M');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(pathname).toBe('/tags');
  });

  it('a key pressed on a row’s own button or in its menu is theirs, not the tree’s', async () => {
    const user = userEvent.setup();
    await open();
    const more = screen.getByRole('button', { name: 'More for Food' });
    more.focus();
    await user.keyboard('{Shift>}M{/Shift}{ArrowDown}{Home}');
    // The menu opened on ArrowDown (the button's own key); the tree did nothing.
    const menu = await screen.findByRole('menu');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(pathname).toBe('/tags');

    fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Edit tag' }), { key: 'M', shiftKey: true });
    fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Edit tag' }), { key: 'End' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Enter on a menu item is the item's: Open tag opens the tag, once.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fun', 'Trips']);
  });

  it('keys do nothing to the tree while the Move dialog is open', async () => {
    const user = userEvent.setup();
    await open();
    item('Food').focus();
    await user.keyboard('{Shift>}M{/Shift}');
    const dialog = await screen.findByRole('dialog', { name: 'Move “Food”' });
    await user.keyboard('{Shift>}M{/Shift}');
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(pathname).toBe('/tags');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Food is still closed.
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fun', 'Trips']);
  });

  it('keeps the mouse’s ways: the caret, the name’s link, the Move button and the row’s menu', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Expand Food' }));
    expect(shown()).toEqual(['Loose', 'Spending', 'Food', 'Fresh', 'Fun', 'Trips']);
    expect(screen.getByRole('link', { name: 'Fresh' })).toHaveAttribute('href', '/tags/tag-7');
    await user.click(screen.getByRole('button', { name: 'More for Fresh' }));
    expect((await screen.findAllByRole('menuitem')).map((entry) => entry.textContent)).toEqual(['Open tag', 'Edit tag', 'Add sub-tag', 'Move to…', 'Deactivate', 'Delete…']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('link', { name: 'Fresh' }));
    await waitFor(() => expect(pathname).toBe('/tags/tag-7'));
  });

  it('says which keys there are', async () => {
    await open();
    expect(screen.getByText(/With a keyboard: the arrow keys move through the tree/)).toHaveTextContent(
      'With a keyboard: the arrow keys move through the tree, Enter opens a tag and Shift + M moves it.',
    );
  });
});
