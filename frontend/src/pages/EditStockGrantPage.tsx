import React from 'react';
import { useParams } from 'react-router-dom';
import { useStockGrantQuery } from '../hooks/queries';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { grantName, stockGrantFormFrom } from '../utils/stockGrants';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import PayRecordNotFound from '../components/payRecords/PayRecordNotFound';
import StockGrantForm from '../components/stockGrants/StockGrantForm';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';

/** Edit a stock grant and its vests: /paychecks/stock-grants/:uuid/edit. */
const EditStockGrantPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const query = useStockGrantQuery(uuid, { meta: { suppressErrorToast: true } });
  const grant = query.data?.grant;
  const path = `/paychecks/stock-grants/${uuid ?? ''}`;
  useBreadcrumb([{ label: 'Stock grants', to: '/paychecks/stock-grants' }, ...(grant ? [{ label: grantName(grant), to: path }] : [])], 'Edit');

  if (query.isError && !grant && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this stock grant"
        message={apiErrorMessage(query.error, 'The stock grant didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  return (
    <PageContainer width="form">
      {query.isLoading ? (
        <PageLoader label="Loading stock grant…" />
      ) : !grant ? (
        <PayRecordNotFound record="stockGrant" />
      ) : (
        <>
          <PageHeader eyebrow={eyebrowText('Ledger', 'Stock grants')} title="Edit stock grant" subtitle={`${grantName(grant)} · ${grant.person.name}`} backPath={path} backLabel="Back to the grant" />
          <StockGrantForm key={grant.uuid} grant={grant} initial={stockGrantFormFrom(grant)} cancelPath={path} />
        </>
      )}
    </PageContainer>
  );
};

export default EditStockGrantPage;
