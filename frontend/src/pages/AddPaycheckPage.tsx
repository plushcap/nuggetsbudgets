import React, { useMemo } from 'react';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PaycheckForm from '../components/paychecks/PaycheckForm';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { createDefaultPaycheckForm } from '../types/forms';

/** Add a paycheck: /paychecks/new. */
const AddPaycheckPage: React.FC = () => {
  const initial = useMemo(() => createDefaultPaycheckForm(), []);
  useBreadcrumb([], 'Add');
  return (
    <PageContainer width="editor">
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Paychecks')}
        title="Add paycheck"
        subtitle="A paystub as it is printed: gross pay, each tax and deduction, and net pay. The lines must add up to both."
        backPath="/paychecks"
        backLabel="Back to paychecks"
      />
      <PaycheckForm initial={initial} cancelPath="/paychecks" />
    </PageContainer>
  );
};

export default AddPaycheckPage;
