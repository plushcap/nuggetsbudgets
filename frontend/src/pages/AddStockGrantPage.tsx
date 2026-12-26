import React from 'react';
import { useStockGrantsQuery } from '../hooks/queries';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import StockGrantForm from '../components/stockGrants/StockGrantForm';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { createDefaultStockGrantForm } from '../types/forms';

/**
 * Add a stock grant: /paychecks/stock-grants/new, starting from the person, employer and stock of
 * the newest grant (the next one is most likely theirs too). Its documents are attached on its page
 * once it is saved.
 */
const AddStockGrantPage: React.FC = () => {
  // Only for the starting choices: the form works without them.
  const query = useStockGrantsQuery({ meta: { suppressErrorToast: true } });
  useBreadcrumb([{ label: 'Stock grants', to: '/paychecks/stock-grants' }], 'Add');
  const last = query.data?.grants[0];
  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Stock grants')}
        title="Add stock grant"
        subtitle="From the grant’s agreement or your brokerage’s stock plan page. Attach its documents once it is saved."
        backPath="/paychecks/stock-grants"
        backLabel="Back to stock grants"
      />
      {query.isLoading ? (
        <PageLoader label="Loading the form…" />
      ) : (
        <StockGrantForm
          initial={createDefaultStockGrantForm(last ? { person_uuid: last.person.uuid, employer_uuid: last.employer.uuid, security_uuid: last.security.uuid } : {})}
          cancelPath="/paychecks/stock-grants"
        />
      )}
    </PageContainer>
  );
};

export default AddStockGrantPage;
