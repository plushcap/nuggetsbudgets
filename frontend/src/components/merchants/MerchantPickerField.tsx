import React, { useId } from 'react';
import type { Merchant } from '../../services/api';
import { FormField } from '../FormSection';
import RadixMerchantSelector from '../RadixMerchantSelector';

interface MerchantPickerFieldProps {
  label: string;
  hint?: React.ReactNode;
  /** The chosen merchant's uuid, or null for none. */
  value: string | null;
  onChange: (merchant: Merchant | null) => void;
  /** The merchants on offer. */
  merchants: readonly Merchant[];
  placeholder: string;
  /** Offer "No merchant" while one is chosen. */
  clearable?: boolean;
  disabled?: boolean;
}

/**
 * A labelled, searchable choice of one of the ledger's merchants, in a dialog's form: the
 * merchant picker (which goes by name; a ledger's merchant names are unique) kept by uuid.
 */
const MerchantPickerField: React.FC<MerchantPickerFieldProps> = ({ label, hint, value, onChange, merchants, placeholder, clearable = false, disabled = false }) => {
  const id = useId();
  const labelId = `${id}-label`;
  const chosen = merchants.find((merchant) => merchant.uuid === value);
  return (
    <FormField label={label} htmlFor={id} labelId={labelId} hint={hint}>
      <RadixMerchantSelector
        id={id}
        aria-labelledby={labelId}
        value={chosen?.name ?? ''}
        onChange={() => undefined}
        onSelectMerchant={(picked) => onChange(picked ? (merchants.find((merchant) => merchant.uuid === picked.uuid) ?? null) : null)}
        merchants={merchants as Merchant[]}
        placeholder={placeholder}
        clearable={clearable}
        disabled={disabled}
      />
    </FormField>
  );
};

export default MerchantPickerField;
