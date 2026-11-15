import React from 'react';
import { DropdownMenu, IconButton, Table, Text } from '@radix-ui/themes';
import { MoreHorizontal, Pencil } from 'lucide-react';
import type { MerchantRule } from '../../services/api';
import { MEDIUM_DATE, formatInstantDate } from '../../utils/dateUtils';
import { ActionsCell, TableRow } from '../TableCard';
import { SMALL_TEXT } from '../templateStyles';
import { MERCHANT_RULE_METHOD_DESCRIPTIONS } from './merchantFields';
import { RULE_METHOD_WORDS } from './merchantRuleTest';

interface MerchantRuleItemProps {
  rule: MerchantRule;
  onEdit: (rule: MerchantRule) => void;
  onDelete: (rule: MerchantRule) => void;
}

/** One of a merchant's matching rules, as a row: its method and text, when it was made, and its actions. */
const MerchantRuleItem: React.FC<MerchantRuleItemProps> = ({ rule, onEdit, onDelete }) => {
  const updated = rule.updated_at && rule.updated_at !== rule.created_at ? formatInstantDate(rule.updated_at, 'en-US', MEDIUM_DATE) : null;
  return (
    <TableRow align="center">
      <Table.RowHeaderCell className="whitespace-nowrap" title={MERCHANT_RULE_METHOD_DESCRIPTIONS[rule.method]}>
        {RULE_METHOD_WORDS[rule.method]}
      </Table.RowHeaderCell>
      <Table.Cell>
        <Text weight="medium" className="break-words">
          {rule.matching_text}
        </Text>
      </Table.Cell>
      <Table.Cell>
        <Text className="whitespace-nowrap">{formatInstantDate(rule.created_at, 'en-US', MEDIUM_DATE)}</Text>
        {updated && (
          <Text as="div" color="gray" className={SMALL_TEXT}>
            Updated {updated}
          </Text>
        )}
      </Table.Cell>
      <ActionsCell>
        <IconButton variant="ghost" color="gray" onClick={() => onEdit(rule)} aria-label="Edit rule" title={`Edit rule: ${rule.matching_text}`}>
          <Pencil size={15} />
        </IconButton>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            <IconButton variant="ghost" color="gray" aria-label="More actions" title={`More for rule: ${rule.matching_text}`}>
              <MoreHorizontal size={16} />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <DropdownMenu.Item onSelect={() => onEdit(rule)}>Edit rule</DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Item color="red" onSelect={() => onDelete(rule)}>
              Delete rule
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </ActionsCell>
    </TableRow>
  );
};

export default MerchantRuleItem;
