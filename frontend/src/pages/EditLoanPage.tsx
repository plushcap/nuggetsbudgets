import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import type { Loan } from '@nuggets/shared';
import { useDeleteLoanImageMutation, useLoanQuery, useUpdateLoanMutation, useUploadLoanImageMutation } from '../hooks/queries';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import LoanForm, { type LoanPicture } from '../components/loans/LoanForm';
import LoanNotFound from '../components/loans/LoanNotFound';
import { updateRequestOf, type LoanFormData } from '../components/loans/loanFormData';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { apiErrorMessage, errorStatus } from '../utils/errors';

const EditLoan: React.FC<{ loan: Loan }> = ({ loan }) => {
  const navigate = useNavigate();
  const update = useUpdateLoanMutation();
  const upload = useUploadLoanImageMutation();
  const removeImage = useDeleteLoanImageMutation();
  const page = `/loans/${loan.uuid}`;
  useBreadcrumb([{ label: loan.name, to: page }], 'Edit');

  const save = async (values: LoanFormData, picture: LoanPicture, today: string) => {
    try {
      await update.mutateAsync({ uuid: loan.uuid, data: updateRequestOf(values, today) });
      if (picture) await upload.mutateAsync({ uuid: loan.uuid, image: picture });
      else if (picture === null) await removeImage.mutateAsync(loan.uuid);
      toast.success('Loan saved');
      navigate(page);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the loan'));
    }
  };

  return (
    <PageContainer width="form">
      <PageHeader eyebrow="Planning · Loan" title={`Edit ${loan.name}`} backPath={page} backLabel="Back to the loan" />
      <LoanForm loan={loan} saving={update.isPending || upload.isPending || removeImage.isPending} onSave={(...form) => void save(...form)} onCancel={() => navigate(page)} />
    </PageContainer>
  );
};

const EditLoanPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const { data, isLoading, isError, error, refetch, isFetching } = useLoanQuery(uuid);
  if (isLoading) {
    return (
      <PageContainer width="form">
        <PageLoader label="Loading loan…" />
      </PageContainer>
    );
  }
  if (data) return <EditLoan key={data.loan.uuid} loan={data.loan} />;
  if (isError && errorStatus(error) !== 404) {
    return (
      <LoadError
        title="This loan didn’t load"
        message="The server couldn’t be reached, or the loan couldn’t be read. Try again in a moment."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <PageContainer width="form">
      <LoanNotFound />
    </PageContainer>
  );
};

export default EditLoanPage;
