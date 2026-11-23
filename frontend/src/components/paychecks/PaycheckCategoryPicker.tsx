import React, { useMemo, useState } from 'react';
import { Flex, Text, VisuallyHidden } from '@radix-ui/themes';
import { FolderOpen } from 'lucide-react';
import type { PaycheckCategoryNode } from '@nuggets/shared';
import Combobox, { type ComboboxOption } from '../Combobox';
import { categoryByUuid } from '../../utils/paychecks';

export interface PaycheckCategoryPickerProps {
  /** The chosen category's uuid; null for none yet. */
  value: string | null;
  onChange: (uuid: string, category: PaycheckCategoryNode) => void;
  /** The categories it offers, in the tree's order (utils/paychecks.ts' treeCategories, or some of them). */
  categories: readonly PaycheckCategoryNode[];
  id?: string | undefined;
  /** The id of the field's visible label. */
  'aria-labelledby'?: string | undefined;
  'aria-describedby'?: string | undefined;
  disabled?: boolean | undefined;
  error?: string | undefined;
  placeholder?: string | undefined;
}

/**
 * Picks a paycheck line item's category: one searchable list of the ledger's categories under
 * their groups' headings, as the tree has them (Taxes, then Federal income tax, Medicare…). The
 * trigger shows the chosen one's group on a small line over its name. Typing matches a
 * category's name or its group's. Built on Combobox, as the budget category picker is.
 */
const PaycheckCategoryPicker: React.FC<PaycheckCategoryPickerProps> = ({
  value,
  onChange,
  categories,
  id,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
  disabled = false,
  error,
  placeholder = 'Choose a category',
}) => {
  const [search, setSearch] = useState('');
  const chosen = categoryByUuid(categories, value);

  const matching = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? categories.filter((category) => category.path.toLowerCase().includes(needle)) : categories;
  }, [categories, search]);

  const options: ComboboxOption[] = matching.map((category) => ({
    key: category.uuid,
    group: category.group.name,
    selected: category.uuid === value,
    onSelect: () => onChange(category.uuid, category),
    content: <Text className="break-words min-w-0">{category.name}</Text>,
  }));

  return (
    <Combobox
      id={id}
      disabled={disabled}
      error={error}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      valueLabel={chosen ? `Selected category: ${chosen.path}` : placeholder}
      triggerContent={
        <>
          <FolderOpen aria-hidden size={16} className="shrink-0 text-[var(--gray-11)]" />
          {chosen ? (
            // The group on a small line over the category's name, each cut short on its own, so a
            // long group never hides the name; the whole place on hover.
            <Flex direction="column" minWidth="0" title={chosen.path}>
              <Text size="1" color="gray" truncate>
                {chosen.group.name}
                <VisuallyHidden> › </VisuallyHidden>
              </Text>
              <Text size="2" truncate>
                {chosen.name}
              </Text>
            </Flex>
          ) : (
            <Text color="gray">{placeholder}</Text>
          )}
        </>
      }
      search={search}
      onSearchChange={setSearch}
      searchLabel="Search paycheck categories"
      searchPlaceholder="Search categories..."
      listLabel="Paycheck categories"
      options={options}
      emptyMessage={search ? 'No category matches' : 'No categories to choose from'}
    />
  );
};

export default PaycheckCategoryPicker;
