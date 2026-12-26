import React, { useMemo, useState } from 'react';
import { Text } from '@radix-ui/themes';
import { useSecuritiesQuery } from '../../hooks/queries/investments';
import { EMPTY_LIST } from '../../utils/emptyList';
import Combobox, { type ComboboxOption } from '../Combobox';

interface SecurityPickerProps {
  /** The chosen security's uuid; null for none. */
  value: string | null;
  onChange: (uuid: string) => void;
  disabled?: boolean;
  /** The id of the field's visible label. */
  'aria-labelledby': string;
}

const labelOf = (security: { ticker: string; name: string }): string => `${security.ticker} · ${security.name}`;

/** Picks one of the ledger's securities, inactive ones too, by its ticker or name. Built on Combobox. */
const SecurityPicker: React.FC<SecurityPickerProps> = ({ value, onChange, disabled = false, 'aria-labelledby': labelledBy }) => {
  const [search, setSearch] = useState('');
  const { data: securities = EMPTY_LIST, isError } = useSecuritiesQuery(true);
  const chosen = securities.find((security) => security.uuid === value);
  const matching = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? securities.filter((security) => labelOf(security).toLowerCase().includes(needle)) : securities;
  }, [securities, search]);
  const options: ComboboxOption[] = matching.map((security) => ({
    key: security.uuid,
    selected: security.uuid === value,
    onSelect: () => onChange(security.uuid),
    content: <Text>{labelOf(security)}</Text>,
  }));
  return (
    <Combobox
      disabled={disabled}
      aria-labelledby={labelledBy}
      valueLabel={chosen ? `Selected security: ${labelOf(chosen)}` : 'Choose the fund'}
      triggerContent={chosen ? <Text truncate>{labelOf(chosen)}</Text> : <Text color="gray">Choose the fund</Text>}
      search={search}
      onSearchChange={setSearch}
      searchLabel="Search securities"
      searchPlaceholder="Search securities..."
      listLabel="Securities"
      options={options}
      emptyMessage={isError ? 'Couldn’t load the securities. Reload the page to try again.' : search ? 'No security matches' : 'No securities yet: add them in Investments › Data'}
    />
  );
};

export default SecurityPicker;
