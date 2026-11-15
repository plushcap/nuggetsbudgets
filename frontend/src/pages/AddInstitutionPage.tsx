import React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { institutionCreateSchema } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { errorMessage } from '../utils/errors';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { Button } from '@radix-ui/themes';
import { useCreateInstitutionMutation, useInstitutionsQuery } from '../hooks/queries/referenceData';
import SettingsPageHeader from '../components/SettingsPageHeader';
import { eyebrowText } from '../components/Eyebrow';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import InstitutionFormFields, { type InstitutionFormData, createDefaultInstitutionForm } from '../components/forms/InstitutionFormFields';
import PageContainer from '../components/PageContainer';
import { EMPTY_LIST } from '../utils/emptyList';

const LIST_PATH = '/settings/institutions';

const AddInstitutionPage: React.FC = () => {
  const navigate = useNavigate();
  const createInstitutionMutation = useCreateInstitutionMutation();
  const loading = createInstitutionMutation.isPending;
  // For the duplicate-name warning only: the form doesn't wait for it.
  const { data: institutions = EMPTY_LIST } = useInstitutionsQuery({ meta: { suppressErrorToast: true } });

  const form = useForm<InstitutionFormData>({
    defaultValues: createDefaultInstitutionForm(),
    resolver: zodResolver(institutionCreateSchema) as never,
  });
  const { handleSubmit } = form;

  const onSubmit = async (data: InstitutionFormData) => {
    try {
      const notes = data.notes?.trim();
      await createInstitutionMutation.mutateAsync({
        name: data.name.trim(),
        // Empty notes are left out.
        ...(notes ? { notes } : {}),
      });

      toast.success('Institution created successfully');
      navigate(LIST_PATH);
    } catch (error) {
      logger.error({ err: error }, 'Failed to create institution');
      toast.error(errorMessage(error, 'Failed to create institution'));
    }
  };

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow={eyebrowText('Settings', 'Institutions')}
        title="Add institution"
        backPath={LIST_PATH}
      />

      <FormCard onSubmit={handleSubmit(onSubmit)}>
        <InstitutionFormFields form={form} otherNames={institutions.map((institution) => institution.name)} />
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(LIST_PATH)}>
            Cancel
          </Button>
          <Button size="3" type="submit" loading={loading}>
            Add
          </Button>
        </FormActions>
      </FormCard>
    </PageContainer>
  );
};

export default AddInstitutionPage;
