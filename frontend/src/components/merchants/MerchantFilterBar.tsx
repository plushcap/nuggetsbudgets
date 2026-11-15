import React from 'react';
import { Select } from '@radix-ui/themes';
import FilterBar, { FilterChoice, FilterField, FilterSearch } from '../FilterBar';
import { MERCHANT_SORTS, type MerchantShow, type MerchantSort } from '../../hooks/useMerchantListPaging';

const SORT_LABELS: Record<MerchantSort, string> = {
  name: 'A to Z',
  used: 'Most used',
  newest: 'Newest',
};

/** The cleanup views, as pills: one is always chosen. */
const SHOW_OPTIONS: readonly { value: MerchantShow; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'no-logo', label: 'No logo' },
  { value: 'no-rules', label: 'No rules' },
  { value: 'no-transactions', label: 'No transactions' },
];

interface MerchantFilterBarProps {
  searchTerm: string;
  onSearchChange: (term: string) => void;
  sort: MerchantSort;
  onSortChange: (sort: MerchantSort) => void;
  show: MerchantShow;
  onShowChange: (show: MerchantShow) => void;
}

const SORT_ID = 'merchant-sort';

/** The merchant list's filter bar: the search box, the order, and the cleanup views. */
const MerchantFilterBar: React.FC<MerchantFilterBarProps> = ({ searchTerm, onSearchChange, sort, onSortChange, show, onShowChange }) => (
  <FilterBar label="Filter merchants">
    <FilterSearch label="Search merchants" value={searchTerm} onChange={onSearchChange} />
    <FilterField label="Sort" htmlFor={SORT_ID}>
      <Select.Root size="2" value={sort} onValueChange={(value) => onSortChange(value as MerchantSort)}>
        <Select.Trigger id={SORT_ID} />
        <Select.Content>
          {MERCHANT_SORTS.map((value) => (
            <Select.Item key={value} value={value}>
              {SORT_LABELS[value]}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </FilterField>
    <FilterChoice label="Show" value={show} onValueChange={onShowChange} options={SHOW_OPTIONS} />
  </FilterBar>
);

export default MerchantFilterBar;
