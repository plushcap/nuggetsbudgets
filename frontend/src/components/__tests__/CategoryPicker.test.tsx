import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import CategoryPicker from '../CategoryPicker';

/**
 * The budget item forms' category picker: one searchable list of every category by its path, in
 * the server's tree order, "No category" first; typing matches a parent's name or a subcategory's.
 */

// In the server's order: each top-level category, then its subcategories.
const categories = [
  { id: 1, uuid: 'c-1', name: 'Food', parent_uuid: null },
  { id: 5, uuid: 'c-5', name: 'Groceries', parent_uuid: 'c-1' },
  { id: 3, uuid: 'c-3', name: 'Home', parent_uuid: null },
  { id: 6, uuid: 'c-6', name: 'Other', parent_uuid: 'c-3' },
  { id: 4, uuid: 'c-4', name: 'Utilities', parent_uuid: 'c-3' },
  { id: 2, uuid: 'c-2', name: 'Other', parent_uuid: null },
];

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

function Harness({ initial = null, onChange = vi.fn() }: { initial?: number | null; onChange?: (id: number | null) => void }) {
  const [value, setValue] = useState<number | null>(initial);
  return (
    <Theme>
      <span id="label">Category</span>
      <CategoryPicker
        aria-labelledby="label"
        value={value}
        onChange={(id) => {
          setValue(id);
          onChange(id);
        }}
        categories={categories}
      />
    </Theme>
  );
}

const optionNames = () => within(screen.getByRole('listbox', { name: 'Categories' })).getAllByRole('option').map((option) => option.textContent);

describe('CategoryPicker', () => {
  it('lists every category by its path, in tree order, after No category', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: /Category/ }));
    expect(optionNames()).toEqual(['No category', 'Food', 'Food › Groceries', 'Home', 'Home › Other', 'Home › Utilities', 'Other']);
  });

  it('chooses a subcategory, and shows its path', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /Category/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Home › Utilities' }));
    expect(onChange).toHaveBeenCalledWith(4);
    expect(screen.getByRole('button', { name: /Selected category: Home › Utilities/ })).toBeInTheDocument();
  });

  it('tells two subcategories of one name apart by their parent', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /Category/ }));
    await userEvent.type(screen.getByRole('combobox', { name: 'Search categories' }), 'other');
    expect(optionNames()).toEqual(['Home › Other', 'Other']);
    await userEvent.click(screen.getByRole('option', { name: 'Home › Other' }));
    expect(onChange).toHaveBeenCalledWith(6);
  });

  it("finds a subcategory by its parent's name", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: /Category/ }));
    await userEvent.type(screen.getByRole('combobox', { name: 'Search categories' }), 'food');
    expect(optionNames()).toEqual(['Food', 'Food › Groceries']);
  });

  it('clears the category with No category, and with the button beside it', async () => {
    const onChange = vi.fn();
    render(<Harness initial={5} onChange={onChange} />);
    expect(screen.getByRole('button', { name: /Selected category: Food › Groceries/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear the category Food › Groceries' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    await userEvent.click(screen.getByRole('button', { name: /Category/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Food' }));
    await userEvent.click(screen.getByRole('button', { name: /Category/ }));
    await userEvent.click(screen.getByRole('option', { name: 'No category' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('lists categories four levels deep by their whole path, and finds one by any name in it', async () => {
    const deep = [
      { id: 3, uuid: 'c-3', name: 'Home', parent_uuid: null },
      { id: 4, uuid: 'c-4', name: 'Utilities', parent_uuid: 'c-3' },
      { id: 7, uuid: 'c-7', name: 'Water', parent_uuid: 'c-4' },
      { id: 8, uuid: 'c-8', name: 'Bottled', parent_uuid: 'c-7' },
    ];
    const onChange = vi.fn();
    render(
      <Theme>
        <span id="label">Category</span>
        <CategoryPicker aria-labelledby="label" value={null} onChange={onChange} categories={deep} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: /Category/ }));
    expect(optionNames()).toEqual(['No category', 'Home', 'Home › Utilities', 'Home › Utilities › Water', 'Home › Utilities › Water › Bottled']);
    await userEvent.type(screen.getByRole('combobox', { name: 'Search categories' }), 'utilities');
    expect(optionNames()).toEqual(['Home › Utilities', 'Home › Utilities › Water', 'Home › Utilities › Water › Bottled']);
    await userEvent.click(screen.getByRole('option', { name: 'Home › Utilities › Water › Bottled' }));
    expect(onChange).toHaveBeenCalledWith(8);
  });

  it('offers no "No category" and no clear button where a category is always one', async () => {
    render(
      <Theme>
        <span id="label">Category</span>
        <CategoryPicker aria-labelledby="label" value={5} onChange={vi.fn()} categories={categories} allowNone={false} />
      </Theme>,
    );
    expect(screen.queryByRole('button', { name: /Clear the category/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Selected category: Food › Groceries/ }));
    expect(optionNames()[0]).toBe('Food');
    expect(optionNames()).not.toContain('No category');
  });
});
