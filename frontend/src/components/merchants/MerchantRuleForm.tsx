import React from 'react';
import { Controller, useWatch, type UseFormReturn } from 'react-hook-form';
import { Button, Dialog, Flex, Select, TextField } from '@radix-ui/themes';
import type { MerchantRuleFormData } from '../../types/forms';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import FormActions from '../FormActions';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import { MERCHANT_RULE_METHOD_DESCRIPTIONS } from './merchantFields';

/** The methods, as the dialog's picker names them. */
const METHOD_CHOICES: Readonly<Record<MerchantRuleFormData['method'], string>> = {
  exact: 'Exact match',
  contains: 'Contains text',
  starts_with: 'Starts with',
  ends_with: 'Ends with',
  regex: 'Regular expression',
};

interface MerchantRuleFormProps {
  /** Whether the dialog is showing. */
  open: boolean;
  form: UseFormReturn<MerchantRuleFormData>;
  /** Whether it edits a rule (rather than adding one). */
  editing: boolean;
  /** Saves the rule, once the form's values pass the schema. */
  onSave: () => Promise<void>;
  onClose: () => void;
  saving: boolean;
}

/** The merchant rules page's dialog for a new rule or the one being edited. */
const MerchantRuleForm: React.FC<MerchantRuleFormProps> = ({ open, form, editing, onSave, onClose, saving }) => {
  const { register, handleSubmit, control, formState: { errors } } = form;
  const method = useWatch({ control, name: 'method' });

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>{editing ? 'Edit rule' : 'Add rule'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Imported transactions whose bank description matches are given this merchant.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(onSave)(event)} noValidate>
          <Flex direction="column" gap="5">
            <FormSection>
              <FormField label="Matching method" htmlFor="merchant-rule-method" hint={MERCHANT_RULE_METHOD_DESCRIPTIONS[method]}>
                <Controller
                  control={control}
                  name="method"
                  render={({ field }) => (
                    <FormSelectRoot value={field.value} onValueChange={field.onChange} size="3">
                      <Select.Trigger id="merchant-rule-method" {...fieldErrorProps('merchant-rule-method', undefined, fieldHintId('merchant-rule-method'))} />
                      <Select.Content>
                        {Object.entries(METHOD_CHOICES).map(([value, label]) => (
                          <Select.Item key={value} value={value}>
                            {label}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </FormSelectRoot>
                  )}
                />
              </FormField>
              <FormField label="Matching text" htmlFor="merchant-rule-text" error={errors.matching_text?.message ?? null}>
                <TextField.Root
                  id="merchant-rule-text"
                  {...register('matching_text')}
                  placeholder="Enter text to match"
                  size="3"
                  {...fieldErrorProps('merchant-rule-text', errors.matching_text)}
                />
              </FormField>
            </FormSection>
            <FormActions>
              <Button type="button" variant="soft" color="gray" onClick={onClose} size="3">
                Cancel
              </Button>
              <Button type="submit" disabled={saving} loading={saving} size="3">
                {editing ? 'Save changes' : 'Add rule'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default MerchantRuleForm;
