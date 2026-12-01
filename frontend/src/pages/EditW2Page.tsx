import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import { useW2Query } from '../hooks/queries';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { w2FormFrom, w2Name } from '../utils/w2s';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import W2Form from '../components/w2s/W2Form';
import { PayYearLockNotice, usePayYearLock } from '../components/payYears/PayYearLock';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';

/**
 * Edit a W-2: /paychecks/w2s/:uuid/edit. Every box and line is saved together (PUT replaces them):
 * a W-2c's figures replace the W-2's this way. While its pay year is closed the page says so and
 * the form can't be saved.
 */
const EditW2Page: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  // The page says itself when the W-2 didn't load or isn't there: no toast as well.
  const query = useW2Query(uuid, { meta: { suppressErrorToast: true } });
  const w2 = query.data;
  useBreadcrumb(
    [
      { label: 'W-2s', to: '/paychecks/w2s' },
      ...(w2
        ? [
            {
              label: `${w2.employer.name}, ${w2Name(w2)}`,
              to: `/paychecks/w2s/${w2.uuid}`,
            },
          ]
        : []),
    ],
    'Edit',
  );
  const lock = usePayYearLock(w2?.person.uuid, w2?.tax_year);

  if (query.isLoading) {
    return (
      <PageContainer width="form">
        <PageLoader label="Loading W-2…" />
      </PageContainer>
    );
  }
  if (query.isError && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this W-2"
        message={apiErrorMessage(query.error, 'The W-2 didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!w2) {
    return (
      <PageContainer width="form">
        <PageHeader eyebrow="Ledger · W-2s" title="W-2 not found" backPath="/paychecks/w2s" backLabel="Back to W-2s" />
        <EmptyState
          title="W-2 not found"
          description="It may have been deleted."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to="/paychecks/w2s">Back to W-2s</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'W-2s')}
        title="Edit W-2"
        subtitle={`${w2.employer.name}, ${w2Name(w2)} · ${w2.person.name}`}
        backPath={`/paychecks/w2s/${w2.uuid}`}
        backLabel="Back to the W-2"
      />
      <PageStack>
        {lock.closed && <PayYearLockNotice personUuid={w2.person.uuid} personName={w2.person.name} year={w2.tax_year} />}
        <W2Form key={w2.uuid} w2={w2} initial={w2FormFrom(w2)} cancelPath={`/paychecks/w2s/${w2.uuid}`} locked={lock.closed} />
      </PageStack>
    </PageContainer>
  );
};

export default EditW2Page;
