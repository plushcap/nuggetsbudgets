import React, { useState } from 'react';
import { usePaycheckCategoriesQuery } from '../hooks/queries';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import PaycheckForm from '../components/paychecks/PaycheckForm';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { createDefaultPaycheckForm, type PaycheckFormData } from '../types/forms';
import { startingCategories } from '../utils/paychecks';

/**
 * Add a paycheck: /paychecks/new. The form starts with a line item under the ledger's regular pay
 * and one under its income tax, so it waits for the category tree (or its failure, which the
 * form says) before it starts; its first values are kept once taken.
 */
const AddPaycheckPage: React.FC = () => {
  const categoriesQuery = usePaycheckCategoriesQuery();
  const [initial, setInitial] = useState<PaycheckFormData | null>(null);
  const ready = categoriesQuery.data !== undefined || categoriesQuery.isError;
  // The form takes its first values once: a refetch of the tree afterwards doesn't start it over.
  if (initial === null && ready) setInitial(createDefaultPaycheckForm(startingCategories(categoriesQuery.data)));
  useBreadcrumb([], 'Add');
  return (
    <PageContainer width="editor">
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Paychecks')}
        title="Add paycheck"
        subtitle="A paystub as it is printed: gross pay, each tax and deduction, and net pay. The line items must add up to both."
        backPath="/paychecks"
        backLabel="Back to paychecks"
      />
      {initial ? <PaycheckForm initial={initial} cancelPath="/paychecks" /> : <PageLoader label="Loading the form…" />}
    </PageContainer>
  );
};

export default AddPaycheckPage;
