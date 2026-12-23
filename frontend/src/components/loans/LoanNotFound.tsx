import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import EmptyState from '../EmptyState';
import PageHeader from '../PageHeader';

/** What a loan's pages show, in their PageContainer, for an address that names no loan. */
const LoanNotFound: React.FC = () => (
  <>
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
  </>
);

export default LoanNotFound;
