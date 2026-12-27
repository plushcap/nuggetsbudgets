import React from 'react';
import { Select } from '@radix-ui/themes';
import { useActivityTypesQuery } from '../../hooks/queries';
import { FilterField } from '../FilterBar';
import ActivityTypeOptions from './ActivityTypeOptions';

interface ActivityFilterFieldProps {
  id: string;
  /** 'all', 'none', 'sign', a built-in type or one of the ledger's own by its uuid. */
  value: string;
  onChange: (value: string) => void;
}

/** The transaction list's activity type filter. It asks for the ledger's types only once it is on the page. */
const ActivityFilterField: React.FC<ActivityFilterFieldProps> = ({ id, value, onChange }) => {
  const { data: types } = useActivityTypesQuery();
  return (
    <FilterField label="Activity type" htmlFor={id}>
      <Select.Root value={value} onValueChange={onChange} size="2">
        <Select.Trigger id={id} />
        <Select.Content>
          <Select.Item value="all">All types</Select.Item>
          <Select.Item value="none">No type yet</Select.Item>
          <Select.Item value="sign">Sign looks wrong</Select.Item>
          <ActivityTypeOptions types={types} />
        </Select.Content>
      </Select.Root>
    </FilterField>
  );
};

export default ActivityFilterField;
