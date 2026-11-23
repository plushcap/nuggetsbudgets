import React from 'react';
import { Box, Select, Text } from '@radix-ui/themes';
import { FieldCaption, FieldStatus, ReadOnlyValue, type FieldSaveStatus } from './TransactionFieldParts';

export interface SelectFieldOption {
  value: string;
  label: string;
}

interface TransactionSelectFieldProps {
  /** The select's id, which its caption names while it is edited. */
  id: string;
  label: string;
  editing: boolean;
  status: FieldSaveStatus;
  value: string;
  options: readonly SelectFieldOption[];
  /**
   * Show a value that isn't among the options, not a blank: by its label when `labels` names
   * it (Income, left out on a liability account), else as "<value> (legacy value)": a row may
   * keep a type or status from before today's lists, and saves it back.
   */
  keepUnlistedValue?: boolean;
  /** The list's labels, for a value outside the options (keepUnlistedValue). */
  labels?: Readonly<Record<string, string>> | undefined;
  placeholder?: string;
  onChange: (value: string) => void;
  /** What the field shows while it isn't edited. */
  display: React.ReactNode;
  /** A line under the select while it is edited, which the select is described by. */
  hint?: string | undefined;
}

/** One of the transaction's fields that is picked from a list (type, status, period, …). */
export const TransactionSelectField: React.FC<TransactionSelectFieldProps> = ({
  id,
  label,
  editing,
  status,
  value,
  options,
  keepUnlistedValue = false,
  labels = {},
  placeholder,
  onChange,
  display,
  hint,
}) => {
  const unlisted = keepUnlistedValue && value !== '' && !options.some((option) => option.value === value);
  // The list's own label (not one an object inherits, like `constructor`).
  const unlistedLabel = Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : `${value} (legacy value)`;
  return (
    <Box>
      <FieldCaption htmlFor={editing ? id : undefined}>
        {label}
        <FieldStatus {...status} />
      </FieldCaption>
      {editing ? (
        <Select.Root value={value} onValueChange={onChange} size="3">
          <Select.Trigger
            id={id}
            variant="surface"
            className="w-full"
            {...(placeholder === undefined ? {} : { placeholder })}
            {...(hint === undefined ? {} : { 'aria-describedby': `${id}-hint` })}
          />
          <Select.Content>
            {options.map((option) => (
              <Select.Item key={option.value} value={option.value}>
                {option.label}
              </Select.Item>
            ))}
            {unlisted && <Select.Item value={value}>{unlistedLabel}</Select.Item>}
          </Select.Content>
        </Select.Root>
      ) : (
        <ReadOnlyValue>{display}</ReadOnlyValue>
      )}
      {editing && hint !== undefined && (
        <Text as="p" id={`${id}-hint`} color="gray" mt="1" className="note-text">
          {hint}
        </Text>
      )}
    </Box>
  );
};
