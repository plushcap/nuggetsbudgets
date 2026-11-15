import React from 'react';
import { Button, Table } from '@radix-ui/themes';
import type { MerchantRule } from '../../services/api';
import EmptyState from '../EmptyState';
import TableCard, { ActionsHeaderCell } from '../TableCard';
import MerchantRuleItem from './MerchantRuleItem';

interface MerchantRuleListProps {
  rules: MerchantRule[];
  onAdd: () => void;
  onEdit: (rule: MerchantRule) => void;
  onDelete: (rule: MerchantRule) => void;
}

/** A merchant's matching rules in a table, or an invitation to add the first. */
const MerchantRuleList: React.FC<MerchantRuleListProps> = ({ rules, onAdd, onEdit, onDelete }) => (
  <TableCard
    label="Rules"
    minWidth="340px"
    empty={
      rules.length === 0 ? (
        <EmptyState
          bare
          title="No rules yet"
          description="Add a rule to give imported transactions this merchant automatically."
          action={
            <Button variant="soft" color="gray" onClick={onAdd}>
              Add your first rule
            </Button>
          }
        />
      ) : undefined
    }
  >
    <Table.Header>
      <Table.Row>
        <Table.ColumnHeaderCell>Method</Table.ColumnHeaderCell>
        <Table.ColumnHeaderCell>Text</Table.ColumnHeaderCell>
        <Table.ColumnHeaderCell>Added</Table.ColumnHeaderCell>
        <ActionsHeaderCell />
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {rules.map((rule) => (
        <MerchantRuleItem key={rule.id} rule={rule} onEdit={onEdit} onDelete={onDelete} />
      ))}
    </Table.Body>
  </TableCard>
);

export default MerchantRuleList;
