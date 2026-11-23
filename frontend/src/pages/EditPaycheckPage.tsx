import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import { usePaycheckQuery } from '../hooks/queries';
import { formatCalendarDate } from '../utils/dateUtils';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import PageContainer from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import PaycheckForm, { paycheckFormFrom } from '../components/paychecks/PaycheckForm';
import { eyebrowText } from '../components/Eyebrow';
import { useBreadcrumb } from '../components/shell/pageChrome';

/** Edit a paycheck: /paychecks/:uuid/edit. Its header and every line item are saved together (PUT replaces them). */
const EditPaycheckPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const query = usePaycheckQuery(uuid);
  const paycheck = query.data;
  const payDay = paycheck ? formatCalendarDate(paycheck.pay_date, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  useBreadcrumb(paycheck ? [{ label: payDay, to: `/paychecks/${paycheck.uuid}` }] : [], 'Edit');

  if (query.isLoading) {
    return (
      <PageContainer width="editor">
        <PageLoader label="Loading paycheck…" />
      </PageContainer>
    );
  }
  if (query.isError && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this paycheck"
        message={apiErrorMessage(query.error, 'The paycheck didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!paycheck) {
    return (
      <PageContainer width="editor">
        <PageHeader eyebrow="Ledger · Paychecks" title="Paycheck not found" backPath="/paychecks" backLabel="Back to paychecks" />
        <EmptyState
          title="Paycheck not found"
          description="It may have been deleted."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to="/paychecks">Back to paychecks</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="editor">
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Paychecks')}
        title="Edit paycheck"
        subtitle={`${paycheck.employer.name}, ${payDay} · ${paycheck.person.name}`}
        backPath={`/paychecks/${paycheck.uuid}`}
        backLabel="Back to the paycheck"
      />
      <PaycheckForm key={paycheck.uuid} paycheck={paycheck} initial={paycheckFormFrom(paycheck)} cancelPath={`/paychecks/${paycheck.uuid}`} />
    </PageContainer>
  );
};

export default EditPaycheckPage;
