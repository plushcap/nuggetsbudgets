import React, { useId } from 'react';
import { Badge, Checkbox, Flex, IconButton, Select, Text } from '@radix-ui/themes';
import { X } from 'lucide-react';
import type { Account, BudgetItem, Category, MerchantLite } from '../../services/api';
import RadixMerchantSelector from '../RadixMerchantSelector';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import CategoryPicker from '../CategoryPicker';
import { categoryPath } from '../../utils/categoryTree';
import { fieldWord, fieldWords, type DraftReferenceLeaf } from './ruleDraft';
import { withAccountNumber } from '../../utils/accountNumber';

/** The rows a rule's conditions can name, for the pickers and the chips' names. */
export interface RuleChoices {
  accounts: readonly Account[];
  merchants: readonly MerchantLite[];
  budgetItems: readonly BudgetItem[];
  categories: readonly Category[];
}

interface ReferenceFieldProps {
  leaf: DraftReferenceLeaf;
  onChange: (leaf: DraftReferenceLeaf) => void;
  choices: RuleChoices;
  /** The id of the condition's whole name ("Condition 2: Merchant"), which names the picker. */
  labelledBy: string;
  /** That name, for the chips' remove buttons. */
  conditionName: string;
  /** The id of the condition's problem, read after the picker's name. */
  describedBy?: string | undefined;
}

/**
 * The rows a reference condition names (accounts, merchants, budget items or categories): each as
 * a chip with its remove button, a row deleted since as a red "deleted" chip that must be removed,
 * and the field's own picker (the merchant, budget item and category pickers; accounts from a
 * list) to add another. A category condition also says whether a category named counts the
 * categories under it, at any level (the server compares a category and those above it).
 */
const ReferenceField: React.FC<ReferenceFieldProps> = ({ leaf, onChange, choices, labelledBy, conditionName, describedBy }) => {
  const id = useId();
  const word = fieldWord(leaf.field);
  const chosen = new Set(leaf.uuids);
  const add = (uuid: string | undefined) => {
    if (!uuid || chosen.has(uuid)) return;
    onChange({ ...leaf, uuids: [...leaf.uuids, uuid] });
  };
  const remove = (uuid: string) => onChange({ ...leaf, uuids: leaf.uuids.filter((u) => u !== uuid) });

  const nameOf = (uuid: string): string => {
    switch (leaf.field) {
      case 'account':
        return choices.accounts.find((a) => a.uuid === uuid)?.name ?? leaf.names[uuid] ?? 'An account';
      case 'merchant':
        return choices.merchants.find((m) => m.uuid === uuid)?.name ?? leaf.names[uuid] ?? 'A merchant';
      case 'budget_item':
        return choices.budgetItems.find((i) => i.uuid === uuid)?.name ?? leaf.names[uuid] ?? 'A budget item';
      case 'category': {
        const category = choices.categories.find((c) => c.uuid === uuid);
        return category ? categoryPath(category, choices.categories) : (leaf.names[uuid] ?? 'A category');
      }
    }
  };

  const picker = (() => {
    const placeholder = `Add ${word === 'account' ? 'an' : 'a'} ${word}…`;
    switch (leaf.field) {
      case 'merchant':
        return (
          <RadixMerchantSelector
            id={`${id}-picker`}
            value=""
            onChange={() => undefined}
            onSelectMerchant={(merchant) => add(merchant?.uuid)}
            merchants={choices.merchants.filter((m) => !chosen.has(m.uuid))}
            placeholder={placeholder}
            aria-labelledby={labelledBy}
            aria-describedby={describedBy}
          />
        );
      case 'budget_item':
        return (
          <RadixBudgetItemSelector
            id={`${id}-picker`}
            value={null}
            onChange={(itemId) => add(choices.budgetItems.find((item) => item.id === itemId)?.uuid)}
            budgetItems={choices.budgetItems.filter((item) => !chosen.has(item.uuid))}
            placeholder={placeholder}
            aria-labelledby={labelledBy}
            aria-describedby={describedBy}
          />
        );
      case 'category':
        return (
          <CategoryPicker
            id={`${id}-picker`}
            value={null}
            onChange={(categoryId) => add(choices.categories.find((c) => c.id === categoryId)?.uuid)}
            categories={choices.categories}
            placeholder={placeholder}
            aria-labelledby={labelledBy}
            aria-describedby={describedBy}
          />
        );
      case 'account': {
        const left = choices.accounts.filter((account) => !chosen.has(account.uuid));
        return (
          <Select.Root size="3" value="" onValueChange={add} disabled={left.length === 0}>
            <Select.Trigger id={`${id}-picker`} placeholder={placeholder} aria-labelledby={labelledBy} aria-describedby={describedBy} />
            <Select.Content>
              {left.map((account) => (
                <Select.Item key={account.uuid} value={account.uuid}>
                  {withAccountNumber(account.name, account.account_number)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        );
      }
    }
  })();

  return (
    <Flex direction="column" gap="2" minWidth="0">
      {(leaf.uuids.length > 0 || leaf.deleted > 0) && (
        <Flex gap="1" wrap="wrap" role="list" aria-label={`${conditionName}: the ${fieldWords(leaf.field)} chosen`}>
          {leaf.uuids.map((uuid) => {
            const name = nameOf(uuid);
            return (
              <Badge key={uuid} role="listitem" size="2" color="gray" variant="surface">
                {name}
                <IconButton type="button" size="1" variant="ghost" color="gray" aria-label={`Remove ${name} from ${conditionName}`} onClick={() => remove(uuid)}>
                  <X aria-hidden size={12} />
                </IconButton>
              </Badge>
            );
          })}
          {Array.from({ length: leaf.deleted }, (_, at) => (
            <Badge key={`deleted-${at}`} role="listitem" size="2" color="red" variant="soft">
              Deleted {word}
              <IconButton
                type="button"
                size="1"
                variant="ghost"
                color="red"
                aria-label={`Remove the deleted ${word} from ${conditionName}`}
                onClick={() => onChange({ ...leaf, deleted: leaf.deleted - 1 })}
              >
                <X aria-hidden size={12} />
              </IconButton>
            </Badge>
          ))}
        </Flex>
      )}
      {picker}
      {leaf.field === 'category' && (
        <Flex align="start" gap="2">
          <Checkbox
            id={`${id}-subcategories`}
            mt="2px"
            checked={leaf.subcategories}
            onCheckedChange={(state) => onChange({ ...leaf, subcategories: state === true })}
          />
          <Text as="label" htmlFor={`${id}-subcategories`} size="2" className="cursor-pointer">
            Counts the categories under it
          </Text>
        </Flex>
      )}
    </Flex>
  );
};

export default ReferenceField;
