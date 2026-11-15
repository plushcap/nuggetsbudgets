import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { merchantCreateSchema } from '@nuggets/shared';
import type { Tag } from '../services/api';
import { useCreateMerchantMutation, useTagsQuery } from '../hooks/queries';
import { useMerchantImageUpload } from '../hooks/useMerchantImageUpload';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer from '../components/PageContainer';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import MerchantFormFields, { type MerchantFormData, createDefaultMerchantForm } from '../components/forms/MerchantFormFields';
import MerchantImageField from '../components/merchants/MerchantImageField';
import { merchantFields, merchantPaths } from '../components/merchants/merchantFields';
import { EMPTY_LIST } from '../utils/emptyList';
import { errorMessage } from '../utils/errors';

/** A new merchant: its logo (uploaded once the merchant is saved), details, auto-tag and instructions. */
const AddMerchantPage: React.FC = () => {
  const navigate = useNavigate();
  const [autoTag, setAutoTag] = useState<Tag | null>(null);
  const [saving, setSaving] = useState(false);
  const image = useMerchantImageUpload();
  const createMerchantMutation = useCreateMerchantMutation();
  const { data: tags = EMPTY_LIST } = useTagsQuery();

  const form = useForm<MerchantFormData>({
    defaultValues: createDefaultMerchantForm(),
    resolver: zodResolver(merchantCreateSchema) as never,
  });
  const { handleSubmit, getValues } = form;

  const onSubmit = async () => {
    try {
      setSaving(true);
      const merchant = await createMerchantMutation.mutateAsync(merchantFields(getValues(), autoTag?.id ?? null, 'omit'));
      await image.uploadFor(merchant, 'Merchant created but image upload failed');
      toast.success('Merchant created successfully');
      navigate(merchantPaths.list);
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to create merchant'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer width="form">
      <SettingsPageHeader eyebrow="Settings · Merchants" title="Add merchant" backPath={merchantPaths.list} />

      <FormCard onSubmit={handleSubmit(onSubmit)}>
        <MerchantFormFields
          form={form}
          tags={tags}
          autoTag={autoTag}
          onAutoTagChange={setAutoTag}
          imageSlot={<MerchantImageField upload={image} />}
        />
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(merchantPaths.list)}>
            Cancel
          </Button>
          <Button size="3" type="submit" disabled={saving} loading={saving}>
            Add merchant
          </Button>
        </FormActions>
      </FormCard>
    </PageContainer>
  );
};

export default AddMerchantPage;
