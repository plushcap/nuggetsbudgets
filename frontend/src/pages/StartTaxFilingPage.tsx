import React from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { TAX_FILING_YEARS } from '@nuggets/shared';
import { useTaxFilingsQuery } from '../hooks/queries';
import { filingPath, newFilingForm } from '../utils/taxFilings';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import PayRecordNotFound from '../components/payRecords/PayRecordNotFound';
import TaxFilingForm from '../components/taxFilings/TaxFilingForm';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';

/** Begin a tax year: /paychecks/tax-filings/new/:year, starting from how the household last filed. One begun already opens instead. */
const StartTaxFilingPage: React.FC = () => {
  const { year: text = '' } = useParams<{ year: string }>();
  const query = useTaxFilingsQuery({ meta: { suppressErrorToast: true } });
  useBreadcrumb([{ label: 'Tax filings', to: '/paychecks/tax-filings' }], 'Start');
  const year = /^\d{4}$/.test(text) ? Number(text) : 0;

  if (query.isError && !query.data) {
    return <LoadError title="Couldn't load your tax filings" message="Your tax filings didn’t load. Try again in a moment." error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  }
  const begun = query.data?.filings.find((filing) => filing.tax_year === year);
  if (begun) return <Navigate to={filingPath(begun.uuid)} replace />;
  return (
    <PageContainer width="form">
      {year < TAX_FILING_YEARS.min || year > TAX_FILING_YEARS.max ? (
        <PayRecordNotFound record="taxFiling" />
      ) : (
        <>
          <PageHeader
            eyebrow={eyebrowText('Ledger', 'Tax filings')}
            title={`Start ${year} taxes`}
            subtitle="Only how you file matters now. The figures can wait: what your records show is used until you enter one."
            backPath="/paychecks/tax-filings"
            backLabel="Back to tax filings"
          />
          {query.data ? <TaxFilingForm key={year} year={year} initial={newFilingForm(query.data.defaults)} cancelPath="/paychecks/tax-filings" /> : <PageLoader label="Loading the form…" />}
        </>
      )}
    </PageContainer>
  );
};

export default StartTaxFilingPage;
