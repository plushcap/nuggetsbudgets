import React from 'react';
import { useParams } from 'react-router-dom';
import { useTaxFilingQuery } from '../hooks/queries';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { filingFormFrom, filingName, filingPath } from '../utils/taxFilings';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import PayRecordNotFound from '../components/payRecords/PayRecordNotFound';
import TaxFilingForm from '../components/taxFilings/TaxFilingForm';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';

/** Edit how a tax year files and the figures typed for it: /paychecks/tax-filings/:uuid/edit. */
const EditTaxFilingPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const query = useTaxFilingQuery(uuid, { meta: { suppressErrorToast: true } });
  const filing = query.data?.filing;
  const path = filingPath(uuid ?? '');
  useBreadcrumb([{ label: 'Tax filings', to: '/paychecks/tax-filings' }, ...(filing ? [{ label: filingName(filing), to: path }] : [])], 'Edit');

  if (query.isError && !query.data && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this tax year"
        message={apiErrorMessage(query.error, 'The tax year didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  return (
    <PageContainer width="form">
      {query.isLoading ? (
        <PageLoader label="Loading the tax year…" />
      ) : !query.data || !filing ? (
        <PayRecordNotFound record="taxFiling" />
      ) : (
        <>
          <PageHeader eyebrow={eyebrowText('Ledger', 'Tax filings')} title={`Edit ${filingName(filing)}`} backPath={path} backLabel={`Back to ${filingName(filing)}`} />
          <TaxFilingForm key={filing.uuid} year={filing.tax_year} filing={query.data} initial={filingFormFrom(query.data)} cancelPath={path} />
        </>
      )}
    </PageContainer>
  );
};

export default EditTaxFilingPage;
