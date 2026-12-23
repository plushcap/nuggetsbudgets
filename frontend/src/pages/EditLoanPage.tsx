import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import type { Loan } from '@nuggets/shared';
import { useDeleteLoanImageMutation, useLoanQuery, useUpdateLoanMutation, useUploadLoanImageMutation } from '../hooks/queries';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import LoanForm, { type LoanPicture } from '../components/loans/LoanForm';
import LoanUnavailable from '../components/loans/LoanUnavailable';
import { updateRequestOf, type LoanFormData } from '../components/loans/loanFormData';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { apiErrorMessage } from '../utils/errors';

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
      // The rest is saved, a new bill made too: say a photo's failure and go on, so nothing is saved twice.
      const photo = picture ? upload.mutateAsync({ uuid: loan.uuid, image: picture }) : picture === null ? removeImage.mutateAsync(loan.uuid) : undefined;
      await photo?.catch((error: unknown) => toast.error(apiErrorMessage(error, 'The loan was saved, but its photo wasn’t')));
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
  const query = useLoanQuery(uuid);
  if (!query.data) return <LoanUnavailable query={query} width="form" />;
  return <EditLoan key={query.data.loan.uuid} loan={query.data.loan} />;
};

export default EditLoanPage;
