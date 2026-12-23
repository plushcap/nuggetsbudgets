import React from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useCreateLoanMutation, useUploadLoanImageMutation } from '../hooks/queries';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import LoanForm, { type LoanPicture } from '../components/loans/LoanForm';
import { createRequestOf, type LoanFormData } from '../components/loans/loanFormData';
import { apiErrorMessage } from '../utils/errors';

const AddLoanPage: React.FC = () => {
  const navigate = useNavigate();
  const create = useCreateLoanMutation();
  const upload = useUploadLoanImageMutation();

  const save = async (values: LoanFormData, picture: LoanPicture, today: string) => {
    try {
      const loan = await create.mutateAsync(createRequestOf(values, today));
      if (picture) {
        // The loan is there without its picture: say so, and go on.
        await upload.mutateAsync({ uuid: loan.uuid, image: picture }).catch((error: unknown) => toast.error(apiErrorMessage(error, 'The loan was added, but its photo didn’t upload')));
      }
      toast.success(`${loan.name} added`);
      navigate(`/loans/${loan.uuid}`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t add the loan'));
    }
  };

  return (
    <PageContainer width="form">
      <PageHeader eyebrow="Planning · Loans" title="New loan" subtitle="A loan has an account for what is owed, and a bill that pays it." backPath="/loans" backLabel="Back to loans" />
      <LoanForm saving={create.isPending || upload.isPending} onSave={(...form) => void save(...form)} onCancel={() => navigate('/loans')} />
    </PageContainer>
  );
};

export default AddLoanPage;
