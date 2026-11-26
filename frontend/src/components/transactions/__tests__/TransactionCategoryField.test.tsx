import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Grid, Theme } from '@radix-ui/themes';
import type { TransactionWithSplits } from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../../test/apiServer';
import { category, uuidFor } from '../../../test/fixtures';
import type { Transaction } from '../../../services/api';
import { TransactionCategoryField, categorySourceShort, categorySourceText } from '../TransactionCategoryField';
import { CategoryLabel } from '../TransactionCells';

/**
 * A transaction's category on its page: where it came from (a person, a rule, its budget item),
 * a picker that saves a person's choice as it is made, and Back to automatic for one chosen by
 * hand. And the category in the transaction lists: its name over the categories above it.
 */

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toast, toast }));

const cat = (n: number) => uuidFor(35, n);
const categories = [
  category({ id: 3, name: 'Home' }),
  category({ id: 4, name: 'Utilities', parent_uuid: cat(3) }),
  category({ id: 7, name: 'Water', parent_uuid: cat(4), level: 3 }),
  category({ id: 9, name: 'Food' }),
];
const TX = uuidFor(5, 1);
const base = {
  uuid: TX,
  is_split_parent: false,
  budget_item_name: 'Groceries',
  category_uuid: cat(9),
  category_name: 'Food',
  category_source: 'rule',
  category_rule_name: 'Costco runs',
} as unknown as TransactionWithSplits;

