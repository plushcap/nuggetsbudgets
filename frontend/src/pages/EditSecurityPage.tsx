import React, { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import FundCompositionEditor from '../components/FundCompositionEditor';
import SecurityFormFields, { type SecurityFormData, createDefaultSecurityForm } from '../components/forms/SecurityFormFields';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { useSecurityQuery, useUpdateSecurityMutation } from '../hooks/queries/investments';
import { logger } from '../utils/logger';
import type { SecurityType } from '@nuggets/shared';
import { apiErrorMessage, errorCode, errorStatus } from '../utils/errors';
import PageContainer, { PageStack } from '../components/PageContainer';

const LIST_PATH = '/investments/securities';
const TRAIL = [{ label: 'Securities', to: LIST_PATH }];
const EYEBROW = eyebrowText('Investments', 'Securities');

const EditSecurityPage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const { data: security, isLoading, isError, error, refetch, isRefetching } = useSecurityQuery(uuid);
  const updateMutation = useUpdateSecurityMutation();
  const form = useForm<SecurityFormData>({ defaultValues: createDefaultSecurityForm() });
  const { handleSubmit, reset, setError, formState: { isSubmitting } } = form;
  useBreadcrumb(TRAIL);

  useEffect(() => {
    if (security) {
      reset({
        ticker: security.ticker,
        name: security.name,
        security_type: security.security_type as SecurityType,
        notes: security.notes ?? '',
        is_pass_through: security.is_pass_through,
        is_active: security.is_active,
      });
    }
  }, [security, reset]);

  const onSubmit = async (data: SecurityFormData) => {
    if (!uuid) return;
    try {
      await updateMutation.mutateAsync({ uuid, data: { ...data, notes: data.notes.trim() || null } });
      toast.success('Security updated');
      navigate(LIST_PATH);
    } catch (err) {
      logger.error({ err }, 'Failed to update security');
      const message = apiErrorMessage(err, 'Failed to update security');
      // A ticker another security has is said beside the ticker, where it is fixed.
      if (errorCode(err) === 'SECURITY_EXISTS') setError('ticker', { message }, { shouldFocus: true });
      else toast.error(message);
    }
  };

  const header = (title: string) => <PageHeader eyebrow={EYEBROW} title={title} backPath={LIST_PATH} backLabel="Back to securities" />;

  if (isLoading) {
    return (
      <PageContainer width="form">
        {header('Edit security')}
        <PageLoader label="Loading security" />
      </PageContainer>
    );
  }

  if (isError && ![400, 404].includes(errorStatus(error) ?? 0)) {
    return (
      <PageContainer width="form">
        <LoadError
          title="The security didn't load"
          message="The server couldn't be reached, or it failed. The security is unchanged."
          error={error}
          onRetry={() => void refetch()}
          retrying={isRefetching}
        />
      </PageContainer>
    );
  }

  if (!uuid || !security) {
    return (
      <PageContainer width="form">
        {header('Edit security')}
        <EmptyState
          title="Security not found"
          description="It may have been deleted, or the address is for another ledger."
          action={
            <Button asChild>
              <RouterLink to={LIST_PATH}>Back to securities</RouterLink>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="form">
      {header(`Edit ${security.ticker}`)}
      <PageStack>
        <FormCard onSubmit={handleSubmit(onSubmit)}>
          <SecurityFormFields
            form={form}
            idPrefix="edit-security"
            showActive
            // Open when a switch is away from its default, so what is set is seen.
            moreOpen={security.is_pass_through || !security.is_active}
          />
          <FormActions>
            <Button size="3" type="submit" loading={isSubmitting}>
              Save
            </Button>
          </FormActions>
        </FormCard>

        <FundCompositionEditor securityUuid={uuid} isPassThrough={security.is_pass_through} securityType={security.security_type} />
      </PageStack>
    </PageContainer>
  );
};

export default EditSecurityPage;
