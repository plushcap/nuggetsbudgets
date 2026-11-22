import React, { useMemo, useState } from 'react';
import { Text } from '@radix-ui/themes';
import { FolderOpen } from 'lucide-react';
import { CATEGORY_PATH_SEPARATOR, type PaycheckCategoryNode } from '@nuggets/shared';
import Combobox, { type ComboboxOption } from '../Combobox';
import { categoryChoice, nodeOfChoice, type PaycheckCategoryChoice } from '../../utils/paychecks';

export interface PaycheckCategoryPickerProps {
  /** The chosen category; null for none yet. */
  value: PaycheckCategoryChoice | null;
  onChange: (choice: PaycheckCategoryChoice, node: PaycheckCategoryNode) => void;
  /** The nodes it offers, in tree order (GET /paycheck-categories, or some of them). */
  nodes: readonly PaycheckCategoryNode[];
  id?: string | undefined;
  /** The id of the field's visible label. */
  'aria-labelledby'?: string | undefined;
  'aria-describedby'?: string | undefined;
  disabled?: boolean | undefined;
  error?: string | undefined;
  placeholder?: string | undefined;
}

/** A node's path without its own name ("Health & benefits › Medical"), and its name, so the list reads as a tree. */
const pathParts = (node: PaycheckCategoryNode): { lead: string; name: string } => {
  const cut = node.path.lastIndexOf(CATEGORY_PATH_SEPARATOR);
  return cut < 0 ? { lead: '', name: node.path } : { lead: node.path.slice(0, cut), name: node.path.slice(cut + CATEGORY_PATH_SEPARATOR.length) };
};

/**
 * Picks a paycheck line's category: one searchable list of every type and detail by its path
 * ("Taxes › State income tax › Ohio"), the group and type quieter than the name, so the list
 * reads as the tree. Typing matches any part of the path. Built on Combobox, as the budget
 * category picker is.
 */
const PaycheckCategoryPicker: React.FC<PaycheckCategoryPickerProps> = ({
  value,
  onChange,
  nodes,
  id,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
  disabled = false,
  error,
  placeholder = 'Choose a category',
}) => {
  const [search, setSearch] = useState('');
  const chosen = nodeOfChoice(nodes, value);

  const matching = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? nodes.filter((node) => node.path.toLowerCase().includes(needle)) : nodes;
  }, [nodes, search]);

  const options: ComboboxOption[] = matching.flatMap((node) => {
    const choice = categoryChoice(node);
    if (!choice) return [];
    const { lead, name } = pathParts(node);
    return [
      {
        key: choice,
        selected: choice === value,
        onSelect: () => onChange(choice, node),
        content: (
          <Text>
            {lead && (
              <>
                <Text color="gray">{lead}</Text>
                {CATEGORY_PATH_SEPARATOR}
              </>
            )}
            <Text weight={node.level === 'type' ? 'medium' : 'regular'}>{name}</Text>
          </Text>
        ),
      },
    ];
  });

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
          {chosen ? <Text truncate>{chosen.path}</Text> : <Text color="gray">{placeholder}</Text>}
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