const show = (transaction: TransactionWithSplits, answer: Record<string, unknown> = {}) => {
  const api = mockApi({
    'GET /categories': categories,
    'PUT /transactions/:uuid/category': (req: ApiRequest) => ({
      category_uuid: (req.body as { category_uuid: string | null }).category_uuid ?? cat(9),
      category_name: (req.body as { category_uuid: string | null }).category_uuid ? 'Home › Utilities › Water' : 'Food',
      category_source: (req.body as { category_uuid: string | null }).category_uuid ? 'manual' : 'rule',
      category_rule_name: (req.body as { category_uuid: string | null }).category_uuid ? null : 'Costco runs',
      ...answer,
    }),
  });
  renderWithProviders(
    <Theme>
      <Grid columns="2">
        <TransactionCategoryField transaction={transaction} />
      </Grid>
    </Theme>,
  );
  return api;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('TransactionCategoryField', () => {
  it('says a rule gave it, and sets one by hand from the picker, four levels deep', async () => {
    const api = show(base);
    expect(screen.getByText(/From the rule “Costco runs”: it follows the rule\. Choose one to set it by hand\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back to automatic' })).toBeNull();
    const picker = await screen.findByRole('button', { name: /Selected category: Food/ });
    await userEvent.click(picker);
    // Every category by its path, none to choose: a transaction's goes back to automatic another way.
    const listed = within(screen.getByRole('listbox', { name: 'Categories' })).getAllByRole('option').map((option) => option.textContent);
    expect(listed).toEqual(['Home', 'Home › Utilities', 'Home › Utilities › Water', 'Food']);
    await userEvent.click(screen.getByRole('option', { name: 'Home › Utilities › Water' }));
    await waitFor(() => expect(api.calls('PUT /transactions/:uuid/category')).toHaveLength(1));
    const [put] = api.calls('PUT /transactions/:uuid/category');
    expect(put?.params.uuid).toBe(TX);
    expect(put?.body).toEqual({ category_uuid: cat(7) });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Category: Home › Utilities › Water'));
  });

  it('sets the category a rule gave by hand when it is chosen again, so it stays', async () => {
    const api = show(base);
    await userEvent.click(await screen.findByRole('button', { name: /Selected category: Food/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Food' }));
    await waitFor(() => expect(api.calls('PUT /transactions/:uuid/category')[0]?.body).toEqual({ category_uuid: cat(9) }));
  });

  it('goes back to automatic from one chosen by hand, and says what the rules gave', async () => {
    const api = show({ ...base, category_source: 'manual', category_rule_name: null } as TransactionWithSplits);
    expect(screen.getByText('Chosen by hand: it stays, whatever the rules say.')).toBeInTheDocument();
    // Chosen again, it is already by hand: nothing to send.
    await userEvent.click(await screen.findByRole('button', { name: /Selected category: Food/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Food' }));
    expect(api.calls('PUT /transactions/:uuid/category')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Back to automatic' }));
    await waitFor(() => expect(api.calls('PUT /transactions/:uuid/category')[0]?.body).toEqual({ category_uuid: null }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Back to automatic: Food'));
  });

  it("offers no Back to automatic for a one-way rule's category, which the rule would give again", async () => {
    show({ ...base, category_source: 'manual', category_rule_name: 'Costco runs' } as TransactionWithSplits);
    expect(screen.getByText(/Given once by the rule “Costco runs” \(one-way\)/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Selected category: Food/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back to automatic' })).toBeNull();
  });

  it("shows the server's reason when it refuses", async () => {
    mockApi({
      'GET /categories': categories,
      'PUT /transactions/:uuid/category': { status: 400, body: { error: 'That category is not in this ledger.', code: 'INVALID_REFERENCE', requestId: 'req-1' } },
    });
    renderWithProviders(
      <Theme>
        <TransactionCategoryField transaction={base} />
      </Theme>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /Selected category: Food/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Home' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That category is not in this ledger.'));
  });

  it("offers no picker on a split parent: its splits' categories count", () => {
    show({ ...base, is_split_parent: true } as TransactionWithSplits);
    expect(screen.getByText('A split transaction’s splits are counted, each in its own category: one chosen for it in Edit splits, a category rule’s, or its budget item’s.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Selected category/ })).toBeNull();
  });
});

describe('where a category came from, in words', () => {
  const words = (fields: Partial<TransactionWithSplits>) => [categorySourceText({ ...base, ...fields }), categorySourceShort({ ...base, ...fields })];
  it('names a person, a rule (two-way or one-way), its budget item, or none', () => {
    expect(words({ category_source: 'manual', category_rule_name: null })).toEqual(['Chosen by hand: it stays, whatever the rules say.', 'Chosen by hand']);
    expect(words({ category_source: 'manual' })).toEqual([
      'Given once by the rule “Costco runs” (one-way): it stays until someone changes it.',
      'Set once by the rule “Costco runs”',
    ]);
    expect(words({ category_source: 'rule' })).toEqual(['From the rule “Costco runs”: it follows the rule.', 'From the rule “Costco runs”']);
    expect(words({ category_source: 'budget_item', category_rule_name: null })).toEqual(['From its budget item, Groceries.', 'From its budget item']);
    expect(words({ category_uuid: null, category_name: null, category_source: null })).toEqual([
      'No category rule matches it, and its budget item has no category.',
      null,
    ]);
    expect(words({ category_uuid: null, category_name: null, category_source: null, budget_item_name: null })[0]).toBe(
      'No category rule matches it, and it has no budget item to take one from.',
    );
  });
});

describe('CategoryLabel (the transaction lists)', () => {
  const row = (fields: Partial<Transaction>) => ({ is_split_parent: false, category_name: 'Expense › Home › Utilities', ...fields }) as Transaction;
  it('shows the category’s own name over the ones above it on a desktop row, and its path on a phone', () => {
    const { container, rerender } = render(<Theme><CategoryLabel transaction={row({})} /></Theme>);
    expect(screen.getByText('Utilities')).toBeInTheDocument();
    expect(screen.getByText('Expense › Home')).toBeInTheDocument();
    expect(container.querySelector('[title="Expense › Home › Utilities"]')).not.toBeNull();
    rerender(<Theme><CategoryLabel transaction={row({})} inline /></Theme>);
    expect(screen.getByText('Expense › Home › Utilities')).toBeInTheDocument();
  });

  it('shows a dash for none, and for a split parent', () => {
    const { rerender } = render(<Theme><CategoryLabel transaction={row({ category_name: null })} /></Theme>);
    expect(screen.getByText('—')).toBeInTheDocument();
    rerender(<Theme><CategoryLabel transaction={row({ is_split_parent: true })} /></Theme>);
    expect(screen.queryByText('Utilities')).toBeNull();
  });
});
