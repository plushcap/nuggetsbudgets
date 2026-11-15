import React, { useId } from 'react';
import { type UseFormReturn } from 'react-hook-form';
import { TextField, TextArea } from '@radix-ui/themes';
import type { Tag } from '../../services/api';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import SingleTagSelector from '../SingleTagSelector';
import { fieldErrorProps } from './FieldError';

/**
 * Merchant form shape + defaults, co-located with the shared fields component.
 * Create and edit share the same fields including the transaction auto-tag —
 * the add page sends it in the create payload, the edit page persists it on
 * save. Each page supplies the logo field through `imageSlot`.
 */
export interface MerchantFormData {
  name: string;
  merchant_website?: string;
  merchant_accountid?: string;
  notes?: string;
  instructions?: string;
  // Held on the form for parity; the actual upload is managed per page.
  merchant_image?: File | string | null;
}

export const createDefaultMerchantForm = (): MerchantFormData => ({
  name: '',
  merchant_website: '',
  merchant_accountid: '',
  notes: '',
  instructions: '',
  merchant_image: null,
});

interface MerchantFormFieldsProps {
  form: UseFormReturn<MerchantFormData>;
  tags: Tag[];
  autoTag: Tag | null;
  onAutoTagChange: (tag: Tag | null) => void;
  /** The page's logo field (MerchantImageField), which comes first. */
  imageSlot?: React.ReactNode;
  /**
   * Whether "More" starts open: when the merchant already has an account id or notes. Read once,
   * as the form mounts, so the edit page passes it from the merchant rather than the form.
   */
  moreOpen?: boolean;
}

/**
 * The add and edit merchant forms' fields, as the groups of an entry form (`FormSection`s): the
 * logo, name and website, the auto-tag and the agent's instructions, then the rarely used
 * account id and notes folded under "More". The page supplies the card and the buttons.
 */
const MerchantFormFields: React.FC<MerchantFormFieldsProps> = ({
  form,
  tags,
  autoTag,
  onAutoTagChange,
  imageSlot,
  moreOpen = false,
}) => {
  const fieldId = useId();
  const { register, formState: { errors } } = form;
  const id = (name: string) => `${fieldId}-${name}`;

  return (
    <>
      <FormSection>
        {imageSlot}

        <FormField label="Name" htmlFor={id('name')} required error={errors.name?.message}>
          <TextField.Root
            id={id('name')}
            size="3"
            maxLength={255}
            autoComplete="off"
            {...register('name')}
            {...fieldErrorProps(id('name'), errors.name)}
          />
        </FormField>

        <FormField label="Website" htmlFor={id('website')} error={errors.merchant_website?.message}>
          <TextField.Root
            id={id('website')}
            size="3"
            inputMode="url"
            placeholder="https://"
            {...register('merchant_website')}
            {...fieldErrorProps(id('website'), errors.merchant_website)}
          />
        </FormField>

        <FormField
          label="Auto-tag"
          htmlFor={id('auto-tag')}
          labelId={id('auto-tag-label')}
          hint="Added to every transaction from this merchant. It overrides a budget item’s auto-tag."
        >
          <SingleTagSelector
            aria-labelledby={id('auto-tag-label')}
            aria-describedby={fieldHintId(id('auto-tag'))}
            selectedTag={autoTag}
            onChange={onAutoTagChange}
            tags={tags}
            placeholder="None"
          />
        </FormField>

        <FormField
          label="AI instructions"
          htmlFor={id('instructions')}
          span="full"
          hint="Read by your Nuggets agent when it files or questions transactions here."
        >
          <TextArea
            id={id('instructions')}
            size="3"
            rows={3}
            placeholder="Tell the agent how to treat this (optional)"
            {...register('instructions')}
            {...fieldErrorProps(id('instructions'), undefined, fieldHintId(id('instructions')))}
          />
        </FormField>
      </FormSection>

      <FormSection title="More (optional)" collapsible defaultOpen={moreOpen}>
        <FormField label="Account ID" htmlFor={id('account-id')} hint="Your account or member number with this merchant.">
          <TextField.Root
            id={id('account-id')}
            size="3"
            maxLength={100}
            autoComplete="off"
            {...register('merchant_accountid')}
            {...fieldErrorProps(id('account-id'), undefined, fieldHintId(id('account-id')))}
          />
        </FormField>

        <FormField label="Notes" htmlFor={id('notes')} span="full">
          <TextArea id={id('notes')} size="3" rows={3} {...register('notes')} />
        </FormField>
      </FormSection>
    </>
  );
};

export default MerchantFormFields;
