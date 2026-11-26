import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { merchantCreateSchema } from '@nuggets/shared';
import { useMerchantQuery, useUpdateMerchantMutation } from '../hooks/queries';
import { useMerchantImageUpload } from '../hooks/useMerchantImageUpload';
import { useSeededState } from '../hooks/useSeededState';
import { useBreadcrumb } from '../components/shell/pageChrome';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import EmptyState from '../components/EmptyState';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import MerchantFormFields, { type MerchantFormData, createDefaultMerchantForm } from '../components/forms/MerchantFormFields';
import MerchantImageField from '../components/merchants/MerchantImageField';
import { merchantFields, merchantFormValues, merchantPaths } from '../components/merchants/merchantFields';
import TagRulesCard from '../components/tagRules/TagRulesCard';
import { tagRulePaths } from '../components/tagRules/tagRulePaths';
import { errorMessage } from '../utils/errors';

/** Where the page was opened from, when the list said so (its page, order and view): a path of the merchant pages. */
const returnPath = (state: unknown): string | null => {
  const path = (state as { returnTo?: unknown } | null)?.returnTo;
  return typeof path === 'string' && path.startsWith(merchantPaths.list) ? path : null;
};

/** A merchant's details and image, seeded from the merchant once it loads, and the tag rules that name it. */
const EditMerchantPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const cameFrom = returnPath(useLocation().state);
  const [saving, setSaving] = useState(false);
  const image = useMerchantImageUpload();
  const { data: merchant = null, isLoading: loading, isError } = useMerchantQuery(uuid);
  const updateMerchantMutation = useUpdateMerchantMutation();

  // The merchant's image once it loads, again when it changes.
  const [currentImageUrl, setCurrentImageUrl] = useSeededState<string | null>(
    (current) => (merchant ? merchant.merchant_image || null : (current ?? null)),
    [merchant],
  );

  const form = useForm<MerchantFormData>({
    defaultValues: createDefaultMerchantForm(),
    resolver: zodResolver(merchantCreateSchema) as never,
  });
  const { handleSubmit, reset, getValues } = form;

  // Seed the form from the merchant once it loads.
  useEffect(() => {
    if (merchant) reset(merchantFormValues(merchant));
  }, [merchant, reset]);

  // Back to the list if the merchant can't be loaded.
  useEffect(() => {
    if (isError) {
      toast.error('Failed to load merchant');
      navigate(merchantPaths.list);
    }
  }, [isError, navigate]);

  const onSubmit = async () => {
    if (!merchant) return;
    try {
      setSaving(true);
      await updateMerchantMutation.mutateAsync({ uuid: merchant.uuid, data: merchantFields(getValues(), 'clear') });
      await image.uploadFor(merchant, 'Merchant updated but image upload failed');
      toast.success('Merchant updated successfully');
      navigate(cameFrom ?? merchantPaths.list);
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to update merchant'));
    } finally {
      setSaving(false);
    }
  };

  // Under the merchant in the header's breadcrumb: … / Merchants / <merchant> / Edit.
  useBreadcrumb(merchant ? [{ label: merchant.name, to: merchantPaths.view(merchant) }] : [], 'Edit');

  if (loading) {
    return (
      <PageContainer width="form">
        <PageLoader label="Loading merchant" />
      </PageContainer>
    );
  }

  if (!merchant) {
    return (
      <PageContainer width="form">
        <EmptyState
          level={2}
          title="Merchant not found"
          description="It may have been deleted or merged into another merchant."
          action={
            <Button variant="soft" color="gray" asChild>
              <Link to={merchantPaths.list}>Return to merchants</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  // Back and Cancel: the list as it was when it opened this page, else the merchant's own page.
  const back = cameFrom ?? merchantPaths.view(merchant);

  return (
    <PageContainer width="form">
      <SettingsPageHeader eyebrow="Settings · Merchants" title={`Edit ${merchant.name}`} backPath={back} />

      <PageStack>
        <FormCard onSubmit={handleSubmit(onSubmit)}>
          <MerchantFormFields
            form={form}
            moreOpen={Boolean(merchant.merchant_accountid || merchant.notes)}
            imageSlot={(
              <MerchantImageField
                upload={image}
                currentImageUrl={currentImageUrl}
                onCurrentImageError={() => setCurrentImageUrl(null)}
              />
            )}
          />
          <FormActions>
            <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(back)}>
              Cancel
            </Button>
            <Button size="3" type="submit" disabled={saving} loading={saving}>
              Save
            </Button>
          </FormActions>
        </FormCard>

        <TagRulesCard filter={{ merchant_uuid: merchant.uuid }} what="merchant" addPath={tagRulePaths.addFor({ merchant: merchant.uuid })} />
      </PageStack>
    </PageContainer>
  );
};

export default EditMerchantPage;
