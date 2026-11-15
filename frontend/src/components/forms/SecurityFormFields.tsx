import React from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { Select, TextArea, TextField } from '@radix-ui/themes';
import { SECURITY_TYPES, SECURITY_TYPE_LABELS, type SecurityType } from '@nuggets/shared';
import FormSelectRoot from './FormSelectRoot';
import { fieldErrorProps } from './FieldError';
import FormSection, { FormField, ToggleField } from '../FormSection';

/**
 * The security form (add and edit): what a member types about a security. `is_active` is
 * shown on an edit only (a new security starts active).
 */
export interface SecurityFormData {
  ticker: string;
  name: string;
  security_type: SecurityType;
  notes: string;
  is_pass_through: boolean;
  is_active: boolean;
}

export const createDefaultSecurityForm = (): SecurityFormData => ({
  ticker: '',
  name: '',
  security_type: 'stock',
  notes: '',
  is_pass_through: false,
  is_active: true,
});

interface SecurityFormFieldsProps {
  form: UseFormReturn<SecurityFormData>;
  /** Prefixes the fields' ids: `add-security`, `edit-security`. */
  idPrefix: string;
  /** Show the Active switch (an edit). */
  showActive?: boolean;
  /** Start the "More" group open: one of its switches is away from its default. */
  moreOpen?: boolean;
}

/**
 * The add and edit security forms' fields, as `FormSection`s: ticker first, then name, type
 * and notes, with the switches folded under "More".
 */
const SecurityFormFields: React.FC<SecurityFormFieldsProps> = ({ form, idPrefix, showActive = false, moreOpen = false }) => {
  const { register, control, formState: { errors } } = form;
  const tickerId = `${idPrefix}-ticker`;
  const nameId = `${idPrefix}-name`;
  const typeId = `${idPrefix}-type`;
  const notesId = `${idPrefix}-notes`;

  return (
    <>
      <FormSection>
        <FormField label="Ticker" htmlFor={tickerId} required error={errors.ticker?.message}>
          <TextField.Root
            id={tickerId}
            size="3"
            autoCapitalize="characters"
            {...register('ticker', { required: 'Ticker is required' })}
            {...fieldErrorProps(tickerId, errors.ticker)}
          />
        </FormField>
        <FormField label="Name" htmlFor={nameId} required error={errors.name?.message}>
          <TextField.Root id={nameId} size="3" {...register('name', { required: 'Name is required' })} {...fieldErrorProps(nameId, errors.name)} />
        </FormField>
        <FormField label="Type" htmlFor={typeId}>
          <Controller
            control={control}
            name="security_type"
            render={({ field }) => (
              <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                <Select.Trigger id={typeId} />
                <Select.Content>
                  {SECURITY_TYPES.map((type) => (
                    <Select.Item key={type} value={type}>
                      {SECURITY_TYPE_LABELS[type]}
                    </Select.Item>
                  ))}
                </Select.Content>
              </FormSelectRoot>
            )}
          />
        </FormField>
        <FormField label="Notes" htmlFor={notesId} span="full">
          <TextArea id={notesId} size="3" rows={3} {...register('notes')} />
        </FormField>
      </FormSection>

      <FormSection title="More (optional)" collapsible defaultOpen={moreOpen}>
        <Controller
          control={control}
          name="is_pass_through"
          render={({ field }) => (
            <ToggleField
              id={`${idPrefix}-pass-through`}
              label="Pass-through fund"
              hint="An ETF or mutual fund that is split into several weighted categories in its classification."
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          )}
        />
        {showActive && (
          <Controller
            control={control}
            name="is_active"
            render={({ field }) => (
              <ToggleField
                id={`${idPrefix}-active`}
                label="Active"
                hint="An inactive security is left out of the security pickers. It stays in the catalog, marked Inactive."
                checked={field.value}
                onCheckedChange={field.onChange}
              />
            )}
          />
        )}
      </FormSection>
    </>
  );
};

export default SecurityFormFields;
