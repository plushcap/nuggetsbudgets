import React, { useMemo, useRef, useState } from 'react';
import { IconButton, Text } from '@radix-ui/themes';
import { FolderOpen, X } from 'lucide-react';
import { CATEGORY_PATH_SEPARATOR } from '@nuggets/shared';
import Combobox, { type ComboboxOption } from './Combobox';
import { categoryPathOfId, categoryPaths, type TreeCategory } from '../utils/categoryTree';

export interface CategoryPickerProps {
  /** The chosen category's id; null for none. */
  value: number | null;
  onChange: (id: number | null) => void;
  /** The ledger's categories, in the order the server lists them (each top-level one, then its subcategories). */
  categories: readonly TreeCategory[];
  id?: string | undefined;
  /** The id of the field's visible label. */
  'aria-labelledby'?: string | undefined;
  'aria-describedby'?: string | undefined;
  disabled?: boolean | undefined;
  error?: string | undefined;
  placeholder?: string | undefined;
  /**
   * Whether "No category" may be chosen (the list's first choice, and a clear button beside the
   * field). Off where a category is always one (a transaction's, which goes back to automatic another way).
   */
  allowNone?: boolean | undefined;
  /** What the list says with no categories at all. */
  emptyMessage?: string | undefined;
  /** The list's "none" choice ("No category"). */
  noneLabel?: string | undefined;
  /** Which categories may be chosen; the others are left out of the list, but still name the paths of the ones under them. */
  only?: ((category: TreeCategory) => boolean) | undefined;
}

/**
 * Picks a category: one searchable list of every category by its path, a top-level category
 * ("Home") and the ones under it, down to four levels ("Home › Utilities › Water"), any of which
 * may be chosen. Typing matches any name in the path. "No category" heads the list, and a button
 * beside the field clears it (unless `allowNone` is off). Built on Combobox.
 */
const CategoryPicker: React.FC<CategoryPickerProps> = ({
  value,
  onChange,
  categories,
  id,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
  disabled = false,
  error,
  placeholder = 'No category',
  allowNone = true,
  emptyMessage,
  noneLabel = 'No category',
  only,
}) => {
  const [search, setSearch] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const paths = useMemo(() => categoryPaths(categories).filter(({ category }) => !only || only(category)), [categories, only]);
  const chosen = categoryPathOfId(value, categories);

  const matching = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? paths.filter(({ path }) => path.toLowerCase().includes(needle)) : paths;
  }, [paths, search]);

  const options: ComboboxOption[] = [
    ...(search.trim() || !allowNone
      ? []
      : [{ key: 'none', divider: true, selected: value === null, onSelect: () => onChange(null), content: <Text color="gray">{noneLabel}</Text> }]),
    ...matching.map(({ category, path, depth }) => ({
      key: String(category.id),
      selected: category.id === value,
      onSelect: () => onChange(category.id),
      content:
        depth === 0 ? (
          <Text weight="medium">{path}</Text>
        ) : (
          // A subcategory reads as its path; the part above it is quieter, so the list reads as a tree.
          <Text>
            <Text color="gray">{path.slice(0, path.length - category.name.length - CATEGORY_PATH_SEPARATOR.length)}</Text>
            {CATEGORY_PATH_SEPARATOR}
            {category.name}
          </Text>
        ),
    })),
  ];

  return (
    <Combobox
      id={id}
      disabled={disabled}
      error={error}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      triggerRef={triggerRef}
      valueLabel={chosen ? `Selected category: ${chosen}` : placeholder}
      triggerContent={
        <>
          <FolderOpen aria-hidden size={16} className="shrink-0 text-[var(--gray-11)]" />
          {chosen ? <Text truncate>{chosen}</Text> : <Text color="gray">{placeholder}</Text>}
        </>
      }
      after={
        chosen && allowNone ? (
          <IconButton
            type="button"
            size="1"
            variant="ghost"
            color="gray"
            disabled={disabled}
            aria-label={`Clear the category ${chosen}`}
            onClick={() => {
              onChange(null);
              triggerRef.current?.focus();
            }}
          >
            <X aria-hidden size={16} />
          </IconButton>
        ) : undefined
      }
      search={search}
      onSearchChange={setSearch}
      searchLabel="Search categories"
      searchPlaceholder="Search categories..."
      listLabel="Categories"
      options={options}
      emptyMessage={search ? 'No category matches' : (emptyMessage ?? 'No categories yet: add them in Settings → Categories')}
    />
  );
};

export default CategoryPicker;
