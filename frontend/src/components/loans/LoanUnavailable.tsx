import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import type { useLoanQuery } from '../../hooks/queries';
import EmptyState from '../EmptyState';
import LoadError from '../LoadError';
import PageContainer, { type PageWidth } from '../PageContainer';
import PageHeader from '../PageHeader';
import PageLoader from '../PageLoader';
import { errorStatus } from '../../utils/errors';

interface LoanUnavailableProps {
  query: ReturnType<typeof useLoanQuery>;
  /** The page's width, which it keeps while it loads. */
  width: PageWidth;
}

/** A loan's page while there is no loan to show: loading, not read, or not there. */
const LoanUnavailable: React.FC<LoanUnavailableProps> = ({ query, width }) => {
  const { isLoading, isError, error, refetch, isFetching } = query;
  if (isLoading) {
    return (
      <PageContainer width={width}>
        <PageLoader label="Loading loan…" />
      </PageContainer>
    );
  }
  if (isError && errorStatus(error) !== 404) {
    return (
      <LoadError
        title="This loan didn’t load"
        message="The server couldn’t be reached, or the loan couldn’t be read. Try again in a moment."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <PageContainer width={width}>
      <PageHeader eyebrow="Planning · Loan" title="Loan not found" backPath="/loans" backLabel="Back to loans" />
      <EmptyState
        level="none"
        title="There is no loan at this address"
        description="It may have been deleted, or the link is wrong."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/loans">Back to loans</Link>
          </Button>
        }
      />
    </PageContainer>
  );
};

export default LoanUnavailable;
