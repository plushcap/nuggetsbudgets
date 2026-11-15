import React from 'react';
import { useForm, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { withUnreadableAmounts } from '../components/forms/optionalAmount';
import { accountCreateSchema } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { useInstitutionsQuery, useCreateAccountWithImageMutation } from '../hooks/queries';
import { Button } from '@radix-ui/themes';
import PageHeader from '../components/PageHeader';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import AccountFormFields, { ACCOUNT_FIELD_LABELS, type AccountFormData, createDefaultAccountForm } from '../components/forms/AccountFormFields';
import AccountImageField, { useAccountImage } from '../components/forms/AccountImageField';
import PageContainer from '../components/PageContainer';
import { EMPTY_LIST } from '../utils/emptyList';

const AddAccountPage: React.FC = () => {
  const navigate = useNavigate();

  const { data: institutions = EMPTY_LIST, isLoading: loadingInstitutions } = useInstitutionsQuery();
  const createAccountMutation = useCreateAccountWithImageMutation();
  const isSubmitting = createAccountMutation.isPending;

  // react-hook-form drives form state + validation (shared accountCreateSchema).
  // The form shape carries UI-only fields (close_account, image, etc.) beyond
  // the API schema; the resolver validates the schema-relevant fields and we
  // read the full values via getValues() on submit.
  const form = useForm<AccountFormData>({
    defaultValues: createDefaultAccountForm(),
    resolver: withUnreadableAmounts(zodResolver(accountCreateSchema)) as never,
  });
  const { handleSubmit, getValues } = form;

  // The photo is a File, kept outside react-hook-form.
  const image = useAccountImage();

  // Surface validation failures so a blocked submit isn't silent (no onSubmit, no
  // toast). Mirrors EditAccountPage.
  const onInvalid = (formErrors: FieldErrors<AccountFormData>) => {
    const invalid = Object.keys(formErrors)
      .map((key) => ACCOUNT_FIELD_LABELS[key as keyof AccountFormData] || key)
      .join(', ');
    // Log only field→message; the raw RHF error objects carry DOM/fiber refs.
    const messages = Object.fromEntries(
      Object.entries(formErrors).map(([key, e]) => [key, (e as { message?: string })?.message])
    );
    logger.warn({ invalidFields: messages }, 'Account create blocked by validation');
    toast.error(invalid ? `Please fix: ${invalid}` : 'Please fix the highlighted fields before saving.');
  };

  const onSubmit = handleSubmit(async () => {
    try {
      // Use the full form values (RHF tracks every registered field, including
      // the UI-only ones the API schema doesn't model).
      const formData = getValues();
      const formDataToSend = new FormData();

      formDataToSend.append('name', formData.name);
      formDataToSend.append('type', formData.type);
      formDataToSend.append('account_type', formData.account_type);
      formDataToSend.append('account_group', formData.account_group);
      formDataToSend.append('initial_balance', (formData.initial_balance ?? 0).toString());
      if (formData.notes) {
        formDataToSend.append('notes', formData.notes);
      }
      if (formData.instructions) {
        formDataToSend.append('instructions', formData.instructions);
      }
      formDataToSend.append('icon', formData.icon);
      if (formData.subtype) {
        formDataToSend.append('subtype', formData.subtype);
      }
      if (formData.custom_sort !== null && formData.custom_sort !== undefined) {
        formDataToSend.append('custom_sort', formData.custom_sort.toString());
      }
      formDataToSend.append('is_active', (!formData.close_account).toString());
      formDataToSend.append('hide_transactions', formData.hide_transactions.toString());
      formDataToSend.append('hide_account', formData.hide_account.toString());
      formDataToSend.append('exclude_account_balance', formData.exclude_account_balance.toString());
      formDataToSend.append('is_envelope_account', formData.is_envelope_account.toString());
      formDataToSend.append('require_zero_balance', formData.require_zero_balance.toString());

      if (formData.institution_id) {
        formDataToSend.append('institution_id', formData.institution_id.toString());
      }
      if (formData.account_number) {
        formDataToSend.append('account_number', formData.account_number);
      }
      if (formData.routing_number) {
        formDataToSend.append('routing_number', formData.routing_number);
      }

      if (image.file) {
        formDataToSend.append('account_image', image.file);
      }

      const created = await createAccountMutation.mutateAsync(formDataToSend);

      toast.success('Account created');
      // On to the new account's own page, which offers the next step (linking it to a bank
      // account) to someone who can take it.
      navigate(`/accounts/${created.uuid}`, { state: { created: true } });
    } catch (error) {
      logger.error({ err: error }, 'Failed to create account');
      toast.error('Failed to create account. Please try again.');
    }
  }, onInvalid);

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow="Ledger · Accounts"
        title="Add account"
        subtitle="A bank, card, loan or investment account."
        backPath="/accounts"
        backLabel="Back to accounts"
      />

      <FormCard onSubmit={onSubmit}>
        <AccountFormFields
          form={form}
          mode="add"
          institutions={institutions}
          loadingInstitutions={loadingInstitutions}
          imageSlot={<AccountImageField image={image} />}
        />
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate('/accounts')}>
            Cancel
          </Button>
          <Button size="3" type="submit" disabled={isSubmitting} loading={isSubmitting}>
            Create account
          </Button>
        </FormActions>
      </FormCard>
    </PageContainer>
  );
};

export default AddAccountPage;
