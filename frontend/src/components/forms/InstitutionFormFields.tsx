import React from 'react';
import { useWatch, type UseFormReturn } from 'react-hook-form';
import { Text, TextField, TextArea } from '@radix-ui/themes';
import { fieldErrorProps } from './FieldError';
import FormSection, { FormField, fieldHintId } from '../FormSection';

/**
 * Institution form shape + defaults, co-located with the shared fields
 * component. Create and edit use the same fields, so one type serves both.
 */
export interface InstitutionFormData {
  name: string;
  /** Text; '' for none, which the pages send as null. */
  notes: string;
}

export const createDefaultInstitutionForm = (): InstitutionFormData => ({
  name: '',
  notes: '',
});

interface InstitutionFormFieldsProps {
  form: UseFormReturn<InstitutionFormData>;
  /**
   * The ledger's other institutions' names (not this one's own, on an edit). A name typed that
   * one of them already has is warned about under the field; it is not refused, since two
   * branches may share a name.
   */
  otherNames?: readonly string[];
  /** The logo field (InstitutionLogoField), between the name and the notes. */
  logo?: React.ReactNode;
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Shared field block for the add/edit institution forms: one `FormSection`, one field to a row. */
const InstitutionFormFields: React.FC<InstitutionFormFieldsProps> = ({ form, otherNames = [], logo }) => {
  const { register, control, formState: { errors } } = form;
  const name = useWatch({ control, name: 'name' }) ?? '';
  const duplicate = name.trim() ? otherNames.find((other) => sameName(other, name)) : undefined;

  return (
    <FormSection columns={1}>
      <FormField
        label="Name"
        htmlFor="name"
        required
        error={errors.name?.message}
        {...(duplicate
          ? {
              hint: (
                <Text color="amber">
                  This ledger already has an institution named {duplicate}. You can still use the name.
                </Text>
              ),
            }
          : {})}
      >
        <TextField.Root
          id="name"
          size="3"
          {...fieldErrorProps('name', errors.name, duplicate && fieldHintId('name'))}
          {...register('name')}
        />
      </FormField>

      {logo}

      <FormField label="Notes" htmlFor="notes">
        <TextArea id="notes" size="3" rows={3} {...register('notes')} />
      </FormField>
    </FormSection>
  );
};

export default InstitutionFormFields;
