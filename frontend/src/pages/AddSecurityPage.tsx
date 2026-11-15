import React from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import SecurityFormFields, { type SecurityFormData, createDefaultSecurityForm } from '../components/forms/SecurityFormFields';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { useCreateSecurityMutation } from '../hooks/queries/investments';
import { logger } from '../utils/logger';
import { apiErrorMessage, errorCode } from '../utils/errors';
import PageContainer from '../components/PageContainer';

const LIST_PATH = '/investments/securities';
const TRAIL = [{ label: 'Securities', to: LIST_PATH }];

const AddSecurityPage: React.FC = () => {
  const navigate = useNavigate();
  const createMutation = useCreateSecurityMutation();
  const form = useForm<SecurityFormData>({ defaultValues: createDefaultSecurityForm() });
  const { handleSubmit, setError, formState: { isSubmitting } } = form;
  useBreadcrumb(TRAIL);

  const onSubmit = async (data: SecurityFormData) => {
    try {
      await createMutation.mutateAsync({
        ticker: data.ticker,
        name: data.name,
        security_type: data.security_type,
        is_pass_through: data.is_pass_through,
        notes: data.notes.trim() || null,
        currency: 'USD',
        is_active: true,
        is_custom: false,
        track_underlying_holdings: false,
      });
      toast.success('Security created');
      navigate(LIST_PATH);
    } catch (err) {
      logger.error({ err }, 'Failed to create security');
      const message = apiErrorMessage(err, 'Failed to create security');
      // A ticker the ledger already has is said beside the ticker, where it is fixed.
      if (errorCode(err) === 'SECURITY_EXISTS') setError('ticker', { message }, { shouldFocus: true });
      else toast.error(message);
    }
  };

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow={eyebrowText('Investments', 'Securities')}
        title="Add security"
        subtitle="Its classification (asset class, sector, …) is set once it is created."
        backPath={LIST_PATH}
        backLabel="Back to securities"
      />
      <FormCard onSubmit={handleSubmit(onSubmit)}>
        <SecurityFormFields form={form} idPrefix="add-security" />
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(LIST_PATH)}>
            Cancel
          </Button>
          <Button size="3" type="submit" loading={isSubmitting}>
            Add security
          </Button>
        </FormActions>
      </FormCard>
    </PageContainer>
  );
};

export default AddSecurityPage;
